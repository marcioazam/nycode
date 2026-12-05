import { Buffer } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import type { CallToolResult } from "./protocol/content.ts";
import {
	isJsonRpcId,
	isJsonRpcNotification,
	isJsonRpcRequest,
	isObject,
	JSON_RPC_ERROR_CODES,
	type JsonRpcId,
	type JsonRpcRequest,
	McpError,
	parseJsonRpcMessage,
	toError,
} from "./protocol/jsonrpc.ts";
import {
	type Implementation,
	LATEST_PROTOCOL_VERSION,
	SUPPORTED_PROTOCOL_VERSIONS,
	type ToolAnnotations,
} from "./protocol/types.ts";

const MAX_LINE_BYTES = 16 * 1024 * 1024;

export interface McpServerToolDefinition {
	readonly name: string;
	readonly title?: string;
	readonly description?: string;
	readonly inputSchema: Record<string, unknown>;
	readonly annotations?: ToolAnnotations;
	readonly _meta?: Record<string, unknown>;
	execute(args: Record<string, unknown>, context: { signal: AbortSignal }): Promise<CallToolResult>;
}

export interface StdioMcpServerOptions {
	readonly serverInfo: Implementation;
	readonly instructions?: string;
	readonly tools: readonly McpServerToolDefinition[];
	readonly input?: NodeJS.ReadableStream;
	readonly output?: NodeJS.WritableStream;
	readonly onError?: (error: Error) => void;
}

/**
 * Lightweight JSON-RPC 2.0 MCP server over newline-delimited stdio.
 * Supports `initialize`, `ping`, `tools/list`, `tools/call`, and `notifications/cancelled`.
 */
export class StdioMcpServer {
	private readonly serverInfo: Implementation;
	private readonly instructions: string | undefined;
	private readonly toolsByName = new Map<string, McpServerToolDefinition>();
	private readonly toolList: McpServerToolDefinition[];
	private readonly input: NodeJS.ReadableStream;
	private readonly output: NodeJS.WritableStream;
	private readonly onError: ((error: Error) => void) | undefined;
	private readonly inFlight = new Map<JsonRpcId, AbortController>();
	private buffer = "";
	/** Keeps a multibyte character split across chunks until its last byte arrives. */
	private readonly decoder = new StringDecoder("utf8");
	private running = false;
	private onDataBound: ((chunk: Buffer | string) => void) | undefined;
	private onEndBound: (() => void) | undefined;

	constructor(options: StdioMcpServerOptions) {
		this.serverInfo = options.serverInfo;
		this.instructions = options.instructions;
		this.toolList = [...options.tools];
		for (const tool of options.tools) {
			this.toolsByName.set(tool.name, tool);
		}
		this.input = options.input ?? process.stdin;
		this.output = options.output ?? process.stdout;
		this.onError = options.onError;
	}

	start(): void {
		if (this.running) return;
		this.running = true;
		this.onDataBound = (chunk: Buffer | string) => this.handleChunk(chunk);
		this.onEndBound = () => {
			void this.stop();
		};
		this.input.on("data", this.onDataBound);
		this.input.on("end", this.onEndBound);
	}

	async stop(): Promise<void> {
		if (!this.running) return;
		this.running = false;
		if (this.onDataBound) this.input.off("data", this.onDataBound);
		if (this.onEndBound) this.input.off("end", this.onEndBound);
		this.onDataBound = undefined;
		this.onEndBound = undefined;
		for (const controller of this.inFlight.values()) {
			controller.abort("Server stopped");
		}
		this.inFlight.clear();
	}

	private send(message: object): void {
		if (!this.running) return;
		try {
			this.output.write(`${JSON.stringify(message)}\n`);
		} catch (err) {
			this.onError?.(toError(err));
		}
	}

	private handleChunk(chunk: Buffer | string): void {
		const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
		this.buffer += text;
		if (Buffer.byteLength(this.buffer, "utf8") > MAX_LINE_BYTES) {
			this.buffer = "";
			this.onError?.(new Error(`MCP stdio server line exceeded ${MAX_LINE_BYTES} bytes`));
			return;
		}
		while (true) {
			const nl = this.buffer.indexOf("\n");
			if (nl === -1) break;
			const line = this.buffer.slice(0, nl).replace(/\r$/, "").trim();
			this.buffer = this.buffer.slice(nl + 1);
			if (!line) continue;
			void this.handleLine(line);
		}
	}

	private async handleLine(line: string): Promise<void> {
		let parsed: unknown;
		try {
			parsed = parseJsonRpcMessage(JSON.parse(line));
		} catch (err) {
			this.send({
				jsonrpc: "2.0",
				id: null,
				error: {
					// Valid JSON that is not a JSON-RPC message is an Invalid Request, not a Parse error.
					code: err instanceof McpError ? err.code : JSON_RPC_ERROR_CODES.parseError,
					message: toError(err).message,
				},
			});
			return;
		}

		if (isJsonRpcNotification(parsed)) {
			if (
				parsed.method === "notifications/cancelled" &&
				isObject(parsed.params) &&
				isJsonRpcId(parsed.params.requestId)
			) {
				this.inFlight.get(parsed.params.requestId)?.abort(parsed.params.reason ?? "Cancelled");
			}
			return;
		}

		if (!isJsonRpcRequest(parsed)) return;
		await this.handleRequest(parsed);
	}

	private async handleRequest(req: JsonRpcRequest): Promise<void> {
		try {
			switch (req.method) {
				case "initialize": {
					const requested =
						isObject(req.params) && typeof req.params.protocolVersion === "string"
							? req.params.protocolVersion
							: LATEST_PROTOCOL_VERSION;
					const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
						? requested
						: LATEST_PROTOCOL_VERSION;
					this.send({
						jsonrpc: "2.0",
						id: req.id,
						result: {
							protocolVersion: negotiated,
							capabilities: { tools: {} },
							serverInfo: this.serverInfo,
							...(this.instructions !== undefined ? { instructions: this.instructions } : {}),
						},
					});
					return;
				}
				case "ping": {
					this.send({ jsonrpc: "2.0", id: req.id, result: {} });
					return;
				}
				case "tools/list": {
					this.send({
						jsonrpc: "2.0",
						id: req.id,
						result: {
							tools: this.toolList.map((tool) => ({
								name: tool.name,
								...(tool.title !== undefined ? { title: tool.title } : {}),
								...(tool.description !== undefined ? { description: tool.description } : {}),
								inputSchema: tool.inputSchema,
								...(tool.annotations !== undefined ? { annotations: tool.annotations } : {}),
								...(tool._meta !== undefined ? { _meta: tool._meta } : {}),
							})),
						},
					});
					return;
				}
				case "tools/call": {
					if (!isObject(req.params) || typeof req.params.name !== "string") {
						throw new McpError(JSON_RPC_ERROR_CODES.invalidParams, "Missing tool name");
					}
					const tool = this.toolsByName.get(req.params.name);
					if (!tool) {
						throw new McpError(JSON_RPC_ERROR_CODES.methodNotFound, `Unknown tool: ${req.params.name}`);
					}
					const args = isObject(req.params.arguments) ? req.params.arguments : {};
					const controller = new AbortController();
					this.inFlight.set(req.id, controller);
					try {
						const result = await tool.execute(args, { signal: controller.signal });
						this.send({ jsonrpc: "2.0", id: req.id, result });
					} finally {
						this.inFlight.delete(req.id);
					}
					return;
				}
				default: {
					this.send({
						jsonrpc: "2.0",
						id: req.id,
						error: {
							code: JSON_RPC_ERROR_CODES.methodNotFound,
							message: `Method not found: ${req.method}`,
						},
					});
				}
			}
		} catch (err) {
			const errorObj =
				err instanceof McpError
					? { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) }
					: { code: JSON_RPC_ERROR_CODES.internalError, message: toError(err).message };
			this.send({ jsonrpc: "2.0", id: req.id, error: errorObj });
		}
	}
}

export function createStdioMcpServer(options: StdioMcpServerOptions): StdioMcpServer {
	return new StdioMcpServer(options);
}
