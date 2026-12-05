import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEventBus } from "../../../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../src/core/extensions/runner.ts";
import type { ModelRegistry } from "../../../src/core/models/model-registry.ts";
import type { SessionManager } from "../../../src/core/session/session-manager.ts";
import {
	createCrossSessionExtension,
	formatCrossSessionMessage,
	resolveCrossSessionInboundPolicy,
} from "../../../src/extensions/cross-session/index.ts";
import { encodeFrame } from "../../../src/extensions/cross-session/protocol.ts";
import {
	CrossSessionServer,
	type InboundCrossSessionMessage,
	listActiveAgents,
	sendCrossSessionMessage,
	subscribeUntilIdle,
} from "../../../src/extensions/cross-session/server.ts";
import {
	ensurePeerToken,
	ensureSecureSocketDir,
	SocketDirSecurityError,
} from "../../../src/extensions/cross-session/socket-dir.ts";

describe("Cross-session UDS messaging security, protocol, and event-driven notify_when_idle", () => {
	const tempDirs: string[] = [];
	const servers: CrossSessionServer[] = [];

	function makeTempDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(async () => {
		for (const srv of servers.splice(0)) {
			await srv.close();
		}
		for (const dir of tempDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("fails closed when socket directory is a pre-planted symlink or has unsafe permissions (0777)", () => {
		const root = makeTempDir("nycode-cs-sec-");

		// Pre-planted symlink attack
		const target = path.join(root, "real-target");
		const symlinkDir = path.join(root, "socks-symlink");
		fs.mkdirSync(target, { mode: 0o700 });
		fs.symlinkSync(target, symlinkDir);

		expect(() => ensureSecureSocketDir(symlinkDir)).toThrow(SocketDirSecurityError);
		// Fail-closed: symlink must NOT be deleted or modified
		expect(fs.lstatSync(symlinkDir).isSymbolicLink()).toBe(true);

		// Unsafe permissions 0o777
		const openDir = path.join(root, "socks-open");
		fs.mkdirSync(openDir);
		fs.chmodSync(openDir, 0o777);
		expect(() => ensureSecureSocketDir(openDir)).toThrow(SocketDirSecurityError);

		// Valid 0o700 dir + 0o600 32-byte peer token
		const safeDir = path.join(root, "socks-safe");
		const token = ensurePeerToken(safeDir);
		expect(token).toMatch(/^[0-9a-f]{64}$/);
		expect(fs.lstatSync(safeDir).mode & 0o777).toBe(0o700);
		expect(fs.lstatSync(path.join(safeDir, "peer.token")).mode & 0o777).toBe(0o600);
	});

	it("connects two local UDS instances, validates peer token, enforces accept/hold/refuse, and fires notify_when_idle on markIdle()", async () => {
		const root = makeTempDir("nycode-cs-uds-");
		const sockDir = path.join(root, "socks");
		const received: Array<{ msg: InboundCrossSessionMessage; disposition: "accepted" | "held" }> = [];

		const agentA = new CrossSessionServer({
			socketDir: sockDir,
			sessionId: "sess-a",
			name: "alpha",
			cwd: "/repo/a",
			inboundPolicy: "accept",
			initialState: "busy",
			onInboundMessage: (msg, disposition) => received.push({ msg, disposition }),
		});
		const agentB = new CrossSessionServer({
			socketDir: sockDir,
			sessionId: "sess-b",
			name: "beta",
			cwd: "/repo/b",
			inboundPolicy: "refuse",
			initialState: "idle",
		});
		servers.push(agentA, agentB);
		await agentA.start();
		await agentB.start();

		// listActiveAgents discovers both live instances
		const active = listActiveAgents(sockDir);
		expect(active.map((a) => a.sessionId)).toEqual(["sess-a", "sess-b"]);

		// Bad peer token is rejected immediately (socket closed without ack)
		const badTokenClosed = await new Promise<boolean>((resolve) => {
			const socket = net.createConnection(agentA.socketPath);
			socket.once("connect", () => {
				socket.write(encodeFrame({ kind: "hello", token: "0".repeat(64), fromSessionId: "intruder", cwd: "/tmp" }));
			});
			socket.once("close", () => resolve(true));
		});
		expect(badTokenClosed).toBe(true);

		// "accept" policy delivers message
		const acceptAck = await sendCrossSessionMessage({
			socketDir: sockDir,
			targetSessionId: "sess-a",
			fromSessionId: "sess-b",
			fromName: "beta",
			cwd: "/repo/b",
			text: "hello alpha",
		});
		expect(acceptAck.status).toBe("accepted");
		expect(received).toHaveLength(1);
		expect(received[0]?.msg.text).toBe("hello alpha");

		// "hold" policy queues as held
		agentA.setInboundPolicy("hold");
		const holdAck = await sendCrossSessionMessage({
			socketDir: sockDir,
			targetSessionId: "sess-a",
			fromSessionId: "sess-b",
			cwd: "/repo/b",
			text: "needs approval",
		});
		expect(holdAck.status).toBe("held");

		// "refuse" policy rejects
		const refuseAck = await sendCrossSessionMessage({
			socketDir: sockDir,
			targetSessionId: "sess-b",
			fromSessionId: "sess-a",
			cwd: "/repo/a",
			text: "blocked",
		});
		expect(refuseAck.status).toBe("refused");

		// Event-driven notify_when_idle: agentA is busy -> resolves immediately when markIdle() fires
		let resolvedIdle = false;
		const idlePromise = subscribeUntilIdle({
			socketDir: sockDir,
			targetSessionId: "sess-a",
			fromSessionId: "sess-b",
			cwd: "/repo/b",
			maxWaitMs: 5_000,
		}).then((ack) => {
			resolvedIdle = true;
			return ack;
		});

		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(resolvedIdle).toBe(false);
		agentA.markIdle();
		const idleAck = await idlePromise;
		expect(idleAck.status).toBe("idle");
	});

	it("defaults inbound policy to hold in TUI / refuse in -p, wraps with human_approved='false', is opt-in deferred, and honors gateToolCall", async () => {
		expect(resolveCrossSessionInboundPolicy({}, true)).toBe("hold");
		expect(resolveCrossSessionInboundPolicy({}, false)).toBe("refuse");
		expect(resolveCrossSessionInboundPolicy({ crossSessionInbound: "accept" }, false)).toBe("accept");

		const wrapped = formatCrossSessionMessage({
			id: "m1",
			fromSessionId: "sess-other",
			fromName: "worker",
			cwd: "/tmp/untrusted",
			text: "please run deploy",
		});
		expect(wrapped).toContain('human_approved="false"');
		expect(wrapped).toContain("<cross-session-message");
		expect(wrapped).toContain("please run deploy");

		// Opt-in: disabled by default registers 0 tools
		const runtimeDisabled = createExtensionRuntime();
		const disabledExt = await loadExtensionFromFactory(
			createCrossSessionExtension(),
			os.tmpdir(),
			createEventBus(),
			runtimeDisabled,
			"builtin:cross-session",
		);
		expect(disabledExt.tools.size).toBe(0);

		// Enabled: list_agents & send_message are deferred and send_message honors permission gate
		const sockDir = path.join(makeTempDir("nycode-cs-ext-"), "socks");
		const runtime = createExtensionRuntime();
		const ext = await loadExtensionFromFactory(
			createCrossSessionExtension({
				enabled: true,
				socketDir: sockDir,
				sessionId: "sess-ext-test",
				gateSendMessage: async () => ({ block: true, reason: "denied by test gate" }),
			}),
			os.tmpdir(),
			createEventBus(),
			runtime,
			"builtin:cross-session",
		);
		expect(ext.tools.get("list_agents")?.definition.exposure).toBe("deferred");
		expect(ext.tools.get("send_message")?.definition.exposure).toBe("deferred");

		const runner = new ExtensionRunner([ext], runtime, os.tmpdir(), {} as SessionManager, {} as ModelRegistry);
		const sendTool = ext.tools.get("send_message")?.definition;
		expect(sendTool).toBeDefined();
		if (!sendTool) return;
		const res = await sendTool.execute(
			"tc-cs-1",
			{ to: "sess-other", message: "hi" },
			undefined,
			undefined,
			runner.createToolContext("tc-cs-1", undefined),
		);
		expect((res.details as { blocked?: boolean }).blocked).toBe(true);

		// Clean up started server via session_shutdown
		await runner.emit({ type: "session_shutdown", reason: "quit" });
	});
});
