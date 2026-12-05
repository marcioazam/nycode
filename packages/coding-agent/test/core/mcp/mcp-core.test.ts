import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mcpAuthKey, openAuthStore, sealAuthStore } from "../../../src/core/mcp/auth-crypto.ts";
import { configHash, readCachedCatalog, writeCachedCatalog } from "../../../src/core/mcp/catalog-cache.ts";
import {
	createToolNameMatcher,
	getMcpToolExposure,
	isMcpToolName,
	type McpExposure,
	McpServerRegistry,
	orderMcpSlots,
	validateMcpServerConfig,
} from "../../../src/core/mcp/mcp-servers.ts";
import type { McpServerEntry } from "../../../src/extensions/mcp/config.ts";

function makeEntry(name: string, config: McpServerEntry["config"]): McpServerEntry {
	return { name, config, source: "/tmp/mcp.json", scope: "global" };
}

describe("core/mcp", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-core-mcp-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	describe("mcp-servers", () => {
		test("getMcpToolExposure ignores Object.prototype keys for untrusted server tool names", () => {
			const config = { command: "mcp-server", toolExposure: { safe_tool: "direct" as const } };
			expect(getMcpToolExposure(config, "constructor")).toBe("codemode");
			expect(getMcpToolExposure(config, "toString")).toBe("codemode");
			expect(getMcpToolExposure(config, "__proto__")).toBe("codemode");
			expect(getMcpToolExposure(config, "safe_tool")).toBe("direct");
		});

		test("validateMcpServerConfig rejects prototype exposure names, blank auth.provider, and auth on stdio", () => {
			expect(validateMcpServerConfig("srv", { command: "node", exposure: "toString" })).toContain(
				"exposure must be one of",
			);
			expect(
				validateMcpServerConfig("srv", {
					url: "https://example.com/mcp",
					auth: { provider: "   " },
				}),
			).toBe('server "srv": auth.provider must be a provider name');
			expect(
				validateMcpServerConfig("srv", {
					command: "node",
					auth: { provider: "anthropic" },
				}),
			).toBe('server "srv": auth is only supported for HTTP servers');
		});

		test("matches wildcard patterns, orders MCP tool slots deterministically, and clones registry entries", () => {
			const match = createToolNameMatcher(["exact_tool", "mcp__docs__*"]);
			expect(match("exact_tool")).toBe(true);
			expect(match("mcp__docs__search")).toBe(true);
			expect(match("mcp__other__search")).toBe(false);

			expect(isMcpToolName("mcp__srv__tool")).toBe(true);
			expect(isMcpToolName("read_mcp_resource")).toBe(true);
			expect(isMcpToolName("bash")).toBe(false);

			expect(orderMcpSlots(["bash", "mcp__b__two", "read", "mcp__a__one"])).toEqual([
				"bash",
				"mcp__a__one",
				"read",
				"mcp__b__two",
			]);

			const registry = new McpServerRegistry();
			const toolExposure: Record<string, McpExposure> = { search: "direct" };
			const inputConfig = { command: "node", toolExposure };
			registry.register({ name: "srv", config: inputConfig, extensionPath: "/ext/a.ts" });
			toolExposure.search = "hidden";
			const fetched = registry.get("srv");
			expect(fetched?.config).toEqual({ command: "node", toolExposure: { search: "direct" } });
			if (fetched?.config.toolExposure) {
				fetched.config.toolExposure.search = "deferred";
			}
			expect(registry.get("srv")?.config).toEqual({ command: "node", toolExposure: { search: "direct" } });
		});
	});

	describe("catalog-cache", () => {
		test("rejects cached tools with null/array inputSchema, empty names, or non-string metadata", () => {
			const file = join(dir, "mcp-cache.json");
			const serverEntry = makeEntry("docs", { url: "https://example.com/mcp" });
			const hash = configHash(serverEntry);

			for (const invalidEntry of [
				{ configHash: hash, updatedAt: "2026-12-03T00:00:00Z", tools: [{ name: "t", inputSchema: null }] },
				{ configHash: hash, updatedAt: "2026-12-03T00:00:00Z", tools: [{ name: "t", inputSchema: [] }] },
				{ configHash: hash, updatedAt: "2026-12-03T00:00:00Z", tools: [{ name: "", inputSchema: {} }] },
				{ configHash: hash, updatedAt: 123, tools: [{ name: "t", inputSchema: {} }] },
				{ configHash: hash, updatedAt: "2026-12-03T00:00:00Z", instructions: 42, tools: [] },
			]) {
				writeFileSync(file, JSON.stringify({ version: 1, servers: { docs: invalidEntry } }));
				expect(readCachedCatalog(file, serverEntry)).toBeUndefined();
			}

			const protoEntry = makeEntry("constructor", { url: "https://example.com/mcp" });
			writeFileSync(file, JSON.stringify({ version: 1, servers: {} }));
			expect(readCachedCatalog(file, protoEntry)).toBeUndefined();
			writeCachedCatalog(
				file,
				protoEntry,
				[{ name: "ok", inputSchema: { type: "object" } }],
				undefined,
				new Date("2026-12-03T00:00:00Z"),
			);
			expect(readCachedCatalog(file, protoEntry)?.tools).toEqual([{ name: "ok", inputSchema: { type: "object" } }]);
		});
	});

	describe("auth-crypto", () => {
		test("fails closed with uniform decryption error when IV length is empty or non-canonical", () => {
			const key = Buffer.alloc(32, 9);
			const aad = Buffer.from("nycode:mcp-auth.json");
			const sealed = JSON.parse(sealAuthStore('{"ok":true}', key, aad)) as {
				kind: string;
				ivBase64: string;
				tagBase64: string;
				ciphertextBase64: string;
			};

			const emptyIv = JSON.stringify({ ...sealed, ivBase64: "" });
			expect(() => openAuthStore(emptyIv, key, aad)).toThrow(/mcp-auth\.json could not be decrypted/);

			const shortIv = JSON.stringify({ ...sealed, ivBase64: Buffer.alloc(4, 1).toString("base64") });
			expect(() => openAuthStore(shortIv, key, aad)).toThrow(/mcp-auth\.json could not be decrypted/);

			expect(mcpAuthKey({ NYCODE_MCP_AUTH_KEY: "   " })).toBeUndefined();
		});
	});
});
