// The LSP client: one language server process per server and root, its documents, and the requests the tools send.
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import type { MessageConnection } from "vscode-jsonrpc";
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node.js";
import {
	DefinitionRequest,
	type Diagnostic,
	DidChangeConfigurationNotification,
	DidChangeTextDocumentNotification,
	DidOpenTextDocumentNotification,
	DidSaveTextDocumentNotification,
	DocumentSymbolRequest,
	HoverRequest,
	InitializedNotification,
	InitializeRequest,
	type InitializeResult,
	PublishDiagnosticsNotification,
	ReferencesRequest,
	type ServerCapabilities,
} from "vscode-languageserver-protocol";
import { spawnProcess } from "../../process/child-process.ts";
import { filePathToUri } from "./_shared/paths.ts";
import { isExecutableAvailable } from "./_shared/runner.ts";
import type { LspServerConfig, ResolvedCommand } from "./_shared/types.ts";
import type { DiagnosticsStore } from "./diagnostics.ts";
import { terminateChild } from "./process.ts";

const DEFAULT_STARTUP_TIMEOUT_MS = 45_000;

const REQUEST_TIMEOUT_MS = 30_000;

const SHUTDOWN_WRITE_TIMEOUT_MS = 100;

export interface OpenDocument {
	file: string;
	uri: string;
	languageId: string;
	version: number;
	text: string;
}

export function withTimeout<T>(
	promise: Promise<T>,
	timeoutMs: number,
	label: string,
	signal?: AbortSignal,
): Promise<T> {
	// Prevent unhandled rejections if the underlying request rejects after timeout/abort wins the race.
	promise.catch(() => {});
	if (signal?.aborted) return Promise.reject(new Error("aborted"));
	let timeout: NodeJS.Timeout | undefined;
	let onAbort: (() => void) | undefined;
	const timeoutPromise = new Promise<never>((_resolve, reject) => {
		timeout = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
		if (signal) {
			onAbort = () => reject(new Error("aborted"));
			signal.addEventListener("abort", onAbort, { once: true });
		}
	});
	return Promise.race([promise, timeoutPromise]).finally(() => {
		if (timeout) clearTimeout(timeout);
		if (signal && onAbort) signal.removeEventListener("abort", onAbort);
	});
}

function canWriteToChild(child: ChildProcessWithoutNullStreams): boolean {
	return (
		child.exitCode === null &&
		child.signalCode === null &&
		child.stdin.writable &&
		!child.stdin.destroyed &&
		!child.stdin.writableEnded
	);
}

async function bestEffortWriteJsonRpc(
	child: ChildProcessWithoutNullStreams,
	message: Record<string, unknown>,
): Promise<void> {
	if (!canWriteToChild(child)) return;

	const json = JSON.stringify(message);
	const payload = `Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`;
	await new Promise<void>((resolve) => {
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(timeout);
			resolve();
		};
		const timeout = setTimeout(finish, SHUTDOWN_WRITE_TIMEOUT_MS);
		timeout.unref();

		try {
			child.stdin.write(payload, "utf8", finish);
		} catch {
			finish();
		}
	});
}

function supportsSave(capabilities: ServerCapabilities | undefined): boolean {
	const sync = capabilities?.textDocumentSync;
	if (!sync || typeof sync === "number") return false;
	return !!sync.save;
}

class DocumentStore {
	private readonly documents = new Map<string, OpenDocument>();

	get(file: string): OpenDocument | undefined {
		return this.documents.get(file);
	}

	open(file: string, languageId: string, text: string): OpenDocument {
		const doc: OpenDocument = { file, uri: filePathToUri(file), languageId, version: 1, text };
		this.documents.set(file, doc);
		return doc;
	}

	change(file: string, text: string): OpenDocument {
		const existing = this.documents.get(file);
		if (!existing) throw new Error(`document not opened: ${file}`);
		const updated: OpenDocument = { ...existing, version: existing.version + 1, text };
		this.documents.set(file, updated);
		return updated;
	}

	values(): OpenDocument[] {
		return [...this.documents.values()];
	}
}

/** One language server process for one root: start, open and change documents, requests, shutdown. */
export class LspClient {
	private process: ChildProcessWithoutNullStreams | undefined;
	private connection: MessageConnection | undefined;
	private capabilities: ServerCapabilities | undefined;
	private readonly documents = new DocumentStore();
	private startPromise: Promise<void> | undefined;
	private initialized = false;
	private unavailableReason: string | undefined;
	private stderrTail = "";
	private readonly server: LspServerConfig;
	private readonly root: string;
	private readonly command: ResolvedCommand;
	private readonly diagnostics: DiagnosticsStore;

	constructor(server: LspServerConfig, root: string, command: ResolvedCommand, diagnostics: DiagnosticsStore) {
		this.server = server;
		this.root = root;
		this.command = command;
		this.diagnostics = diagnostics;
	}

	get isUnavailable(): boolean {
		return !!this.unavailableReason;
	}

	get reason(): string | undefined {
		return this.unavailableReason;
	}

	async ensureStarted(signal?: AbortSignal): Promise<void> {
		if (this.initialized && this.connection && !this.unavailableReason) return;
		if (this.unavailableReason) throw new Error(this.unavailableReason);
		this.startPromise ??= this.start(signal);
		await this.startPromise;
	}

	private cleanupFailedStart(): void {
		const connection = this.connection;
		const child = this.process;
		this.initialized = false;
		this.connection = undefined;
		this.process = undefined;
		this.capabilities = undefined;
		this.startPromise = undefined;
		connection?.dispose();
		if (child) terminateChild(child);
	}

	private async start(signal?: AbortSignal): Promise<void> {
		if (signal?.aborted) throw new Error("aborted");
		if (!isExecutableAvailable(this.command.bin)) {
			this.unavailableReason = `${this.server.id}: LSP binary not found: ${this.command.bin}`;
			throw new Error(this.unavailableReason);
		}

		try {
			// spawnProcess is cross-spawn on Windows: npm-installed servers are .cmd shims, which libuv
			// cannot start (EINVAL without a shell since CVE-2024-27980).
			const child = spawnProcess(this.command.bin, this.command.args, {
				cwd: this.command.cwd,
				env: this.command.env ? { ...process.env, ...this.command.env } : process.env,
				shell: false,
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
			});

			this.process = child;
			child.on("error", (error) => {
				this.initialized = false;
				this.capabilities = undefined;
				this.unavailableReason = `${this.server.id}: LSP spawn error: ${error.message}`;
				this.connection?.dispose();
				this.connection = undefined;
			});
			child.stderr.on("data", (chunk: Buffer) => {
				this.stderrTail = `${this.stderrTail}${chunk.toString()}`.slice(-4000);
			});
			child.on("exit", (code, sig) => {
				this.initialized = false;
				this.capabilities = undefined;
				this.unavailableReason = `${this.server.id}: LSP exited (${code ?? sig ?? "unknown"})${this.stderrTail ? `: ${this.stderrTail.trim()}` : ""}`;
				this.connection?.dispose();
				this.connection = undefined;
			});

			const connection = createMessageConnection(
				new StreamMessageReader(child.stdout),
				new StreamMessageWriter(child.stdin),
			);
			this.connection = connection;
			this.registerHandlers(connection);
			connection.listen();

			const initializeResult = (await withTimeout(
				connection.sendRequest(InitializeRequest.method, this.initializeParams()),
				this.server.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
				`${this.server.id} initialize`,
				signal,
			)) as InitializeResult;
			this.capabilities = initializeResult.capabilities;

			await connection.sendNotification(InitializedNotification.method, {});
			if (this.server.settings !== undefined) {
				await connection.sendNotification(DidChangeConfigurationNotification.method, {
					settings: this.server.settings,
				});
			}

			if (signal?.aborted) throw new Error("aborted");
			this.initialized = true;
		} catch (error) {
			this.cleanupFailedStart();
			throw error;
		}
	}

	private initializeParams() {
		const rootUri = filePathToUri(this.root);
		return {
			processId: process.pid,
			rootUri,
			workspaceFolders: [{ name: path.basename(this.root), uri: rootUri }],
			capabilities: {
				window: { workDoneProgress: true },
				workspace: {
					configuration: true,
					workspaceFolders: true,
					didChangeWatchedFiles: { dynamicRegistration: true },
				},
				textDocument: {
					synchronization: {
						didOpen: true,
						didChange: true,
						didSave: true,
					},
					publishDiagnostics: {
						relatedInformation: true,
						versionSupport: true,
					},
					hover: {},
					definition: {},
					references: {},
					documentSymbol: {},
				},
			},
			initializationOptions: this.server.initializationOptions ?? {},
		};
	}

	private registerHandlers(connection: MessageConnection): void {
		connection.onNotification(PublishDiagnosticsNotification.method, (params: unknown) => {
			if (!params || typeof params !== "object") return;
			const record = params as { uri?: unknown; diagnostics?: unknown; version?: unknown };
			if (typeof record.uri !== "string" || !Array.isArray(record.diagnostics)) return;
			const version = typeof record.version === "number" ? record.version : undefined;
			this.diagnostics.set(this.server.id, this.root, record.uri, record.diagnostics as Diagnostic[], version);
		});

		// vscode-jsonrpc MessageConnection overloads require typed RequestType; bridge untyped string handlers at wire boundary.
		const anyConnection = connection as unknown as {
			onRequest(method: string, handler: (params: unknown) => unknown): void;
			onNotification(method: string, handler: (params: unknown) => void): void;
		};

		anyConnection.onRequest("workspace/configuration", (params: unknown) => {
			const items = (params as { items?: unknown[] } | undefined)?.items;
			if (!Array.isArray(items)) return [this.server.settings ?? {}];
			return items.map(() => this.server.settings ?? {});
		});
		anyConnection.onRequest("workspace/workspaceFolders", () => [
			{ name: path.basename(this.root), uri: filePathToUri(this.root) },
		]);
		anyConnection.onRequest("client/registerCapability", () => null);
		anyConnection.onRequest("client/unregisterCapability", () => null);
		anyConnection.onRequest("window/workDoneProgress/create", () => null);
		anyConnection.onNotification("window/logMessage", () => undefined);
		anyConnection.onNotification("telemetry/event", () => undefined);
	}

	async openOrChange(file: string, languageId: string, text: string, signal?: AbortSignal): Promise<OpenDocument> {
		await this.ensureStarted(signal);
		if (!this.initialized || !this.connection) throw new Error(`${this.server.id}: LSP connection unavailable`);

		const existing = this.documents.get(file);
		if (!existing) {
			const doc = this.documents.open(file, languageId, text);
			await this.connection.sendNotification(DidOpenTextDocumentNotification.method, {
				textDocument: {
					uri: doc.uri,
					languageId: doc.languageId,
					version: doc.version,
					text: doc.text,
				},
			});
			return doc;
		}

		const doc = this.documents.change(file, text);
		await this.connection.sendNotification(DidChangeTextDocumentNotification.method, {
			textDocument: { uri: doc.uri, version: doc.version },
			contentChanges: [{ text: doc.text }],
		});
		return doc;
	}

	async didSave(file: string): Promise<void> {
		if (!this.initialized || !this.connection || !supportsSave(this.capabilities)) return;
		const doc = this.documents.get(file);
		if (!doc) return;
		await this.connection.sendNotification(DidSaveTextDocumentNotification.method, {
			textDocument: { uri: doc.uri },
			text: doc.text,
		});
	}

	async hover(file: string, line: number, character: number): Promise<unknown> {
		if (!this.connection) throw new Error(`${this.server.id}: LSP connection unavailable`);
		return withTimeout(
			this.connection.sendRequest(HoverRequest.method, {
				textDocument: { uri: filePathToUri(file) },
				position: { line, character },
			}),
			REQUEST_TIMEOUT_MS,
			`${this.server.id} hover`,
		);
	}

	async definition(file: string, line: number, character: number): Promise<unknown> {
		if (!this.connection) throw new Error(`${this.server.id}: LSP connection unavailable`);
		return withTimeout(
			this.connection.sendRequest(DefinitionRequest.method, {
				textDocument: { uri: filePathToUri(file) },
				position: { line, character },
			}),
			REQUEST_TIMEOUT_MS,
			`${this.server.id} definition`,
		);
	}

	async references(file: string, line: number, character: number, includeDeclaration: boolean): Promise<unknown> {
		if (!this.connection) throw new Error(`${this.server.id}: LSP connection unavailable`);
		return withTimeout(
			this.connection.sendRequest(ReferencesRequest.method, {
				textDocument: { uri: filePathToUri(file) },
				position: { line, character },
				context: { includeDeclaration },
			}),
			REQUEST_TIMEOUT_MS,
			`${this.server.id} references`,
		);
	}

	async symbols(file: string): Promise<unknown> {
		if (!this.connection) throw new Error(`${this.server.id}: LSP connection unavailable`);
		return withTimeout(
			this.connection.sendRequest(DocumentSymbolRequest.method, {
				textDocument: { uri: filePathToUri(file) },
			}),
			REQUEST_TIMEOUT_MS,
			`${this.server.id} document symbols`,
		);
	}

	/** A request by method name (rename, codeAction, implementation, typeDefinition, call hierarchy), timed out like the others. */
	async request<R>(method: string, params: object, label: string): Promise<R> {
		if (!this.connection) throw new Error(`${this.server.id}: LSP connection unavailable`);
		return withTimeout(
			this.connection.sendRequest(method, params) as Promise<R>,
			REQUEST_TIMEOUT_MS,
			`${this.server.id} ${label}`,
		);
	}

	/** The documents this client has open, for the dependents of an edited file. */
	getOpenDocument(file: string): OpenDocument | undefined {
		return this.documents.get(file);
	}

	openDocuments(): OpenDocument[] {
		return this.documents.values();
	}

	async shutdown(): Promise<void> {
		const connection = this.connection;
		const child = this.process;
		this.initialized = false;
		this.connection = undefined;
		this.process = undefined;
		this.capabilities = undefined;
		this.startPromise = undefined;

		if (child) {
			await bestEffortWriteJsonRpc(child, { jsonrpc: "2.0", id: "lsp-shutdown", method: "shutdown" });
			await bestEffortWriteJsonRpc(child, { jsonrpc: "2.0", method: "exit" });
		}

		connection?.dispose();

		if (child) terminateChild(child);
	}
}
