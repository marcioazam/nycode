import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../../src/core/auth/auth-storage.ts";
import { runMcpCommand } from "../../../../src/extensions/mcp/cli/cli.ts";
import { serveMcpStdio } from "../../../../src/extensions/mcp/cli/serve.ts";
import { McpOAuthCredentialStore } from "../../../../src/extensions/mcp/oauth/oauth.ts";

describe("MCP CLI & OAuth hardening regressions (U02-EXT30)", () => {
	it("passes --help / -h after -- or after stdio command to the server config instead of printing Nycode help", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-mcp-cli-help-"));
		try {
			const out: string[] = [];
			const err: string[] = [];
			const code1 = await runMcpCommand(["add", "srv1", "--", "mycmd", "--help"], {
				agentDir: dir,
				cwd: dir,
				log: (line) => out.push(line),
				error: (line) => err.push(line),
			});
			expect(code1).toBe(0);
			expect(err).toEqual([]);

			const code2 = await runMcpCommand(["add", "srv2", "othercmd", "-h"], {
				agentDir: dir,
				cwd: dir,
				log: (line) => out.push(line),
				error: (line) => err.push(line),
			});
			expect(code2).toBe(0);
			expect(err).toEqual([]);

			const saved = JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8")) as {
				mcpServers: Record<string, { command?: string; args?: string[] }>;
			};
			expect(saved.mcpServers.srv1).toEqual({ command: "mycmd", args: ["--help"] });
			expect(saved.mcpServers.srv2).toEqual({ command: "othercmd", args: ["-h"] });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("handles end+close on serveMcpStdio input stream cleanly without throwing or double-stopping", async () => {
		const input = new PassThrough();
		const output = new PassThrough();
		const errors: Error[] = [];
		const serving = serveMcpStdio({
			cwd: tmpdir(),
			tools: ["read"],
			input,
			output,
			onError: (err) => errors.push(err),
		});
		input.end();
		input.destroy();
		const code = await serving;
		expect(code).toBe(0);
		expect(errors).toEqual([]);
	});

	it("ignores Object.prototype keys in McpOAuthCredentialStore.remove", () => {
		const store = new McpOAuthCredentialStore(new InMemoryAuthStorageBackend());
		expect(store.remove("toString", "https://example.com")).toBe(false);
		expect(store.remove("constructor", "https://example.com")).toBe(false);
	});
});
