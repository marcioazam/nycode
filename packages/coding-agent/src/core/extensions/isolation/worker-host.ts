/**
 * Host side for isolated third-party extensions running in a Node worker thread
 * with `--permission` (no direct FS, no child_process, empty env) and RPC
 * mediated over a host-owned `MessagePort`.
 */

import * as fs from "node:fs";
// Namespace import: Bun (the standalone binary) has no `stripTypeScriptTypes`, and a named import fails at load.
import * as nodeModule from "node:module";
import * as path from "node:path";
import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";
import type { AgentToolResult } from "@nycode/agent-core";
import type { TSchema } from "typebox";
import { createSyntheticSourceInfo } from "../../resources/source-info.ts";
import type {
	Extension,
	ExtensionContext,
	ExtensionOrigin,
	ExtensionOriginSource,
	ExtensionRuntime,
	ExtensionTier,
	ToolExposure,
} from "../types.ts";
import { createExtensionOrigin } from "./tiers.ts";
import { WORKER_BOOTSTRAP_SOURCE } from "./worker-bootstrap.ts";
import { parseWorkerMessage, type WorkerToHostRpc } from "./worker-messages.ts";

export interface WorkerContextSnapshot {
	cwd: string;
	mode: string;
	hasUI: boolean;
	isIdle: boolean;
	isProjectTrusted: boolean;
}

export type WorkerOpInterceptor = (
	origin: ExtensionOrigin,
	op: string,
	args: unknown,
	ctx: ExtensionContext | undefined,
) => Promise<unknown> | unknown;

export interface LoadIsolatedExtensionOptions {
	extensionPath: string;
	resolvedPath: string;
	/** Optional in-memory source override (useful for tests or pre-validated bundles). */
	sourceCode?: string;
	source?: ExtensionOriginSource;
	tier?: ExtensionTier;
	runtime: ExtensionRuntime;
	/** Startup and per-RPC timeout in ms. Default: 15000. */
	timeoutMs?: number;
	/** Host mediator for `op:*` and `ui.*` calls (can route through `prepend` policy). */
	onOpCall?: WorkerOpInterceptor | undefined;
}

const DEFAULT_RPC_TIMEOUT_MS = 15_000;

function stripIfTypeScript(source: string, filePath: string): string {
	const ext = path.extname(filePath).toLowerCase();
	if (ext === ".ts" || ext === ".mts" || ext === ".cts") {
		return nodeModule.stripTypeScriptTypes(source, { mode: "strip" });
	}
	return source;
}

function snapshotContext(ctx: ExtensionContext | undefined): WorkerContextSnapshot {
	if (!ctx) {
		return { cwd: process.cwd(), mode: "print", hasUI: false, isIdle: true, isProjectTrusted: false };
	}
	return {
		cwd: ctx.cwd,
		mode: ctx.mode,
		hasUI: ctx.hasUI,
		isIdle: ctx.isIdle(),
		isProjectTrusted: ctx.isProjectTrusted(),
	};
}

function parseExposure(raw: string | undefined): ToolExposure | undefined {
	if (raw === "direct" || raw === "model-only" || raw === "codemode" || raw === "deferred" || raw === "hidden") {
		return raw;
	}
	return undefined;
}

async function handleDefaultOp(op: string, args: unknown, runtime: ExtensionRuntime): Promise<unknown> {
	const rec = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
	if (op === "runtime.appendEntry" && typeof rec.customType === "string") {
		runtime.appendEntry(rec.customType, rec.data);
		return true;
	}
	if (op === "ui.notify" && typeof rec.message === "string") {
		const ctx = runtime.createContext();
		const level = rec.type === "warning" || rec.type === "error" ? rec.type : "info";
		ctx.ui.notify(rec.message, level);
		return true;
	}
	if (op === "ui.select" && typeof rec.title === "string" && Array.isArray(rec.options)) {
		const ctx = runtime.createContext();
		return ctx.ui.select(
			rec.title,
			rec.options.filter((item): item is string => typeof item === "string"),
		);
	}
	if (op === "ui.confirm" && typeof rec.title === "string" && typeof rec.message === "string") {
		const ctx = runtime.createContext();
		return ctx.ui.confirm(rec.title, rec.message);
	}
	if (op === "ui.input" && typeof rec.title === "string") {
		const ctx = runtime.createContext();
		return ctx.ui.input(rec.title, typeof rec.placeholder === "string" ? rec.placeholder : undefined);
	}
	if (op === "ui.setStatus" && typeof rec.key === "string") {
		const ctx = runtime.createContext();
		ctx.ui.setStatus(rec.key, typeof rec.text === "string" ? rec.text : undefined);
		return true;
	}
	if (op === "ui.setWidget" && typeof rec.key === "string") {
		const ctx = runtime.createContext();
		const lines = Array.isArray(rec.content)
			? rec.content.filter((line): line is string => typeof line === "string")
			: undefined;
		ctx.ui.setWidget(rec.key, lines);
		return true;
	}
	throw new Error(`Denied unmediated worker operation "${op}"`);
}

/**
 * Load an extension inside an isolated `node:worker_threads` Worker launched with
 * `--permission` and an empty `env`, returning a standard `Extension` facade.
 */
export async function loadIsolatedExtension(options: LoadIsolatedExtensionOptions): Promise<Extension> {
	const rawSource = options.sourceCode ?? fs.readFileSync(options.resolvedPath, "utf-8");
	const jsCode = stripIfTypeScript(rawSource, options.resolvedPath);
	const timeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
	const origin = createExtensionOrigin({
		extensionId: options.extensionPath,
		tier: options.tier ?? "user",
		source: options.source ?? "marketplace",
		isolated: true,
	});

	const extension: Extension = {
		path: options.extensionPath,
		resolvedPath: options.resolvedPath,
		tier: origin.tier,
		origin,
		sourceInfo: createSyntheticSourceInfo(options.extensionPath, {
			source: "local",
			baseDir: path.dirname(options.resolvedPath),
		}),
		handlers: new Map(),
		tools: new Map(),
		messageRenderers: new Map(),
		entryRenderers: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
	};

	const { port1: hostPort, port2: workerPort } = new MessageChannel();
	const worker = new Worker(WORKER_BOOTSTRAP_SOURCE, {
		eval: true,
		execArgv: ["--permission"],
		env: {},
		workerData: {
			code: jsCode,
			extensionId: origin.extensionId,
			origin,
			port: workerPort,
		},
		transferList: [workerPort],
	});

	let disposed = false;
	let nextCallId = 1;
	const pendingCalls = new Map<
		number,
		{ resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
	>();
	const handlerProxies = new Map<string, (...args: unknown[]) => Promise<unknown>>();

	const rejectAllPending = (reason: string) => {
		for (const [id, entry] of pendingCalls) {
			clearTimeout(entry.timer);
			entry.reject(new Error(reason));
			pendingCalls.delete(id);
		}
	};

	const disposeWorker = async (): Promise<void> => {
		if (disposed) return;
		disposed = true;
		rejectAllPending(`Isolated extension "${origin.extensionId}" disposed`);
		try {
			hostPort.postMessage({ kind: "shutdown" });
		} catch {
			// Port may already be closed.
		}
		hostPort.close();
		await worker.terminate();
	};
	extension.disposeWorker = disposeWorker;

	const sendRpc = (payload: Record<string, unknown>): Promise<unknown> => {
		if (disposed) {
			return Promise.reject(new Error(`Isolated extension "${origin.extensionId}" is disposed`));
		}
		return new Promise((resolve, reject) => {
			const callId = nextCallId++;
			const timer = setTimeout(() => {
				pendingCalls.delete(callId);
				reject(new Error(`Isolated extension "${origin.extensionId}" RPC timed out after ${timeoutMs} ms`));
			}, timeoutMs);
			timer.unref?.();
			pendingCalls.set(callId, { resolve, reject, timer });
			hostPort.postMessage({ ...payload, callId });
		});
	};

	const handleHostMessage = (
		port: MessagePort,
		msg: WorkerToHostRpc,
		onReady: () => void,
		onFail: (err: Error) => void,
	) => {
		switch (msg.kind) {
			case "ready":
				onReady();
				break;
			case "init_error":
				onFail(new Error(msg.message));
				break;
			case "rpc_result": {
				const pending = pendingCalls.get(msg.callId);
				if (!pending) return;
				clearTimeout(pending.timer);
				pendingCalls.delete(msg.callId);
				if (msg.ok) pending.resolve(msg.value);
				else pending.reject(new Error(msg.error));
				break;
			}
			case "register_handler": {
				const proxy = async (event: unknown, ctx: unknown) =>
					sendRpc({
						kind: "invoke_handler",
						handlerId: msg.handlerId,
						event,
						ctxSnapshot: snapshotContext(ctx as ExtensionContext | undefined),
					});
				handlerProxies.set(msg.handlerId, proxy);
				const list = extension.handlers.get(msg.event) ?? [];
				list.push(proxy);
				extension.handlers.set(msg.event, list);
				break;
			}
			case "unregister_handler": {
				const proxy = handlerProxies.get(msg.handlerId);
				if (!proxy) return;
				handlerProxies.delete(msg.handlerId);
				const list = extension.handlers.get(msg.event);
				if (!list) return;
				const idx = list.indexOf(proxy);
				if (idx !== -1) list.splice(idx, 1);
				if (list.length === 0) extension.handlers.delete(msg.event);
				break;
			}
			case "register_tool": {
				const exposure = parseExposure(msg.exposure);
				extension.tools.set(msg.name, {
					sourceInfo: extension.sourceInfo,
					definition: {
						name: msg.name,
						label: msg.label,
						description: msg.description,
						parameters: msg.parameters as unknown as TSchema,
						...(exposure === undefined ? {} : { exposure }),
						execute: async (toolCallId, params, _signal, _onUpdate, ctx) => {
							const result = await sendRpc({
								kind: "invoke_tool",
								name: msg.name,
								toolCallId,
								params,
								ctxSnapshot: snapshotContext(ctx),
							});
							return result as AgentToolResult<unknown>;
						},
					},
				});
				options.runtime.refreshTools();
				break;
			}
			case "unregister_tool":
				extension.tools.delete(msg.name);
				options.runtime.refreshTools();
				break;
			case "register_command":
				extension.commands.set(msg.name, {
					name: msg.name,
					...(msg.description === undefined ? {} : { description: msg.description }),
					sourceInfo: extension.sourceInfo,
					handler: async (args, ctx) => {
						await sendRpc({
							kind: "invoke_command",
							name: msg.name,
							args,
							ctxSnapshot: snapshotContext(ctx),
						});
					},
				});
				break;
			case "unregister_command":
				extension.commands.delete(msg.name);
				break;
			case "register_flag":
				extension.flags.set(msg.name, {
					name: msg.name,
					type: msg.flagType,
					...(msg.description === undefined ? {} : { description: msg.description }),
					...(msg.defaultValue === undefined ? {} : { default: msg.defaultValue }),
					extensionPath: extension.path,
				});
				break;
			case "unregister_flag":
				extension.flags.delete(msg.name);
				break;
			case "op_call": {
				let currentCtx: ExtensionContext | undefined;
				try {
					currentCtx = options.runtime.createContext();
				} catch {
					currentCtx = undefined;
				}
				const onOpCall = options.onOpCall;
				const runOp = onOpCall
					? () => onOpCall(origin, msg.op, msg.args, currentCtx)
					: () => handleDefaultOp(msg.op, msg.args, options.runtime);
				Promise.resolve()
					.then(runOp)
					.then(
						(value) => {
							if (!disposed) port.postMessage({ kind: "op_result", callId: msg.callId, ok: true, value });
						},
						(err: unknown) => {
							if (!disposed) {
								port.postMessage({
									kind: "op_result",
									callId: msg.callId,
									ok: false,
									error: err instanceof Error ? err.message : String(err),
								});
							}
						},
					);
				break;
			}
		}
	};

	await new Promise<void>((resolve, reject) => {
		let settled = false;
		const readyTimer = setTimeout(() => {
			if (settled) return;
			settled = true;
			void disposeWorker().finally(() =>
				reject(new Error(`Isolated extension "${origin.extensionId}" timed out during startup`)),
			);
		}, timeoutMs);
		readyTimer.unref?.();

		const finishReady = () => {
			if (settled) return;
			settled = true;
			clearTimeout(readyTimer);
			resolve();
		};
		const finishFail = (err: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(readyTimer);
			void disposeWorker().finally(() => reject(err));
		};

		hostPort.on("message", (raw: unknown) => {
			const msg = parseWorkerMessage(raw);
			if (!msg) {
				// Ignored, not acted on: a malformed message must not register half a tool or crash the host.
				options.runtime.reportError({
					extensionPath: options.extensionPath,
					event: "isolated_extension_message",
					error: "Ignored a malformed message from the isolated extension",
				});
				return;
			}
			handleHostMessage(hostPort, msg, finishReady, finishFail);
		});
		worker.on("error", (err) => {
			finishFail(err instanceof Error ? err : new Error(String(err)));
			rejectAllPending(`Isolated extension "${origin.extensionId}" worker error: ${String(err)}`);
		});
		worker.on("exit", (code) => {
			if (!settled) finishFail(new Error(`Isolated extension worker exited with code ${code}`));
			rejectAllPending(`Isolated extension "${origin.extensionId}" worker exited (${code})`);
		});
	});

	return extension;
}
