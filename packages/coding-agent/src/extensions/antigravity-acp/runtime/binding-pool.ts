import type {
	McpServer as AcpMcpServer,
	RequestPermissionRequest,
	RequestPermissionResponse,
	SessionNotification,
} from "@agentclientprotocol/sdk/unstable";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Context } from "@nycode/ai";
import { authMethodFor, harnessFor, scopeCredentialEnvironment } from "../acp/policy/compliance.ts";
import {
	confirmsPermissionMode,
	permissionModeId,
	unsupportedPermissionMode,
} from "../acp/policy/permission-policy.ts";
import type { AntigravityQuotaSnapshot } from "../acp/policy/usage-quota.ts";
import { providerAcpEnvironment } from "../acp/process/credential-storage.ts";
import { AntigravityAcpConnection, type AntigravityConnectionOptions } from "../acp/protocol/connection.ts";
import { AntigravityAcpError } from "../acp/protocol/errors.ts";
import { mapSessionUpdate } from "../acp/protocol/events.ts";
import { type AcpNewSessionResponse, sessionModels, sessionModes } from "../acp/protocol/session-state.ts";
import { AcpSessionStore } from "../acp/setup/session-store.ts";
import { credentialIdentity } from "../auth.ts";
import type { PermissionMode, ToolActivityMode } from "../config.ts";
import { DEFAULT_BINDING_IDLE_MS, DEFAULT_MAX_BINDINGS, PERMISSION_TOOL_NAME } from "../constants.ts";
import { PiMcpBridge, type PiToolInvocation, piToolFingerprint, planToolProjection } from "../mcp/bridge.ts";
import type { HumanInput } from "../stream/context.ts";
import type { PiEventWriter } from "../stream/pi-events.ts";
import {
	type AntigravityConnectionFactory,
	type AntigravityModel,
	type AntigravityRuntimeOptions,
	abortTurn,
	authenticateForCredential,
	type Binding,
	cancelPermission,
	cancelPiTools,
	isConnectionDead,
	messageFingerprint,
	messagesFingerprint,
} from "./bindings.ts";
import { RuntimeMetrics } from "./status.ts";

const PERMISSION_TIMEOUT_MS = 120_000;
const TOOL_BATCH_MS = 100;

/** Lifecycle of warm agy sessions (bindings): create/restore, reuse, idle eviction, epochs and teardown. */
export abstract class BindingPool {
	protected readonly bindings = new Map<string, Promise<Binding>>();
	protected readonly resolvedBindings = new Set<Binding>();
	protected readonly bindingPromises = new WeakMap<Binding, Promise<Binding>>();
	protected disposed = false;
	protected closePromise: Promise<void> | undefined;
	protected logoutInFlight: Promise<void> | undefined;
	protected bindingEpoch = 0;
	protected readonly sessionEpochs = new Map<string, number>();
	protected readonly busyKeys = new Map<string, number>();
	protected readonly activeConnections = new Set<AntigravityAcpConnection>();
	protected readonly queues = new Map<string, Promise<void>>();
	protected readonly humanSessions = new Set<string>();
	/** Raw TUI input not yet sent to agy, per Pi session; the thin client sends nothing else. */
	protected readonly humanInputs = new Map<string, HumanInput[]>();
	protected modeChanges = Promise.resolve();
	protected evictionQueue: Promise<void> = Promise.resolve();
	protected idleCleanupTimer: ReturnType<typeof setInterval> | undefined;
	protected usageSeq = 0;

	protected readonly connectionFactory: AntigravityConnectionFactory;
	protected readonly ensureAgent: boolean;
	protected readonly sessionStore: AcpSessionStore | undefined;
	protected readonly maxBindings: number;
	protected readonly idleMs: number;
	/** The account's GEMINI_HOME (Google login, agy conversations); undefined is the profile's main account. */
	readonly geminiHome: string | undefined;
	protected readonly metrics = new RuntimeMetrics();
	protected permissionMode: PermissionMode;
	protected toolActivityMode: ToolActivityMode;
	protected quotaCache: { credentialId: string; snapshot: AntigravityQuotaSnapshot } | undefined;
	protected quotaInFlight:
		| { epoch: number; credentialId: string; snapshot: Promise<AntigravityQuotaSnapshot> }
		| undefined;

	constructor(
		connectionFactory?: AntigravityConnectionFactory,
		permissionMode: PermissionMode = "yolo",
		sessionStore?: AcpSessionStore,
		options?: AntigravityRuntimeOptions,
	) {
		this.connectionFactory =
			connectionFactory ?? ((connectionOptions) => new AntigravityAcpConnection(connectionOptions));
		this.ensureAgent = connectionFactory === undefined;
		this.permissionMode = permissionMode;
		this.toolActivityMode = options?.toolActivityMode ?? "compact";
		this.geminiHome = options?.geminiHome;
		this.sessionStore = sessionStore ?? (this.ensureAgent ? new AcpSessionStore() : undefined);
		this.maxBindings = positiveInt(
			options?.maxBindings ?? process.env.NYCODE_ANTIGRAVITY_ACP_MAX_BINDINGS,
			DEFAULT_MAX_BINDINGS,
			1,
		);
		this.idleMs = positiveInt(
			options?.idleMs ?? process.env.NYCODE_ANTIGRAVITY_ACP_BINDING_IDLE_MS,
			DEFAULT_BINDING_IDLE_MS,
			1,
		);
	}

	protected async closeBindings(): Promise<void> {
		this.bindingEpoch += 1;
		const pending = [...this.bindings.values()];
		this.bindings.clear();
		for (const binding of this.resolvedBindings) {
			cancelPermission(binding);
			cancelPiTools(binding, "Provider shut down before Pi returned the tool result");
		}
		this.resolvedBindings.clear();
		this.syncIdleCleanupTimer(true);
		// Includes authentication/discovery and sessions still initializing, not just warm bindings.
		await Promise.allSettled([...this.activeConnections].map((connection) => connection.close()));
		await Promise.allSettled(
			pending.map(async (binding) => {
				const value = await binding;
				await Promise.allSettled([value.connection.close(), value.bridge?.close() ?? Promise.resolve()]);
			}),
		);
	}

	protected async getBinding(
		key: string,
		model: AntigravityModel,
		acpModelId: string,
		apiKey: string | undefined,
		writer: PiEventWriter,
		tools: Context["tools"],
		signal?: AbortSignal,
		instructions = "",
	): Promise<Binding> {
		const credentialId = credentialIdentity(apiKey);
		for (;;) {
			this.assertActive();
			const existing = this.bindings.get(key);
			if (!existing) break;
			const resolved = await existing;
			if (resolved.credentialId !== credentialId) {
				await this.invalidateBinding(resolved);
				continue;
			}
			if (!isConnectionDead(resolved.connection)) {
				this.touchBinding(resolved);
				return resolved;
			}
			await this.dropBinding(key, resolved, false);
		}
		const created: Promise<Binding> = Promise.resolve()
			.then(async () => {
				await this.evictForCapacity();
				this.assertActive();
				return this.createBinding(
					key,
					model,
					acpModelId,
					apiKey,
					credentialId,
					writer,
					tools ?? [],
					created,
					signal,
					instructions,
				);
			})
			.catch((error) => {
				if (this.bindings.get(key) === created) this.bindings.delete(key);
				throw error;
			});
		this.bindings.set(key, created);
		return created;
	}

	protected async createBinding(
		key: string,
		_model: AntigravityModel,
		acpModelId: string,
		apiKey: string | undefined,
		credentialId: string,
		writer: PiEventWriter,
		tools: NonNullable<Context["tools"]>,
		entryPromise: Promise<Binding>,
		signal?: AbortSignal,
		instructions = "",
	): Promise<Binding> {
		const cwd = process.cwd();
		let binding: Binding | undefined;
		let bridge: PiMcpBridge | undefined;
		const epoch = this.bindingEpoch;
		const sessionEpoch = this.sessionEpoch(key);
		const harness = harnessFor(authMethodFor(apiKey));
		const connection = this.createConnection(
			{
				cwd,
				// Thin: agy's own built-in tools in the real cwd (vanilla agent); full: nycode's tools only.
				...(harness === "thin" ? { nativeWorkflows: true } : {}),
				handlers: {
					onUpdate: (notification) => this.consumeUpdate(binding, notification),
					onPermission: (request) => this.requestPermission(binding, request),
				},
			},
			apiKey,
		);
		try {
			const initialize = await connection.initialize(signal);
			this.assertSessionEpoch(key, epoch, sessionEpoch);
			await authenticateForCredential(connection, initialize, apiKey, signal);
			this.assertSessionEpoch(key, epoch, sessionEpoch);
			const omittedTools =
				initialize.agentCapabilities?.mcpCapabilities?.http === true
					? planToolProjection(tools)
					: tools
							.filter((tool) => tool.name !== PERMISSION_TOOL_NAME)
							.map((tool) => ({ name: tool.name, reason: "Agent did not advertise MCP over HTTP" }));
			let mcpServer: AcpMcpServer | undefined;
			if (tools.length > 0 && initialize.agentCapabilities?.mcpCapabilities?.http === true) {
				bridge = new PiMcpBridge({
					tools,
					onCall: (invocation) => this.requestPiTool(binding, invocation),
				});
				mcpServer = await bridge.start();
			}
			const mcpServers = mcpServer ? [mcpServer] : [];
			const piSessionId = key.startsWith("sid:") ? key.slice(4) : undefined;
			const saved = piSessionId ? this.sessionStore?.get(piSessionId) : undefined;
			let session: AcpNewSessionResponse | undefined;
			let restored = false;
			if (saved?.cwd === cwd && saved.credentialId === credentialId) {
				if (initialize.agentCapabilities?.sessionCapabilities?.resume) {
					try {
						const resumed = await connection.resumeSession(
							saved.acpSessionId,
							cwd,
							mcpServers,
							signal,
							instructions,
						);
						session = { sessionId: saved.acpSessionId, ...resumed };
						restored = true;
					} catch {
						// Some Antigravity builds advertise the draft method before implementing it.
					}
				}
				if (!session && initialize.agentCapabilities?.loadSession === true) {
					try {
						const loaded = await connection.loadSession(
							saved.acpSessionId,
							cwd,
							mcpServers,
							signal,
							instructions,
						);
						session = { sessionId: saved.acpSessionId, ...loaded };
						restored = true;
					} catch {
						this.sessionStore?.remove(saved.piSessionId);
					}
				}
			}
			session ??= await connection.newSession(cwd, signal, mcpServers, instructions);
			this.assertSessionEpoch(key, epoch, sessionEpoch);
			const mode = this.permissionMode;
			const modeId = permissionModeId(session, mode);
			if (modeId === undefined) {
				if (piSessionId) this.sessionStore?.remove(piSessionId);
				throw new AntigravityAcpError(
					"protocol",
					`Antigravity ${restored ? "restored" : "new"} session ${unsupportedPermissionMode(session, mode)}`,
				);
			}
			if (sessionModes(session)?.currentModeId !== modeId)
				await connection.setMode(session.sessionId, modeId, signal);
			if (!confirmsPermissionMode(connection.getSessionState(session.sessionId), mode, modeId)) {
				throw new AntigravityAcpError("protocol", "Antigravity did not confirm the requested permission mode");
			}
			const currentModel = sessionModels(session)?.currentModelId;
			if (currentModel !== acpModelId) await connection.setModel(session.sessionId, acpModelId, signal);
			this.assertSessionEpoch(key, epoch, sessionEpoch);
			if (mode !== this.permissionMode)
				throw new AntigravityAcpError("protocol", "Permission mode changed during session setup; retry the turn");
			const createdBinding: Binding = {
				key,
				credentialId,
				harness,
				cwd,
				connection,
				initialize,
				session,
				mode,
				modeId,
				instructionsFingerprint: undefined,
				needsReconstruction: false,
				modelId: acpModelId,
				messageCount: restored && saved ? saved.messageCount : 0,
				historyFingerprint: restored && saved ? saved.historyFingerprint : messagesFingerprint([]),
				expectedAssistantFingerprint: restored ? saved?.expectedAssistantFingerprint : undefined,
				pendingContextCount: 0,
				pendingContextFingerprint: messagesFingerprint([]),
				writer,
				permission: undefined,
				pendingTools: new Map(),
				contextUsed: undefined,
				inferences: 0,
				toolBatchTimer: undefined,
				bridge,
				toolFingerprint: piToolFingerprint(tools),
				omittedTools,
				turnCompletion: undefined,
				abortRequested: false,
				piSessionId,
				restored,
				lastUsedAt: Date.now(),
				lastUsedSeq: ++this.usageSeq,
			};
			binding = createdBinding;
			this.bindingPromises.set(createdBinding, entryPromise);
			this.persistBinding(createdBinding);
			this.resolvedBindings.add(createdBinding);
			this.syncIdleCleanupTimer();
			void connection.process.exited
				.then(() => {
					cancelPermission(createdBinding);
					cancelPiTools(createdBinding, "Antigravity process exited before Pi returned the tool result");
					this.resolvedBindings.delete(createdBinding);
					this.syncIdleCleanupTimer();
					void bridge?.close().catch(() => undefined);
					if (this.bindings.get(key) === entryPromise) this.bindings.delete(key);
				})
				.catch(() => undefined);
			return createdBinding;
		} catch (error) {
			await Promise.allSettled([connection.close(), bridge?.close() ?? Promise.resolve()]);
			throw error;
		}
	}

	protected commitProgress(binding: Binding, assistantMessage?: Context["messages"][number]): void {
		if (binding.pendingContextCount <= 0) return;
		binding.messageCount = binding.pendingContextCount;
		binding.historyFingerprint = binding.pendingContextFingerprint;
		binding.expectedAssistantFingerprint = assistantMessage ? messageFingerprint(assistantMessage) : undefined;
		this.persistBinding(binding);
	}

	protected persistBinding(binding: Binding): void {
		if (!binding.piSessionId) return;
		if (binding.needsReconstruction) {
			this.sessionStore?.remove(binding.piSessionId);
			return;
		}
		this.sessionStore?.save({
			piSessionId: binding.piSessionId,
			acpSessionId: binding.session.sessionId,
			acpModelId: binding.modelId,
			credentialId: binding.credentialId,
			cwd: binding.cwd,
			messageCount: binding.messageCount,
			historyFingerprint: binding.historyFingerprint,
			...(binding.expectedAssistantFingerprint
				? { expectedAssistantFingerprint: binding.expectedAssistantFingerprint }
				: {}),
			lastActive: Date.now(),
		});
	}

	protected requestPiTool(binding: Binding | undefined, invocation: PiToolInvocation): Promise<CallToolResult> {
		const batchWriter = binding?.writer;
		if (!binding || !batchWriter || batchWriter.finished || binding.permission || binding.abortRequested) {
			return Promise.resolve({
				content: [{ type: "text", text: "Pi cannot accept this tool call in the current turn" }],
				isError: true,
			});
		}
		return new Promise<CallToolResult>((resolve) => {
			let release: (() => void) | undefined;
			try {
				release = binding.connection.holdPromptWatchdog(binding.session.sessionId);
				const held = release;
				binding.pendingTools.set(invocation.id, {
					invocation,
					resolve: (result) => {
						held();
						resolve(result);
					},
				});
				// End the slice that received this call; by the time the timer fires Pi may already
				// be streaming the continuation through a newer writer.
				batchWriter.toolCall(invocation.id, invocation.name, invocation.arguments);
				if (binding.toolBatchTimer) clearTimeout(binding.toolBatchTimer);
				const batchTimer = setTimeout(() => {
					if (binding.toolBatchTimer === batchTimer) binding.toolBatchTimer = undefined;
					batchWriter.done("toolUse");
				}, TOOL_BATCH_MS);
				binding.toolBatchTimer = batchTimer;
				binding.toolBatchTimer.unref();
			} catch {
				binding.pendingTools.delete(invocation.id);
				release?.();
				resolve({ content: [{ type: "text", text: "Pi could not accept the tool call" }], isError: true });
			}
		});
	}

	protected requestPermission(
		binding: Binding | undefined,
		request: RequestPermissionRequest,
	): Promise<RequestPermissionResponse> {
		if (
			!binding?.writer ||
			binding.writer.finished ||
			binding.permission ||
			binding.abortRequested ||
			request.sessionId !== binding.session.sessionId
		) {
			return Promise.resolve({ outcome: { outcome: "cancelled" } });
		}
		const id = crypto.randomUUID();
		return new Promise<RequestPermissionResponse>((resolve) => {
			const timer = setTimeout(() => {
				if (binding.permission?.id !== id) return;
				binding.permission = undefined;
				resolve({ outcome: { outcome: "cancelled" } });
			}, PERMISSION_TIMEOUT_MS);
			timer.unref();
			binding.permission = { id, request, resolve, timer };
			try {
				binding.writer?.toolCall(id, PERMISSION_TOOL_NAME, { requestId: id });
				// This ends the slice, including any Pi tool calls still in the batching window.
				if (binding.toolBatchTimer) clearTimeout(binding.toolBatchTimer);
				binding.toolBatchTimer = undefined;
				binding.writer?.done("toolUse");
			} catch {
				clearTimeout(timer);
				if (binding.permission?.id === id) binding.permission = undefined;
				resolve({ outcome: { outcome: "cancelled" } });
			}
		});
	}

	protected consumeUpdate(binding: Binding | undefined, notification: SessionNotification): void {
		if (!binding || notification.sessionId !== binding.session.sessionId) return;
		const expected = binding.pendingMode ?? { mode: binding.mode, modeId: binding.modeId };
		if (
			(notification.update.sessionUpdate === "config_option_update" ||
				notification.update.sessionUpdate === "current_mode_update") &&
			this.confirmedMode(binding, expected) !== this.permissionMode
		) {
			binding.writer?.fail(
				new AntigravityAcpError("protocol", "Antigravity changed the permission mode unexpectedly; session closed"),
				false,
			);
			void this.invalidateBinding(binding).catch(() => undefined);
			return;
		}
		if (!binding.writer) return;
		for (const activity of mapSessionUpdate(notification)) {
			if (activity.type === "text") binding.writer.text(activity.delta);
			else if (activity.type === "thought") binding.writer.thinking(activity.delta);
			else if (activity.type === "plan") binding.writer.thinking(activity.text);
			else if (activity.type === "tool") {
				if (this.toolActivityMode === "full") {
					binding.writer.thinking(activity.text);
				} else if (this.toolActivityMode === "compact" && !activity.isUpdate) {
					binding.writer.thinking(activity.compactText);
				}
			} else if (activity.type === "usage") {
				binding.contextUsed = activity.used;
				binding.inferences += 1;
				if (!binding.writer.finished) binding.writer.message.usage.totalTokens = activity.used;
			}
		}
	}

	protected async dropBinding(key: string, binding: Binding, removeSaved = false): Promise<void> {
		this.resolvedBindings.delete(binding);
		this.syncIdleCleanupTimer();
		const entryPromise = this.bindingPromises.get(binding);
		const current = this.bindings.get(key);
		if (
			current &&
			(entryPromise
				? entryPromise === current
				: (await current.catch(() => undefined)) === binding && this.bindings.get(key) === current)
		) {
			if (removeSaved && binding.piSessionId) this.sessionStore?.remove(binding.piSessionId);
			this.bindings.delete(key);
		}
		cancelPermission(binding);
		cancelPiTools(binding, "Antigravity session closed before Pi returned the tool result");
		await Promise.allSettled([binding.connection.close(), binding.bridge?.close() ?? Promise.resolve()]);
	}

	protected touchBinding(binding: Binding): void {
		binding.lastUsedAt = Date.now();
		binding.lastUsedSeq = ++this.usageSeq;
	}

	protected isBindingIdle(binding: Binding): boolean {
		return (
			binding.turnCompletion === undefined &&
			binding.permission === undefined &&
			binding.pendingTools.size === 0 &&
			!this.queues.has(binding.key) &&
			(this.busyKeys.get(binding.key) ?? 0) === 0
		);
	}

	protected syncIdleCleanupTimer(forceStop = false): void {
		if (forceStop || this.disposed || this.resolvedBindings.size === 0) {
			if (this.idleCleanupTimer) {
				clearInterval(this.idleCleanupTimer);
				this.idleCleanupTimer = undefined;
			}
			return;
		}
		if (this.idleCleanupTimer) return;
		const intervalMs = Math.max(10, Math.min(Math.floor(this.idleMs / 2), 30_000));
		this.idleCleanupTimer = setInterval(() => {
			void this.evictExpiredBindings();
		}, intervalMs);
		this.idleCleanupTimer.unref();
	}

	protected runEviction(task: () => Promise<void>): Promise<void> {
		const next = this.evictionQueue.then(task, task);
		this.evictionQueue = next.catch(() => undefined);
		return next;
	}

	protected evictExpiredBindings(): Promise<void> {
		return this.runEviction(async () => {
			if (this.disposed) return;
			const now = Date.now();
			const expired = [...this.resolvedBindings].filter(
				(binding) => this.isBindingIdle(binding) && now - binding.lastUsedAt >= this.idleMs,
			);
			await Promise.all(expired.map((binding) => this.dropBinding(binding.key, binding, false)));
		});
	}

	protected evictForCapacity(): Promise<void> {
		return this.runEviction(async () => {
			if (this.disposed || this.bindings.size <= this.maxBindings) return;
			const excess = this.bindings.size - this.maxBindings;
			const candidates = [...this.resolvedBindings]
				.filter((binding) => this.isBindingIdle(binding))
				.sort((left, right) => left.lastUsedAt - right.lastUsedAt || left.lastUsedSeq - right.lastUsedSeq)
				.slice(0, excess);
			await Promise.all(candidates.map((binding) => this.dropBinding(binding.key, binding, false)));
		});
	}

	protected confirmedMode(
		binding: Binding,
		expected = { mode: binding.mode, modeId: binding.modeId },
	): string | undefined {
		return confirmsPermissionMode(
			binding.connection.getSessionState(binding.session.sessionId),
			expected.mode,
			expected.modeId,
		)
			? expected.mode
			: undefined;
	}

	protected async invalidateBinding(binding: Binding): Promise<void> {
		if (binding.turnCompletion) abortTurn(binding);
		await this.dropBinding(binding.key, binding, true);
	}

	protected createConnection(options: AntigravityConnectionOptions, apiKey?: string): AntigravityAcpConnection {
		this.assertActive();
		if (this.logoutInFlight) throw new AntigravityAcpError("auth", "Antigravity ACP logout is in progress");
		const env = scopeCredentialEnvironment(
			providerAcpEnvironment(options.env, this.geminiHome),
			authMethodFor(apiKey),
		);
		const connection = this.connectionFactory({ ...options, env });
		this.activeConnections.add(connection);
		void connection.process.exited.then(() => this.activeConnections.delete(connection)).catch(() => undefined);
		return connection;
	}

	protected sessionEpoch(key: string): number {
		return this.sessionEpochs.get(key) ?? 0;
	}

	protected bumpSessionEpoch(key: string): void {
		this.sessionEpochs.set(key, this.sessionEpoch(key) + 1);
	}

	protected retainBusyKey(key: string): void {
		this.busyKeys.set(key, (this.busyKeys.get(key) ?? 0) + 1);
	}

	protected releaseBusyKey(key: string): void {
		const count = this.busyKeys.get(key) ?? 0;
		if (count <= 1) this.busyKeys.delete(key);
		else this.busyKeys.set(key, count - 1);
	}

	protected assertSessionEpoch(key: string, epoch: number, sessionEpoch: number): void {
		this.assertEpoch(epoch);
		if (this.sessionEpoch(key) !== sessionEpoch) {
			throw new AntigravityAcpError("process_exit", "Antigravity session was closed during setup");
		}
	}

	protected assertEpoch(epoch: number): void {
		this.assertActive();
		if (epoch !== this.bindingEpoch)
			throw new AntigravityAcpError("process_exit", "Antigravity session was closed during setup");
	}

	protected assertActive(): void {
		if (this.disposed) throw new AntigravityAcpError("process_exit", "Antigravity ACP runtime is closed");
	}
}

function positiveInt(value: number | string | undefined, fallback: number, minimum = 1): number {
	if (value === undefined || value === "") return fallback;
	const parsed = typeof value === "number" ? value : Number(value);
	return Number.isFinite(parsed) && parsed >= minimum ? Math.floor(parsed) : fallback;
}
