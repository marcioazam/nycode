import * as fs from "node:fs";
import * as net from "node:net";
import { type KeyId, matchesKey } from "@nycode/tui";
import { getAgentDir } from "../../config.ts";
import { KeybindingsManager } from "../keybindings/keybindings.ts";
import { removeWorktree } from "../worktree/manager.ts";
import { spawnDetachedBgProcess } from "./daemon.ts";
import { type BgClientFrame, type BgServerFrame, decodeBgServerFrame, encodeBgFrame } from "./protocol.ts";
import {
	type BgSessionMeta,
	deleteBgSessionDir,
	isPidAlive,
	listBgMetas,
	readBgToken,
	releaseSessionLock,
	resolveBgSession,
	writeBgMeta,
} from "./store.ts";

export interface BgAgentInfo extends BgSessionMeta {
	alive: boolean;
	attached: boolean;
}

interface ConnectedSocket {
	socket: net.Socket;
	hello: Extract<BgServerFrame, { kind: "hello" }>;
	send(frame: BgClientFrame): void;
	onFrame(handler: (frame: BgServerFrame) => void): void;
	close(): void;
}

function connectAuthenticated(agentDir: string, meta: BgSessionMeta, timeoutMs = 2000): Promise<ConnectedSocket> {
	const token = readBgToken(agentDir, meta.id);
	if (!token) return Promise.reject(new Error(`Missing auth token for background session ${meta.id}`));
	const sockStat = fs.lstatSync(meta.socketPath, { throwIfNoEntry: false });
	if (!sockStat || !sockStat.isSocket()) {
		return Promise.reject(new Error(`Control socket unavailable for background session ${meta.id}`));
	}

	return new Promise<ConnectedSocket>((resolve, reject) => {
		const socket = net.createConnection(meta.socketPath);
		socket.setEncoding("utf8");
		let buffer = "";
		let settled = false;
		const listeners: Array<(frame: BgServerFrame) => void> = [];

		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				socket.destroy();
				reject(new Error(`Timed out connecting to background session ${meta.id}`));
			}
		}, timeoutMs);
		timer.unref?.();

		const send = (frame: BgClientFrame) => {
			if (!socket.destroyed) socket.write(encodeBgFrame(frame));
		};

		socket.once("connect", () => {
			send({ kind: "auth", token });
		});

		socket.on("data", (chunk: string) => {
			buffer += chunk;
			if (Buffer.byteLength(buffer, "utf8") > 1024 * 1024) {
				clearTimeout(timer);
				socket.destroy();
				if (!settled) {
					settled = true;
					reject(new Error(`Oversized control frame from background session ${meta.id}`));
				}
				return;
			}
			let nl = buffer.indexOf("\n");
			while (nl >= 0) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				const frame = decodeBgServerFrame(line);
				if (frame) {
					if (!settled) {
						if (frame.kind === "hello") {
							settled = true;
							clearTimeout(timer);
							resolve({
								socket,
								hello: frame,
								send,
								onFrame: (fn) => listeners.push(fn),
								close: () => socket.end(),
							});
						} else if (frame.kind === "error") {
							settled = true;
							clearTimeout(timer);
							socket.destroy();
							reject(new Error(frame.message));
						}
					} else {
						for (const fn of listeners) fn(frame);
					}
				}
				nl = buffer.indexOf("\n");
			}
		});

		socket.once("error", (error) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				reject(error);
			}
		});
	});
}

/** Verifies live PID + socket reachability, marking crashed sessions as `exited` in `meta.json`. */
export async function probeBgSession(agentDir: string, meta: BgSessionMeta): Promise<BgAgentInfo> {
	const alive = isPidAlive(meta.pid);
	if (!alive) {
		if (meta.status === "running") {
			const updated: BgSessionMeta = { ...meta, status: "exited" };
			writeBgMeta(agentDir, updated);
			releaseSessionLock(meta.sessionFile, meta.pid);
			return { ...updated, alive: false, attached: false };
		}
		return { ...meta, alive: false, attached: false };
	}

	try {
		const conn = await connectAuthenticated(agentDir, meta, 1000);
		const attached = conn.hello.attached;
		conn.close();
		return { ...meta, status: conn.hello.status, alive: true, attached };
	} catch {
		return { ...meta, alive: meta.status === "running", attached: false };
	}
}

export async function listBgAgents(
	opts: { agentDir?: string; filter?: "all" | "running" } = {},
): Promise<BgAgentInfo[]> {
	const agentDir = opts.agentDir ?? getAgentDir();
	const metas = listBgMetas(agentDir);
	const probed = await Promise.all(metas.map((meta) => probeBgSession(agentDir, meta)));
	if (opts.filter === "running") {
		return probed.filter((item) => item.status === "running" && item.alive);
	}
	return probed;
}

export interface AttachBgOptions {
	agentDir?: string;
	target: string;
	input?: NodeJS.ReadableStream;
	output?: { write(chunk: string): unknown };
	detachKey?: KeyId;
	signal?: AbortSignal;
}

export type AttachBgResult =
	| { kind: "detached" }
	| { kind: "stopped"; reason: string }
	| { kind: "rejected"; reason: string }
	| { kind: "error"; error: string };

function isDetachKeyChunk(chunk: string, detachKey: KeyId): boolean {
	if (detachKey === "ctrl+]" && chunk === "\x1d") return true;
	return matchesKey(chunk, detachKey);
}

/** Attaches an interactive terminal stream to a live `--bg` session with configurable `app.bg.detach` key. */
export async function attachBgSession(opts: AttachBgOptions): Promise<AttachBgResult> {
	if (opts.signal?.aborted) return { kind: "detached" };
	const agentDir = opts.agentDir ?? getAgentDir();
	const meta = resolveBgSession(agentDir, opts.target);
	if (!meta) return { kind: "error", error: `Background session not found: "${opts.target}"` };

	const detachKey: KeyId =
		opts.detachKey ?? KeybindingsManager.create(agentDir).getKeys("app.bg.detach")[0] ?? "ctrl+]";

	let conn: ConnectedSocket;
	try {
		conn = await connectAuthenticated(agentDir, meta);
	} catch (error) {
		return { kind: "error", error: error instanceof Error ? error.message : String(error) };
	}
	if (opts.signal?.aborted) {
		conn.close();
		return { kind: "detached" };
	}

	return new Promise<AttachBgResult>((resolve) => {
		let done = false;
		const finish = (result: AttachBgResult) => {
			if (done) return;
			done = true;
			opts.input?.off?.("data", onInputData);
			opts.signal?.removeEventListener("abort", onAbort);
			conn.close();
			resolve(result);
		};

		const onInputData = (raw: Buffer | string) => {
			const text = typeof raw === "string" ? raw : raw.toString("utf8");
			if (isDetachKeyChunk(text, detachKey)) {
				conn.send({ kind: "detach" });
				finish({ kind: "detached" });
				return;
			}
			conn.send({ kind: "input", data: text });
		};

		const onAbort = () => {
			conn.send({ kind: "detach" });
			finish({ kind: "detached" });
		};

		conn.onFrame((frame) => {
			switch (frame.kind) {
				case "attached":
					if (frame.backlog) opts.output?.write(frame.backlog);
					opts.input?.on("data", onInputData);
					break;
				case "attach_rejected":
					finish({ kind: "rejected", reason: frame.reason });
					break;
				case "output":
					opts.output?.write(frame.data);
					break;
				case "stopped":
					finish({ kind: "stopped", reason: frame.reason });
					break;
				case "error":
					finish({ kind: "error", error: frame.message });
					break;
				default:
					break;
			}
		});

		conn.socket.once("close", () => finish({ kind: "detached" }));
		opts.signal?.addEventListener("abort", onAbort, { once: true });
		conn.send({ kind: "attach" });
	});
}

export async function readBgLogs(opts: {
	agentDir?: string;
	target: string;
	lines?: number;
	follow?: boolean;
	output?: (chunk: string) => void;
	signal?: AbortSignal;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
	const agentDir = opts.agentDir ?? getAgentDir();
	const meta = resolveBgSession(agentDir, opts.target);
	if (!meta) return { ok: false, error: `Background session not found: "${opts.target}"` };

	const logStat = fs.lstatSync(meta.logPath, { throwIfNoEntry: false });
	if (logStat && (logStat.isSymbolicLink() || !logStat.isFile())) {
		return { ok: false, error: `Refusing to read non-regular log file for background session "${meta.id}"` };
	}
	const raw = logStat ? fs.readFileSync(meta.logPath, "utf8") : "";
	const maxLines = opts.lines ?? 100;
	const allLines = raw.length > 0 ? raw.split(/\r?\n/) : [];
	const initial = maxLines <= 0 ? "" : allLines.slice(-maxLines).join("\n");
	if (initial && opts.output) opts.output(initial);

	if (!opts.follow || opts.signal?.aborted) return { ok: true, text: initial };

	let streamed = initial;
	try {
		const conn = await connectAuthenticated(agentDir, meta);
		if (opts.signal?.aborted) {
			conn.close();
			return { ok: true, text: streamed };
		}
		await new Promise<void>((resolve) => {
			const finish = () => {
				opts.signal?.removeEventListener("abort", finish);
				conn.close();
				resolve();
			};
			conn.onFrame((frame) => {
				if (frame.kind === "output") {
					streamed += frame.data;
					opts.output?.(frame.data);
				} else if (frame.kind === "stopped" || frame.kind === "error") {
					finish();
				}
			});
			conn.socket.once("close", finish);
			opts.signal?.addEventListener("abort", finish, { once: true });
			conn.send({ kind: "logs_subscribe" });
		});
	} catch {
		// Session already stopped; initial log tail is still returned
	}
	return { ok: true, text: streamed };
}

/** Stops a running background session while preserving its transcript JSONL for future resume. */
export async function stopBgSession(opts: {
	agentDir?: string;
	target: string;
	force?: boolean;
	timeoutMs?: number;
}): Promise<{ ok: true; meta: BgSessionMeta } | { ok: false; error: string }> {
	const agentDir = opts.agentDir ?? getAgentDir();
	const meta = resolveBgSession(agentDir, opts.target);
	if (!meta) return { ok: false, error: `Background session not found: "${opts.target}"` };

	const stopTimeoutMs = opts.timeoutMs ?? 3000;
	try {
		const conn = await connectAuthenticated(agentDir, meta, 1500);
		await new Promise<void>((resolve, reject) => {
			let done = false;
			const timer = setTimeout(() => {
				if (done) return;
				done = true;
				conn.close();
				reject(new Error(`Timed out waiting for background session ${meta.id} to stop`));
			}, stopTimeoutMs);
			timer.unref?.();
			const finish = () => {
				if (done) return;
				done = true;
				clearTimeout(timer);
				conn.close();
				resolve();
			};
			conn.onFrame((frame) => {
				if (frame.kind === "stopped") finish();
			});
			conn.socket.once("close", finish);
			conn.send({ kind: "stop", force: opts.force === true });
		});
	} catch {
		if (isPidAlive(meta.pid) && meta.pid !== process.pid) {
			try {
				process.kill(meta.pid, opts.force ? "SIGKILL" : "SIGTERM");
			} catch {
				// Already exited
			}
		}
		releaseSessionLock(meta.sessionFile, meta.pid);
	}

	const updated: BgSessionMeta = { ...meta, status: "stopped" };
	writeBgMeta(agentDir, updated);
	return { ok: true, meta: updated };
}

/** Removes a background session entry and associated worktree while preserving its transcript JSONL. */
export async function removeBgSession(opts: {
	agentDir?: string;
	target: string;
	force?: boolean;
}): Promise<{ ok: true; worktreeRemoved: boolean } | { ok: false; error: string }> {
	const agentDir = opts.agentDir ?? getAgentDir();
	const meta = resolveBgSession(agentDir, opts.target);
	if (!meta) return { ok: false, error: `Background session not found: "${opts.target}"` };

	const info = await probeBgSession(agentDir, meta);
	if (info.status === "running" && info.alive) {
		if (!opts.force) {
			return {
				ok: false,
				error: `Background session "${meta.id}" is still running; stop it first or pass --force.`,
			};
		}
		await stopBgSession({ agentDir, target: meta.id, force: true });
	}

	let worktreeRemoved = false;
	if (meta.worktree) {
		const res = await removeWorktree({
			repoCwd: meta.worktree.repoRoot,
			worktree: {
				dir: meta.worktree.dir,
				branch: meta.worktree.branch,
				baseSha: meta.worktree.baseSha ?? "",
			},
			force: opts.force === true,
			deleteBranch: true,
		});
		if (res.kind === "dirty") {
			return {
				ok: false,
				error: `Worktree "${meta.worktree.dir}" has uncommitted changes; pass --force to remove.`,
			};
		}
		worktreeRemoved = res.kind === "removed";
	}

	releaseSessionLock(meta.sessionFile, meta.pid);
	deleteBgSessionDir(agentDir, meta.id);
	return { ok: true, worktreeRemoved };
}

export interface RespawnBgOptions {
	agentDir?: string;
	target?: string;
	all?: boolean;
	command?: string;
	version?: string;
	spawner?: (
		meta: BgSessionMeta,
	) => Promise<{ ok: true; pid: number; version?: string } | { ok: false; error: string }>;
}

/** Restarts one or all background sessions on the current binary while keeping sessionId, sessionFile, cwd, and worktree. */
export async function respawnBgSession(
	opts: RespawnBgOptions,
): Promise<{ ok: true; respawned: BgSessionMeta[] } | { ok: false; error: string }> {
	const agentDir = opts.agentDir ?? getAgentDir();
	let targets: BgSessionMeta[];
	if (opts.all) {
		targets = listBgMetas(agentDir);
	} else if (opts.target) {
		const found = resolveBgSession(agentDir, opts.target);
		if (!found) return { ok: false, error: `Background session not found: "${opts.target}"` };
		targets = [found];
	} else {
		return { ok: false, error: "Specify a session id/name or pass --all" };
	}

	const respawned: BgSessionMeta[] = [];
	for (const meta of targets) {
		if (meta.status === "running" && isPidAlive(meta.pid)) {
			await stopBgSession({ agentDir, target: meta.id });
		}
		if (opts.spawner) {
			const res = await opts.spawner(meta);
			if (!res.ok) return { ok: false, error: res.error };
			const updated: BgSessionMeta = {
				...meta,
				pid: res.pid,
				version: res.version ?? opts.version ?? meta.version,
				status: "running",
				startedAt: Date.now(),
			};
			writeBgMeta(agentDir, updated);
			respawned.push(updated);
		} else {
			const cmd = opts.command ?? process.execPath;
			const spawnArgs = [process.argv[1] ?? "", "--bg", "--session", meta.sessionFile].filter(Boolean);
			const spawned = spawnDetachedBgProcess({ command: cmd, args: spawnArgs, cwd: meta.worktree?.dir ?? meta.cwd });
			if (spawned.kind === "error") return { ok: false, error: spawned.error };
			const updated: BgSessionMeta = {
				...meta,
				pid: spawned.pid,
				version: opts.version ?? meta.version,
				status: "running",
				startedAt: Date.now(),
			};
			writeBgMeta(agentDir, updated);
			respawned.push(updated);
		}
	}
	return { ok: true, respawned };
}

export type BgCliSubcommand = "agents" | "attach" | "logs" | "stop" | "kill" | "rm" | "respawn";

/** Root CLI dispatcher for `nycode agents|attach|logs|stop|kill|rm|respawn`. */
export async function runBgCliCommand(
	subcommand: BgCliSubcommand,
	args: readonly string[],
	opts: { agentDir?: string; stdout?: (text: string) => void; stderr?: (text: string) => void } = {},
): Promise<number> {
	const agentDir = opts.agentDir ?? getAgentDir();
	const out = opts.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
	const err = opts.stderr ?? ((text: string) => process.stderr.write(`${text}\n`));

	switch (subcommand) {
		case "agents": {
			const filter = args.includes("--running") ? "running" : "all";
			const items = await listBgAgents({ agentDir, filter });
			if (args.includes("--json")) {
				out(JSON.stringify(items, null, 2));
			} else if (items.length === 0) {
				out("No background sessions.");
			} else {
				for (const item of items) {
					out(`${item.id}\t${item.status}\tpid=${item.pid}\t${item.name ?? item.sessionId}\t${item.cwd}`);
				}
			}
			return 0;
		}
		case "attach": {
			const target = args.find((a) => !a.startsWith("-"));
			if (!target) {
				err("Usage: nycode attach <id|name>");
				return 1;
			}
			const res = await attachBgSession({ agentDir, target, input: process.stdin, output: process.stdout });
			if (res.kind === "error") {
				err(res.error);
				return 1;
			}
			if (res.kind === "rejected") {
				err(res.reason);
				return 1;
			}
			return 0;
		}
		case "logs": {
			let target: string | undefined;
			let lines = 100;
			let follow = false;
			for (let i = 0; i < args.length; i++) {
				const arg = args[i];
				if (arg === undefined) continue;
				if (arg === "-f" || arg === "--follow") {
					follow = true;
				} else if (arg === "-n") {
					const next = args[++i];
					if (next !== undefined) {
						const parsed = Number(next);
						lines = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 100;
					}
				} else if (arg.startsWith("-n=")) {
					const parsed = Number(arg.slice(3));
					lines = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 100;
				} else if (!arg.startsWith("-") && target === undefined) {
					target = arg;
				}
			}
			if (!target) {
				err("Usage: nycode logs <id|name> [-f|--follow] [-n <lines>]");
				return 1;
			}
			const res = await readBgLogs({ agentDir, target, lines, follow, output: out });
			if (!res.ok) {
				err(res.error);
				return 1;
			}
			return 0;
		}
		case "stop":
		case "kill": {
			const target = args.find((a) => !a.startsWith("-"));
			if (!target) {
				err(`Usage: nycode ${subcommand} <id|name>`);
				return 1;
			}
			const res = await stopBgSession({
				agentDir,
				target,
				force: subcommand === "kill" || args.includes("--force"),
			});
			if (!res.ok) {
				err(res.error);
				return 1;
			}
			out(`Stopped background session ${res.meta.id} (transcript preserved at ${res.meta.sessionFile}).`);
			return 0;
		}
		case "rm": {
			const target = args.find((a) => !a.startsWith("-"));
			if (!target) {
				err("Usage: nycode rm <id|name> [--force]");
				return 1;
			}
			const res = await removeBgSession({ agentDir, target, force: args.includes("--force") });
			if (!res.ok) {
				err(res.error);
				return 1;
			}
			out(`Removed background session ${target}.`);
			return 0;
		}
		case "respawn": {
			const all = args.includes("--all");
			const target = args.find((a) => !a.startsWith("-"));
			const res = await respawnBgSession({
				agentDir,
				...(target !== undefined ? { target } : {}),
				all,
			});
			if (!res.ok) {
				err(res.error);
				return 1;
			}
			out(`Respawned ${res.respawned.length} background session(s).`);
			return 0;
		}
	}
}
