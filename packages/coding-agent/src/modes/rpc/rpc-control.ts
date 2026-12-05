/**
 * RPC v2 bidirectional control-plane handlers.
 *
 * Bridges host callbacks (`can_use_tool`, `hook_callback`) and control commands
 * (`initialize`, `set_permission_mode`, `rewind_files`, `mcp_*`, `stop_task`, `get_context_usage`).
 */

import { AsyncLocalStorage } from "node:async_hooks";
import * as crypto from "node:crypto";
import type {
	AfterToolCallContext,
	AfterToolCallResult,
	BeforeToolCallContext,
	BeforeToolCallResult,
} from "@nycode/agent-core";
import { getAgentDir } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session/agent-session.ts";
import { isBypassDisabledByPolicy, isBypassOn, setBypassState } from "../../core/permissions/bypass-state.ts";
import { isProjectApprovedSilently } from "../../extensions/_shared/project/project-approval.ts";
import { getRewindFilesHandler, type RewindFilesResult } from "../../extensions/_shared/seams/rewind-files.ts";
import { sharedSlot } from "../../extensions/_shared/seams/shared-slot.ts";
import { MODE_ENV, type PermissionMode } from "../../extensions/claude-compat/permissions/modes.ts";
import { getPermissionModes } from "../../extensions/claude-compat/permissions/slot.ts";
import { loadMcpConfig, updateMcpServerConfig } from "../../extensions/mcp/config.ts";
import { sharedRegistry } from "../../extensions/run/registry.ts";
import { stopRun } from "../../extensions/run/shell.ts";
import { cancelBackgroundRun } from "../../extensions/subagent/fleet/background.ts";
import type {
	RpcContextUsageBreakdown,
	RpcControlRequest,
	RpcControlRequestPayload,
	RpcControlResponse,
	RpcControlResponsePayload,
	RpcHookEvent,
	RpcHookRegistration,
	RpcInitializeCapabilities,
	RpcInitializeData,
	RpcMcpReconnectResult,
	RpcMcpServerStatus,
	RpcMcpToggleResult,
	RpcPermissionModeResult,
	RpcSlashCommand,
	RpcStopTaskResult,
} from "./rpc-types.ts";
import { parseControlResponsePayload } from "./server/control-response.ts";

const DEFAULT_CONTROL_TIMEOUT_MS = 30_000;

/** Optional runtime seam for live MCP control (status/reconnect/toggle). */
export interface RpcMcpControl {
	getStatus(): Promise<RpcMcpServerStatus[]> | RpcMcpServerStatus[];
	reconnect(serverName: string): Promise<RpcMcpReconnectResult>;
	toggle(serverName: string, enabled: boolean): Promise<RpcMcpToggleResult>;
}

export const rpcMcpControlSlot = sharedSlot<RpcMcpControl>("rpc-mcp-control");

interface ActiveToolCallState {
	readonly toolName: string;
	readonly toolCallId: string;
	readonly args: unknown;
	decision?: { kind: "allow" } | { kind: "deny"; message: string; interrupt?: boolean };
}

interface PendingControlRequest {
	readonly abortController: AbortController;
	readonly resolve: (payload: RpcControlResponsePayload) => void;
}

const originalHooksBySession = new WeakMap<
	object,
	{
		beforeToolCall?: AgentSession["agent"]["beforeToolCall"] | undefined;
		afterToolCall?: AgentSession["agent"]["afterToolCall"] | undefined;
	}
>();

function applyUpdatedInput(target: unknown, updatedInput: Record<string, unknown> | undefined): void {
	if (!updatedInput || typeof target !== "object" || target === null || Array.isArray(target)) {
		return;
	}
	const record = target as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!(key in updatedInput)) {
			delete record[key];
		}
	}
	for (const [key, value] of Object.entries(updatedInput)) {
		record[key] = value;
	}
}

function toRecordInput(value: unknown): Record<string, unknown> {
	if (typeof value === "object" && value !== null && !Array.isArray(value)) {
		return { ...(value as Record<string, unknown>) };
	}
	return {};
}

function matchesHook(matcher: string | undefined, toolName: string | undefined): boolean {
	if (!matcher || matcher === "*" || !toolName) return true;
	if (matcher === toolName) return true;
	try {
		// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- a hook matcher is a regex by contract (Claude Code hooks), registered by the RPC host that owns this process
		return new RegExp(matcher).test(toolName);
	} catch {
		return false;
	}
}

export function collectSlashCommands(session: AgentSession): RpcSlashCommand[] {
	const commands: RpcSlashCommand[] = [];
	for (const command of session.extensionRunner?.getRegisteredCommands?.() ?? []) {
		commands.push({
			name: command.invocationName,
			...(command.description !== undefined ? { description: command.description } : {}),
			source: "extension",
			sourceInfo: command.sourceInfo,
		});
	}
	for (const template of session.promptTemplates ?? []) {
		commands.push({
			name: template.name,
			description: template.description,
			source: "prompt",
			sourceInfo: template.sourceInfo,
		});
	}
	for (const skill of session.resourceLoader?.getSkills?.().skills ?? []) {
		commands.push({
			name: `skill:${skill.name}`,
			description: skill.description,
			source: "skill",
			sourceInfo: skill.sourceInfo,
		});
	}
	return commands;
}

export class RpcControlPlane {
	private readonly emit: (message: RpcControlRequest) => void;
	private readonly pending = new Map<string, PendingControlRequest>();
	private readonly activeToolCall = new AsyncLocalStorage<ActiveToolCallState>();
	private canUseToolEnabled = false;
	private hooks: RpcHookRegistration[] = [];

	constructor(emit: (message: RpcControlRequest) => void) {
		this.emit = emit;
	}

	initialize(session: AgentSession, capabilities?: RpcInitializeCapabilities): RpcInitializeData {
		this.canUseToolEnabled = capabilities?.canUseTool === true;
		this.hooks = capabilities?.hooks ? [...capabilities.hooks] : [];
		return {
			protocolVersion: 2,
			capabilities: [
				"can_use_tool",
				"hook_callback",
				"hook_on_failure",
				"control_cancel_request",
				"set_permission_mode",
				"rewind_files",
				"mcp_status",
				"mcp_reconnect",
				"mcp_toggle",
				"stop_task",
				"get_context_usage",
			],
			hookOnFailureSupported: true,
			sessionId: session.sessionId ?? "",
			...(session.model !== undefined ? { model: session.model } : {}),
			commands: collectSlashCommands(session),
			activeTools: session.getActiveToolNames?.() ?? [],
		};
	}

	/** Send a control_request to the host and await its control_response (fail-closed on timeout/abort). */
	sendControlRequest(
		request: RpcControlRequestPayload,
		// Callers forward values that may be undefined; both are read with `?.` and `??`.
		options?: { timeoutMs?: number | undefined; signal?: AbortSignal | undefined },
	): Promise<RpcControlResponsePayload> {
		if (options?.signal?.aborted) {
			return Promise.resolve({ kind: "error", error: "Control request aborted" });
		}
		const requestId = crypto.randomUUID();
		const abortController = new AbortController();
		const timeoutMs = options?.timeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS;

		return new Promise<RpcControlResponsePayload>((resolve) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;

			const finish = (payload: RpcControlResponsePayload) => {
				if (settled) return;
				settled = true;
				if (timer !== undefined) clearTimeout(timer);
				options?.signal?.removeEventListener("abort", onExternalAbort);
				abortController.signal.removeEventListener("abort", onInternalAbort);
				this.pending.delete(requestId);
				resolve(payload);
			};

			const onExternalAbort = () => finish({ kind: "error", error: "Control request aborted" });
			const onInternalAbort = () => finish({ kind: "error", error: "Control request cancelled" });

			options?.signal?.addEventListener("abort", onExternalAbort, { once: true });
			abortController.signal.addEventListener("abort", onInternalAbort, { once: true });

			if (timeoutMs > 0) {
				timer = setTimeout(() => {
					finish({ kind: "error", error: `Control request timed out after ${timeoutMs}ms` });
				}, timeoutMs);
			}

			this.pending.set(requestId, { abortController, resolve: finish });
			this.emit({ type: "control_request", request_id: requestId, request });
		});
	}

	/** Whether a control request (permission prompt or hook callback) still waits for the host. */
	get hasPendingRequests(): boolean {
		return this.pending.size > 0;
	}

	handleControlResponse(response: RpcControlResponse): boolean {
		const entry = this.pending.get(response.request_id);
		if (!entry) return false;
		entry.resolve(parseControlResponsePayload(response.response));
		return true;
	}

	cancelControlRequest(requestId: string): boolean {
		const entry = this.pending.get(requestId);
		if (!entry) return false;
		entry.abortController.abort();
		return true;
	}

	dispose(): void {
		for (const entry of [...this.pending.values()]) {
			entry.abortController.abort();
		}
		this.pending.clear();
	}

	/**
	 * Called by RPC `ui.confirm` so permission asks from `gateToolCall` route through `can_use_tool`
	 * once instead of prompting twice via `extension_ui_request`.
	 */
	async tryHandleConfirmViaCanUseTool(
		reason: string,
		signal?: AbortSignal,
	): Promise<{ handled: false } | { handled: true; confirmed: boolean }> {
		const active = this.activeToolCall.getStore();
		if (!this.canUseToolEnabled || !active) {
			return { handled: false };
		}
		const verdict = await this.evaluateCanUseTool(active.toolName, active.args, active.toolCallId, reason, signal);
		active.decision = verdict;
		return { handled: true, confirmed: verdict.kind === "allow" };
	}

	private async evaluateCanUseTool(
		toolName: string,
		args: unknown,
		toolCallId: string,
		reason: string,
		signal?: AbortSignal,
	): Promise<{ kind: "allow" } | { kind: "deny"; message: string; interrupt?: boolean }> {
		const response = await this.sendControlRequest(
			{
				kind: "can_use_tool",
				toolName,
				input: toRecordInput(args),
				toolCallId,
				reason,
			},
			{ signal },
		);
		switch (response.kind) {
			case "allow":
				applyUpdatedInput(args, response.updatedInput);
				return { kind: "allow" };
			case "deny":
				return {
					kind: "deny",
					message: response.message || `Tool "${toolName}" denied by host`,
					...(response.interrupt ? { interrupt: true } : {}),
				};
			case "error":
				return { kind: "deny", message: `Tool "${toolName}" denied (fail-closed): ${response.error}` };
			case "hook_result":
				return { kind: "deny", message: `Tool "${toolName}" denied (unexpected control response)` };
		}
	}

	private matchingHooks(event: RpcHookEvent, toolName?: string): RpcHookRegistration[] {
		return this.hooks.filter((hook) => hook.event === event && matchesHook(hook.matcher, toolName));
	}

	/** Wrap `session.agent.beforeToolCall` and `afterToolCall` for RPC `can_use_tool` and `hook_callback`. */
	installToolHooks(session: AgentSession): void {
		const agent = session.agent;
		if (!agent) return;
		let originals = originalHooksBySession.get(session);
		if (!originals) {
			originals = {
				beforeToolCall: agent.beforeToolCall,
				afterToolCall: agent.afterToolCall,
			};
			originalHooksBySession.set(session, originals);
		}
		const origBefore = originals.beforeToolCall;
		const origAfter = originals.afterToolCall;

		agent.beforeToolCall = async (
			ctx: BeforeToolCallContext,
			signal?: AbortSignal,
		): Promise<BeforeToolCallResult | undefined> => {
			for (const hook of this.matchingHooks("PreToolUse", ctx.toolCall.name)) {
				const res = await this.sendControlRequest(
					{
						kind: "hook_callback",
						callbackId: hook.callbackId,
						event: "PreToolUse",
						toolName: ctx.toolCall.name,
						toolCallId: ctx.toolCall.id,
						input: toRecordInput(ctx.args),
					},
					{ timeoutMs: hook.timeoutMs, signal },
				);
				switch (res.kind) {
					case "hook_result":
						applyUpdatedInput(ctx.args, res.updatedInput);
						if (res.block) {
							return { block: true, reason: res.reason || `Blocked by PreToolUse hook (${hook.callbackId})` };
						}
						break;
					case "deny":
						return {
							block: true,
							reason: res.message,
							...(res.interrupt ? { terminate: true } : {}),
						};
					case "error":
						if (hook.onFailure === "block") {
							return { block: true, reason: `PreToolUse hook failed (${hook.callbackId}): ${res.error}` };
						}
						break;
					case "allow":
						applyUpdatedInput(ctx.args, res.updatedInput);
						break;
				}
			}

			if (!this.canUseToolEnabled) {
				return origBefore ? origBefore(ctx, signal) : undefined;
			}

			const state: ActiveToolCallState = {
				toolName: ctx.toolCall.name,
				toolCallId: ctx.toolCall.id,
				args: ctx.args,
			};
			const gateResult = await this.activeToolCall.run(state, async () =>
				origBefore ? origBefore(ctx, signal) : undefined,
			);
			if (state.decision?.kind === "deny") {
				return {
					block: true,
					reason: state.decision.message,
					...(state.decision.interrupt ? { terminate: true } : {}),
				};
			}
			if (gateResult?.block) {
				return gateResult;
			}
			if (state.decision === undefined) {
				const verdict = await this.evaluateCanUseTool(
					ctx.toolCall.name,
					ctx.args,
					ctx.toolCall.id,
					`Allow ${ctx.toolCall.name}?`,
					signal,
				);
				if (verdict.kind === "deny") {
					return {
						block: true,
						reason: verdict.message,
						...(verdict.interrupt ? { terminate: true } : {}),
					};
				}
			}
			return gateResult;
		};

		agent.afterToolCall = async (
			ctx: AfterToolCallContext,
			signal?: AbortSignal,
		): Promise<AfterToolCallResult | undefined> => {
			const baseResult = origAfter ? await origAfter(ctx, signal) : undefined;
			const hooks = this.matchingHooks("PostToolUse", ctx.toolCall.name);
			if (hooks.length === 0) return baseResult;

			const extraNotes: string[] = [];
			for (const hook of hooks) {
				const res = await this.sendControlRequest(
					{
						kind: "hook_callback",
						callbackId: hook.callbackId,
						event: "PostToolUse",
						toolName: ctx.toolCall.name,
						toolCallId: ctx.toolCall.id,
						input: toRecordInput(ctx.args),
						output: baseResult?.content ?? ctx.result.content,
						isError: baseResult?.isError ?? ctx.isError,
					},
					{ timeoutMs: hook.timeoutMs, signal },
				);
				if (res.kind === "hook_result" && res.additionalContext) {
					extraNotes.push(res.additionalContext);
				}
			}
			if (extraNotes.length === 0) return baseResult;
			const existingContent = baseResult?.content ?? ctx.result.content ?? [];
			return {
				...baseResult,
				content: [...existingContent, ...extraNotes.map((text) => ({ type: "text" as const, text }))],
			};
		};
	}

	setPermissionMode(mode: string, bypass?: boolean): RpcPermissionModeResult {
		const controller = getPermissionModes();
		if (controller) {
			const modeResult = controller.select(mode, { explicit: true });
			if (!modeResult.ok) {
				throw new Error(modeResult.error);
			}
			if (bypass !== undefined) {
				const bypassResult = controller.setBypass(bypass, { explicit: true });
				if (!bypassResult.ok) {
					throw new Error(bypassResult.error);
				}
				return { mode: bypassResult.mode, bypass: bypassResult.bypass };
			}
			return { mode: modeResult.mode, bypass: modeResult.bypass };
		}

		const normalized = mode.trim().toLowerCase();
		if (normalized === "bypasspermissions") {
			if (isBypassDisabledByPolicy()) {
				throw new Error("Bypass permissions is disabled by policy");
			}
			setBypassState(true);
			return { mode: process.env[MODE_ENV] || "default", bypass: isBypassOn() };
		}
		const fallbackModes: Readonly<Record<string, PermissionMode>> = {
			default: "default",
			manual: "default",
			ask: "default",
			acceptedits: "acceptEdits",
			auto: "acceptEdits",
			plan: "plan",
			dontask: "dontAsk",
			"dont-ask": "dontAsk",
		};
		// Own keys only: "constructor" or "__proto__" from the wire would otherwise resolve to an Object member.
		const resolvedMode = Object.hasOwn(fallbackModes, normalized) ? fallbackModes[normalized] : undefined;
		if (!resolvedMode) {
			throw new Error(
				`Unknown permission mode "${mode}". Use default, acceptEdits, plan, dontAsk, or bypassPermissions.`,
			);
		}
		process.env[MODE_ENV] = resolvedMode;
		if (bypass !== undefined) {
			if (bypass && isBypassDisabledByPolicy()) {
				throw new Error("Bypass permissions is disabled by policy");
			}
			setBypassState(bypass);
		}
		return { mode: resolvedMode, bypass: isBypassOn() };
	}

	async rewindFiles(entryId?: string, userMessageId?: string, dryRun?: boolean): Promise<RewindFilesResult> {
		const targetId = entryId ?? userMessageId;
		if (!targetId) {
			throw new Error("entryId or userMessageId is required");
		}
		const handler = getRewindFilesHandler();
		if (!handler) {
			throw new Error("File checkpointing is not available");
		}
		const result = await handler(targetId, dryRun === undefined ? {} : { dryRun });
		if (!result.canRewind) {
			throw new Error(result.error ?? `No checkpoint found for entry: ${targetId}`);
		}
		return result;
	}

	async getMcpStatus(session: AgentSession): Promise<RpcMcpServerStatus[]> {
		const seam = rpcMcpControlSlot.get();
		if (seam) {
			return await seam.getStatus();
		}
		const cwd = session.sessionManager?.getCwd?.() ?? process.cwd();
		const projectTrusted = session.extensionRunner
			? isProjectApprovedSilently(session.extensionRunner.createContext())
			: false;
		const loaded = loadMcpConfig({ agentDir: getAgentDir(), cwd, projectTrusted });
		const allTools = session.extensionRunner?.getAllRegisteredTools?.() ?? [];
		return loaded.servers.map((entry) => {
			const prefix = `mcp__${entry.name}__`;
			const toolCount = allTools.filter((t) => t.definition.name.startsWith(prefix)).length;
			// Stored mcp.json schema distinguishes stdio vs http entries by presence of `command`.
			const transport = "command" in entry.config ? "stdio" : "http";
			return {
				name: entry.name,
				enabled: entry.config.enabled !== false,
				status: entry.config.enabled === false ? "disabled" : "configured",
				transport,
				toolCount,
			};
		});
	}

	async reconnectMcpServer(serverName: string): Promise<RpcMcpReconnectResult> {
		if (!serverName.trim()) {
			throw new Error("serverName is required");
		}
		const seam = rpcMcpControlSlot.get();
		if (seam) {
			return await seam.reconnect(serverName);
		}
		throw new Error(`MCP server "${serverName}" cannot be reconnected: no active MCP runtime`);
	}

	async toggleMcpServer(session: AgentSession, serverName: string, enabled: boolean): Promise<RpcMcpToggleResult> {
		if (!serverName.trim()) {
			throw new Error("serverName is required");
		}
		const seam = rpcMcpControlSlot.get();
		if (seam) {
			return await seam.toggle(serverName, enabled);
		}
		const cwd = session.sessionManager?.getCwd?.() ?? process.cwd();
		const projectTrusted = session.extensionRunner
			? isProjectApprovedSilently(session.extensionRunner.createContext())
			: false;
		const loaded = loadMcpConfig({ agentDir: getAgentDir(), cwd, projectTrusted });
		const entry = loaded.servers.find((item) => item.name === serverName);
		if (!entry) {
			throw new Error(`MCP server not found: ${serverName}`);
		}
		updateMcpServerConfig(entry.override ?? entry.source, entry.name, { enabled });
		return { serverName, enabled };
	}

	stopTask(taskId: string): RpcStopTaskResult {
		if (!taskId.trim()) {
			throw new Error("taskId is required");
		}
		const reg = sharedRegistry();
		const rec = reg.get(taskId);
		if (rec) {
			if (rec.kind === "shell") {
				const outcome = stopRun(reg, rec);
				return {
					taskId,
					stopped: outcome === "stopping",
					status: outcome === "stopping" ? "stopped" : "not_running",
				};
			}
		}
		const bgOutcome = cancelBackgroundRun(taskId);
		if (bgOutcome === "cancelled") {
			return { taskId, stopped: true, status: "stopped" };
		}
		if (bgOutcome === "not-running") {
			return { taskId, stopped: false, status: "not_running" };
		}
		return { taskId, stopped: false, status: "not_found" };
	}

	getContextUsage(session: AgentSession): RpcContextUsageBreakdown | null {
		return session.getContextUsageBreakdown() ?? null;
	}
}
