/**
 * ACP mode (`--mode acp`, audit finding 21 phase 2): Nycode as an Agent Client Protocol agent for
 * editors such as Zed. JSON-RPC 2.0, one message per line on stdin/stdout; logs go to stderr only.
 *
 * Supported: `initialize`, `authenticate` (no methods), `session/new` (any absolute cwd; a session
 * per id, built like the SDK does), `session/prompt` (text, image, resource, resource_link blocks,
 * streamed back as `session/update` message, thought and tool-call updates) and `session/cancel`.
 * MCP servers of `session/new` (stdio and HTTP) join the session next to Nycode's own `mcp.json`.
 * Each `session/new` cwd goes through project trust like the CLI's own cwd: an untrusted project's
 * settings, packages and extensions stay out (there is no UI to ask, so an unknown project is untrusted).
 * Confirmations (the permission gate's asks, guards' questions) go to the client as
 * `session/request_permission` (audit finding 20); anything but an explicit allow is a denial. An edit
 * reports its replacements as `diff` content, and a model error that needs credentials is `auth_required`.
 * `session/load` reopens a saved session and replays its conversation; `session/set_mode` switches the permission
 * mode (default, acceptEdits, plan), which is the agent process's, as in the CLI.
 * Not offered (capabilities say so): SSE MCP servers and client fs/terminal bridges (tools run locally, as in the CLI).
 */

import { isAbsolute } from "node:path";
import { VERSION } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session/agent-session.ts";
import type { AgentSessionRuntime } from "../../core/agent-session/agent-session-runtime.ts";
import {
	type CreateAgentSessionServicesOptions,
	createAgentSessionServices,
} from "../../core/agent-session/agent-session-services.ts";
import { createAgentSessionFromServices } from "../../core/agent-session/sdk.ts";
import type { LoadExtensionsResult } from "../../core/extensions/types.ts";
import { writeRawStdout } from "../../core/lifecycle/output-guard.ts";
import { bumpPermissionEpoch } from "../../core/permissions/bypass-state.ts";
import { currentMode } from "../../core/permissions/guard/modes/decide.ts";
import { SessionManager } from "../../core/session/session-manager.ts";
import { SettingsManager } from "../../core/settings/settings-manager.ts";
import { MAX_INPUT_LINE_CHARS } from "../rpc/frame-limit.ts";
import { attachJsonlLineReader } from "../rpc/jsonl.ts";
import { acpUiContext, type OpenCall, permissionAllowed, permissionParams } from "./acp-permissions.ts";
import {
	ACP_MODES,
	ACP_PROTOCOL_VERSION,
	type AcpModeState,
	isAuthError,
	mcpServersFromAcp,
	promptFromBlocks,
	replayUpdates,
	stopReasonFor,
	updateForEvent,
} from "./acp-protocol.ts";

/** The permission mode now, as an ACP mode state (an unknown or unset mode reads as "default"). */
function modeState(): AcpModeState {
	const mode = currentMode(process.env.NYCODE_PERMISSION_MODE) ?? "default";
	return { currentModeId: ACP_MODES.some((m) => m.id === mode) ? mode : "default", availableModes: ACP_MODES };
}

type JsonRpcId = string | number;
type Incoming = {
	jsonrpc?: string;
	id?: JsonRpcId;
	method?: string;
	params?: Record<string, unknown>;
	result?: unknown;
	error?: { message?: unknown };
};

/** JSON-RPC error codes used here. */
const INVALID_REQUEST = -32600;
const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;
/** ACP `auth_required`. */
const AUTH_REQUIRED = -32000;

class AcpError extends Error {
	readonly code: number;
	constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

/** What ACP needs from the CLI that started it. */
export interface AcpModeOptions {
	/** The CLI's resource flags (`--no-extensions`, `--no-mcp`, `-e`, ...), applied to every session. */
	resourceLoaderOptions?: CreateAgentSessionServicesOptions["resourceLoaderOptions"] | undefined;
	/** Project trust of a `session/new` cwd, decided as the CLI decides it for its own cwd. */
	resolveProjectTrust(cwd: string, extensionsResult: LoadExtensionsResult): Promise<boolean>;
}

/** Serve ACP on stdio until stdin closes. */
export async function runAcpMode(runtime: AgentSessionRuntime, options: AcpModeOptions): Promise<void> {
	const sessions = new Map<string, { session: AgentSession; cancelled: boolean }>();
	const send = (message: object) => writeRawStdout(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	// Requests this agent sends the client (session/request_permission), answered by id.
	const pending = new Map<string, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
	let requestSeq = 0;
	const request = (method: string, params: Record<string, unknown>): Promise<unknown> =>
		new Promise((resolve, reject) => {
			const id = `nycode-${++requestSeq}`;
			pending.set(id, { resolve, reject });
			send({ id, method, params });
		});

	async function newSession(params: Record<string, unknown>): Promise<{ sessionId: string; modes: AcpModeState }> {
		const cwd = absoluteCwd(params);
		const { sessionId } = await openSession(cwd, params.mcpServers, SessionManager.create(cwd));
		return { sessionId, modes: modeState() };
	}

	/** session/load (audit finding 20): reopens a saved session of `cwd` and replays its conversation as updates. */
	async function loadSession(params: Record<string, unknown>): Promise<{ modes: AcpModeState }> {
		const cwd = absoluteCwd(params);
		const requestedId = params.sessionId;
		const file = typeof requestedId === "string" ? SessionManager.findById(cwd, requestedId) : undefined;
		if (typeof requestedId !== "string" || !file)
			throw new AcpError(INVALID_PARAMS, `unknown sessionId ${String(requestedId)} for ${cwd}`);
		// Loading a session this process already serves replaces that copy (one writer per session file).
		sessions.get(requestedId)?.session.dispose();
		const sessionManager = SessionManager.open(file);
		const { sessionId } = await openSession(cwd, params.mcpServers, sessionManager);
		for (const update of replayUpdates(sessionManager.buildSessionContext().messages, cwd))
			send({ method: "session/update", params: { sessionId, update } });
		return { modes: modeState() };
	}

	/** session/set_mode: the permission mode is the agent process's (as in the CLI), so every session is told. */
	function setMode(params: Record<string, unknown>): Record<string, never> {
		const modeId = params.modeId;
		if (typeof modeId !== "string" || !ACP_MODES.some((mode) => mode.id === modeId))
			throw new AcpError(INVALID_PARAMS, `unknown modeId ${String(modeId)}`);
		process.env.NYCODE_PERMISSION_MODE = modeId;
		// A confirmation still open was asked under the old mode: the gate re-checks this token (TOCTOU).
		bumpPermissionEpoch();
		for (const sessionId of sessions.keys())
			send({
				method: "session/update",
				params: { sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: modeId } },
			});
		return {};
	}

	function absoluteCwd(params: Record<string, unknown>): string {
		const cwd = params.cwd;
		if (typeof cwd !== "string" || !isAbsolute(cwd))
			throw new AcpError(INVALID_PARAMS, "cwd must be an absolute path");
		return cwd;
	}

	async function openSession(
		cwd: string,
		mcpServersParam: unknown,
		sessionManager: SessionManager,
	): Promise<{ sessionId: string; session: AgentSession }> {
		const mcpServers = mcpServersFromAcp(mcpServersParam);
		const services = await createAgentSessionServices({
			cwd,
			modelRuntime: runtime.services.modelRuntime,
			// Untrusted until resolved: the bootstrap pass keeps project extensions out (trust boundary: client cwd).
			settingsManager: SettingsManager.create(cwd, undefined, { projectTrusted: false }),
			resourceLoaderReloadOptions: {
				resolveProjectTrust: ({ extensionsResult }) => options.resolveProjectTrust(cwd, extensionsResult),
			},
			resourceLoaderOptions: {
				...options.resourceLoaderOptions,
				extensionFactories: [
					...(options.resourceLoaderOptions?.extensionFactories ?? []),
					{
						name: "acp-mcp-servers",
						hidden: true,
						factory: (nycode) => {
							for (const server of mcpServers) nycode.registerMcpServer(server.name, server.config);
						},
					},
				],
			},
		});
		const { session } = await createAgentSessionFromServices({
			services,
			sessionManager,
			...(runtime.session.model !== undefined ? { model: runtime.session.model } : {}),
			thinkingLevel: runtime.session.thinkingLevel,
		});
		const sessionId = session.sessionId;
		// Calls that started and have not ended: the permission request names one, the end reports its diff.
		const open = new Map<string, OpenCall & { args: unknown }>();
		const confirm = async (title: string, message: string) =>
			permissionAllowed(
				await request(
					"session/request_permission",
					permissionParams(sessionId, [...open.values()], title, message),
				),
			);
		await session.bindExtensions({ mode: "print", uiContext: acpUiContext(confirm) });
		sessions.set(sessionId, { session, cancelled: false });
		session.subscribe((event) => {
			if (event.type === "tool_execution_start")
				open.set(event.toolCallId, { toolCallId: event.toolCallId, toolName: event.toolName, args: event.args });
			const started = event.type === "tool_execution_end" ? open.get(event.toolCallId) : undefined;
			if (event.type === "tool_execution_end") open.delete(event.toolCallId);
			const update = updateForEvent(event, started ? { cwd, args: started.args } : undefined);
			if (update) send({ method: "session/update", params: { sessionId, update } });
		});
		return { sessionId, session };
	}

	async function prompt(params: Record<string, unknown>): Promise<{ stopReason: string }> {
		const entry = sessions.get(String(params.sessionId));
		if (!entry) throw new AcpError(INVALID_PARAMS, `unknown sessionId ${String(params.sessionId)}`);
		if (!Array.isArray(params.prompt))
			throw new AcpError(INVALID_PARAMS, "prompt must be an array of content blocks");
		const { text, images } = promptFromBlocks(params.prompt);
		entry.cancelled = false;
		await entry.session.prompt(text, { images, source: "rpc" });
		await entry.session.waitForIdle();
		const last = entry.session.messages.findLast((message) => message.role === "assistant");
		const lastStop = last?.role === "assistant" ? last.stopReason : undefined;
		if (lastStop === "error" && !entry.cancelled) {
			const reason = last?.role === "assistant" ? (last.errorMessage ?? "model error") : "model error";
			throw new AcpError(isAuthError(reason) ? AUTH_REQUIRED : INTERNAL_ERROR, reason);
		}
		return { stopReason: stopReasonFor(entry.cancelled, lastStop) };
	}

	async function dispatch(message: Incoming): Promise<unknown> {
		const params = message.params ?? {};
		switch (message.method) {
			case "initialize":
				return {
					protocolVersion: ACP_PROTOCOL_VERSION,
					agentCapabilities: {
						loadSession: true,
						promptCapabilities: { image: true, audio: false, embeddedContext: true },
						mcpCapabilities: { http: true, sse: false },
					},
					agentInfo: { name: "nycode", title: "Nycode", version: VERSION },
					authMethods: [],
				};
			case "authenticate":
				return {};
			case "session/new":
				return newSession(params);
			case "session/load":
				return loadSession(params);
			case "session/set_mode":
				return setMode(params);
			case "session/prompt":
				return prompt(params);
			case "session/cancel": {
				const entry = sessions.get(String(params.sessionId));
				if (entry) {
					entry.cancelled = true;
					await entry.session.abort();
				}
				return undefined;
			}
			default:
				throw new AcpError(METHOD_NOT_FOUND, `method not found: ${String(message.method)}`);
		}
	}

	const handleLine = async (line: string) => {
		if (!line.trim()) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			send({ id: null, error: { code: -32700, message: "parse error" } });
			return;
		}
		// Wire input: a JSON-RPC message is an object (ACP uses no batches). Anything else would crash the reads below.
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			send({ id: null, error: { code: INVALID_REQUEST, message: "invalid request: not a JSON object" } });
			return;
		}
		const message = parsed as Incoming;
		if (typeof message.method !== "string") {
			// A response to session/request_permission; responses to anything else end here.
			const waiting = message.id === undefined ? undefined : pending.get(String(message.id));
			if (!waiting) return;
			pending.delete(String(message.id));
			if (message.error) waiting.reject(new Error(String(message.error.message ?? "client error")));
			else waiting.resolve(message.result);
			return;
		}
		try {
			const result = await dispatch(message);
			if (message.id !== undefined) send({ id: message.id, result: result ?? null });
		} catch (error) {
			if (message.id === undefined) return;
			const code = error instanceof AcpError ? error.code : INTERNAL_ERROR;
			send({ id: message.id, error: { code, message: error instanceof Error ? error.message : String(error) } });
		}
	};

	await new Promise<void>((resolve) => {
		attachJsonlLineReader(process.stdin, (line) => void handleLine(line), {
			maxLineChars: MAX_INPUT_LINE_CHARS,
			onOverflow: (limit) =>
				send({
					id: null,
					error: { code: INVALID_REQUEST, message: `invalid request: line exceeds ${limit} characters` },
				}),
		});
		process.stdin.on("end", resolve);
	});
	// The client is gone: a confirmation still waiting is a denial.
	for (const waiting of pending.values()) waiting.reject(new Error("client closed the connection"));
	pending.clear();
	for (const { session } of sessions.values()) session.dispose();
}
