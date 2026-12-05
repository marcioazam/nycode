import { spawn } from "node:child_process";
import { randomUUID, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { getAgentDir } from "../../config.ts";
import {
	type BgClientFrame,
	type BgServerFrame,
	type BgSessionStatus,
	decodeBgClientFrame,
	encodeBgFrame,
} from "./protocol.ts";
import {
	acquireSessionLock,
	type BgSessionMeta,
	type BgSessionWorktree,
	ensurePrivateBgDir,
	initBgSessionDir,
	releaseSessionLock,
	writeBgMeta,
} from "./store.ts";

export const DEFAULT_MAX_LOG_BYTES = 16 * 1024 * 1024;
const MAX_BACKLOG_BYTES = 64 * 1024;
const MAX_FRAME_BYTES = 1024 * 1024;

function trimUtf8Tail(text: string, maxBytes: number): string {
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	const buf = Buffer.from(text, "utf8");
	let start = buf.length - maxBytes;
	// Advance past UTF-8 continuation bytes (0b10xxxxxx) to land on a valid code point boundary.
	while (start < buf.length && ((buf[start] ?? 0) & 0xc0) === 0x80) {
		start += 1;
	}
	return buf.subarray(start).toString("utf8");
}

export interface BgDaemonOptions {
	agentDir?: string;
	id?: string;
	name?: string;
	sessionId: string;
	sessionFile: string;
	cwd: string;
	version: string;
	worktree?: BgSessionWorktree;
	maxLogBytes?: number;
	onInput?: (data: string) => void;
	onResize?: (cols: number, rows: number) => void;
	onStopRequested?: (force: boolean) => void | Promise<void>;
}

interface ClientConn {
	socket: net.Socket;
	authenticated: boolean;
	role: "none" | "attach" | "logs";
	buffer: string;
}

function tokensEqual(a: string, b: string): boolean {
	const bufA = Buffer.from(a, "utf8");
	const bufB = Buffer.from(b, "utf8");
	if (bufA.length !== bufB.length) return false;
	return timingSafeEqual(bufA, bufB);
}

/**
 * Local Unix Domain Socket daemon host for a `--bg` session.
 *
 * Guarantees:
 * - Private `0o700` directory + `0o600` control socket + `0o600` peer auth token.
 * - Exclusive `.lock` on `sessionFile` to prevent concurrent transcript corruption.
 * - At most 1 exclusive `attach` client at a time + N concurrent `logs -f` subscribers.
 * - Rotated `terminal.log` (`0o600`) and clean transcript-preserving stop.
 */
export class BgDaemonServer {
	readonly meta: BgSessionMeta;
	private readonly agentDir: string;
	private readonly token: string;
	private readonly maxLogBytes: number;
	private readonly onInput: ((data: string) => void) | undefined;
	private readonly onResize: ((cols: number, rows: number) => void) | undefined;
	private readonly onStopRequested: ((force: boolean) => void | Promise<void>) | undefined;
	private server: net.Server | undefined;
	private attachedClient: ClientConn | undefined;
	private readonly logSubscribers = new Set<ClientConn>();
	private readonly clients = new Set<ClientConn>();
	private backlog = "";
	private status: BgSessionStatus = "running";
	private stopped = false;

	constructor(opts: BgDaemonOptions) {
		this.agentDir = opts.agentDir ?? getAgentDir();
		const id = opts.id ?? `bg-${randomUUID().slice(0, 8)}`;
		const { paths, token } = initBgSessionDir(this.agentDir, id);
		this.token = token;
		this.maxLogBytes = opts.maxLogBytes ?? DEFAULT_MAX_LOG_BYTES;
		this.onInput = opts.onInput;
		this.onResize = opts.onResize;
		this.onStopRequested = opts.onStopRequested;

		this.meta = {
			id,
			...(opts.name ? { name: opts.name } : {}),
			sessionId: opts.sessionId,
			sessionFile: opts.sessionFile,
			pid: process.pid,
			version: opts.version,
			cwd: opts.cwd,
			...(opts.worktree ? { worktree: opts.worktree } : {}),
			socketPath: paths.socketPath,
			logPath: paths.logPath,
			startedAt: Date.now(),
			status: "running",
		};
	}

	async start(): Promise<BgSessionMeta> {
		ensurePrivateBgDir(path.dirname(this.meta.socketPath));
		const lockResult = acquireSessionLock(this.meta.sessionFile, {
			pid: process.pid,
			bgId: this.meta.id,
			socketPath: this.meta.socketPath,
			sessionFile: this.meta.sessionFile,
			acquiredAt: Date.now(),
		});
		if (lockResult.kind === "locked") {
			throw new Error(
				`Session file "${this.meta.sessionFile}" is already locked by live background session ${lockResult.owner.bgId} (pid ${lockResult.owner.pid})`,
			);
		}

		const existingSock = fs.lstatSync(this.meta.socketPath, { throwIfNoEntry: false });
		if (existingSock) {
			if (!existingSock.isSocket()) {
				releaseSessionLock(this.meta.sessionFile, process.pid);
				throw new Error(`Security violation: "${this.meta.socketPath}" exists and is not a Unix socket`);
			}
			fs.unlinkSync(this.meta.socketPath);
		}

		const server = net.createServer((socket) => this.handleConnection(socket));
		this.server = server;

		try {
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(this.meta.socketPath, () => {
					server.off("error", reject);
					if (process.platform !== "win32") {
						fs.chmodSync(this.meta.socketPath, 0o600);
					}
					resolve();
				});
			});
		} catch (error) {
			this.server = undefined;
			releaseSessionLock(this.meta.sessionFile, process.pid);
			throw error;
		}

		writeBgMeta(this.agentDir, this.meta);
		return this.meta;
	}

	/** Appends terminal output to the rotated `terminal.log` and broadcasts to attached client + log followers. */
	writeOutput(chunk: string): void {
		if (!chunk || this.stopped) return;
		this.appendLog(chunk);
		this.backlog = trimUtf8Tail(this.backlog + chunk, MAX_BACKLOG_BYTES);
		const frame: BgServerFrame = { kind: "output", data: chunk };
		if (this.attachedClient) this.send(this.attachedClient.socket, frame);
		for (const sub of this.logSubscribers) {
			this.send(sub.socket, frame);
		}
	}

	isAttached(): boolean {
		return this.attachedClient !== undefined;
	}

	subscriberCount(): number {
		return this.logSubscribers.size;
	}

	async stop(reason = "Stopped by client", finalStatus: BgSessionStatus = "stopped"): Promise<void> {
		if (this.stopped) return;
		this.stopped = true;
		this.status = finalStatus;
		this.meta.status = finalStatus;
		writeBgMeta(this.agentDir, this.meta);

		const stopFrame: BgServerFrame = { kind: "stopped", reason };
		for (const conn of this.clients) {
			this.send(conn.socket, stopFrame);
			conn.socket.end();
		}
		this.clients.clear();
		this.logSubscribers.clear();
		this.attachedClient = undefined;

		if (this.server) {
			const srv = this.server;
			this.server = undefined;
			await new Promise<void>((resolve) => srv.close(() => resolve()));
		}
		fs.rmSync(this.meta.socketPath, { force: true });
		releaseSessionLock(this.meta.sessionFile, process.pid);
	}

	private appendLog(chunk: string): void {
		try {
			const st = fs.lstatSync(this.meta.logPath, { throwIfNoEntry: false });
			if (st && st.size + Buffer.byteLength(chunk, "utf8") > this.maxLogBytes) {
				const rotated = `${this.meta.logPath}.1`;
				fs.rmSync(rotated, { force: true });
				fs.renameSync(this.meta.logPath, rotated);
				fs.writeFileSync(this.meta.logPath, "", { encoding: "utf8", mode: 0o600 });
			}
			fs.appendFileSync(this.meta.logPath, chunk, { encoding: "utf8", mode: 0o600 });
		} catch {
			// Best-effort log write must not crash the daemon
		}
	}

	private send(socket: net.Socket, frame: BgServerFrame): void {
		if (socket.destroyed) return;
		try {
			socket.write(encodeBgFrame(frame));
		} catch {
			// Ignore broken pipe
		}
	}

	private handleConnection(socket: net.Socket): void {
		const conn: ClientConn = { socket, authenticated: false, role: "none", buffer: "" };
		this.clients.add(conn);

		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => {
			conn.buffer += chunk;
			if (Buffer.byteLength(conn.buffer, "utf8") > MAX_FRAME_BYTES) {
				this.send(socket, { kind: "error", message: "Frame exceeds maximum size" });
				socket.destroy();
				return;
			}
			let nl = conn.buffer.indexOf("\n");
			while (nl >= 0) {
				const line = conn.buffer.slice(0, nl);
				conn.buffer = conn.buffer.slice(nl + 1);
				const frame = decodeBgClientFrame(line);
				if (!frame) {
					this.send(socket, { kind: "error", message: "Malformed frame" });
				} else {
					void this.handleFrame(conn, frame).catch((error: unknown) => {
						this.send(socket, {
							kind: "error",
							message: error instanceof Error ? error.message : String(error),
						});
					});
				}
				nl = conn.buffer.indexOf("\n");
			}
		});

		const cleanup = () => {
			this.clients.delete(conn);
			this.logSubscribers.delete(conn);
			if (this.attachedClient === conn) this.attachedClient = undefined;
		};
		socket.on("close", cleanup);
		socket.on("error", cleanup);
	}

	private async handleFrame(conn: ClientConn, frame: BgClientFrame): Promise<void> {
		if (!conn.authenticated) {
			if (frame.kind !== "auth" || !tokensEqual(frame.token, this.token)) {
				this.send(conn.socket, { kind: "error", message: "Authentication failed" });
				conn.socket.end();
				return;
			}
			conn.authenticated = true;
			this.send(conn.socket, {
				kind: "hello",
				id: this.meta.id,
				pid: this.meta.pid,
				status: this.status,
				attached: this.attachedClient !== undefined,
			});
			return;
		}

		switch (frame.kind) {
			case "auth":
				return;
			case "attach":
				if (this.attachedClient && this.attachedClient !== conn) {
					this.send(conn.socket, { kind: "attach_rejected", reason: "Another client is already attached" });
					return;
				}
				conn.role = "attach";
				this.attachedClient = conn;
				this.send(conn.socket, { kind: "attached", id: this.meta.id, backlog: this.backlog });
				return;
			case "detach":
				if (this.attachedClient === conn) {
					this.attachedClient = undefined;
					conn.role = "none";
				}
				conn.socket.end();
				return;
			case "input":
				if (this.attachedClient === conn) {
					this.onInput?.(frame.data);
				}
				return;
			case "resize":
				if (this.attachedClient === conn) {
					this.onResize?.(frame.cols, frame.rows);
				}
				return;
			case "logs_subscribe":
				conn.role = "logs";
				this.logSubscribers.add(conn);
				return;
			case "status":
				this.send(conn.socket, {
					kind: "status",
					id: this.meta.id,
					pid: this.meta.pid,
					status: this.status,
					attached: this.attachedClient !== undefined,
					subscribers: this.logSubscribers.size,
				});
				return;
			case "stop":
				if (this.onStopRequested) {
					await this.onStopRequested(frame.force === true);
				}
				await this.stop(frame.force ? "Killed by client" : "Stopped by client", "stopped");
				return;
		}
	}
}

export interface SpawnDetachedBgOptions {
	command: string;
	args: readonly string[];
	cwd: string;
	env?: NodeJS.ProcessEnv;
}

export type SpawnDetachedBgResult = { kind: "spawned"; pid: number } | { kind: "error"; error: string };

/** Spawns a detached background daemon worker (`detached: true`, `stdio: "ignore"`), honoring `NYCODE_DISABLE_BG_DAEMON=1`. */
export function spawnDetachedBgProcess(opts: SpawnDetachedBgOptions): SpawnDetachedBgResult {
	if (process.env.NYCODE_DISABLE_BG_DAEMON === "1") {
		return { kind: "error", error: "Background daemon is disabled (NYCODE_DISABLE_BG_DAEMON=1)" };
	}
	try {
		const child = spawn(opts.command, [...opts.args], {
			cwd: opts.cwd,
			env: opts.env ?? process.env,
			detached: true,
			stdio: "ignore",
		});
		child.unref();
		if (!child.pid) return { kind: "error", error: "Failed to obtain spawned daemon PID" };
		return { kind: "spawned", pid: child.pid };
	} catch (error) {
		return { kind: "error", error: error instanceof Error ? error.message : String(error) };
	}
}
