// MCP connections, the MCP servers section, and MCP resource tools.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type JsonRpcMessage,
	LATEST_PROTOCOL_VERSION,
	McpAuthRequiredError,
	McpHttpError,
	McpSessionExpiredError,
} from "@nycode/mcp";
import { createInMemoryTransportPair, type InMemoryTransport } from "@nycode/mcp/testing";
import { describe, expect, it, vi } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import type { McpServerEntry } from "../../../../src/extensions/mcp/config.ts";
import { MAX_SERVERS_SECTION_CHARS, renderServersSection } from "../../../../src/extensions/mcp/index.ts";
import { createMcpResourceToolDefinitions, type McpResourceServer } from "../../../../src/extensions/mcp/resources.ts";
import {
	createDefaultTransport,
	McpOAuthCredentialStore,
	McpServerConnection,
	McpServerLog,
} from "../../../../src/extensions/mcp/runtime/runtime.ts";

describe("MCP connections", () => {
	const servers: InMemoryTransport[] = [];

	/** In-memory server that answers initialize, tools/list, and tools/call with "ok". */
	function createTransport(
		options: { expireFirstCall?: boolean; methods?: string[]; noTools?: boolean; resources?: boolean } = {},
	) {
		const pair = createInMemoryTransportPair();
		servers.push(pair.server);
		pair.server.onMessage((message) => {
			if (!("id" in message) || !("method" in message)) return;
			options.methods?.push(message.method);
			const response: JsonRpcMessage =
				message.method === "initialize"
					? {
							jsonrpc: "2.0",
							id: message.id,
							result: {
								protocolVersion: LATEST_PROTOCOL_VERSION,
								capabilities: {
									...(options.noTools ? { prompts: {} } : { tools: {} }),
									...(options.resources ? { resources: {} } : {}),
								},
								serverInfo: { name: "fake", version: "1.0.0" },
							},
						}
					: message.method === "tools/list"
						? options.noTools
							? { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }
							: { jsonrpc: "2.0", id: message.id, result: { tools: [] } }
						: message.method === "resources/read"
							? { jsonrpc: "2.0", id: message.id, result: { contents: [{ uri: "docs://a", text: "ok" }] } }
							: { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "ok" }] } };
			queueMicrotask(() => void pair.server.send(response));
		});
		void pair.server.start();
		if (options.expireFirstCall) {
			const send = pair.client.send.bind(pair.client);
			// Simulates the HTTP transport's 404 for a session the server no longer knows.
			pair.client.send = async (message: JsonRpcMessage) => {
				if ("method" in message && message.method === "tools/call") throw new McpSessionExpiredError("gone");
				return send(message);
			};
		}
		return pair.client;
	}

	function connect(
		entry: McpServerEntry,
		transports: (() => ReturnType<typeof createTransport>)[],
		log?: McpServerLog,
	) {
		let opened = 0;
		const connection = new McpServerConnection({
			entry,
			cwd: process.cwd(),
			createTransport: () => {
				const factory = transports[opened++];
				if (!factory) throw new Error(`No transport configured for attempt ${opened}`);
				return factory();
			},
			credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
			...(log !== undefined ? { log } : {}),
			onTools: () => {},
		});
		return { connection, opened: () => opened };
	}

	it("starts a new session and retries once when the session expired", async () => {
		const { connection, opened } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createTransport({ expireFirstCall: true }),
			() => createTransport(),
		]);
		const results = await Promise.all([connection.callTool("echo", {}, {}), connection.callTool("echo", {}, {})]);
		expect(results).toEqual([
			{ content: [{ type: "text", text: "ok" }] },
			{ content: [{ type: "text", text: "ok" }] },
		]);
		expect(opened()).toBe(2);
		await connection.close();
	});

	it.skipIf(process.platform === "win32")(
		"expands ~ in the command, arguments, and cwd of stdio servers",
		async () => {
			const home = mkdtempSync(join(tmpdir(), "nycode-mcp-home-"));
			const previousHome = process.env.HOME;
			process.env.HOME = home;
			mkdirSync(join(home, "work"));
			// Answers every tool call with its working directory.
			writeFileSync(
				join(home, "server.mjs"),
				`import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
	const message = JSON.parse(line);
	if (!("id" in message)) continue;
	const result = message.method === "initialize"
		? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "cwd", version: "1" } }
		: message.method === "tools/list"
			? { tools: [{ name: "cwd", inputSchema: { type: "object" } }] }
			: { content: [{ type: "text", text: process.cwd() }] };
	process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
}`,
			);
			const connection = new McpServerConnection({
				entry: {
					name: "home",
					config: { command: process.execPath, args: ["~/server.mjs"], cwd: "~/work" },
					source: "test",
				},
				cwd: tmpdir(),
				createTransport: createDefaultTransport,
				credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
				onTools: () => {},
			});
			try {
				const result = await connection.callTool("cwd", {}, {});
				const cwdFirst = result.content[0];
				expect(realpathSync(cwdFirst && cwdFirst.type === "text" ? cwdFirst.text : "")).toBe(
					realpathSync(join(home, "work")),
				);
			} finally {
				await connection.close();
				process.env.HOME = previousHome;
				rmSync(home, { recursive: true, force: true });
			}
		},
	);

	it("connects to servers without the tools capability without listing tools", async () => {
		const methods: string[] = [];
		const { connection } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createTransport({ noTools: true, methods }),
		]);
		await connection.getClient();
		expect(connection.state).toBe("connected");
		expect(connection.tools).toEqual([]);
		expect(methods).toEqual(["initialize"]);
		await connection.close();
	});

	it("disconnects an unused stdio or HTTP server after discovery, reconnects on first use, then keeps it", async () => {
		let opened = 0;
		const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		const connectWith = (config: McpServerEntry["config"]) =>
			new McpServerConnection({
				entry: { name: "fake", config, source: "test" },
				cwd: process.cwd(),
				createTransport: () => {
					opened++;
					return createTransport();
				},
				credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
				onTools: () => {},
				unusedCloseMs: 10,
			});
		const configs: McpServerEntry["config"][] = [
			{ command: "unused" },
			{ url: "http://unused.invalid", headers: { Authorization: "x" } },
		];
		for (const config of configs) {
			opened = 0;
			const connection = connectWith(config);
			await connection.getClient();
			await sleep(30);
			// Tools stay known while it is disconnected, so the prompt and tool_search do not change.
			expect(connection.state).toBe("connected");
			expect(opened).toBe(1);
			expect(await connection.callTool("echo", {}, {})).toEqual({ content: [{ type: "text", text: "ok" }] });
			expect(opened).toBe(2);
			await sleep(30);
			expect(await connection.callTool("echo", {}, {})).toEqual({ content: [{ type: "text", text: "ok" }] });
			expect(opened).toBe(2);
			await connection.close();
		}
	});

	/**
	 * In-memory server that only speaks MCP 2026-07-28 and records requests: it rejects `initialize`.
	 * After that, `exit`: it is gone, as rmcp servers are; `refuse`: it refuses stateless requests on
	 * that connection, as Python servers tie a process to the revision of its first message; `ignore`:
	 * it does not answer them. `listChanged` advertises tool list changes.
	 */
	function createStatelessTransport(
		requests: { method: string; params: unknown }[],
		kind: "stay" | "exit" | "refuse" | "ignore" = "stay",
		listChanged = false,
	) {
		const pair = createInMemoryTransportPair();
		servers.push(pair.server);
		let rejected = false;
		pair.server.onMessage((message) => {
			if (!("id" in message) || !("method" in message)) return;
			requests.push({ method: message.method, params: message.params });
			const reply = (
				payload: { result: unknown } | { error: { code: number; message: string; data?: unknown } },
			) => {
				const response: JsonRpcMessage = { jsonrpc: "2.0", id: message.id, ...payload };
				queueMicrotask(() => void pair.server.send(response));
			};
			if (rejected && kind === "exit") {
				void pair.server.close();
			} else if (rejected && kind === "refuse") {
				reply({ error: { code: -32600, message: "This connection serves the handshake protocol era" } });
			} else if (rejected && kind === "ignore") {
				// No answer.
			} else if (message.method === "initialize") {
				reply({
					error: { code: -32022, message: "Unsupported protocol version", data: { supported: ["2026-07-28"] } },
				});
				rejected = true;
			} else if (message.method === "server/discover") {
				reply({ result: { supportedVersions: ["2026-07-28"], capabilities: { tools: { listChanged } } } });
			} else if (message.method === "subscriptions/listen") {
				const meta = { "io.modelcontextprotocol/subscriptionId": message.id };
				queueMicrotask(
					() =>
						void pair.server.send({
							jsonrpc: "2.0",
							method: "notifications/subscriptions/acknowledged",
							params: { _meta: meta, notifications: { toolsListChanged: true } },
						}),
				);
			} else if (message.method === "tools/list") {
				reply({ result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] } });
			} else {
				reply({ result: { resultType: "complete", content: [{ type: "text", text: "ok" }] } });
			}
		});
		void pair.server.start();
		return pair.client;
	}

	it("connects to servers that only speak MCP 2026-07-28, asking for log messages", async () => {
		const requests: { method: string; params: unknown }[] = [];
		const log = new McpServerLog(join(tmpdir(), "unused-mcp.log"));
		const { connection } = connect(
			{ name: "fake", config: { command: "unused" }, source: "test" },
			[() => createStatelessTransport(requests)],
			log,
		);
		expect((await connection.getClient()).protocolVersion).toBe("2026-07-28");
		expect(connection.tools.map((tool) => tool.name)).toEqual(["echo"]);
		expect(await connection.callTool("echo", {}, {})).toEqual({
			resultType: "complete",
			content: [{ type: "text", text: "ok" }],
		});
		expect(requests.map((request) => request.method)).toEqual([
			"initialize",
			"server/discover",
			"tools/list",
			"tools/call",
		]);
		expect(requests[1]?.params).toMatchObject({
			_meta: {
				"io.modelcontextprotocol/protocolVersion": "2026-07-28",
				"io.modelcontextprotocol/clientInfo": { name: "nycode" },
				"io.modelcontextprotocol/clientCapabilities": { roots: {} },
				"io.modelcontextprotocol/logLevel": "info",
			},
		});
		await connection.close();

		// Pinned, the server is not asked to initialize.
		requests.length = 0;
		const pinned = connect({ name: "fake", config: { command: "unused", protocol: "2026-07-28" }, source: "test" }, [
			() => createStatelessTransport(requests),
		]);
		await pinned.connection.getClient();
		expect(requests.map((request) => request.method)).toEqual(["server/discover", "tools/list"]);
		await pinned.connection.close();
	});

	it("starts a stdio server again with MCP 2026-07-28 when it is gone after rejecting initialize", async () => {
		const requests: { method: string; params: unknown }[] = [];
		const { connection, opened } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createStatelessTransport(requests, "exit"),
			() => createStatelessTransport(requests, "exit"),
		]);
		expect((await connection.getClient()).protocolVersion).toBe("2026-07-28");
		expect(opened()).toBe(2);
		expect(requests.map((request) => request.method)).toEqual([
			"initialize",
			"server/discover",
			"server/discover",
			"tools/list",
		]);
		await connection.close();

		// Only once, and not for servers that answer `initialize`.
		const legacy = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createTransport(),
		]);
		await legacy.connection.getClient();
		expect(legacy.opened()).toBe(1);
		await legacy.connection.close();
	});

	it("starts a stdio server again with MCP 2026-07-28 when it refuses it after rejecting initialize", async () => {
		const requests: { method: string; params: unknown }[] = [];
		const { connection, opened } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createStatelessTransport(requests, "refuse"),
			() => createStatelessTransport(requests, "refuse"),
		]);
		expect((await connection.getClient()).protocolVersion).toBe("2026-07-28");
		expect(opened()).toBe(2);
		expect(requests.map((request) => request.method)).toEqual([
			"initialize",
			"server/discover",
			"server/discover",
			"tools/list",
		]);
		await connection.close();
	});

	it("reports the first failure when starting the server again does not help, and not after a timeout", async () => {
		const requests: { method: string; params: unknown }[] = [];
		const refusing = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createStatelessTransport(requests, "refuse"),
			() => createTransport({ noTools: true }),
		]);
		// The rejection proved a server of 2026-07-28, so its refusal of server/discover is the error.
		await expect(refusing.connection.getClient()).rejects.toThrow(
			'MCP server "fake" failed to connect: This connection serves the handshake protocol era',
		);
		expect(refusing.opened()).toBe(2);

		const ignoring = connect({ name: "fake", config: { command: "unused", timeout: 0.05 }, source: "test" }, [
			() => createStatelessTransport(requests, "ignore"),
		]);
		// nycode: the startup budget (min of the request timeout and the startup default) fires with the request timer.
		await expect(ignoring.connection.getClient()).rejects.toThrow(/MCP (request|startup) timed out after 50ms/);
		expect(ignoring.opened()).toBe(1);
	});

	it("follows tool changes of MCP 2026-07-28 servers through a subscription", async () => {
		const requests: { method: string; params: unknown }[] = [];
		const { connection } = connect(
			{ name: "fake", config: { command: "unused", protocol: "2026-07-28" }, source: "test" },
			[() => createStatelessTransport(requests, "stay", true)],
		);
		await connection.getClient();
		await vi.waitFor(() => expect(requests.map((request) => request.method)).toContain("subscriptions/listen"));
		const listen = requests.find((request) => request.method === "subscriptions/listen");
		expect(listen?.params).toMatchObject({ notifications: { toolsListChanged: true } });

		await servers.at(-1)?.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: {} });
		await vi.waitFor(() => expect(requests.filter((request) => request.method === "tools/list")).toHaveLength(2));
		await connection.close();
	});

	it("marks a dropped connection and reconnects on the next call", async () => {
		const { connection, opened } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createTransport(),
			() => createTransport(),
		]);
		await connection.getClient();
		await servers.at(-1)?.close();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(connection.state).toBe("disconnected");
		expect(connection.error).toBe("Connection closed");
		expect(await connection.callTool("echo", {}, {})).toEqual({ content: [{ type: "text", text: "ok" }] });
		expect(connection.state).toBe("connected");
		expect(opened()).toBe(2);
		await connection.close();
	});

	it("retries HTTP connections that fail with a transient error", async () => {
		const { connection, opened } = connect(
			{ name: "fake", config: { url: "http://unused.invalid", headers: { Authorization: "x" } }, source: "test" },
			[
				() => {
					const transport = createTransport();
					transport.send = async () => {
						throw new McpHttpError(503, "MCP HTTP request failed with status 503");
					};
					return transport;
				},
				() => createTransport(),
			],
		);
		await connection.getClient();
		expect(connection.state).toBe("connected");
		expect(opened()).toBe(2);
		await connection.close();

		const failing = connect(
			{ name: "fake", config: { url: "http://unused.invalid", headers: { Authorization: "x" } }, source: "test" },
			[
				() => {
					const transport = createTransport();
					transport.send = async () => {
						throw new McpHttpError(400, "MCP HTTP request failed with status 400: bad");
					};
					return transport;
				},
			],
		);
		await expect(failing.connection.getClient()).rejects.toThrow("status 400: bad");
		expect(failing.connection.state).toBe("failed");
		expect(failing.opened()).toBe(1);
	});

	// #10249
	it("closes a connection that is still initializing before close returns", async () => {
		const pair = createInMemoryTransportPair();
		// The server receives initialize but never answers it.
		const initializing = new Promise<void>((resolve) => {
			pair.server.onMessage(() => resolve());
		});
		void pair.server.start();
		let transportClosed = false;
		pair.client.onClose(() => {
			transportClosed = true;
		});
		const { connection } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => pair.client,
		]);
		let failure: unknown;
		void connection.getClient().catch((error) => {
			failure = error;
		});
		await initializing;
		await connection.close();
		expect(transportClosed).toBe(true);
		expect(String(failure)).toContain("failed to connect");
	});

	// #10249
	it("stops waiting to retry a connection when closed", async () => {
		const { connection } = connect(
			{ name: "fake", config: { url: "http://unused.invalid", headers: { Authorization: "x" } }, source: "test" },
			[
				() => {
					const transport = createTransport();
					transport.send = async () => {
						throw new McpHttpError(503, "MCP HTTP request failed with status 503");
					};
					return transport;
				},
			],
		);
		let failure: unknown;
		void connection.getClient().catch((error) => {
			failure = error;
		});
		// The first attempt failed; the retry is 250ms away.
		await new Promise((resolve) => setTimeout(resolve, 10));
		await connection.close();
		expect(String(failure)).toContain("status 503");
	});

	it("retries resource reads, but not tool calls, after a transient HTTP error", async () => {
		const transport = createTransport();
		const send = transport.send.bind(transport);
		const failed = new Set<string>();
		// The first read and the first call fail with 502.
		transport.send = async (message) => {
			const method = "method" in message ? message.method : "";
			if ((method === "resources/read" || method === "tools/call") && !failed.has(method)) {
				failed.add(method);
				throw new McpHttpError(502, "MCP HTTP request failed with status 502");
			}
			return send(message);
		};
		const { connection } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => transport,
		]);
		expect(await connection.readResource("docs://a", {})).toEqual({ contents: [{ uri: "docs://a", text: "ok" }] });
		await expect(connection.callTool("echo", {}, {})).rejects.toThrow("status 502");
		await connection.close();
	});

	it("asks OAuth servers that keep rejecting requests for a new sign-in", async () => {
		const { connection } = connect({ name: "fake", config: { url: "http://unused.invalid" }, source: "test" }, [
			() => {
				const transport = createTransport();
				transport.send = async () => {
					throw new McpAuthRequiredError(new Response(null, { status: 401 }));
				};
				return transport;
			},
		]);
		await expect(connection.getClient()).rejects.toThrow('MCP server "fake" requires sign-in. Run /mcp to sign in.');
		expect(connection.state).toBe("needs-auth");
		await connection.close();
	});

	it("sends the provider token and asks for the provider login when the server rejects it", async () => {
		const authorizations: (string | undefined)[] = [];
		const server = createServer((request, response) => {
			authorizations.push(request.headers.authorization);
			request.resume();
			response.writeHead(401).end();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const { port } = server.address() as AddressInfo;
		const connection = new McpServerConnection({
			entry: {
				name: "radius",
				config: { url: `http://127.0.0.1:${port}/mcp`, auth: { provider: "radius" } },
				source: "test",
			},
			cwd: process.cwd(),
			createTransport: createDefaultTransport,
			credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
			providerToken: async (provider) => (provider === "radius" ? "tok" : undefined),
			onTools: () => {},
		});
		try {
			expect(connection.oauthUrl).toBeUndefined();
			await expect(connection.getClient()).rejects.toThrow(
				'MCP server "radius" requires sign-in. Run /login radius to sign in.',
			);
			expect(connection.state).toBe("needs-auth");
			expect(authorizations).toEqual(["Bearer tok"]);
		} finally {
			await connection.close();
			await new Promise((resolve) => server.close(resolve));
		}
	});

	it("appends server log messages to the log file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-mcp-log-"));
		try {
			const path = join(dir, "mcp.log");
			const { connection } = connect(
				{ name: "fake", config: { command: "unused" }, source: "test" },
				[() => createTransport()],
				new McpServerLog(path),
			);
			await connection.getClient();
			const server = servers.at(-1);
			await server?.send({
				jsonrpc: "2.0",
				method: "notifications/message",
				params: { level: "warning", logger: "db", data: "slow\nquery" },
			});
			await server?.send({
				jsonrpc: "2.0",
				method: "notifications/message",
				params: { level: "error", data: { code: 7 } },
			});
			await new Promise((resolve) => setTimeout(resolve, 0));
			const lines = readFileSync(path, "utf8").replace(/^\S+ /gm, "");
			expect(lines).toBe('[fake] warning db: slow\n    query\n[fake] error {"code":7}\n');
			await connection.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("resolves the OAuth client secret lazily", async () => {
		const { connection } = connect(
			{
				name: "fake",
				config: { url: "http://unused.invalid", oauth: { clientSecret: "!exit 1" } },
				source: "test",
			},
			[() => createTransport()],
		);
		expect(await connection.callTool("echo", {}, {})).toEqual({ content: [{ type: "text", text: "ok" }] });
		expect(() => connection.oauthSettings()).toThrow("oauth.clientSecret");
		await connection.close();
	});

	// #10526: listing every resource can take long (a large drive), so connecting must not wait for it.
	it("connects to servers with resources without listing them", async () => {
		const methods: string[] = [];
		const { connection } = connect({ name: "fake", config: { command: "unused" }, source: "test" }, [
			() => createTransport({ resources: true, methods }),
		]);
		await connection.getClient();
		expect(connection.state).toBe("connected");
		expect(connection.hasResources).toBe(true);
		expect(methods).toEqual(["initialize", "tools/list"]);
		await connection.close();
	});
});

describe("MCP servers section", () => {
	const server = (name: string, description?: string, exposure?: "codemode" | "deferred" | "direct") => ({
		entry: {
			name,
			config: { command: "x", ...(description ? { description } : {}), ...(exposure ? { exposure } : {}) },
			source: "test",
		},
	});

	it("lists servers with how their tools are reached and the first line of their description", () => {
		const section = renderServersSection([
			server("docs", "Docs search.\nMore."),
			server("later", undefined, "deferred"),
			server("direct", "Declared.", "direct"),
			{ entry: server("plain").entry, connection: { instructions: "From instructions." } },
		]);
		expect(section?.split("\n").slice(1)).toEqual([
			"- mcp__docs (codemode): Docs search.",
			"- mcp__later (tool_search)",
			"- mcp__plain (codemode): From instructions.",
		]);
		expect(renderServersSection([server("direct", "Declared.", "direct")])).toBeUndefined();
	});

	it("shortens descriptions to fit the size limit", () => {
		const servers = Array.from({ length: 40 }, (_, index) => server(`server${index}`, "x".repeat(400)));
		const section = renderServersSection(servers) ?? "";
		expect(section.length).toBeLessThanOrEqual(MAX_SERVERS_SECTION_CHARS);
		expect(section.split("\n")).toHaveLength(41);
		expect(section).toContain("- mcp__server39 (codemode): x");
	});

	it("leaves out the last servers when their names alone do not fit", () => {
		const servers = Array.from({ length: 200 }, (_, index) => server(`server-with-a-long-name-${index}`, "desc"));
		const section = renderServersSection(servers) ?? "";
		expect(section.length).toBeLessThanOrEqual(MAX_SERVERS_SECTION_CHARS);
		const lines = section.split("\n");
		expect(lines.at(-1)).toMatch(/^- … \d+ more servers; find their tools with searchTools\(\)$/);
		const omitted = Number(/(\d+) more/.exec(lines.at(-1) ?? "")?.[1]);
		expect(lines.length - 2 + omitted).toBe(200);
	});
});

describe("MCP resource tools (S02R1-3)", () => {
	it("preserves whitespace-significant opaque cursors and exact server names", async () => {
		const seenCursors: Array<string | undefined> = [];
		const seenReadUris: string[] = [];
		const spacedServer: McpResourceServer = {
			name: " docs ",
			timeoutMs: 5000,
			async resourcesPage(cursor) {
				seenCursors.push(cursor);
				return {
					resources: [{ uri: "file:///a ", name: "a" }],
					nextCursor: cursor === undefined ? " page2" : cursor === " page2" ? " " : undefined,
				};
			},
			async resourceTemplatesPage(cursor) {
				seenCursors.push(cursor);
				return { resourceTemplates: [], nextCursor: undefined };
			},
			async allResources() {
				return [];
			},
			async allResourceTemplates() {
				return [];
			},
			async readResource(uri) {
				seenReadUris.push(uri);
				return { contents: [{ uri, text: "ok" }] };
			},
		};
		const [listResources, listTemplates, readResource] = createMcpResourceToolDefinitions({
			exposure: "direct",
			servers: () => [spacedServer],
		});
		const dummyCtx = {} as Parameters<typeof listResources.execute>[4];

		await listResources.execute("c1", { server: " docs ", cursor: " page2" }, undefined, undefined, dummyCtx);
		await listResources.execute("c2", { server: " docs ", cursor: " " }, undefined, undefined, dummyCtx);
		await listTemplates.execute("c3", { server: " docs ", cursor: " tpl2 " }, undefined, undefined, dummyCtx);
		await readResource.execute("c4", { server: " docs ", uri: "file:///a " }, undefined, undefined, dummyCtx);

		expect(seenCursors).toEqual([" page2", " ", " tpl2 "]);
		expect(seenReadUris).toEqual(["file:///a "]);
	});
});
