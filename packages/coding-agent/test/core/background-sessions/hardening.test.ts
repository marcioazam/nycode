import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	attachBgSession,
	readBgLogs,
	runBgCliCommand,
	stopBgSession,
} from "../../../src/core/background-sessions/client.ts";
import { BgDaemonServer } from "../../../src/core/background-sessions/daemon.ts";
import {
	type BgClientFrame,
	type BgServerFrame,
	decodeBgClientFrame,
	decodeBgServerFrame,
	encodeBgFrame,
} from "../../../src/core/background-sessions/protocol.ts";
import {
	initBgSessionDir,
	readBgMeta,
	readSessionLock,
	writeBgMeta,
} from "../../../src/core/background-sessions/store.ts";

let root: string;
let agentDir: string;
let sessionFile: string;
let activeDaemons: BgDaemonServer[] = [];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "nyc-bgh-"));
	agentDir = join(root, "ag");
	mkdirSync(agentDir, { recursive: true });
	sessionFile = join(root, "s.jsonl");
	writeFileSync(sessionFile, '{"type":"session","id":"s1"}\n', "utf8");
	activeDaemons = [];
});

afterEach(async () => {
	for (const d of activeDaemons) {
		await d.stop("cleanup").catch(() => {});
	}
	activeDaemons = [];
	rmSync(root, { recursive: true, force: true });
});

describe("Background sessions hardening (U01-RA-005..007)", () => {
	it("U01-RA-005: daemon rejects oversized frames, survives onStopRequested rejection, preserves UTF-8 backlog, and releases lock on listen failure", async () => {
		const daemon = new BgDaemonServer({
			agentDir,
			id: "bg-h1",
			sessionId: "s1",
			sessionFile,
			cwd: root,
			version: "1.0.0",
			onStopRequested: async () => {
				throw new Error("stop hook boom");
			},
		});
		activeDaemons.push(daemon);
		const meta = await daemon.start();

		// Oversized line without newline must close socket with an error frame
		const closedWithError = await new Promise<boolean>((resolve) => {
			const sock = net.createConnection(meta.socketPath);
			let seenError = false;
			sock.setEncoding("utf8");
			sock.on("data", (chunk: string) => {
				if (chunk.includes('"kind":"error"')) seenError = true;
			});
			sock.once("close", () => resolve(seenError));
			sock.once("connect", () => {
				sock.write("A".repeat(1024 * 1024 + 128));
			});
		});
		expect(closedWithError).toBe(true);

		// Multi-byte UTF-8 backlog trimming must never produce replacement characters or exceed 64 KiB
		const emojiChunk = "\u{1F600}".repeat(20_000); // 80_000 bytes
		daemon.writeOutput(emojiChunk);
		const attachedOutput: string[] = [];
		const abort = new AbortController();
		const attachPromise = attachBgSession({
			agentDir,
			target: "bg-h1",
			output: {
				write: (chunk) => {
					attachedOutput.push(chunk);
					abort.abort();
				},
			},
			signal: abort.signal,
		});
		await attachPromise;
		const backlog = attachedOutput.join("");
		expect(Buffer.byteLength(backlog, "utf8")).toBeLessThanOrEqual(64 * 1024);
		expect(backlog.includes("\uFFFD")).toBe(false);

		// Rejection in onStopRequested must send an error frame rather than causing unhandledRejection
		const stopErr = await new Promise<string>((resolve) => {
			const sock = net.createConnection(meta.socketPath);
			const { token } = initBgSessionDir(agentDir, "bg-h1");
			let buf = "";
			sock.setEncoding("utf8");
			sock.once("connect", () => sock.write(encodeBgFrame({ kind: "auth", token })));
			sock.on("data", (chunk: string) => {
				buf += chunk;
				for (const line of buf.split("\n")) {
					const f = decodeBgServerFrame(line);
					if (f?.kind === "hello") sock.write(encodeBgFrame({ kind: "stop", force: false }));
					if (f?.kind === "error") {
						sock.destroy();
						resolve(f.message);
					}
				}
			});
		});
		expect(stopErr).toContain("stop hook boom");

		// Failed listen (path too long / invalid) must release the acquired session lock
		const badSessionFile = join(root, "s2.jsonl");
		writeFileSync(badSessionFile, "{}\n", "utf8");
		const failingDaemon = new BgDaemonServer({
			agentDir,
			id: "bg-h2",
			sessionId: "s2",
			sessionFile: badSessionFile,
			cwd: root,
			version: "1.0.0",
		});
		(failingDaemon.meta as { socketPath: string }).socketPath = join(
			dirname(failingDaemon.meta.socketPath),
			`${"x".repeat(150)}.sock`,
		);
		await expect(failingDaemon.start()).rejects.toThrow();
		expect(readSessionLock(badSessionFile)).toBeUndefined();
	});

	it("U01-RA-006: store rejects symlink meta.json, loose/empty token files, and incomplete meta.json", () => {
		const { paths } = initBgSessionDir(agentDir, "bg-s1");

		// Symlink meta.json must be refused
		const outside = join(root, "outside.json");
		symlinkSync(outside, paths.metaPath);
		expect(() =>
			writeBgMeta(agentDir, {
				id: "bg-s1",
				sessionId: "s1",
				sessionFile,
				pid: process.pid,
				version: "1.0.0",
				cwd: root,
				socketPath: paths.socketPath,
				logPath: paths.logPath,
				startedAt: Date.now(),
				status: "running",
			}),
		).toThrow(/symlink/i);
		rmSync(paths.metaPath, { force: true });

		// Incomplete meta.json must return undefined instead of unsafe partial cast
		writeFileSync(paths.metaPath, JSON.stringify({ id: "bg-s1", sessionId: "s1", pid: 123 }), {
			encoding: "utf8",
			mode: 0o600,
		});
		expect(readBgMeta(agentDir, "bg-s1")).toBeUndefined();

		// Empty token file must be rejected
		writeFileSync(paths.tokenPath, "   \n", { encoding: "utf8", mode: 0o600 });
		expect(() => initBgSessionDir(agentDir, "bg-s1")).toThrow(/empty/i);

		// World-readable token file must be rejected on POSIX
		if (process.platform !== "win32") {
			writeFileSync(paths.tokenPath, "deadbeef\n", { encoding: "utf8", mode: 0o644 });
			chmodSync(paths.tokenPath, 0o644);
			expect(() => initBgSessionDir(agentDir, "bg-s1")).toThrow(/permissions/i);
		}
	});

	it("U01-RA-007: client enforces lines<=0, rejects symlink logs, honors pre-aborted signal, times out wedged stop, and parses logs -n before target", async () => {
		const { paths } = initBgSessionDir(agentDir, "bg-c1");
		writeFileSync(paths.logPath, "line1\nline2\nline3\n", { encoding: "utf8", mode: 0o600 });
		writeBgMeta(agentDir, {
			id: "bg-c1",
			sessionId: "s1",
			sessionFile,
			pid: 999_999,
			version: "1.0.0",
			cwd: root,
			socketPath: paths.socketPath,
			logPath: paths.logPath,
			startedAt: Date.now(),
			status: "stopped",
		});

		// lines <= 0 returns empty string instead of entire log
		const zeroRes = await readBgLogs({ agentDir, target: "bg-c1", lines: 0 });
		expect(zeroRes).toEqual({ ok: true, text: "" });

		// CLI `logs -n 2 bg-c1` must not treat "2" as target
		const out: string[] = [];
		const code = await runBgCliCommand("logs", ["-n", "2", "bg-c1"], {
			agentDir,
			stdout: (s) => out.push(s),
		});
		expect(code).toBe(0);
		expect(out.join("\n")).toContain("line3");

		// Pre-aborted signal on attachBgSession resolves immediately without connecting
		const preAborted = new AbortController();
		preAborted.abort();
		const attachRes = await attachBgSession({ agentDir, target: "bg-c1", signal: preAborted.signal });
		expect(attachRes).toEqual({ kind: "detached" });

		// Symlink logPath must be rejected
		const secret = join(root, "secret.txt");
		writeFileSync(secret, "top-secret", "utf8");
		rmSync(paths.logPath, { force: true });
		symlinkSync(secret, paths.logPath);
		const symRes = await readBgLogs({ agentDir, target: "bg-c1" });
		expect(symRes.ok).toBe(false);

		// Wedged daemon that never replies to "stop" must time out instead of hanging forever
		const { paths: wedgedPaths, token: wedgedToken } = initBgSessionDir(agentDir, "bg-wedged");
		const wedgedServer = net.createServer((socket) => {
			socket.setEncoding("utf8");
			socket.on("data", (data: string) => {
				if (data.includes(`"token":"${wedgedToken}"`)) {
					socket.write(
						encodeBgFrame({
							kind: "hello",
							id: "bg-wedged",
							pid: 999_999,
							status: "running",
							attached: false,
						}),
					);
				}
				// Intentionally ignore "stop" frames to simulate a wedged daemon.
			});
		});
		await new Promise<void>((resolve) => wedgedServer.listen(wedgedPaths.socketPath, () => resolve()));
		try {
			writeBgMeta(agentDir, {
				id: "bg-wedged",
				sessionId: "sw",
				sessionFile: join(root, "sw.jsonl"),
				pid: 999_999,
				version: "1.0.0",
				cwd: root,
				socketPath: wedgedPaths.socketPath,
				logPath: wedgedPaths.logPath,
				startedAt: Date.now(),
				status: "running",
			});
			const stopRes = await stopBgSession({ agentDir, target: "bg-wedged", timeoutMs: 120 });
			expect(stopRes.ok).toBe(true);
		} finally {
			await new Promise<void>((resolve) => wedgedServer.close(() => resolve()));
		}
	});

	it("property: protocol encodeBgFrame/decodeBgClientFrame/decodeBgServerFrame roundtrip and never throw on arbitrary strings", () => {
		const clientFrameArb: fc.Arbitrary<BgClientFrame> = fc.oneof(
			fc.record({ kind: fc.constant("auth" as const), token: fc.string() }),
			fc.constant({ kind: "attach" as const }),
			fc.constant({ kind: "detach" as const }),
			fc.record({ kind: fc.constant("input" as const), data: fc.string() }),
			fc.record({
				kind: fc.constant("resize" as const),
				cols: fc.integer({ min: 1, max: 500 }),
				rows: fc.integer({ min: 1, max: 200 }),
			}),
			fc.constant({ kind: "logs_subscribe" as const }),
			fc.record({ kind: fc.constant("stop" as const), force: fc.boolean() }),
			fc.constant({ kind: "status" as const }),
		);
		const statusArb = fc.constantFrom("running" as const, "stopped" as const, "exited" as const);
		const serverFrameArb: fc.Arbitrary<BgServerFrame> = fc.oneof(
			fc.record({
				kind: fc.constant("hello" as const),
				id: fc.string(),
				pid: fc.integer({ min: 1, max: 100000 }),
				status: statusArb,
				attached: fc.boolean(),
			}),
			fc.record({ kind: fc.constant("attached" as const), id: fc.string(), backlog: fc.string() }),
			fc.record({ kind: fc.constant("attach_rejected" as const), reason: fc.string() }),
			fc.record({ kind: fc.constant("output" as const), data: fc.string() }),
			fc.record({ kind: fc.constant("stopped" as const), reason: fc.string() }),
			fc.record({ kind: fc.constant("error" as const), message: fc.string() }),
		);

		fc.assert(
			fc.property(clientFrameArb, (frame) => {
				expect(decodeBgClientFrame(encodeBgFrame(frame))).toEqual(frame);
			}),
			{ numRuns: 50 },
		);
		fc.assert(
			fc.property(serverFrameArb, (frame) => {
				expect(decodeBgServerFrame(encodeBgFrame(frame))).toEqual(frame);
			}),
			{ numRuns: 50 },
		);
		fc.assert(
			fc.property(fc.string(), (raw) => {
				expect(() => decodeBgClientFrame(raw)).not.toThrow();
				expect(() => decodeBgServerFrame(raw)).not.toThrow();
			}),
			{ numRuns: 100 },
		);
	});
});
