import { negotiateProtocol } from "./client/handshake.ts";
import { runStatelessRequest } from "./client/stateless-helpers.ts";
import {
	type ClientState,
	type CloseListener,
	DEFAULT_MAX_LIST_ITEMS,
	type ElicitationHandler,
	type ErrorListener,
	type McpClientOptions,
	type McpExtensionResultHandler,
	McpInitializeRejectedError,
	type McpRequestOptions,
	type McpSubscription,
	type NotificationListener,
	type PendingRequest,
	type RequestHandler,
} from "./client/types.ts";
import type { CallToolResult } from "./protocol/content.ts";
import { type ToolHeaderBinding, toolHeaderBindings, toolParamHeaders } from "./protocol/http-headers.ts";
import {
	isJsonRpcId,
	isJsonRpcNotification,
	isJsonRpcRequest,
	isJsonRpcResponse,
	isObject,
	JSON_RPC_ERROR_CODES,
	type JsonRpcId,
	type JsonRpcMessage,
	type JsonRpcRequest,
	type JsonRpcResponse,
	McpAbortError,
	McpConnectionClosedError,
	McpError,
	McpTimeoutError,
	normalizeOwnRequestId,
	toError,
} from "./protocol/jsonrpc.ts";
import {
	HEADER_MISMATCH_ERROR_CODE,
	readSubscriptionFilter,
	type StatelessRequestMeta,
	subscriptionIdOf,
	withStatelessMeta,
} from "./protocol/stateless.ts";
import {
	type ClientCapabilities,
	type CreateTaskOptions,
	type CreateTaskResult,
	type ElicitationCreateParams,
	type GetPromptResult,
	type Implementation,
	type InitializeResult,
	type ListResourcesResult,
	type ListResourceTemplatesResult,
	type McpTask,
	type ProgressNotification,
	type Prompt,
	type ReadResourceResult,
	type Resource,
	type ResourceTemplate,
	type ServerCapabilities,
	STATELESS_PROTOCOL_VERSION,
	type SubscriptionFilter,
	type Tool,
} from "./protocol/types.ts";
import {
	invalid,
	isPrompt,
	isResource,
	isResourceTemplate,
	isTool,
	pageCursor,
	toResource,
	toResourceTemplate,
	validateCallToolResult,
	validateGetPromptResult,
	validateListPage,
	validateReadResourceResult,
	validateTask,
} from "./server-result-validation.ts";
import type { McpTransport } from "./transports/transport.ts";

export {
	DEFAULT_MAX_LIST_ITEMS,
	type ElicitationHandler,
	type McpClientOptions,
	type McpExtensionResultHandler,
	McpInitializeRejectedError,
	type McpRequestOptions,
	type McpSubscription,
};

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_LIST_PAGES = 1_000;

export class McpClient {
	readonly options: Readonly<McpClientOptions>;
	private state: ClientState = "idle";
	private transport: McpTransport | undefined;
	private nextRequestId = 1;
	private serverInfoValue: Implementation | undefined;
	private serverCapabilitiesValue: ServerCapabilities | undefined;
	private instructionsValue: string | undefined;
	private protocolVersionValue: string | undefined;
	/** Whether the connection speaks the stateless revision: every request carries {@link meta}. */
	private stateless = false;
	private readonly meta: StatelessRequestMeta;
	/** `Mcp-Param-*` bindings of the tools last listed, for servers on the stateless revision. */
	private toolHeaders = new Map<string, ToolHeaderBinding[]>();
	/** Open `subscriptions/listen` requests by id. */
	private subscriptions = new Map<JsonRpcId, { acknowledge(filter: SubscriptionFilter): void; end(): void }>();
	private pending = new Map<JsonRpcId, PendingRequest>();
	private progressRequests = new Map<JsonRpcId, JsonRpcId>();
	private incoming = new Map<JsonRpcId, AbortController>();
	private requestHandlers = new Map<string, RequestHandler>();
	private notificationListeners = new Map<string, Set<NotificationListener>>();
	private errorListeners = new Set<ErrorListener>();
	private closeListeners = new Set<CloseListener>();
	private disposers: (() => void)[] = [];

	constructor(options: McpClientOptions) {
		this.options = Object.freeze({ ...options });
		const capabilities: ClientCapabilities = { ...options.capabilities };
		if (options.roots && capabilities.roots === undefined) capabilities.roots = {};
		if (options.onElicitation && capabilities.elicitation === undefined) {
			capabilities.elicitation = { form: {}, url: {} };
		}
		this.meta = {
			protocolVersion: STATELESS_PROTOCOL_VERSION,
			clientInfo: {
				name: options.name,
				version: options.version,
				...(options.title === undefined ? {} : { title: options.title }),
			},
			clientCapabilities: capabilities,
			logLevel: options.logLevel,
		};
		this.requestHandlers.set("ping", () => ({}));
		const roots = options.roots;
		if (roots) {
			this.requestHandlers.set("roots/list", async () => ({
				roots: [...(typeof roots === "function" ? await roots() : roots)],
			}));
		}
		if (options.onElicitation) {
			const onElicitation = options.onElicitation;
			this.requestHandlers.set("elicitation/create", async (params, context) => {
				if (!isObject(params) || typeof params.message !== "string") {
					throw invalid("Invalid MCP elicitation/create request");
				}
				return await onElicitation(params as unknown as ElicitationCreateParams, context);
			});
		}
	}

	get connectionState(): ClientState {
		return this.state;
	}

	get serverInfo(): Implementation | undefined {
		return this.serverInfoValue;
	}

	get serverCapabilities(): ServerCapabilities | undefined {
		return this.serverCapabilitiesValue;
	}

	get instructions(): string | undefined {
		return this.instructionsValue;
	}

	get protocolVersion(): string | undefined {
		return this.protocolVersionValue;
	}

	/**
	 * Connect over `transport`. Resolves to what the server reported about itself; for servers on the
	 * stateless revision, a result in the shape of `initialize` built from `server/discover`.
	 */
	async connect(transport: McpTransport): Promise<InitializeResult> {
		if (this.state !== "idle") throw new Error(`Cannot connect MCP client in ${this.state} state`);
		this.state = "connecting";
		this.transport = transport;
		this.disposers = [
			transport.onMessage((message) => this.handleMessage(message)),
			// Transport errors are reported only. Pending requests fail when the transport closes.
			transport.onError((error) => this.emitError(error)),
			transport.onClose(() => this.handleTransportClose()),
		];

		try {
			await transport.start();
			const negotiated = await negotiateProtocol(transport, {
				options: this.options,
				meta: this.meta,
				connectTimeoutMs: this.connectTimeoutMs(),
				request: (method, params, options) => this.requestInternal(method, params, options, true),
				notify: (method, params) => this.notifyInternal(method, params, true),
				markStateless: () => {
					this.stateless = true;
				},
			});
			this.stateless = negotiated.stateless;
			this.protocolVersionValue = negotiated.protocolVersion;
			this.serverInfoValue = negotiated.serverInfo;
			this.serverCapabilitiesValue = negotiated.serverCapabilities;
			this.instructionsValue = negotiated.instructions;
			this.state = "connected";
			return negotiated.initializeResult;
		} catch (error) {
			await this.close().catch(() => {});
			throw error;
		}
	}

	request<Result = unknown>(
		method: string,
		params?: Record<string, unknown>,
		options: McpRequestOptions = {},
	): Promise<Result> {
		return this.requestConnected(method, params, options) as Promise<Result>;
	}

	notify(method: string, params?: Record<string, unknown>): Promise<void> {
		return this.notifyInternal(method, params, false);
	}

	/**
	 * Answer requests of `method` from the server: requests a legacy server sends, and the input requests
	 * of the same method that results of the stateless revision ask for (`roots/list`, say).
	 */
	setRequestHandler(method: string, handler: RequestHandler): () => void {
		this.requestHandlers.set(method, handler);
		return () => {
			if (this.requestHandlers.get(method) === handler) this.requestHandlers.delete(method);
		};
	}

	onNotification(method: string, listener: NotificationListener): () => void {
		const listeners = this.notificationListeners.get(method) ?? new Set<NotificationListener>();
		this.notificationListeners.set(method, listeners);
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
			if (listeners.size === 0) this.notificationListeners.delete(method);
		};
	}

	onError(listener: ErrorListener): () => void {
		this.errorListeners.add(listener);
		return () => this.errorListeners.delete(listener);
	}

	/** Called once when the connection closes, whether the transport dropped or `close()` was called. */
	onClose(listener: CloseListener): () => void {
		this.closeListeners.add(listener);
		return () => this.closeListeners.delete(listener);
	}

	/** Check that the server answers: `ping`, or `server/discover` on the stateless revision, which has no `ping`. */
	async ping(options: McpRequestOptions = {}): Promise<void> {
		await this.request(this.stateless ? "server/discover" : "ping", undefined, options);
	}

	/**
	 * Every tool, following `nextCursor` through all pages. On the stateless revision over HTTP, tools
	 * whose `x-mcp-header` annotations are invalid are left out and reported through `onError`.
	 */
	async listTools(options: McpRequestOptions = {}): Promise<Tool[]> {
		const tools = (await this.listAll("tools/list", "tools", isTool, options)) as unknown as Tool[];
		if (!this.stateless || !this.transport?.sendsHeaders) return tools;
		const kept: Tool[] = [];
		const headers = new Map<string, ToolHeaderBinding[]>();
		for (const tool of tools) {
			const bindings = toolHeaderBindings(tool.inputSchema);
			if (bindings.kind === "invalid") {
				this.emitError(new Error(`Excluded MCP tool "${tool.name}": ${bindings.reason}`));
				continue;
			}
			if (bindings.bindings.length > 0) headers.set(tool.name, bindings.bindings);
			kept.push(tool);
		}
		this.toolHeaders = headers;
		return kept;
	}

	/** Every resource, following `nextCursor` through all pages. */
	async listResources(options: McpRequestOptions = {}): Promise<Resource[]> {
		return (await this.listAll("resources/list", "resources", isResource, options)).map(toResource);
	}

	/** One page of resources, starting at `cursor`. */
	async listResourcesPage(cursor?: string, options: McpRequestOptions = {}): Promise<ListResourcesResult> {
		const page = await this.listPage("resources/list", "resources", isResource, cursor, options);
		return { resources: page.items.map(toResource), ...pageCursor(page) };
	}

	/** Every resource template, following `nextCursor` through all pages. */
	async listResourceTemplates(options: McpRequestOptions = {}): Promise<ResourceTemplate[]> {
		const templates = await this.listAll(
			"resources/templates/list",
			"resourceTemplates",
			isResourceTemplate,
			options,
		);
		return templates.map(toResourceTemplate);
	}

	/** One page of resource templates, starting at `cursor`. */
	async listResourceTemplatesPage(
		cursor?: string,
		options: McpRequestOptions = {},
	): Promise<ListResourceTemplatesResult> {
		const page = await this.listPage(
			"resources/templates/list",
			"resourceTemplates",
			isResourceTemplate,
			cursor,
			options,
		);
		return { resourceTemplates: page.items.map(toResourceTemplate), ...pageCursor(page) };
	}

	async readResource(uri: string, options: McpRequestOptions = {}): Promise<ReadResourceResult> {
		return validateReadResourceResult(await this.request("resources/read", { uri }, options));
	}

	private async listPage(
		method: string,
		key: string,
		isItem: (item: Record<string, unknown>) => boolean,
		cursor: string | undefined,
		options: McpRequestOptions,
	): Promise<{ items: Record<string, unknown>[]; nextCursor?: string }> {
		return validateListPage(
			method,
			key,
			await this.request(method, cursor === undefined ? undefined : { cursor }, options),
			isItem,
		);
	}

	/** Every item of a paginated list method. */
	private async listAll(
		method: string,
		key: string,
		isItem: (item: Record<string, unknown>) => boolean,
		options: McpRequestOptions,
	): Promise<Record<string, unknown>[]> {
		const items: Record<string, unknown>[] = [];
		const cursors = new Set<string>();
		const maxItems = options.maxItems ?? this.options.maxListItems ?? DEFAULT_MAX_LIST_ITEMS;
		const totalTimeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		const deadline = Number.isFinite(totalTimeoutMs) && totalTimeoutMs > 0 ? Date.now() + totalTimeoutMs : undefined;
		let cursor: string | undefined;
		for (let pageNumber = 0; pageNumber < MAX_LIST_PAGES; pageNumber++) {
			const remainingMs = deadline === undefined ? undefined : deadline - Date.now();
			if (remainingMs !== undefined && remainingMs <= 0) throw new McpTimeoutError(totalTimeoutMs);
			let page: { items: Record<string, unknown>[]; nextCursor?: string };
			try {
				page = await this.listPage(
					method,
					key,
					isItem,
					cursor,
					remainingMs === undefined ? options : { ...options, timeoutMs: remainingMs },
				);
			} catch (error) {
				if (error instanceof McpTimeoutError && remainingMs !== undefined) {
					throw new McpTimeoutError(totalTimeoutMs);
				}
				throw error;
			}
			if (items.length + page.items.length > maxItems) {
				throw new Error(`MCP ${method} exceeded ${maxItems} items`);
			}
			items.push(...page.items);
			if (page.nextCursor === undefined) return items;
			if (cursors.has(page.nextCursor))
				throw new Error(`MCP ${method} returned duplicate cursor: ${page.nextCursor}`);
			cursors.add(page.nextCursor);
			cursor = page.nextCursor;
		}
		throw new Error(`MCP ${method} exceeded ${MAX_LIST_PAGES} pages`);
	}

	/**
	 * Call a tool. On the stateless revision, arguments the tool marks with `x-mcp-header` go into
	 * `Mcp-Param-*` headers too; when the server reports that they do not match, the tools are listed
	 * again for their current annotations and the call is sent once more.
	 */
	async callTool(
		name: string,
		args?: Record<string, unknown>,
		options: McpRequestOptions = {},
	): Promise<CallToolResult> {
		const params = { name, ...(args === undefined ? {} : { arguments: args }) };
		const call = async () => {
			const bindings = this.toolHeaders.get(name);
			const headers = bindings ? toolParamHeaders(bindings, args) : undefined;
			return validateCallToolResult(await this.requestConnected("tools/call", params, options, headers));
		};
		try {
			return await call();
		} catch (error) {
			if (!(this.stateless && error instanceof McpError && error.code === HEADER_MISMATCH_ERROR_CODE)) throw error;
			await this.listTools(options.signal ? { signal: options.signal } : {});
			return await call();
		}
	}

	/**
	 * Open a `subscriptions/listen` stream of a server on the stateless revision, which delivers the
	 * notifications `filter` names to `onNotification` listeners. Resolves once the server acknowledged
	 * it; servers of earlier revisions send their notifications without one.
	 */
	async listen(filter: SubscriptionFilter, options: { signal?: AbortSignal } = {}): Promise<McpSubscription> {
		if (!this.stateless) throw new Error("subscriptions/listen needs a server on the stateless revision");
		const controller = new AbortController();
		const close = () => controller.abort();
		options.signal?.addEventListener("abort", close, { once: true });
		let id: JsonRpcId | undefined;
		let endedByServer = false;
		let acknowledge = (_notifications: SubscriptionFilter) => {};
		const acknowledged = new Promise<SubscriptionFilter>((resolve) => {
			acknowledge = resolve;
		});
		const request = this.requestInternal(
			"subscriptions/listen",
			{ notifications: filter },
			{ signal: controller.signal, timeoutMs: Number.POSITIVE_INFINITY },
			false,
			{
				onId: (requestId) => {
					id = requestId;
					const end = () => {
						endedByServer = true;
						this.cancelPending(requestId, new McpConnectionClosedError("MCP subscription ended"), false);
					};
					this.subscriptions.set(requestId, { acknowledge, end });
				},
			},
		);
		// The server ends a subscription with a result or `notifications/cancelled`; the client by aborting it.
		const closed = request
			.then(
				() => undefined,
				(error: unknown) => {
					if (!endedByServer && !controller.signal.aborted) throw error;
				},
			)
			.finally(() => {
				if (id !== undefined) this.subscriptions.delete(id);
				options.signal?.removeEventListener("abort", close);
			});
		const endedEarly = closed.then(() => {
			throw new Error("MCP subscription ended before the server acknowledged it");
		});
		// Only the race waits for it; once acknowledged, the caller waits for `closed`.
		endedEarly.catch(() => {});
		return { notifications: await Promise.race([acknowledged, endedEarly]), closed, close };
	}

	async listPrompts(options: McpRequestOptions = {}): Promise<Prompt[]> {
		return (await this.listAll("prompts/list", "prompts", isPrompt, options)) as unknown as Prompt[];
	}

	async getPrompt(
		name: string,
		args?: Record<string, string>,
		options: McpRequestOptions = {},
	): Promise<GetPromptResult> {
		return validateGetPromptResult(
			await this.request("prompts/get", { name, ...(args === undefined ? {} : { arguments: args }) }, options),
		);
	}

	async createToolTask(
		name: string,
		args?: Record<string, unknown>,
		task: CreateTaskOptions = {},
		options: McpRequestOptions = {},
	): Promise<CreateTaskResult> {
		const raw = await this.request(
			"tools/call",
			{ name, ...(args === undefined ? {} : { arguments: args }), task },
			options,
		);
		if (!isObject(raw) || !isObject(raw.task)) throw invalid("Invalid MCP task creation result");
		return { task: validateTask(raw.task, "tools/call(task)"), ...(isObject(raw._meta) ? { _meta: raw._meta } : {}) };
	}

	async getTask(taskId: string, options: McpRequestOptions = {}): Promise<McpTask> {
		return validateTask(await this.request("tasks/get", { taskId }, options), "tasks/get");
	}

	async getTaskResult(taskId: string, options: McpRequestOptions = {}): Promise<CallToolResult> {
		return validateCallToolResult(await this.request("tasks/result", { taskId }, options));
	}

	async updateTask(taskId: string, data: Record<string, unknown>, options: McpRequestOptions = {}): Promise<McpTask> {
		return validateTask(await this.request("tasks/update", { taskId, ...data }, options), "tasks/update");
	}

	async cancelTask(taskId: string, options: McpRequestOptions = {}): Promise<McpTask> {
		return validateTask(await this.request("tasks/cancel", { taskId }, options), "tasks/cancel");
	}

	async close(): Promise<void> {
		const transport = this.transport;
		this.transport = undefined;
		this.disposeTransportListeners();
		this.markClosed(new McpConnectionClosedError());
		await transport?.close();
	}

	/**
	 * A request on the connection. On the stateless revision, a result that asks for input is answered
	 * with the handlers of the input requests' methods, and one of an extension result type with
	 * `onExtensionResult`; the request is sent again with the answers until it completes. Every attempt
	 * is a new JSON-RPC request.
	 */
	private async requestConnected(
		method: string,
		params: Record<string, unknown> | undefined,
		options: McpRequestOptions,
		headers?: Record<string, string>,
	): Promise<unknown> {
		if (!this.stateless) return this.requestInternal(method, params, options, false, { headers });
		return runStatelessRequest(
			(roundParams) => this.requestInternal(method, roundParams, options, false, { headers }),
			this.requestHandlers,
			method,
			params,
			options,
		);
	}

	private requestTimeoutMs(): number {
		return this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
	}

	private connectTimeoutMs(): number {
		return this.options.connectTimeoutMs ?? this.requestTimeoutMs();
	}

	private async requestInternal(
		method: string,
		params: Record<string, unknown> | undefined,
		options: McpRequestOptions,
		allowConnecting: boolean,
		send: { headers?: Record<string, string> | undefined; onId?: (id: JsonRpcId) => void } = {},
	): Promise<unknown> {
		const transport = this.requireTransport(allowConnecting);
		if (options.signal?.aborted) throw new McpAbortError();
		const id = this.nextRequestId++;
		send.onId?.(id);
		const { headers } = send;
		const progressToken = options.onProgress ? id : undefined;
		const metaParams = this.stateless ? withStatelessMeta(params, this.meta) : params;
		const requestParams =
			progressToken === undefined
				? metaParams
				: { ...metaParams, _meta: { ...(isObject(metaParams?._meta) ? metaParams._meta : {}), progressToken } };
		const message: JsonRpcRequest = {
			jsonrpc: "2.0",
			id,
			method,
			...(requestParams === undefined ? {} : { params: requestParams }),
		};
		return new Promise<unknown>((resolve, reject) => {
			const entry: PendingRequest = {
				resolve,
				reject,
				timeoutMs: options.timeoutMs ?? this.requestTimeoutMs(),
				timer: undefined,
				signal: options.signal,
				// The spec forbids cancelling `initialize`.
				onAbort: () =>
					this.cancelPending(
						id,
						new McpAbortError(),
						method !== "initialize",
						String(options.signal?.reason ?? "Aborted"),
					),
				sendController: new AbortController(),
				cancellable: method !== "initialize",
				onProgress: options.onProgress,
				progressToken,
			};
			this.pending.set(id, entry);
			if (progressToken !== undefined) this.progressRequests.set(progressToken, id);
			options.signal?.addEventListener("abort", entry.onAbort, { once: true });
			this.armTimeout(id, entry);
			transport
				.send(message, { signal: entry.sendController.signal, ...(headers === undefined ? {} : { headers }) })
				.catch((error) => this.cancelPending(id, error, false));
		});
	}

	private async notifyInternal(
		method: string,
		params: Record<string, unknown> | undefined,
		allowConnecting: boolean,
	): Promise<void> {
		await this.requireTransport(allowConnecting).send({
			jsonrpc: "2.0",
			method,
			...(params === undefined ? {} : { params }),
		});
	}

	private requireTransport(allowConnecting: boolean): McpTransport {
		if (this.transport && (this.state === "connected" || (allowConnecting && this.state === "connecting"))) {
			return this.transport;
		}
		throw new McpConnectionClosedError(`MCP client is ${this.state}`);
	}

	private handleMessage(message: JsonRpcMessage): void {
		if (isJsonRpcResponse(message)) {
			this.handleResponse(message);
			return;
		}
		if (isJsonRpcRequest(message)) {
			void this.handleRequest(message);
			return;
		}
		if (isJsonRpcNotification(message)) {
			this.handleNotification(message.method, message.params);
			return;
		}
		this.emitError(new McpError(JSON_RPC_ERROR_CODES.invalidRequest, "Received invalid JSON-RPC message"));
	}

	private handleResponse(message: JsonRpcResponse): void {
		const id = normalizeOwnRequestId(message.id);
		const entry = this.pending.get(id);
		if (!entry) {
			this.emitError(new Error(`Received response for unknown MCP request ${String(message.id)}`));
			return;
		}
		this.removePending(id, entry);
		if ("error" in message) entry.reject(new McpError(message.error.code, message.error.message, message.error.data));
		else entry.resolve(message.result);
	}

	private async handleRequest(message: JsonRpcRequest): Promise<void> {
		const transport = this.transport;
		if (!transport) return;
		const handler = this.requestHandlers.get(message.method);
		if (!handler) {
			await transport
				.send({
					jsonrpc: "2.0",
					id: message.id,
					error: { code: JSON_RPC_ERROR_CODES.methodNotFound, message: `Method not found: ${message.method}` },
				})
				.catch((error) => this.emitError(error));
			return;
		}
		const controller = new AbortController();
		this.incoming.set(message.id, controller);
		try {
			const result = await handler(message.params, { signal: controller.signal });
			await transport.send({ jsonrpc: "2.0", id: message.id, result: result ?? {} });
		} catch (error) {
			const responseError =
				error instanceof McpError
					? { code: error.code, message: error.message, data: error.data }
					: { code: JSON_RPC_ERROR_CODES.internalError, message: toError(error).message };
			await transport
				.send({ jsonrpc: "2.0", id: message.id, error: responseError })
				.catch((sendError) => this.emitError(sendError));
		} finally {
			this.incoming.delete(message.id);
		}
	}

	private handleNotification(method: string, params: unknown): void {
		if (method === "notifications/progress") this.handleProgress(params);
		else if (method === "notifications/cancelled") this.handleCancelled(params);
		else if (method === "notifications/subscriptions/acknowledged")
			this.subscriptionOf(params)?.acknowledge(readSubscriptionFilter(params));
		for (const listener of this.notificationListeners.get(method) ?? []) {
			try {
				listener(params);
			} catch (error) {
				this.emitError(error);
			}
		}
	}

	private handleProgress(params: unknown): void {
		if (!isObject(params) || !isJsonRpcId(params.progressToken) || typeof params.progress !== "number") return;
		const requestId = this.progressRequests.get(normalizeOwnRequestId(params.progressToken));
		const entry = requestId === undefined ? undefined : this.pending.get(requestId);
		if (requestId === undefined || !entry) return;
		this.armTimeout(requestId, entry);
		try {
			entry.onProgress?.(params as unknown as ProgressNotification);
		} catch (error) {
			this.emitError(error);
		}
	}

	/** Servers cancel requests they sent, and on the stateless revision end subscriptions this way. */
	private handleCancelled(params: unknown): void {
		if (!isObject(params) || !isJsonRpcId(params.requestId)) return;
		this.incoming.get(params.requestId)?.abort(params.reason);
		this.subscriptions.get(normalizeOwnRequestId(params.requestId))?.end();
	}

	private subscriptionOf(params: unknown) {
		const id = subscriptionIdOf(params);
		return isJsonRpcId(id) ? this.subscriptions.get(normalizeOwnRequestId(id)) : undefined;
	}

	private armTimeout(id: JsonRpcId, entry: PendingRequest): void {
		if (entry.timer) clearTimeout(entry.timer);
		if (!Number.isFinite(entry.timeoutMs) || entry.timeoutMs <= 0) return;
		entry.timer = setTimeout(() => {
			this.cancelPending(id, new McpTimeoutError(entry.timeoutMs), entry.cancellable, "Request timed out");
		}, entry.timeoutMs);
	}

	private cancelPending(id: JsonRpcId, error: unknown, notifyServer: boolean, reason?: string): void {
		const entry = this.pending.get(id);
		if (!entry) return;
		this.removePending(id, entry);
		entry.reject(error);
		if (notifyServer && this.transport) {
			void this.transport
				.send({
					jsonrpc: "2.0",
					method: "notifications/cancelled",
					params: { requestId: id, ...(reason ? { reason } : {}) },
				})
				.catch((sendError) => this.emitError(sendError));
		}
	}

	private removePending(id: JsonRpcId, entry: PendingRequest): void {
		this.pending.delete(id);
		if (entry.timer) clearTimeout(entry.timer);
		if (entry.progressToken !== undefined) this.progressRequests.delete(entry.progressToken);
		entry.signal?.removeEventListener("abort", entry.onAbort);
		entry.sendController.abort();
	}

	private rejectPending(error: unknown): void {
		for (const [id, entry] of this.pending) {
			this.removePending(id, entry);
			entry.reject(error);
		}
	}

	private handleTransportClose(): void {
		this.markClosed(new McpConnectionClosedError());
	}

	/** Idempotent: rejects in-flight requests, aborts server requests we are serving, and flips the state. */
	private markClosed(error: Error): void {
		const wasClosed = this.state === "closed";
		this.state = "closed";
		this.rejectPending(error);
		for (const controller of this.incoming.values()) controller.abort(error);
		this.incoming.clear();
		if (wasClosed) return;
		for (const listener of [...this.closeListeners]) {
			try {
				listener();
			} catch (listenerError) {
				this.emitError(listenerError);
			}
		}
	}

	private emitError(error: unknown): void {
		const normalized = toError(error);
		for (const listener of this.errorListeners) listener(normalized);
	}

	private disposeTransportListeners(): void {
		for (const dispose of this.disposers.splice(0)) dispose();
	}
}
