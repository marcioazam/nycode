import { createHash } from "node:crypto";
import type {
	InitializeResponse,
	RequestPermissionRequest,
	RequestPermissionResponse,
} from "@agentclientprotocol/sdk/unstable";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Context, Model, ToolResultMessage } from "@nycode/ai";
import { authMethodFor, type HarnessMode } from "../acp/policy/compliance.ts";
import type { AntigravityAcpConnection, AntigravityConnectionOptions } from "../acp/protocol/connection.ts";
import { AntigravityAcpError } from "../acp/protocol/errors.ts";
import type { AcpNewSessionResponse } from "../acp/protocol/session-state.ts";
import { canonicalJson } from "../acp/setup/runtime-manifest.ts";
import type { PermissionMode, ToolActivityMode } from "../config.ts";
import { PERMISSION_RESULT_KIND, PERMISSION_TOOL_NAME } from "../constants.ts";
import type { PiMcpBridge, PiToolInvocation, ToolOmission } from "../mcp/bridge.ts";
import { currentSystemInstructions } from "../stream/context.ts";
import type { PiEventWriter } from "../stream/pi-events.ts";
import type { RuntimeMetrics } from "./status.ts";

export type AntigravityModel = Model<"antigravity-acp">;

export interface PendingPermission {
	id: string;
	request: RequestPermissionRequest;
	resolve: (response: RequestPermissionResponse) => void;
	timer: ReturnType<typeof setTimeout>;
}

export interface PendingPiTool {
	invocation: PiToolInvocation;
	/** Resolve the MCP request and release its bounded work-watchdog hold. */
	resolve: (result: CallToolResult) => void;
}

export interface Binding {
	key: string;
	credentialId: string;
	harness: HarnessMode;
	cwd: string;
	connection: AntigravityAcpConnection;
	initialize: InitializeResponse;
	session: AcpNewSessionResponse;
	mode: PermissionMode;
	modeId: string;
	pendingMode?: { mode: PermissionMode; modeId: string } | undefined;
	instructionsFingerprint: string | undefined;
	needsReconstruction: boolean;
	modelId: string;
	messageCount: number;
	historyFingerprint: string;
	expectedAssistantFingerprint: string | undefined;
	pendingContextCount: number;
	pendingContextFingerprint: string;
	writer: PiEventWriter | undefined;
	permission: PendingPermission | undefined;
	pendingTools: Map<string, PendingPiTool>;
	/** Latest `usage_update.used` and the inference count of the running ACP prompt. */
	contextUsed: number | undefined;
	inferences: number;
	toolBatchTimer: ReturnType<typeof setTimeout> | undefined;
	bridge: PiMcpBridge | undefined;
	toolFingerprint: string;
	omittedTools: ToolOmission[];
	turnCompletion: Promise<void> | undefined;
	abortRequested: boolean;
	piSessionId: string | undefined;
	restored: boolean;
	lastUsedAt: number;
	lastUsedSeq: number;
}

export interface PermissionView {
	id: string;
	title: string;
	options: Array<{ id: string; label: string; kind: string }>;
}

export interface ManualGoogleLoginInteraction {
	showAuthorizationUrl: (url: string, instructions: string) => void;
	promptForCallback: (signal: AbortSignal) => Promise<string>;
}

export interface PermissionToolResult {
	kind: typeof PERMISSION_RESULT_KIND;
	requestId: string;
	optionId?: string;
	cancelled: boolean;
}

export interface AntigravityRuntimeOptions {
	maxBindings?: number;
	idleMs?: number;
	toolActivityMode?: ToolActivityMode;
	geminiHome?: string;
}

export interface RuntimeSnapshot {
	bindings: number;
	permissionMode: PermissionMode;
	toolActivityMode: ToolActivityMode;
	metrics: ReturnType<RuntimeMetrics["snapshot"]>;
	processes: Array<{
		key: string;
		pid?: number;
		generation: number;
		sessionId: string;
		modelId: string;
		confirmedPermissionMode: PermissionMode;
		confirmedAcpModeId: string;
		omittedTools: ToolOmission[];
		alive: boolean;
		waitingForPermission: boolean;
		waitingForTools: number;
		agentVersion: string | undefined;
		mcpHttp: boolean;
		restored: boolean;
		ignoredStdoutNoiseLines: number;
		stderrTail?: string;
		diagnosticsPath?: string;
	}>;
}

export type AntigravityConnectionFactory = (options: AntigravityConnectionOptions) => AntigravityAcpConnection;

export async function authenticateForCredential(
	connection: AntigravityAcpConnection,
	initialize: InitializeResponse,
	apiKey: string | undefined,
	signal?: AbortSignal,
): Promise<void> {
	const methodId = authMethodFor(apiKey);
	// Every known credential authenticates explicitly, as an editor's account picker does: the compliant methods so cached
	// consumer OAuth is never reused by the full harness (Google staff, discuss.ai.google.dev/t/202970/2), and the Google
	// login because agy persists the last method in settings.json (an API-key run left auth.type=gemini-api-key and the
	// next oauth session/new failed). With a saved token agy refreshes it silently; the provider only uses the marker then.
	if (methodId === "ambient") return;
	if (!initialize.authMethods?.some((candidate) => candidate.id === methodId)) {
		throw new AntigravityAcpError("auth", `Antigravity ACP did not advertise ${methodId} authentication`);
	}
	// Agent Platform reads GOOGLE_API_KEY or GOOGLE_CLOUD_PROJECT/LOCATION (+ ADC) from the scoped environment.
	await connection.authenticate(
		methodId === "gemini-api-key" ? { methodId, _meta: { "api-key": apiKey } } : { methodId },
		signal,
	);
}

export function permissionView(permission: PendingPermission): PermissionView {
	const call = permission.request.toolCall;
	const details = {
		kind: call.kind,
		locations: call.locations,
		content: call.content,
		rawInput: call.rawInput,
	};
	const visibleDetails = JSON.stringify(details, null, 2).slice(0, 8_000);
	return {
		id: permission.id,
		title: `${call.title ?? "Antigravity requests permission"}\n\n${visibleDetails}`,
		options: permission.request.options.map((option) => ({
			id: option.optionId,
			label: option.name,
			kind: option.kind,
		})),
	};
}

export function findPermissionResult(context: Context, requestId: string): PermissionToolResult | undefined {
	for (let index = context.messages.length - 1; index >= 0; index--) {
		const message = context.messages[index];
		if (
			message?.role !== "toolResult" ||
			message.toolName !== PERMISSION_TOOL_NAME ||
			message.toolCallId !== requestId
		) {
			continue;
		}
		const details = message.details as Partial<PermissionToolResult> | undefined;
		if (
			details?.kind === PERMISSION_RESULT_KIND &&
			details.requestId === requestId &&
			typeof details.cancelled === "boolean" &&
			(details.optionId === undefined || typeof details.optionId === "string")
		) {
			return details as PermissionToolResult;
		}
		// A missing/disabled tool or malformed output is an immediate denial,
		// never an implicit approval and never a hung ACP request.
		return {
			kind: PERMISSION_RESULT_KIND,
			requestId,
			cancelled: true,
		};
	}
	return undefined;
}

export function messagesFingerprint(messages: Context["messages"]): string {
	const fingerprints = messages.map(messageFingerprint);
	return createHash("sha256").update(fingerprints.join("\n")).digest("hex");
}

export function messageFingerprint(message: Context["messages"][number]): string {
	let value: unknown;
	if (message.role === "user") {
		value = { role: message.role, content: message.content };
	} else if (message.role === "assistant") {
		value = {
			role: message.role,
			provider: message.provider,
			model: message.model,
			content: message.content,
		};
	} else if (message.role === "system") {
		value = {
			role: message.role,
			content: message.content,
			sections: message.sections,
			toolsAdded: message.toolsAdded,
			toolsRemoved: message.toolsRemoved,
		};
	} else {
		value = {
			role: message.role,
			toolCallId: message.toolCallId,
			toolName: message.toolName,
			content: message.content,
			isError: message.isError,
		};
	}
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function findToolResult(context: Context, toolCallId: string, toolName: string): ToolResultMessage | undefined {
	for (let index = context.messages.length - 1; index >= 0; index--) {
		const message = context.messages[index];
		if (message?.role === "toolResult" && message.toolCallId === toolCallId && message.toolName === toolName) {
			return message;
		}
	}
	return undefined;
}

export function toMcpToolResult(message: ToolResultMessage): CallToolResult {
	return {
		content: message.content.map((block) =>
			block.type === "text"
				? { type: "text" as const, text: block.text }
				: { type: "image" as const, data: block.data, mimeType: block.mimeType },
		),
		isError: message.isError,
	};
}

export function cancelPermission(binding: Binding): void {
	if (!binding.permission) return;
	clearTimeout(binding.permission.timer);
	binding.permission.resolve({ outcome: { outcome: "cancelled" } });
	binding.permission = undefined;
}

export function instructionFingerprint(context: Context): string {
	return createHash("sha256").update(currentSystemInstructions(context)).digest("hex");
}

export function abortTurn(binding: Binding): void {
	binding.abortRequested = true;
	cancelPermission(binding);
	cancelPiTools(binding, "Pi turn was aborted before returning the tool result");
}

export function cancelPiTools(binding: Binding, reason: string): void {
	if (binding.toolBatchTimer) clearTimeout(binding.toolBatchTimer);
	binding.toolBatchTimer = undefined;
	for (const pending of binding.pendingTools.values()) {
		pending.resolve({ content: [{ type: "text", text: reason }], isError: true });
	}
	binding.pendingTools.clear();
}

export function isConnectionDead(connection: AntigravityAcpConnection): boolean {
	return connection.closed === true || !connection.process.alive;
}

export function isAbort(error: unknown): boolean {
	return error instanceof AntigravityAcpError
		? error.code === "aborted"
		: error instanceof DOMException && error.name === "AbortError";
}
