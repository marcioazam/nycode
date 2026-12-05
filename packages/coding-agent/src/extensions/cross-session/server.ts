/**
 * Unix Domain Socket JSONL server & client for cross-session messaging,
 * peer discovery, and event-driven `notify_when_idle` (zero polling).
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";
import {
	type CrossSessionAckStatus,
	type CrossSessionFrame,
	type CrossSessionInboundPolicy,
	encodeFrame,
	MAX_NOTIFY_IDLE_MS,
	parseFrame,
	type SessionAgentMetadata,
} from "./protocol.ts";
import { currentUid, ensurePeerToken, ensureSecureSocketDir, verifyPeerToken } from "./socket-dir.ts";

/** Maximum bytes buffered per UDS peer before the connection is dropped. */
export const MAX_FRAME_BYTES = 1024 * 1024;

export interface InboundCrossSessionMessage {
	id: string;
	fromSessionId: string;
	fromName?: string;
	cwd: string;
	text: string;
}

export interface CrossSessionServerOptions {
	socketDir: string;
	sessionId: string;
	name?: string;
	cwd: string;
	inboundPolicy: CrossSessionInboundPolicy;
	initialState?: "busy" | "idle";
	onInboundMessage?: (msg: InboundCrossSessionMessage, disposition: "accepted" | "held") => void;
}

interface IdleWaiter {
	socket: net.Socket;
	id: string;
	timer: ReturnType<typeof setTimeout>;
}

export function safeSessionFileStem(sessionId: string): string {
	const cleaned = sessionId.replace(/[^A-Za-z0-9._-]+/g, "_");
	if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
		throw new Error(`Invalid sessionId: "${sessionId}"`);
	}
	return cleaned;
}

function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

export class CrossSessionServer {
	readonly socketDir: string;
	readonly sessionId: string;
	readonly socketPath: string;
	readonly metaPath: string;
	private name: string | undefined;
	private readonly cwd: string;
	private inboundPolicy: CrossSessionInboundPolicy;
	private state: "busy" | "idle";
	private readonly onInboundMessage: CrossSessionServerOptions["onInboundMessage"];
	private server: net.Server | undefined;
	private peerToken = "";
	private readonly idleWaiters = new Set<IdleWaiter>();
	private readonly sockets = new Set<net.Socket>();
	private closed = false;

	constructor(options: CrossSessionServerOptions) {
		this.socketDir = options.socketDir;
		this.sessionId = options.sessionId;
		this.name = options.name;
		this.cwd = options.cwd;
		this.inboundPolicy = options.inboundPolicy;
		this.state = options.initialState ?? "idle";
		this.onInboundMessage = options.onInboundMessage;
		const stem = safeSessionFileStem(options.sessionId);
		this.socketPath = path.join(this.socketDir, `${stem}.sock`);
		this.metaPath = path.join(this.socketDir, `${stem}.meta.json`);
	}

	async start(): Promise<void> {
		const uid = currentUid();
		this.peerToken = ensurePeerToken(this.socketDir, uid);

		// Remove stale socket file if it belongs to us and is not a symlink (lstat catches dangling symlinks).
		let existing: fs.Stats | undefined;
		try {
			existing = fs.lstatSync(this.socketPath);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		if (existing) {
			if (existing.isSymbolicLink() || existing.uid !== uid) {
				throw new Error(`Refusing to replace untrusted socket path "${this.socketPath}"`);
			}
			fs.unlinkSync(this.socketPath);
		}

		const server = net.createServer((socket) => this.handleConnection(socket));
		this.server = server;

		await new Promise<void>((resolve, reject) => {
			const onErr = (err: Error) => {
				server.removeListener("listening", onListen);
				reject(err);
			};
			const onListen = () => {
				server.removeListener("error", onErr);
				resolve();
			};
			server.once("error", onErr);
			server.once("listening", onListen);
			server.listen(this.socketPath);
		});

		fs.chmodSync(this.socketPath, 0o600);
		this.writeMetadata();
	}

	setInboundPolicy(policy: CrossSessionInboundPolicy): void {
		this.inboundPolicy = policy;
		if (!this.closed) this.writeMetadata();
	}

	setName(name: string | undefined): void {
		this.name = name;
		if (!this.closed) this.writeMetadata();
	}

	markBusy(): void {
		this.state = "busy";
		if (!this.closed) this.writeMetadata();
	}

	/** Hooked to `agent_settled`: transitions to idle and wakes all `notify_when_idle` waiters immediately. */
	markIdle(): void {
		this.state = "idle";
		if (!this.closed) this.writeMetadata();
		for (const waiter of this.idleWaiters) {
			this.idleWaiters.delete(waiter);
			clearTimeout(waiter.timer);
			if (!waiter.socket.destroyed) {
				waiter.socket.write(encodeFrame({ kind: "ack", id: waiter.id, status: "idle" }));
			}
		}
	}

	private writeMetadata(): void {
		const meta: SessionAgentMetadata = {
			sessionId: this.sessionId,
			...(this.name ? { name: this.name } : {}),
			cwd: this.cwd,
			pid: process.pid,
			socketPath: this.socketPath,
			state: this.state,
			crossSessionInbound: this.inboundPolicy,
			updatedAt: Date.now(),
		};
		try {
			const existing = fs.lstatSync(this.metaPath);
			if (existing.isSymbolicLink()) {
				throw new Error(`Refusing to overwrite symlinked metadata path "${this.metaPath}"`);
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		atomicWriteFileSync(this.metaPath, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
	}

	private registerIdleWaiter(socket: net.Socket, id: string, maxWaitMs: number): void {
		if (this.state === "idle") {
			if (!socket.destroyed) socket.write(encodeFrame({ kind: "ack", id, status: "idle" }));
			return;
		}
		// An explicit bound check (not Math.min) so the peer-supplied wait is visibly capped; NaN takes the cap.
		const clamped = maxWaitMs < MAX_NOTIFY_IDLE_MS ? Math.max(1, Math.floor(maxWaitMs)) : MAX_NOTIFY_IDLE_MS;
		const waiter: IdleWaiter = {
			socket,
			id,
			timer: setTimeout(() => {
				this.idleWaiters.delete(waiter);
				if (!socket.destroyed) {
					socket.write(encodeFrame({ kind: "ack", id, status: "refused", reason: "Timed out waiting for idle" }));
				}
			}, clamped),
		};
		waiter.timer.unref?.();
		this.idleWaiters.add(waiter);
		socket.once("close", () => {
			if (this.idleWaiters.delete(waiter)) clearTimeout(waiter.timer);
		});
	}

	private handleConnection(socket: net.Socket): void {
		this.sockets.add(socket);
		socket.once("close", () => this.sockets.delete(socket));
		socket.on("error", () => {
			socket.destroy();
		});
		let buffer = "";
		let peer: { fromSessionId: string; fromName?: string; cwd: string } | undefined;

		socket.setEncoding("utf-8");
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			if (Buffer.byteLength(buffer, "utf-8") > MAX_FRAME_BYTES) {
				socket.destroy();
				return;
			}
			while (true) {
				const nl = buffer.indexOf("\n");
				if (nl === -1) break;
				const line = buffer.slice(0, nl).trim();
				buffer = buffer.slice(nl + 1);
				if (line.length === 0) continue;

				const frame = parseFrame(line);
				if (!frame) {
					socket.destroy();
					return;
				}
				if (!peer) {
					if (frame.kind !== "hello" || !verifyPeerToken(frame.token, this.peerToken)) {
						socket.destroy();
						return;
					}
					peer = {
						fromSessionId: frame.fromSessionId,
						...(frame.fromName !== undefined ? { fromName: frame.fromName } : {}),
						cwd: frame.cwd,
					};
					continue;
				}

				switch (frame.kind) {
					case "send": {
						if (this.inboundPolicy === "refuse") {
							socket.write(
								encodeFrame({
									kind: "ack",
									id: frame.id,
									status: "refused",
									reason: "Target session refuses inbound cross-session messages",
								}),
							);
							break;
						}
						const disposition = this.inboundPolicy === "accept" ? "accepted" : "held";
						this.onInboundMessage?.(
							{
								id: frame.id,
								fromSessionId: peer.fromSessionId,
								...(peer.fromName !== undefined ? { fromName: peer.fromName } : {}),
								cwd: peer.cwd,
								text: frame.text,
							},
							disposition,
						);
						socket.write(encodeFrame({ kind: "ack", id: frame.id, status: disposition }));
						if (frame.notifyWhenIdle) {
							this.registerIdleWaiter(socket, frame.id, MAX_NOTIFY_IDLE_MS);
						}
						break;
					}
					case "subscribe_idle":
						this.registerIdleWaiter(socket, frame.id, frame.maxWaitMs);
						break;
					case "hello":
					case "ack":
						break;
				}
			}
		});
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		for (const waiter of this.idleWaiters) {
			clearTimeout(waiter.timer);
		}
		this.idleWaiters.clear();
		for (const socket of this.sockets) socket.destroy();
		this.sockets.clear();
		if (this.server) {
			const srv = this.server;
			this.server = undefined;
			await new Promise<void>((resolve) => srv.close(() => resolve()));
		}
		try {
			if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath);
		} catch {
			// Ignore unlink race.
		}
		try {
			if (fs.existsSync(this.metaPath)) fs.unlinkSync(this.metaPath);
		} catch {
			// Ignore unlink race.
		}
	}
}

export function listActiveAgents(socketDir: string, expectedUid: number = currentUid()): SessionAgentMetadata[] {
	ensureSecureSocketDir(socketDir, expectedUid);
	const resolvedDir = path.resolve(socketDir);
	const agents: SessionAgentMetadata[] = [];
	for (const entry of fs.readdirSync(socketDir)) {
		if (!entry.endsWith(".meta.json")) continue;
		const full = path.join(socketDir, entry);
		try {
			const stat = fs.lstatSync(full);
			if (stat.isSymbolicLink() || stat.uid !== expectedUid) continue;
			const meta = JSON.parse(fs.readFileSync(full, "utf-8")) as SessionAgentMetadata;
			if (!meta || typeof meta.sessionId !== "string" || typeof meta.socketPath !== "string") continue;
			if (!isPidAlive(meta.pid)) continue;
			const resolvedSock = path.resolve(meta.socketPath);
			if (path.dirname(resolvedSock) !== resolvedDir || !path.basename(resolvedSock).endsWith(".sock")) continue;
			const sockStat = fs.lstatSync(resolvedSock);
			if (sockStat.isSymbolicLink() || !sockStat.isSocket() || sockStat.uid !== expectedUid) continue;
			agents.push({ ...meta, socketPath: resolvedSock });
		} catch {
			// Skip unreadable or stale metadata files.
		}
	}
	return agents.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
}

function sendFrameAndAwaitAck(
	socketPath: string,
	hello: Extract<CrossSessionFrame, { kind: "hello" }>,
	request: Extract<CrossSessionFrame, { kind: "send" | "subscribe_idle" }>,
	expectedId: string,
	timeoutMs: number,
	waitForStatus?: CrossSessionAckStatus,
	signal?: AbortSignal,
): Promise<Extract<CrossSessionFrame, { kind: "ack" }>> {
	if (signal?.aborted) {
		return Promise.reject(
			signal.reason instanceof Error ? signal.reason : new Error("Cross-session request aborted"),
		);
	}
	return new Promise((resolve, reject) => {
		const socket = net.createConnection(socketPath);
		let buffer = "";
		let settled = false;

		const cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			socket.destroy();
		};

		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err);
		};

		const succeed = (ack: Extract<CrossSessionFrame, { kind: "ack" }>) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(ack);
		};

		const onAbort = () => {
			fail(signal?.reason instanceof Error ? signal.reason : new Error("Cross-session request aborted"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		const timer = setTimeout(() => {
			fail(new Error(`Cross-session request timed out after ${timeoutMs} ms`));
		}, timeoutMs);
		timer.unref?.();

		socket.setEncoding("utf-8");
		socket.once("error", (err) => fail(err));
		socket.once("close", () => {
			if (!settled) fail(new Error("Peer closed cross-session socket before acknowledging"));
		});
		socket.once("connect", () => {
			socket.write(encodeFrame(hello));
			socket.write(encodeFrame(request));
		});
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			if (Buffer.byteLength(buffer, "utf-8") > MAX_FRAME_BYTES) {
				fail(new Error("Cross-session response exceeded maximum frame size"));
				return;
			}
			while (true) {
				const nl = buffer.indexOf("\n");
				if (nl === -1) break;
				const line = buffer.slice(0, nl).trim();
				buffer = buffer.slice(nl + 1);
				if (line.length === 0) continue;
				const frame = parseFrame(line);
				if (frame && frame.kind === "ack" && frame.id === expectedId) {
					if (waitForStatus && frame.status !== waitForStatus && frame.status !== "refused") {
						continue;
					}
					succeed(frame);
					return;
				}
			}
		});
	});
}

export async function sendCrossSessionMessage(options: {
	socketDir: string;
	targetSessionId: string;
	fromSessionId: string;
	fromName?: string;
	cwd: string;
	text: string;
	notifyWhenIdle?: boolean;
	timeoutMs?: number;
	signal?: AbortSignal;
}): Promise<Extract<CrossSessionFrame, { kind: "ack" }>> {
	const token = ensurePeerToken(options.socketDir);
	const agents = listActiveAgents(options.socketDir);
	const target = agents.find((a) => a.sessionId === options.targetSessionId || a.name === options.targetSessionId);
	if (!target) {
		throw new Error(`No active agent found for "${options.targetSessionId}"`);
	}
	const rawTimeout =
		options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) ? options.timeoutMs : 10_000;
	const id = crypto.randomUUID();
	return sendFrameAndAwaitAck(
		target.socketPath,
		{
			kind: "hello",
			token,
			fromSessionId: options.fromSessionId,
			...(options.fromName ? { fromName: options.fromName } : {}),
			cwd: options.cwd,
		},
		{
			kind: "send",
			id,
			text: options.text,
			...(options.notifyWhenIdle ? { notifyWhenIdle: true } : {}),
		},
		id,
		Math.max(1, Math.floor(rawTimeout)),
		undefined,
		options.signal,
	);
}

export async function subscribeUntilIdle(options: {
	socketDir: string;
	targetSessionId: string;
	fromSessionId: string;
	fromName?: string;
	cwd: string;
	maxWaitMs?: number;
	signal?: AbortSignal;
}): Promise<Extract<CrossSessionFrame, { kind: "ack" }>> {
	const token = ensurePeerToken(options.socketDir);
	const agents = listActiveAgents(options.socketDir);
	const target = agents.find((a) => a.sessionId === options.targetSessionId || a.name === options.targetSessionId);
	if (!target) {
		throw new Error(`No active agent found for "${options.targetSessionId}"`);
	}
	const rawWait =
		options.maxWaitMs !== undefined && Number.isFinite(options.maxWaitMs) ? options.maxWaitMs : MAX_NOTIFY_IDLE_MS;
	const maxWaitMs = Math.max(1, Math.min(Math.floor(rawWait), MAX_NOTIFY_IDLE_MS));
	const id = crypto.randomUUID();
	return sendFrameAndAwaitAck(
		target.socketPath,
		{
			kind: "hello",
			token,
			fromSessionId: options.fromSessionId,
			...(options.fromName ? { fromName: options.fromName } : {}),
			cwd: options.cwd,
		},
		{
			kind: "subscribe_idle",
			id,
			maxWaitMs,
		},
		id,
		maxWaitMs + 5_000,
		"idle",
		options.signal,
	);
}
