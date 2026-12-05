/**
 * Extended Claude Code hook event bridges:
 * CwdChanged, FileChanged (64-path debounced watcher with re-entrancy guard), ConfigChange,
 * TaskCreated, TaskCompleted, Elicitation, ElicitationResult, PermissionDenied,
 * WorktreeCreate, WorktreeRemove, plus statusMessage UI spinner helper and defer slot.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import {
	type ElicitationHookHandlers,
	elicitationHooksSlot,
	type PermissionDeniedHookRunner,
	permissionDeniedHookSlot,
	type WorktreeHookHandlers,
	worktreeHooksSlot,
} from "../../_shared/hooks/slots.ts";
import { isRecord } from "../../_shared/util/values.ts";
import { claudeToolName } from "../claude-tools.ts";
import type { HooksConfig } from "../config.ts";
import { jsonBlockVerdict, sanitizeHookContext, surfaceSystemMessages, tryParseJson } from "../decisions.ts";
import { hookAttention, hookSink, runNotifyHooks } from "../lifecycle.ts";
import { allCommands, matchingCommands } from "../matcher.ts";
import type { HookRunner } from "../runners.ts";

export const MAX_FILE_WATCH_PATHS = 64;
const FILE_CHANGE_DEBOUNCE_MS = 250;

export const extendedHooksEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
	env.NYCODE_HOOKS_EXTENDED_EVENTS !== "0";

const activeStatusMessages = new WeakMap<object, string[]>();

/** Show a hook's optional `statusMessage` in the UI working indicator and restore cleanly on finish. */
export async function withStatusMessage<T>(
	ctx: ExtensionContext,
	statusMessage: string | undefined,
	run: () => Promise<T>,
): Promise<T> {
	const setWorking = ctx.ui?.setWorkingMessage;
	if (!statusMessage || typeof setWorking !== "function") return run();
	let stack = activeStatusMessages.get(ctx.ui);
	if (!stack) {
		stack = [];
		activeStatusMessages.set(ctx.ui, stack);
	}
	stack.push(statusMessage);
	try {
		setWorking(statusMessage);
	} catch {
		// Stale UI context
	}
	try {
		return await run();
	} finally {
		const idx = stack.lastIndexOf(statusMessage);
		if (idx >= 0) stack.splice(idx, 1);
		try {
			setWorking(stack.length > 0 ? stack[stack.length - 1] : undefined);
		} catch {
			// Stale UI context
		}
	}
}

export interface FsWorktreeDeps {
	getConfig: () => HooksConfig;
	getSessionCtx: () => ExtensionContext | undefined;
	boundRunner: (ctx: ExtensionContext, extra?: Record<string, unknown>) => HookRunner;
}

export interface FsWorktreeBridge {
	watchFiles: (paths: readonly string[], rootDir: string) => void;
	checkConfigChange: (source: string, filePath: string) => Promise<boolean>;
	fireCwdChanged: (oldCwd: string, newCwd: string) => Promise<void>;
	dispose: () => void;
}

export function registerFsWorktreeEvents(nycode: ExtensionAPI, deps: FsWorktreeDeps): FsWorktreeBridge {
	const { getConfig, getSessionCtx, boundRunner } = deps;
	const watchers = new Map<string, fs.FSWatcher>();
	const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const inFlightFiles = new Set<string>();
	let seenTodoStatuses = new Map<number, string>();

	const disposeWatchers = (): void => {
		for (const timer of debounceTimers.values()) clearTimeout(timer);
		debounceTimers.clear();
		for (const watcher of watchers.values()) {
			try {
				watcher.close();
			} catch {
				// The watcher is already closed or its directory is gone.
			}
		}
		watchers.clear();
		inFlightFiles.clear();
	};

	const fireFileChanged = async (filePath: string, eventType: "change" | "unlink"): Promise<void> => {
		if (!extendedHooksEnabled()) return;
		const ctx = getSessionCtx();
		if (!ctx || inFlightFiles.has(filePath)) return;
		const commands = matchingCommands(getConfig().FileChanged, [filePath, path.basename(filePath)]);
		if (commands.length === 0) return;
		inFlightFiles.add(filePath);
		try {
			const payload = { hook_event_name: "FileChanged", file_path: filePath, event: eventType };
			const results = await runNotifyHooks(commands, payload, boundRunner(ctx));
			surfaceSystemMessages(results, hookSink(ctx, "FileChanged"));
		} finally {
			inFlightFiles.delete(filePath);
		}
	};

	const watchFiles = (paths: readonly string[], rootDir: string): void => {
		if (!extendedHooksEnabled()) return;
		for (const raw of paths) {
			if (watchers.size >= MAX_FILE_WATCH_PATHS) break;
			if (typeof raw !== "string" || !raw.trim()) continue;
			const resolved = path.resolve(rootDir, raw);
			if (watchers.has(resolved)) continue;
			try {
				const watcher = fs.watch(resolved, () => {
					const existing = debounceTimers.get(resolved);
					if (existing) clearTimeout(existing);
					const timer = setTimeout(() => {
						debounceTimers.delete(resolved);
						const eventType: "change" | "unlink" = fs.existsSync(resolved) ? "change" : "unlink";
						void fireFileChanged(resolved, eventType).catch(() => {});
					}, FILE_CHANGE_DEBOUNCE_MS);
					timer.unref?.();
					debounceTimers.set(resolved, timer);
				});
				watcher.on("error", () => {});
				watchers.set(resolved, watcher);
			} catch {
				// Unwatchable or missing path: ignore cleanly.
			}
		}
	};

	const checkConfigChange = async (source: string, filePath: string): Promise<boolean> => {
		if (!extendedHooksEnabled()) return true;
		const ctx = getSessionCtx();
		if (!ctx) return true;
		const commands = matchingCommands(getConfig().ConfigChange, [source, path.basename(filePath)]);
		if (commands.length === 0) return true;
		const payload = { hook_event_name: "ConfigChange", source, file_path: filePath };
		const results = await runNotifyHooks(commands, payload, boundRunner(ctx));
		surfaceSystemMessages(results, hookSink(ctx, "ConfigChange"));
		for (const result of results) {
			const parsed = tryParseJson(result.stdout);
			const blocked =
				result.code === 2 && !result.timedOut
					? { reason: result.stderr.trim() || "Configuration reload blocked by hook" }
					: jsonBlockVerdict(parsed, "Configuration reload blocked by hook");
			if (blocked) {
				ctx.ui.notify(hookAttention("ConfigChange bloqueou", blocked.reason), "warning");
				return false;
			}
		}
		return true;
	};

	const fireCwdChanged = async (oldCwd: string, newCwd: string): Promise<void> => {
		if (!extendedHooksEnabled()) return;
		const ctx = getSessionCtx();
		if (!ctx) return;
		const commands = allCommands(getConfig().CwdChanged);
		if (commands.length === 0) return;
		const payload = { hook_event_name: "CwdChanged", old_cwd: oldCwd, new_cwd: newCwd };
		const results = await runNotifyHooks(commands, payload, boundRunner(ctx));
		surfaceSystemMessages(results, hookSink(ctx, "CwdChanged"));
	};

	const runPermissionDenied: PermissionDeniedHookRunner = async ({ toolName, toolInput, reason }) => {
		if (!extendedHooksEnabled()) return { retry: false };
		const ctx = getSessionCtx();
		if (!ctx) return { retry: false };
		const claude = claudeToolName(toolName);
		const names = claude ? [toolName, claude] : [toolName];
		const commands = matchingCommands(getConfig().PermissionDenied, names);
		if (commands.length === 0) return { retry: false };
		const payload = {
			hook_event_name: "PermissionDenied",
			tool_name: claude ?? toolName,
			tool_input: toolInput,
			...(reason ? { reason } : {}),
		};
		const results = await runNotifyHooks(commands, payload, boundRunner(ctx));
		surfaceSystemMessages(results, hookSink(ctx, "PermissionDenied"));
		let retry = false;
		const contexts: string[] = [];
		for (const result of results) {
			const parsed = tryParseJson(result.stdout);
			if (parsed?.hookSpecificOutput?.retry === true) retry = true;
			const extra = parsed?.hookSpecificOutput?.additionalContext;
			if (typeof extra === "string" && extra.length > 0) contexts.push(sanitizeHookContext(extra));
		}
		return { retry, ...(contexts.length > 0 ? { additionalContext: contexts.join("\n") } : {}) };
	};

	const worktreeHandlers: WorktreeHookHandlers = {
		async create({ repoCwd, agentName }) {
			if (!extendedHooksEnabled()) return undefined;
			const ctx = getSessionCtx();
			if (!ctx) return undefined;
			const commands = matchingCommands(getConfig().WorktreeCreate, [agentName]);
			if (commands.length === 0) return undefined;
			const payload = { hook_event_name: "WorktreeCreate", repo_cwd: repoCwd, agent_name: agentName };
			const results = await runNotifyHooks(commands, payload, boundRunner(ctx));
			surfaceSystemMessages(results, hookSink(ctx, "WorktreeCreate"));
			for (const result of results) {
				if (result.timedOut || result.spawnFailed || result.code !== 0) {
					return {
						kind: "error",
						error: result.stderr.trim() || `WorktreeCreate hook exited with ${result.code}`,
					};
				}
				const parsed = tryParseJson(result.stdout);
				const candidate =
					parsed?.hookSpecificOutput?.worktreePath ??
					result.stdout
						.split(/\r?\n/)
						.map((l) => l.trim())
						.find(Boolean);
				if (typeof candidate === "string" && path.isAbsolute(candidate)) {
					return { kind: "created", worktreePath: candidate };
				}
			}
			return { kind: "error", error: "WorktreeCreate hook did not return an absolute worktree path" };
		},
		async remove({ repoCwd, worktreePath, branch }) {
			if (!extendedHooksEnabled()) return undefined;
			const ctx = getSessionCtx();
			if (!ctx) return undefined;
			const commands = allCommands(getConfig().WorktreeRemove);
			if (commands.length === 0) return undefined;
			const payload = {
				hook_event_name: "WorktreeRemove",
				repo_cwd: repoCwd,
				worktree_path: worktreePath,
				...(branch ? { branch } : {}),
			};
			const results = await runNotifyHooks(commands, payload, boundRunner(ctx));
			surfaceSystemMessages(results, hookSink(ctx, "WorktreeRemove"));
			for (const result of results) {
				if ((result.timedOut || result.spawnFailed || result.code !== 0) && fs.existsSync(worktreePath)) {
					return {
						kind: "error",
						error: result.stderr.trim() || `WorktreeRemove hook exited with ${result.code}`,
					};
				}
			}
			return { kind: "removed" };
		},
	};

	const elicitationHandlers: ElicitationHookHandlers = {
		async onElicitation(payload) {
			if (!extendedHooksEnabled()) return { blocked: false };
			const ctx = getSessionCtx();
			if (!ctx) return { blocked: false };
			const server = typeof payload.server === "string" ? payload.server : "";
			const commands = matchingCommands(getConfig().Elicitation, server ? [server] : []);
			if (commands.length === 0) return { blocked: false };
			const results = await runNotifyHooks(
				commands,
				{ hook_event_name: "Elicitation", ...payload },
				boundRunner(ctx),
			);
			surfaceSystemMessages(results, hookSink(ctx, "Elicitation"));
			for (const result of results) {
				const parsed = tryParseJson(result.stdout);
				const blocked =
					result.code === 2 && !result.timedOut
						? { reason: result.stderr.trim() || "Elicitation blocked by hook" }
						: jsonBlockVerdict(parsed, "Elicitation blocked by hook");
				if (blocked) return { blocked: true, reason: blocked.reason };
			}
			return { blocked: false };
		},
		async onElicitationResult(payload) {
			if (!extendedHooksEnabled()) return;
			const ctx = getSessionCtx();
			if (!ctx) return;
			const server = typeof payload.server === "string" ? payload.server : "";
			const commands = matchingCommands(getConfig().ElicitationResult, server ? [server] : []);
			if (commands.length === 0) return;
			const results = await runNotifyHooks(
				commands,
				{ hook_event_name: "ElicitationResult", ...payload },
				boundRunner(ctx),
			);
			surfaceSystemMessages(results, hookSink(ctx, "ElicitationResult"));
		},
	};

	worktreeHooksSlot.set(worktreeHandlers);
	permissionDeniedHookSlot.set(runPermissionDenied);
	elicitationHooksSlot.set(elicitationHandlers);

	nycode.events.on("nycode:cwd_changed", (data) => {
		if (isRecord(data) && typeof data.oldCwd === "string" && typeof data.newCwd === "string") {
			void fireCwdChanged(data.oldCwd, data.newCwd).catch(() => {});
		}
	});
	nycode.events.on("nycode:file_changed", (data) => {
		if (isRecord(data) && typeof data.filePath === "string") {
			void fireFileChanged(data.filePath, data.event === "unlink" ? "unlink" : "change").catch(() => {});
		}
	});
	nycode.events.on("nycode:permission_denied", (data) => {
		if (isRecord(data) && typeof data.toolName === "string") {
			void runPermissionDenied({
				toolName: data.toolName,
				toolInput: data.toolInput,
				...(typeof data.reason === "string" ? { reason: data.reason } : {}),
			}).catch(() => {});
		}
	});
	nycode.events.on("nycode:todos", (data) => {
		if (!extendedHooksEnabled() || !Array.isArray(data)) return;
		const ctx = getSessionCtx();
		if (!ctx) return;
		const nextMap = new Map<number, string>();
		const createdCmds = allCommands(getConfig().TaskCreated);
		const completedCmds = allCommands(getConfig().TaskCompleted);
		for (const item of data) {
			if (!isRecord(item) || typeof item.id !== "number" || typeof item.status !== "string") continue;
			nextMap.set(item.id, item.status);
			const prev = seenTodoStatuses.get(item.id);
			if (prev === undefined && createdCmds.length > 0) {
				void runNotifyHooks(
					createdCmds,
					{ hook_event_name: "TaskCreated", task_id: String(item.id), task_subject: String(item.text ?? "") },
					boundRunner(ctx),
				).catch(() => {});
			} else if (prev !== "completed" && item.status === "completed" && completedCmds.length > 0) {
				void runNotifyHooks(
					completedCmds,
					{ hook_event_name: "TaskCompleted", task_id: String(item.id), task_subject: String(item.text ?? "") },
					boundRunner(ctx),
				).catch(() => {});
			}
		}
		seenTodoStatuses = nextMap;
	});

	return {
		watchFiles,
		checkConfigChange,
		fireCwdChanged,
		dispose: () => {
			disposeWatchers();
			seenTodoStatuses.clear();
		},
	};
}
