// Achado 05 (A-04): MCP tool slots in a fixed order whatever order servers connect in, broken project overrides that
// fail closed, disk text (log, spills) without escapes or secrets, the tool catalog cache and the opt-in encrypted
// mcp-auth.json.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LockResult } from "../../../src/core/auth/auth-storage.ts";
import {
	EncryptedAuthStorageBackend,
	mcpAuthKey,
	openAuthStore,
	sealAuthStore,
} from "../../../src/core/mcp/auth-crypto.ts";
import { configHash, readCachedCatalog, writeCachedCatalog } from "../../../src/core/mcp/catalog-cache.ts";
import { orderMcpSlots } from "../../../src/core/mcp/mcp-servers.ts";
import { loadMcpConfig, type McpServerEntry } from "../../../src/extensions/mcp/config.ts";
import { createMcpExtension } from "../../../src/extensions/mcp/index.ts";
import { diskSafeText, McpServerLog } from "../../../src/extensions/mcp/log.ts";
import { McpOAuthCredentialStore } from "../../../src/extensions/mcp/oauth/oauth.ts";
import { convertMcpResult } from "../../../src/extensions/mcp/tools.ts";
import { createHarness, createTestUiContext, type Harness } from "../../suite/harness.ts";

const temps: string[] = [];
const temp = (prefix: string): string => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	temps.push(dir);
	return dir;
};
const harnesses: Harness[] = [];
afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const entry = (name: string, config: McpServerEntry["config"]): McpServerEntry => ({ name, config, source: "test" });

describe("orderMcpSlots", () => {
	it("sorts only the MCP slots and keeps every other name in place", () => {
		expect(orderMcpSlots(["read", "mcp__b__x", "bash", "mcp__a__y"])).toEqual([
			"read",
			"mcp__a__y",
			"bash",
			"mcp__b__x",
		]);
		expect(orderMcpSlots(["read", "bash"])).toEqual(["read", "bash"]);
	});
});

/** An in-memory MCP server offering `tools`; `delayMs` delays its answer to initialize. */
function fakeServer(tools: string[], delayMs: number) {
	const pair = createInMemoryTransportPair();
	const respond = (request: JsonRpcRequest): unknown =>
		request.method === "initialize"
			? {
					protocolVersion: LATEST_PROTOCOL_VERSION,
					capabilities: { tools: {} },
					serverInfo: { name: "s", version: "1" },
				}
			: request.method === "tools/list"
				? { tools: tools.map((name) => ({ name, description: name, inputSchema: { type: "object" } })) }
				: {};
	pair.server.onMessage((message) => {
		if (!("id" in message) || !("method" in message)) return;
		const request = message as JsonRpcRequest;
		const send = () => void pair.server.send({ jsonrpc: "2.0", id: request.id, result: respond(request) });
		if (request.method !== "initialize" || delayMs === 0) queueMicrotask(send);
		else if (Number.isFinite(delayMs)) setTimeout(send, delayMs);
	});
	void pair.server.start();
	return pair.client;
}

async function startSession(delays: Record<string, number>, catalogCachePath?: () => string): Promise<Harness> {
	const servers = [
		entry("alpha", { url: "http://alpha.invalid", exposure: "direct" }),
		entry("beta", { url: "http://beta.invalid", exposure: "direct" }),
	];
	const harness = await createHarness({
		initialActiveToolNames: ["read"],
		extensionFactories: [
			createMcpExtension({
				loadConfig: () => ({ servers, errors: [] }),
				createTransport: (server) =>
					fakeServer([`${server.name}_one`, `${server.name}_two`], delays[server.name] ?? 0),
				...(catalogCachePath !== undefined ? { catalogCachePath } : {}),
				startupWaitMs: 0,
			}),
		],
	});
	harnesses.push(harness);
	await harness.session.bindExtensions({ uiContext: createTestUiContext() });
	return harness;
}

const mcpNames = (harness: Harness) => harness.session.getActiveToolNames().filter((n) => n.startsWith("mcp__"));

describe("MCP tool slot order", () => {
	it("declares the same tool order whichever server connects first", async () => {
		const orders: string[][] = [];
		for (const delays of [
			{ alpha: 0, beta: 40 },
			{ alpha: 40, beta: 0 },
		]) {
			const harness = await startSession(delays);
			await vi.waitFor(() => expect(mcpNames(harness)).toHaveLength(4), { timeout: 10_000 });
			orders.push(harness.session.getActiveToolNames());
		}
		expect(orders[0]).toEqual(orders[1]);
		expect(orders[0]).toEqual([
			"read",
			"mcp__alpha__alpha_one",
			"mcp__alpha__alpha_two",
			"mcp__beta__beta_one",
			"mcp__beta__beta_two",
		]);
	});
});

describe("MCP tool catalog cache", () => {
	it("registers cached tools before the server answers, and the live list replaces them", async () => {
		const cache = join(temp("mcp-cache-"), "mcp-cache.json");
		const first = await startSession({}, () => cache);
		await vi.waitFor(() => expect(mcpNames(first)).toHaveLength(4), { timeout: 10_000 });
		await vi.waitFor(() => expect(readFileSync(cache, "utf8")).toContain("beta_two"), { timeout: 10_000 });
		expect(statSync(cache).mode & 0o777).toBe(0o600);
		// Servers that never answer: only the cache can name their tools.
		const second = await startSession(
			{ alpha: Number.POSITIVE_INFINITY, beta: Number.POSITIVE_INFINITY },
			() => cache,
		);
		expect(mcpNames(second)).toHaveLength(4);
	});

	it("misses after a config change, ignores secret values in the hash and survives a corrupt file", () => {
		const dir = temp("mcp-cache-unit-");
		const file = join(dir, "mcp-cache.json");
		const base = entry("docs", { url: "https://a.example/mcp", headers: { Authorization: "Bearer one" } });
		const tools = [{ name: "search", inputSchema: { type: "object" as const } }];
		writeCachedCatalog(file, base, tools, "use search", new Date("2026-11-30T00:00:00Z"));
		expect(readCachedCatalog(file, base)).toMatchObject({ tools, instructions: "use search" });
		expect(readFileSync(file, "utf8")).not.toContain("Bearer one");
		const rotated = entry("docs", { url: "https://a.example/mcp", headers: { Authorization: "Bearer two" } });
		expect(configHash(rotated)).toBe(configHash(base));
		expect(readCachedCatalog(file, entry("docs", { url: "https://b.example/mcp" }))).toBeUndefined();
		writeFileSync(file, "{not json");
		expect(readCachedCatalog(file, base)).toBeUndefined();
		writeFileSync(file, JSON.stringify({ version: 1, servers: { docs: { configHash: "x", tools: [{ bad: 1 }] } } }));
		expect(readCachedCatalog(file, base)).toBeUndefined();
		writeCachedCatalog(join(dir, "missing", "deeper", "\0bad"), base, tools, undefined);
	});
});

describe("project overrides fail closed", () => {
	function setup(global: unknown, project: unknown) {
		const agentDir = temp("mcp-agent-");
		const cwd = temp("mcp-project-");
		writeFileSync(join(agentDir, "mcp.json"), JSON.stringify(global));
		mkdirSync(join(cwd, ".nycode"), { recursive: true });
		writeFileSync(join(cwd, ".nycode", "mcp.json"), JSON.stringify(project));
		return loadMcpConfig({ agentDir, cwd, projectTrusted: true });
	}

	it("removes the global server when its project override is invalid", () => {
		const global = { mcpServers: { prod: { command: "db" }, other: { command: "x" } } };
		const loaded = setup(global, { mcpServers: { prod: { enabled: false, typo: true } } });
		expect(loaded.servers.map((s) => s.name)).toEqual(["other"]);
		expect(loaded.errors).toEqual([expect.stringContaining('server "prod" stays off until the entry is fixed')]);
	});

	it("removes it when the override's values are invalid or a redefinition is broken", () => {
		const global = { mcpServers: { prod: { command: "db" } } };
		expect(setup(global, { mcpServers: { prod: { exposure: "everywhere" } } }).servers).toEqual([]);
		expect(setup(global, { mcpServers: { prod: { command: 42 } } }).servers).toEqual([]);
	});

	it("keeps a valid override working", () => {
		const loaded = setup({ mcpServers: { prod: { command: "db" } } }, { mcpServers: { prod: { enabled: false } } });
		expect(loaded.servers.map((s) => [s.name, s.config.enabled])).toEqual([["prod", false]]);
		expect(loaded.errors).toEqual([]);
	});
});

describe("text MCP writes to disk", () => {
	it("strips escapes and controls before redacting, so a split token is still caught", () => {
		const token = "abcdefghijklmnopqrstuvwxyz0123";
		expect(diskSafeText(`Authorization: \u001b[31mBearer\u001b[0m ${token}\u0007`)).toBe(
			"Authorization: Bearer <redacted>",
		);
		expect(diskSafeText("key=sekret-value-1 ok", (t) => t.replace("sekret-value-1", "[redacted]"))).toBe(
			"key=[redacted] ok",
		);
		expect(diskSafeText("line one\n\tline two")).toBe("line one\n\tline two");
	});

	it("writes server log lines redacted with the server's own secrets", () => {
		const file = join(temp("mcp-log-"), "mcp.log");
		new McpServerLog(file).write(
			"docs",
			{ level: "info", data: "\u001b[1mtoken\u001b[0m s3cr3t-header-value" },
			(text) => text.replaceAll("s3cr3t-header-value", "[redacted]"),
		);
		const line = readFileSync(file, "utf8");
		expect(line).toContain("[docs] info token [redacted]");
		expect(line).not.toContain("\u001b");
	});

	it("saves a spilled result without escapes or the server's secrets", async () => {
		const saved: Array<string | Uint8Array> = [];
		const big = `${"\u001b[32mrow\u001b[0m server-secret-123\n".repeat(2000)}`;
		const result = await convertMcpResult(
			"docs",
			"dump",
			{ content: [{ type: "text", text: big }] },
			{
				saveOutput: async (data) => {
					saved.push(data);
					return "/tmp/spill.txt";
				},
				redactError: (text) => text.replaceAll("server-secret-123", "[redacted]"),
			},
		);
		expect(result.details.fullOutputPath).toBe("/tmp/spill.txt");
		expect(saved[0]).toBeTypeOf("string");
		expect(saved[0]).not.toContain("server-secret-123");
		expect(saved[0]).not.toContain("\u001b");
	});
});

describe("encrypted mcp-auth.json", () => {
	const key = Buffer.alloc(32, 7);
	const aad = Buffer.from("ctx");

	/** An in-memory backend holding the stored text. */
	function memoryBackend() {
		const box: { text: string | undefined } = { text: undefined };
		const run = <T>(r: LockResult<T>) => {
			if (r.next !== undefined) box.text = r.next;
			return r.result;
		};
		return {
			box,
			backend: {
				withLock: <T>(fn: (current: string | undefined) => LockResult<T>) => run(fn(box.text)),
				withLockAsync: async <T>(fn: (current: string | undefined) => Promise<LockResult<T>>) =>
					run(await fn(box.text)),
			},
		};
	}

	it("round-trips through the envelope and never stores plaintext", async () => {
		const { box, backend } = memoryBackend();
		const store = new EncryptedAuthStorageBackend(backend, key, "ctx");
		store.withLock(() => ({ result: undefined, next: '{"docs":{"tokens":{"access_token":"tok-1"}}}' }));
		expect(box.text).toContain('"kind":"aes-256-gcm"');
		expect(box.text).not.toContain("tok-1");
		expect(store.withLock((current) => ({ result: current }))).toContain("tok-1");
		expect(await store.withLockAsync(async (current) => ({ result: current }))).toContain("tok-1");
		await store.withLockAsync(async () => ({ result: undefined, next: "{}" }));
		expect(openAuthStore(box.text ?? "", key, aad)).toBe("{}");
	});

	it("reads a plaintext store and fails closed on a tampered tag, another key or another context", () => {
		expect(openAuthStore('{"a":1}', key, aad)).toBe('{"a":1}');
		const sealed = sealAuthStore("secret-json", key, aad);
		const envelope = JSON.parse(sealed);
		const tampered = JSON.stringify({ ...envelope, tagBase64: Buffer.alloc(16).toString("base64") });
		expect(() => openAuthStore(tampered, key, aad)).toThrow(/could not be decrypted/);
		// A truncated GCM tag is refused, not verified as a shorter tag.
		const real = Buffer.from(JSON.parse(sealed).tagBase64, "base64");
		const truncated = JSON.stringify({ ...envelope, tagBase64: real.subarray(0, 4).toString("base64") });
		expect(() => openAuthStore(truncated, key, aad)).toThrow(/could not be decrypted/);
		expect(() => openAuthStore(sealed, Buffer.alloc(32, 8), aad)).toThrow(/could not be decrypted/);
		expect(() => openAuthStore(sealed, key, Buffer.from("other"))).toThrow(/could not be decrypted/);
		expect(() => openAuthStore('{"kind":"aes-256-gcm","ivBase64":1}', key, aad)).toThrow(/malformed/);
		expect(openAuthStore('"aes-256-gcm" not json', key, aad)).toBe('"aes-256-gcm" not json');
	});

	it("reads the key from NYCODE_MCP_AUTH_KEY and rejects a key of the wrong size", () => {
		expect(mcpAuthKey({})).toBeUndefined();
		expect(mcpAuthKey({ NYCODE_MCP_AUTH_KEY: key.toString("base64") })).toEqual(key);
		expect(() => mcpAuthKey({ NYCODE_MCP_AUTH_KEY: "c2hvcnQ=" })).toThrow(/32 bytes/);
	});

	it("encrypts the agent dir's mcp-auth.json when the key is set", async () => {
		const agentDir = temp("mcp-auth-");
		vi.stubEnv("NYCODE_CODING_AGENT_DIR", agentDir);
		vi.stubEnv("NYCODE_MCP_AUTH_KEY", key.toString("base64"));
		const store = new McpOAuthCredentialStore().forServer("docs", "https://docs.example/mcp");
		await store.save({
			serverUrl: "https://docs.example/mcp",
			tokens: { access_token: "tok-xyz", token_type: "Bearer" },
		});
		const onDisk = readFileSync(join(agentDir, "mcp-auth.json"), "utf8");
		expect(onDisk).toContain("aes-256-gcm");
		expect(onDisk).not.toContain("tok-xyz");
		expect((await store.load())?.tokens?.access_token).toBe("tok-xyz");
		vi.unstubAllEnvs();
	});
});
