// Tests of the terminal launcher (slice 11 §4, decision "Slice 11, P8") with a kit app's terminal surface: it signs in
// with the owner token file or by pairing, runs the app's terminal code in the sandbox with the plugins' scripts, relays
// its Chord link, confirms its actions on its own prompt, applies a plugin edit in place, and ends with its exit code.
// Run under Node 26.5.1 or later (`TUI_NODE`); skipped without one.

import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type WebSocket as ServerWebSocket, WebSocketServer } from "ws";
import { BACKGROUND_CONTEXT as context } from "../../../src/context/index.ts";
import { SignIns } from "../../../src/node/app/index.ts";
import { requireSandboxNode, terminalFile } from "../../../src/node/tui/index.ts";
import { send } from "../http/support.ts";
import { until } from "../workers/support.ts";
import { HoldingProxy } from "./harness/proxy.ts";
import { Launched, linesPlugin, TUI_NODE, tuiApp } from "./harness/support.ts";

/** The terminal's modes back to the shell's, the scroll region and autowrap included (Opus E11). */
const RESET =
	"\x1b[?2026l\x1b[?1000l\x1b[?1002l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[?25h\x1b7\x1b[r\x1b8\x1b[?7h\x1b[?1049l\x1b[0m";

describe("the Node it needs", () => {
	it("refuses a Node older than 26.5.1 with a clear error", () => {
		expect(() => requireSandboxNode("24.4.1")).toThrow(
			"needs Node 26.5.1 or later for its sandbox (this is Node 24.4.1)",
		);
		expect(() => requireSandboxNode("26.5.0")).toThrow();
		expect(() => requireSandboxNode("26.5.1")).not.toThrow();
		expect(() => requireSandboxNode("27.0.0")).not.toThrow();
	});
});

describe("the files the sandbox may fetch", () => {
	it("are the terminal surface's, after dot segments and encodings resolve (Opus M2, Fable L1)", () => {
		const server = new URL("http://127.0.0.1:8788");
		expect(terminalFile("/_chord/tui/plugin/@test~lines.abc.js", server)).toBe(
			"/_chord/tui/plugin/@test~lines.abc.js",
		);
		expect(terminalFile("/_chord/tui/plugins.0123.js", server)).toBe("/_chord/tui/plugins.0123.js");
		for (const path of [
			"/_chord/tui/../../_chord/export/x",
			"/_chord/tui/%2e%2e/%2e%2e/admin",
			"/_chord/tui/..\\..\\admin",
			"//evil.example/_chord/tui/x.js",
			"http://evil.example/_chord/tui/x.js",
			"/_chord/tui/x.js?y=1",
			"/_chord/tui/a/b/c.js",
			"/files/general/1",
			42,
		]) {
			expect(() => terminalFile(path, server)).toThrow("no terminal file");
		}
	});
});

describe.skipIf(TUI_NODE === undefined)("a terminal client", () => {
	it("runs the app's terminal code with the plugins, confirms its actions, applies an edit in place, exits", async () => {
		const { app, port, root } = await tuiApp();
		const launched = new Launched([`http://127.0.0.1:${port}`, "token", app.ownerTokenFile]);
		try {
			await launched.waitFor(/ready 80x24 \x1b\[38;2;76;154;255mthemed\x1b\[39m/);
			await launched.waitFor(/lines: \["plugin v1 tried=\d+ escaped=none"\]/);
			// Copying: the launcher's prompt, then OSC 52 from the launcher itself.
			launched.type("c");
			await launched.waitFor(/Copy these 15 characters \(1 line\)\? \[y\/N\]/);
			expect(launched.output).toContain("  hello clipboard");
			await launched.answer("y");
			await launched.waitFor(new RegExp(`\\x1b\\]52;c;${Buffer.from("hello clipboard").toString("base64")}\\x07`));
			await launched.waitFor(/copied true/);
			launched.type("o");
			await launched.waitFor(/Open example\.com in the browser\? \[y\/N\]/);
			await launched.answer("n");
			await launched.waitFor(/opened false/);
			expect(launched.output).not.toContain("(opener");
			// An edit of the terminal plugin applies in place: the sandbox fetches the new script through the launcher.
			await writeFile(join(root, "lines", "tui.ts"), linesPlugin("plugin v2")["tui.ts"]!);
			while (!app.plugins.state.value.dirty.includes("@test/lines"))
				await new Promise((resolve) => setTimeout(resolve, 10));
			const result = await app.applyChanges(context);
			expect(result.steps.map(({ name }) => name)).toEqual(["server", "tui"]);
			await launched.waitFor(/lines: \["plugin v2 tried=\d+ escaped=none"\]/);
			expect(launched.output).not.toContain("ready 80x24 \x1b[38;2;76;154;255mthemed\x1b[39m\r\nready");
			launched.type("q");
			expect(await launched.exited).toBe(3);
			// The terminal's modes back to the shell's.
			expect(launched.output.endsWith(RESET)).toBe(true);
		} finally {
			launched.kill();
			await app.close(context);
		}
	});

	it("holds the sandbox's frames while its prompt is open, and refuses a second request meanwhile (Fable H1, Opus M1)", async () => {
		const { app, port } = await tuiApp();
		const launched = new Launched([`http://127.0.0.1:${port}`, "token", app.ownerTokenFile]);
		try {
			await launched.waitFor(/lines: \[/);
			launched.type("x");
			await launched.waitFor(/Attach this file\? \[y\/N\]/);
			await new Promise((resolve) => setTimeout(resolve, 300));
			// The fake prompt the sandbox wrote at once is not on the terminal while the real one waits.
			expect(launched.output).not.toContain("FAKE");
			await launched.answer("n");
			await launched.waitFor(/attached false/);
			expect(launched.output.indexOf("FAKE")).toBeGreaterThan(launched.output.indexOf("Attach this file?"));
			launched.type("z");
			await launched.waitFor(/Copy these 3 characters/);
			await launched.answer("n");
			await launched.waitFor(/copies: done false \/ refused terminal: a prompt is open/);
			launched.type("q");
			expect(await launched.exited).toBe(3);
		} finally {
			launched.kill();
			await app.close(context);
		}
	});

	it("draws its prompt in its own colours and ignores keys typed before it appeared (Opus E4)", async () => {
		const { app, port } = await tuiApp();
		const launched = new Launched([`http://127.0.0.1:${port}`, "token", app.ownerTokenFile]);
		try {
			await launched.waitFor(/lines: \[/);
			// The sandbox leaves concealed black on black, asks, and a "y" typed for it arrives with the prompt.
			launched.type("h");
			await new Promise((resolve) => setTimeout(resolve, 30));
			launched.type("y");
			await launched.waitFor(/Copy these 6 characters/);
			const prompt = launched.output.slice(launched.output.lastIndexOf("\x1b[?2026l\x1b[s"));
			expect(prompt).toMatch(/^\x1b\[\?2026l\x1b\[s\x1b\[\d+;1H\x1b\[0;30;47m\x1b\[2K {3}hidden /);
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(launched.output).not.toContain("hidden copied");
			await launched.answer("n");
			await launched.waitFor(/hidden copied false/);
			launched.type("q");
			expect(await launched.exited).toBe(3);
		} finally {
			launched.kill();
			await app.close(context);
		}
	});

	it("survives what the sandbox sends to break it, and gives the terminal back when the sandbox dies (Opus E3)", async () => {
		const { app, port } = await tuiApp();
		const launched = new Launched([`http://127.0.0.1:${port}`, "token", app.ownerTokenFile]);
		try {
			await launched.waitFor(/lines: \[/);
			launched.type("w");
			await launched.waitFor(/survived: huge write RangeError, huge bytes RangeError/);
			// Still running: a request still answered.
			launched.type("o");
			await launched.waitFor(/Open example\.com in the browser\?/);
			await launched.answer("n");
			await launched.waitFor(/opened false/);
			// The sandbox's process ends: the client ends with 1, the terminal's modes reset.
			launched.type("k");
			expect(await launched.exited).toBe(1);
			expect(launched.output.endsWith(RESET)).toBe(true);
		} finally {
			launched.kill();
			await app.close(context);
		}
	});

	it("answers eight requests at once, refuses more, and ignores SIGUSR1 (Opus E10, E8; ERNDL-1319)", async () => {
		const { app, port } = await tuiApp();
		// The launcher's base requests wait at the proxy while the test holds them: none is answered before the launcher
		// has taken all twelve, whatever the load (ERNDL-1319: under load one could come back before the next arrived).
		const proxy = await HoldingProxy.start(port, "/_chord/tui/base");
		const launched = new Launched([proxy.url, "token", app.ownerTokenFile]);
		try {
			await launched.waitFor(/lines: \[/);
			// Twelve sent at once: the first eight wait at the proxy, the rest are refused at once. The launcher takes them
			// in order, so the last one's refusal means it took all twelve; the GETs reach the proxy on their own
			// connections, maybe later, so the eight held are awaited too.
			const flood = async (): Promise<void> => {
				const mark = launched.output.length;
				proxy.hold();
				launched.type("f");
				await launched.waitFor(/request 1011: [^\r]*\r\n/, mark);
				await until(() => proxy.held === 8);
				const outcomes = launched.output.slice(mark).matchAll(/request (\d+): ([^\r]*)\r\n/g);
				expect([...outcomes].map(([, id, said]) => `${id} ${said}`)).toEqual(
					[1008, 1009, 1010, 1011].map((id) => `${id} terminal: too many requests at once`),
				);
				proxy.release();
				await launched.waitFor(/requests: 8 answered, 4 terminal: too many requests at once\r\n/, mark);
			};
			await flood();
			// A signal the sandbox may send its launcher opens no inspector.
			process.kill(launched.child.pid!, "SIGUSR1");
			await new Promise((resolve) => setTimeout(resolve, 500));
			expect(launched.output).not.toContain("Debugger listening");
			await flood();
			launched.type("q");
			expect(await launched.exited).toBe(3);
		} finally {
			launched.kill();
			await proxy.close();
			await app.close(context);
		}
	});

	it("ends on Ctrl-C while its prompt is open, whatever the sandbox asks (Opus E11)", async () => {
		const { app, port } = await tuiApp();
		const launched = new Launched([`http://127.0.0.1:${port}`, "token", app.ownerTokenFile]);
		try {
			await launched.waitFor(/lines: \[/);
			launched.type("c");
			await launched.waitFor(/Copy these 15 characters/);
			launched.type("\x03");
			expect(await launched.exited).toBe(130);
			expect(launched.output.endsWith(RESET)).toBe(true);
		} finally {
			launched.kill();
			await app.close(context);
		}
	});

	it("ends on three Ctrl-C within a second, though the sandbox ignores them (Opus R2)", async () => {
		const { app, port } = await tuiApp();
		const launched = new Launched([`http://127.0.0.1:${port}`, "token", app.ownerTokenFile]);
		try {
			await launched.waitFor(/lines: \[/);
			// The fixture's terminal code ends nothing on Ctrl-C (it says `ctrl-c` for each it gets). One, then two more
			// over a second after the launcher passed the first on: over a second apart on the launcher's clock too,
			// however late a loaded machine lets it read them (ERNDL-1412: paced on the test's clock alone, a late read put
			// all three within the launcher's second, and it ended).
			const interrupts = () => launched.output.split("ctrl-c\r\n").length - 1;
			launched.type("\x03");
			await until(() => interrupts() === 1);
			await new Promise((resolve) => setTimeout(resolve, 1_100));
			launched.type("\x03");
			launched.type("\x03");
			await until(() => interrupts() === 3);
			// Still running: a prompt opens and is answered.
			launched.type("o");
			await launched.waitFor(/Open example\.com in the browser\?/);
			await launched.answer("n");
			await launched.waitFor(/opened false/);
			// Three within a second, in one write: the client ends, the terminal reset.
			launched.type("\x03\x03\x03");
			expect(await launched.exited).toBe(130);
			expect(launched.output.endsWith(RESET)).toBe(true);
		} finally {
			launched.kill();
			await app.close(context);
		}
	});

	it("pairs with the server: the code shown, approved by the owner, then the client runs", async () => {
		const { app, port } = await tuiApp();
		const launched = new Launched([`http://127.0.0.1:${port}`, "pair", "test terminal"]);
		try {
			const [, code] = await launched.waitFor(/Pairing code ([A-Z0-9]{4}-[A-Z0-9]{4}): approve it at /);
			const { token } = await app.host.root(
				async (ctx) =>
					(await ctx.get(SignIns, {})).issue({ principal: { kind: "owner" }, label: "o", kind: "device" }, ctx),
				context,
			);
			expect(
				(await send(port, "POST", `/_chord/pair/${code}`, { headers: { authorization: `Bearer ${token}` } }))
					.status,
			).toBe(200);
			await launched.waitFor(/lines: \["plugin v1 tried=\d+ escaped=none"\]/);
			const signIns = await app.host.get(SignIns, {}, context);
			expect(signIns.list.value.map(({ label }) => label)).toContain("test terminal");
			signIns.release();
			launched.type("q");
			expect(await launched.exited).toBe(3);
		} finally {
			launched.kill();
			await app.close(context);
		}
	});

	it("refuses 3xx redirects when fetching terminal files and never contacts the target (S04G3R2-001)", async () => {
		const root = await mkdtemp(join(tmpdir(), "chord-tui-redir-"));
		const tokenFile = join(root, "token");
		await writeFile(tokenFile, "secret-token\n");
		let sentinelHits = 0;
		const sentinel = await listenServer((_req, res) => {
			sentinelHits++;
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("SENTINEL-SECRET-BODY");
		});
		const baseScript = [
			"const bridge = globalThis.chordBridge;",
			"bridge.onMessage((msg) => {",
			'	if (msg.kind === "reply" || msg.kind === "refused") {',
			'		bridge.send({ kind: "write", data: "FETCH:" + JSON.stringify(msg) + "\\n" });',
			'		bridge.send({ kind: "exit", code: 0 });',
			"	}",
			"});",
			'bridge.send({ kind: "request", id: 1, request: { kind: "fetch", path: "/_chord/tui/plugin/redir.js" } });',
		].join("\n");
		const server = await listenServer((req, res) => {
			if (req.url === "/_chord/tui/start") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						base: "b1",
						script: "/_chord/tui/base.js",
						combined: "/_chord/tui/plugins.js",
					}),
				);
				return;
			}
			if (req.url === "/_chord/tui/base.js") {
				res.writeHead(200, { "content-type": "application/javascript" });
				res.end(baseScript);
				return;
			}
			if (req.url === "/_chord/tui/plugins.js") {
				res.writeHead(200, { "content-type": "application/javascript" });
				res.end("");
				return;
			}
			if (req.url === "/_chord/tui/plugin/redir.js") {
				res.writeHead(302, { location: `http://127.0.0.1:${sentinel.port}/secret` });
				res.end();
				return;
			}
			res.writeHead(404).end();
		});
		const launched = new Launched([`http://127.0.0.1:${server.port}`, "token", tokenFile]);
		try {
			await launched.waitFor(/FETCH:/);
			expect(await launched.exited).toBe(0);
			expect(sentinelHits).toBe(0);
			expect(launched.output).not.toContain("SENTINEL-SECRET-BODY");
			expect(launched.output).toContain('"kind":"refused"');
		} finally {
			launched.kill();
			await closeServer(server.server);
			await closeServer(sentinel.server);
			await rm(root, { recursive: true, force: true });
		}
	});

	it("rejects cross-origin TuiStart script and combined URLs before contacting the other origin (S04G3R2-001)", async () => {
		const root = await mkdtemp(join(tmpdir(), "chord-tui-origin-"));
		const tokenFile = join(root, "token");
		await writeFile(tokenFile, "secret-token\n");
		let otherHits = 0;
		const other = await listenServer((_req, res) => {
			otherHits++;
			res.writeHead(200, { "content-type": "application/javascript" });
			res.end('globalThis.chordBridge.send({ kind: "exit", code: 0 });');
		});
		for (const field of ["script", "combined"] as const) {
			const payload =
				field === "script"
					? {
							base: "b1",
							script: `http://127.0.0.1:${other.port}/_chord/tui/base.js`,
							combined: "/_chord/tui/plugins.js",
						}
					: {
							base: "b1",
							script: "/_chord/tui/base.js",
							combined: `http://127.0.0.1:${other.port}/_chord/tui/plugins.js`,
						};
			const server = await listenServer((req, res) => {
				if (req.url === "/_chord/tui/start") {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(JSON.stringify(payload));
					return;
				}
				res.writeHead(200, { "content-type": "application/javascript" }).end("");
			});
			const launched = new Launched([`http://127.0.0.1:${server.port}`, "token", tokenFile]);
			try {
				expect(await launched.exited).not.toBe(0);
				expect(launched.output).toContain("no terminal file");
				expect(otherHits).toBe(0);
			} finally {
				launched.kill();
				await closeServer(server.server);
			}
		}
		await closeServer(other.server);
		await rm(root, { recursive: true, force: true });
	});

	it("rejects duplicate socket_open for an open id without opening a second connection (S04G3R2-002)", async () => {
		const root = await mkdtemp(join(tmpdir(), "chord-tui-dup-sock-"));
		const tokenFile = join(root, "token");
		await writeFile(tokenFile, "tui-test-token\n");
		const sockets: ServerWebSocket[] = [];
		const baseScript = [
			"const bridge = globalThis.chordBridge;",
			"let opened = 0;",
			"bridge.onMessage((msg) => {",
			'	if (msg.kind === "socket_opened") {',
			"		opened++;",
			'		bridge.send({ kind: "write", data: "OPENED:" + opened + "\\n" });',
			'		if (opened === 1) bridge.send({ kind: "socket_open", socket: 1 });',
			"	}",
			'	if (msg.kind === "socket_message") {',
			'		bridge.send({ kind: "write", data: "MSG:" + Buffer.from(msg.bytes).toString("utf8") + "\\n" });',
			"	}",
			"});",
			'bridge.send({ kind: "socket_open", socket: 1 });',
		].join("\n");
		const server = await listenServer((req, res) => {
			if (req.url === "/_chord/tui/start") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ base: "b1", script: "/_chord/tui/base.js", combined: "/_chord/tui/plugins.js" }));
				return;
			}
			if (req.url === "/_chord/tui/base.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(baseScript);
				return;
			}
			if (req.url === "/_chord/tui/plugins.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end("");
				return;
			}
			res.writeHead(404).end();
		});
		const wss = new WebSocketServer({ server: server.server, path: "/chord" });
		wss.on("connection", (ws) => {
			sockets.push(ws);
			setTimeout(() => {
				if (ws.readyState === ws.OPEN) ws.send("FROM-FIRST");
			}, 150);
		});
		const launched = new Launched([`http://127.0.0.1:${server.port}`, "token", tokenFile]);
		try {
			await launched.waitFor(/OPENED:1/);
			expect(await launched.exited).toBe(1);
			await new Promise((resolve) => setTimeout(resolve, 250));
			expect(sockets).toHaveLength(1);
			expect(launched.output).not.toContain("MSG:FROM-FIRST");
		} finally {
			launched.kill();
			for (const ws of sockets) ws.terminate();
			wss.close();
			await closeServer(server.server);
			await rm(root, { recursive: true, force: true });
		}
	});

	it("drops late bytes from sockets abandoned by a restart before close finishes (S04G3R2-002)", async () => {
		const root = await mkdtemp(join(tmpdir(), "chord-tui-stale-sock-"));
		const tokenFile = join(root, "token");
		await writeFile(tokenFile, "tui-test-token\n");
		const sockets: ServerWebSocket[] = [];
		let generation = 1;
		const v1Script = [
			"const bridge = globalThis.chordBridge;",
			"bridge.onMessage((msg) => {",
			'	if (msg.kind === "socket_opened") {',
			'		bridge.send({ kind: "write", data: "V1-OPEN\\n" });',
			'		bridge.send({ kind: "outdated" });',
			"	}",
			"});",
			'bridge.send({ kind: "socket_open", socket: 1 });',
		].join("\n");
		const v2Script = [
			"const bridge = globalThis.chordBridge;",
			"bridge.onMessage((msg) => {",
			'	if (msg.kind === "socket_message") {',
			'		const text = Buffer.from(msg.bytes).toString("utf8");',
			'		bridge.send({ kind: "write", data: "V2-MSG:" + text + "\\n" });',
			'		if (text === "FRESH-BYTES") bridge.send({ kind: "exit", code: 0 });',
			"	}",
			"});",
			'bridge.send({ kind: "socket_open", socket: 1 });',
		].join("\n");
		const server = await listenServer((req, res) => {
			if (req.url === "/_chord/tui/base") {
				generation = 2;
				res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify("b2"));
				return;
			}
			if (req.url === "/_chord/tui/start") {
				// Push bytes onto v1's socket right as restart fetches v2.
				const first = sockets[0];
				if (generation === 2 && first !== undefined && first.readyState === first.OPEN) first.send("STALE-BYTES");
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						base: generation === 1 ? "b1" : "b2",
						script: generation === 1 ? "/_chord/tui/v1.js" : "/_chord/tui/v2.js",
						combined: "/_chord/tui/plugins.js",
					}),
				);
				return;
			}
			if (req.url === "/_chord/tui/v1.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(v1Script);
				return;
			}
			if (req.url === "/_chord/tui/v2.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(v2Script);
				return;
			}
			if (req.url === "/_chord/tui/plugins.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end("");
				return;
			}
			res.writeHead(404).end();
		});
		const wss = new WebSocketServer({ server: server.server, path: "/chord" });
		wss.on("connection", (ws) => {
			sockets.push(ws);
			if (sockets.length === 2) {
				setTimeout(() => {
					if (ws.readyState === ws.OPEN) ws.send("FRESH-BYTES");
				}, 50);
			}
		});
		const launched = new Launched([`http://127.0.0.1:${server.port}`, "token", tokenFile]);
		try {
			await launched.waitFor(/V2-MSG:FRESH-BYTES/);
			expect(await launched.exited).toBe(0);
			expect(launched.output).not.toContain("STALE-BYTES");
		} finally {
			launched.kill();
			for (const ws of sockets) ws.terminate();
			wss.close();
			await closeServer(server.server);
			await rm(root, { recursive: true, force: true });
		}
	});

	it("cancels an in-flight outdated check on exit without starting a sandbox after finish (S04G3R2-003)", async () => {
		const root = await mkdtemp(join(tmpdir(), "chord-tui-outdated-exit-"));
		const tokenFile = join(root, "token");
		await writeFile(tokenFile, "tui-test-token\n");
		let startHits = 0;
		const v1Script = [
			"const bridge = globalThis.chordBridge;",
			'bridge.send({ kind: "outdated" });',
			'setTimeout(() => bridge.send({ kind: "exit", code: 0 }), 50);',
		].join("\n");
		const v2Script = [
			"const bridge = globalThis.chordBridge;",
			'bridge.send({ kind: "write", data: "ZOMBIE-V2\\n" });',
			'setTimeout(() => bridge.send({ kind: "exit", code: 0 }), 100);',
		].join("\n");
		const server = await listenServer((req, res) => {
			if (req.url === "/_chord/tui/start") {
				startHits++;
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						base: startHits === 1 ? "b1" : "b2",
						script: startHits === 1 ? "/_chord/tui/v1.js" : "/_chord/tui/v2.js",
						combined: "/_chord/tui/plugins.js",
					}),
				);
				return;
			}
			if (req.url === "/_chord/tui/base") {
				setTimeout(() => {
					if (!res.writableEnded) {
						res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify("b2"));
					}
				}, 250);
				return;
			}
			if (req.url === "/_chord/tui/v1.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(v1Script);
				return;
			}
			if (req.url === "/_chord/tui/v2.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(v2Script);
				return;
			}
			if (req.url === "/_chord/tui/plugins.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end("");
				return;
			}
			res.writeHead(404).end();
		});
		const launched = new Launched([`http://127.0.0.1:${server.port}`, "token", tokenFile]);
		try {
			expect(await launched.exited).toBe(0);
			await new Promise((resolve) => setTimeout(resolve, 350));
			expect(startHits).toBe(1);
			expect(launched.output).not.toContain("ZOMBIE-V2");
		} finally {
			launched.kill();
			await closeServer(server.server);
			await rm(root, { recursive: true, force: true });
		}
	});

	it("serializes concurrent outdated messages so only one replacement sandbox starts (S04G3R2-003)", async () => {
		const root = await mkdtemp(join(tmpdir(), "chord-tui-outdated-race-"));
		const tokenFile = join(root, "token");
		await writeFile(tokenFile, "tui-test-token\n");
		let startHits = 0;
		const v1Script = [
			"const bridge = globalThis.chordBridge;",
			'bridge.send({ kind: "outdated" });',
			'bridge.send({ kind: "outdated" });',
		].join("\n");
		const v2Script = [
			"const bridge = globalThis.chordBridge;",
			'bridge.send({ kind: "write", data: "V2-STARTED\\n" });',
			'setTimeout(() => bridge.send({ kind: "exit", code: 0 }), 300);',
		].join("\n");
		const server = await listenServer((req, res) => {
			if (req.url === "/_chord/tui/start") {
				startHits++;
				const current = startHits;
				const finish = (): void => {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							base: current === 1 ? "b1" : "b2",
							script: current === 1 ? "/_chord/tui/v1.js" : "/_chord/tui/v2.js",
							combined: "/_chord/tui/plugins.js",
						}),
					);
				};
				if (current === 1) finish();
				else setTimeout(finish, 150);
				return;
			}
			if (req.url === "/_chord/tui/base") {
				setTimeout(() => {
					res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify("b2"));
				}, 150);
				return;
			}
			if (req.url === "/_chord/tui/v1.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(v1Script);
				return;
			}
			if (req.url === "/_chord/tui/v2.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(v2Script);
				return;
			}
			if (req.url === "/_chord/tui/plugins.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end("");
				return;
			}
			res.writeHead(404).end();
		});
		const launched = new Launched([`http://127.0.0.1:${server.port}`, "token", tokenFile]);
		try {
			await launched.waitFor(/V2-STARTED/);
			expect(await launched.exited).toBe(0);
			expect(startHits).toBe(2);
			expect(launched.output.match(/V2-STARTED/g)).toHaveLength(1);
		} finally {
			launched.kill();
			await closeServer(server.server);
			await rm(root, { recursive: true, force: true });
		}
	});

	it("bounds terminal output queueing under backpressure and resumes after drain (S04G3R2-004)", async () => {
		const root = await mkdtemp(join(tmpdir(), "chord-tui-backpressure-"));
		const tokenFile = join(root, "token");
		await writeFile(tokenFile, "tui-test-token\n");
		const tuiIndexUrl = new URL("../../../src/node/tui/index.ts", import.meta.url).href;
		const driverPath = join(root, "slow-output-driver.ts");
		await writeFile(
			driverPath,
			[
				'import { PassThrough, Writable } from "node:stream";',
				`import { startTerminal } from ${JSON.stringify(tuiIndexUrl)};`,
				"const [url, tokenPath] = process.argv.slice(2);",
				"const input = new PassThrough();",
				"let stalled = true;",
				"let peakBuffered = 0;",
				"let totalWritten = 0;",
				"let sawAfterDrain = false;",
				"const pending: Array<() => void> = [];",
				"const output = new Writable({",
				"	highWaterMark: 16 * 1024,",
				"	write(chunk, _encoding, callback) {",
				"		const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);",
				"		totalWritten += Buffer.byteLength(text);",
				'		if (text.includes("AFTER-DRAIN")) sawAfterDrain = true;',
				"		if (stalled) pending.push(callback);",
				"		else callback();",
				"	},",
				"}) as Writable & { columns?: number; rows?: number };",
				"output.columns = 80;",
				"output.rows = 24;",
				"const origWrite = output.write.bind(output);",
				"output.write = ((...args: Parameters<Writable['write']>) => {",
				"	const ok = origWrite(...args);",
				"	if (output.writableLength > peakBuffered) peakBuffered = output.writableLength;",
				"	return ok;",
				"}) as Writable['write'];",
				'const terminal = await startTerminal({ url: url!, credentials: { kind: "file", path: tokenPath! }, input, output });',
				"setTimeout(() => {",
				"	stalled = false;",
				"	while (pending.length > 0) pending.shift()!();",
				'	input.write("d");',
				"}, 400);",
				"const exitCode = await terminal.exited;",
				"process.stdout.write(JSON.stringify({ exitCode, peakBuffered, totalWritten, sawAfterDrain }));",
				"input.end();",
			].join("\n"),
		);
		const floodScript = [
			"const bridge = globalThis.chordBridge;",
			"const chunk = 'A'.repeat(16 * 1024);",
			"for (let i = 0; i < 256; i++) bridge.send({ kind: 'write', data: chunk });",
			"bridge.onMessage((msg) => {",
			"	if (msg.kind === 'input' && msg.data.includes('d')) {",
			"		bridge.send({ kind: 'write', data: 'AFTER-DRAIN\\n' });",
			"		bridge.send({ kind: 'exit', code: 0 });",
			"	}",
			"});",
		].join("\n");
		const server = await listenServer((req, res) => {
			if (req.url === "/_chord/tui/start") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ base: "b1", script: "/_chord/tui/base.js", combined: "/_chord/tui/plugins.js" }));
				return;
			}
			if (req.url === "/_chord/tui/base.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end(floodScript);
				return;
			}
			if (req.url === "/_chord/tui/plugins.js") {
				res.writeHead(200, { "content-type": "application/javascript" }).end("");
				return;
			}
			res.writeHead(404).end();
		});
		const child = spawn(TUI_NODE!, ["--no-warnings", driverPath, `http://127.0.0.1:${server.port}`, tokenFile], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d: Buffer) => {
			stdout += d.toString("utf8");
		});
		child.stderr.on("data", (d: Buffer) => {
			stderr += d.toString("utf8");
		});
		try {
			const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
			expect(stderr).toBe("");
			expect(code).toBe(0);
			const result = JSON.parse(stdout) as {
				exitCode: number;
				peakBuffered: number;
				totalWritten: number;
				sawAfterDrain: boolean;
			};
			expect(result.exitCode).toBe(0);
			expect(result.peakBuffered).toBeLessThanOrEqual(1024 * 1024 + 1024);
			expect(result.totalWritten).toBeLessThan(2 * 1024 * 1024);
			expect(result.sawAfterDrain).toBe(true);
		} finally {
			child.kill();
			await closeServer(server.server);
			await rm(root, { recursive: true, force: true });
		}
	});
});

async function listenServer(handler: RequestListener): Promise<{ readonly server: Server; readonly port: number }> {
	const server = createServer(handler);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { server, port: (server.address() as AddressInfo).port };
}

async function closeServer(server: Server): Promise<void> {
	await new Promise<void>((resolve) => server.close(() => resolve()));
}
