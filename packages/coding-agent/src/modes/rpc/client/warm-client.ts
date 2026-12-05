/**
 * Pre-warmed RPC subprocesses (`WarmRpcClient`, `startupRpcClient`, and opt-in `SpareRpcPool`).
 *
 * Completes Node startup and the RPC v2 `initialize` handshake ahead of the first prompt,
 * and ensures child processes are terminated cleanly on disposal or parent process exit.
 */

import type { ImageContent } from "@nycode/ai";
import type { PromptDisposition } from "../../../core/agent-session/agent-session-types.ts";
import type { RpcInitializeData } from "../rpc-types.ts";
import type { RpcClientEvent, RpcClientOptions } from "./client-types.ts";
import { RpcClient } from "./rpc-client.ts";

const activeWarmClients = new Set<WarmRpcClient>();
let exitHookRegistered = false;

function ensureExitHook(): void {
	if (exitHookRegistered) return;
	exitHookRegistered = true;
	const cleanupAll = () => {
		for (const warm of [...activeWarmClients]) {
			void warm.dispose();
		}
	};
	process.once("exit", cleanupAll);
}

/**
 * An already-started and initialized `RpcClient` ready for immediate prompt execution.
 */
export class WarmRpcClient {
	readonly client: RpcClient;
	readonly initializeResult: RpcInitializeData;
	readonly spawnCwd: string | undefined;
	private disposed = false;

	constructor(client: RpcClient, initializeResult: RpcInitializeData, spawnCwd?: string) {
		this.client = client;
		this.initializeResult = initializeResult;
		this.spawnCwd = spawnCwd;
		ensureExitHook();
		activeWarmClients.add(this);
	}

	get isDisposed(): boolean {
		return this.disposed || !this.client.isRunning();
	}

	prompt(
		message: string,
		images?: ImageContent[],
		streamingBehavior?: "steer" | "followUp",
	): Promise<PromptDisposition> {
		this.assertActive();
		return this.client.prompt(message, images, streamingBehavior);
	}

	promptAndWait(message: string, images?: ImageContent[], timeout?: number): Promise<RpcClientEvent[]> {
		this.assertActive();
		return this.client.promptAndWait(message, images, timeout);
	}

	async stop(): Promise<void> {
		await this.dispose();
	}

	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		activeWarmClients.delete(this);
		await this.client.stop();
	}

	async [Symbol.asyncDispose](): Promise<void> {
		await this.dispose();
	}

	private assertActive(): void {
		if (this.disposed) {
			throw new Error("WarmRpcClient has been disposed");
		}
	}
}

/**
 * Spawn and initialize a `WarmRpcClient` ahead of the first prompt.
 */
export async function startupRpcClient(options: RpcClientOptions = {}): Promise<WarmRpcClient> {
	const client = new RpcClient({ ...options, skipInitialize: false });
	try {
		await client.start();
		const initResult = client.getInitializeResult();
		if (!initResult) {
			throw new Error("RPC client started without an initialize response");
		}
		return new WarmRpcClient(client, initResult, options.cwd);
	} catch (error) {
		await client.stop().catch(() => {});
		throw error;
	}
}

export interface SpareRpcPoolOptions {
	/** Base options used when spawning spare processes. */
	readonly baseOptions?: RpcClientOptions;
	/** Maximum number of idle spare processes held in the pool (default: 1). */
	readonly maxSpares?: number;
}

export interface SpareClaimOptions {
	readonly cwd?: string;
	readonly sessionPath?: string;
	readonly model?: { readonly provider: string; readonly modelId: string };
}

/**
 * Opt-in pool of pre-warmed spare RPC processes that can be claimed before `cwd` or session is known.
 */
export class SpareRpcPool {
	private readonly baseOptions: RpcClientOptions;
	private readonly maxSpares: number;
	private readonly spares: WarmRpcClient[] = [];
	private disposed = false;

	constructor(options: SpareRpcPoolOptions = {}) {
		this.baseOptions = options.baseOptions ?? {};
		this.maxSpares = Math.max(1, options.maxSpares ?? 1);
	}

	/** Number of live idle spares currently ready for immediate claim. */
	get size(): number {
		this.pruneDead();
		return this.spares.length;
	}

	/** Spawn and initialize spare processes up to `count` (capped at `maxSpares`). */
	async prewarm(count = 1): Promise<void> {
		if (this.disposed) {
			throw new Error("SpareRpcPool has been disposed");
		}
		this.pruneDead();
		const target = Math.min(this.maxSpares, Math.max(0, count));
		const needed = target - this.spares.length;
		if (needed <= 0) return;

		// allSettled: with Promise.all a failed spawn would orphan the processes that did start.
		const results = await Promise.allSettled(
			Array.from({ length: needed }, () => startupRpcClient(this.baseOptions)),
		);
		const created: WarmRpcClient[] = [];
		let failure: PromiseRejectedResult | undefined;
		for (const result of results) {
			if (result.status === "fulfilled") created.push(result.value);
			else failure ??= result;
		}
		if (this.disposed) {
			await Promise.all(created.map((warm) => warm.dispose()));
			return;
		}
		this.spares.push(...created);
		if (failure) throw failure.reason;
	}

	/**
	 * Claim a warm process, optionally switching session or model.
	 * If a requested `cwd` differs from the spare's spawn `cwd` and no `sessionPath` overrides it,
	 * starts a fresh process in `cwd` so callers never run in the wrong working directory.
	 */
	async claim(options: SpareClaimOptions = {}): Promise<WarmRpcClient> {
		if (this.disposed) {
			throw new Error("SpareRpcPool has been disposed");
		}
		this.pruneDead();

		let warm: WarmRpcClient | undefined;
		if (options.cwd !== undefined && options.sessionPath === undefined) {
			const matchIndex = this.spares.findIndex((candidate) => candidate.spawnCwd === options.cwd);
			if (matchIndex !== -1) {
				[warm] = this.spares.splice(matchIndex, 1);
			}
		} else {
			warm = this.spares.shift();
		}

		if (!warm) {
			warm = await startupRpcClient({
				...this.baseOptions,
				...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
			});
		}

		try {
			if (options.sessionPath !== undefined) {
				await warm.client.switchSession(options.sessionPath);
			}
			if (options.model !== undefined) {
				await warm.client.setModel(options.model.provider, options.model.modelId);
			}
			return warm;
		} catch (error) {
			await warm.dispose().catch(() => {});
			throw error;
		}
	}

	/** Stop all idle spares in the pool. */
	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		const toStop = this.spares.splice(0);
		await Promise.all(toStop.map((warm) => warm.dispose()));
	}

	async [Symbol.asyncDispose](): Promise<void> {
		await this.dispose();
	}

	private pruneDead(): void {
		const live = this.spares.filter((spare) => !spare.isDisposed);
		this.spares.splice(0, this.spares.length, ...live);
	}
}
