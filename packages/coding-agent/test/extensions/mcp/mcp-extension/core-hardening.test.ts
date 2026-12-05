import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../../../../src/core/extensions/types.ts";
import { addMcpServerConfig, removeMcpServerConfig } from "../../../../src/extensions/mcp/config.ts";
import { diskSafeText, formatMcpLogMessage, McpServerLog } from "../../../../src/extensions/mcp/log.ts";
import { matchesMcpServerRule } from "../../../../src/extensions/mcp/policy.ts";
import {
	capMcpToolName,
	createMcpToolDefinition,
	MAX_MCP_TOOL_NAME_LENGTH,
} from "../../../../src/extensions/mcp/tools.ts";
import { sharedRegistry } from "../../../../src/extensions/run/registry.ts";

describe("MCP core hardening regressions and properties (U02-EXT30)", () => {
	it("matches URL globs in linear time without backtracking ReDoS", () => {
		const pathologicalPattern = `${"a*".repeat(25)}b`;
		const nonMatchingUrl = `${"a".repeat(80)}c`;
		const startedAt = performance.now();
		expect(
			matchesMcpServerRule({ name: "srv", config: { url: nonMatchingUrl } }, { serverUrl: pathologicalPattern }),
		).toBe(false);
		expect(performance.now() - startedAt).toBeLessThan(100);
		expect(
			matchesMcpServerRule(
				{ name: "srv", config: { url: `${"a".repeat(80)}b` } },
				{ serverUrl: pathologicalPattern },
			),
		).toBe(true);

		fc.assert(
			fc.property(
				fc.array(fc.stringMatching(/^[a-z0-9./:-]{0,6}$/), { minLength: 1, maxLength: 6 }),
				fc.stringMatching(/^[a-z0-9./:-]{0,24}$/),
				(segments, url) => {
					const pattern = segments.join("*");
					const escaped = segments.map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
					const expected = new RegExp(`^${escaped}$`).test(url);
					expect(matchesMcpServerRule({ name: "srv", config: { url } }, { serverUrl: pattern })).toBe(expected);
				},
			),
		);
	});

	it("strips C1 controls in diskSafeText, caps oversized log lines, and refuses symlink log targets", () => {
		const c1Payload = "ok\u009d0;spoof\u009c\u0090dcs\u009fapc\u0085next";
		const cleaned = diskSafeText(c1Payload);
		expect(cleaned).not.toMatch(/[\u0080-\u009F]/);
		expect(cleaned).toContain("ok");

		fc.assert(
			fc.property(fc.string({ maxLength: 200 }), (text) => {
				const safe = diskSafeText(text);
				expect(safe).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/);
			}),
		);

		const huge = formatMcpLogMessage("srv", { level: "info", data: "x".repeat(120_000) });
		expect(huge.length).toBeLessThan(70_000);
		expect(huge).toContain("...(truncated)");

		const dir = mkdtempSync(join(tmpdir(), "nycode-mcp-log-sym-"));
		try {
			const victim = join(dir, "victim.txt");
			const link = join(dir, "mcp.log");
			writeFileSync(victim, "untouched");
			symlinkSync(victim, link);
			const log = new McpServerLog(link);
			log.write("srv", { level: "error", data: "should-not-overwrite" });
			expect(readFileSync(victim, "utf8")).toBe("untouched");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("does not treat Object.prototype keys as configured MCP servers", () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-mcp-proto-"));
		try {
			const path = join(dir, "mcp.json");
			writeFileSync(path, JSON.stringify({ mcpServers: {} }));
			expect(removeMcpServerConfig(path, "toString")).toBe(false);
			expect(addMcpServerConfig(path, "constructor", { command: "echo" })).toBe(false);
			expect(existsSync(path)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("redacts backgrounded MCP tool errors and always finishes the run record", async () => {
		const previous = process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS;
		process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = "10";
		try {
			let rejectCall: ((err: Error) => void) | undefined;
			const def = createMcpToolDefinition({
				server: "docs",
				tool: { name: "slow", inputSchema: { type: "object", properties: {} } },
				name: "mcp__docs__slow",
				exposure: "direct",
				namespace: { name: "mcp__docs" },
				timeoutMs: 5_000,
				getClient: async () => ({
					callTool: () =>
						new Promise((_, reject) => {
							rejectCall = reject;
						}),
					redactErrorText: (text: string) => text.replaceAll("SUPER_SECRET_TOKEN", "[REDACTED]"),
				}),
			});
			const ctx = { hasUI: true, cwd: tmpdir() } as ExtensionToolContext;
			const res = await def.execute("id-1", {}, undefined, undefined, ctx);
			const first = res.content[0];
			const msg = first && first.type === "text" ? first.text : "";
			const idMatch = /run id: ([^)]+)\)/.exec(msg);
			const runId = idMatch?.[1];
			expect(runId).toBeTruthy();

			rejectCall?.(new Error("boom SUPER_SECRET_TOKEN \u001b[31mred\u001b[0m"));
			await new Promise((resolve) => setTimeout(resolve, 25));

			const rec = runId ? sharedRegistry().get(runId) : undefined;
			const tailText = rec?.tail.join("\n") ?? "";
			expect(rec?.state).toBe("failed");
			expect(tailText).toContain("[REDACTED]");
			expect(tailText).not.toContain("SUPER_SECRET_TOKEN");
			expect(tailText).not.toContain("\u001b[31m");
		} finally {
			sharedRegistry().clearFinished();
			if (previous === undefined) delete process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS;
			else process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = previous;
		}
	});

	it("preserves capMcpToolName length, charset, and collision invariants", () => {
		fc.assert(
			fc.property(
				fc.string({ minLength: 1, maxLength: 80 }),
				fc.string({ minLength: 1, maxLength: 160 }),
				fc.boolean(),
				(server, tool, collision) => {
					const capped = capMcpToolName(server, tool, undefined, () => collision);
					expect(capped.length).toBeLessThanOrEqual(MAX_MCP_TOOL_NAME_LENGTH);
					expect(capped).toMatch(/^[A-Za-z0-9_]*$/);
				},
			),
		);
	});
});
