// NYCODE_MCP_AUTO_CODEMODE=0 turns autoEnableCodemode off over the files (bench arm nycode-mcp-toolsearch).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import { loadMcpConfig } from "../../../src/extensions/mcp/config.ts";

describe("MCP auto codemode env switch", () => {
	const dirs: string[] = [];
	const saved = {
		auto: process.env.NYCODE_MCP_AUTO_CODEMODE,
		search: process.env.NYCODE_MCP_TOOL_SEARCH,
		config: process.env.NYCODE_MCP_CONFIG,
	};

	beforeEach(() => {
		delete process.env.NYCODE_MCP_AUTO_CODEMODE;
		delete process.env.NYCODE_MCP_TOOL_SEARCH;
		delete process.env.NYCODE_MCP_CONFIG;
	});

	afterEach(() => {
		setManagedSettingsPath(undefined);
		for (const [key, name] of [
			["auto", "NYCODE_MCP_AUTO_CODEMODE"],
			["search", "NYCODE_MCP_TOOL_SEARCH"],
			["config", "NYCODE_MCP_CONFIG"],
		] as const) {
			if (saved[key] === undefined) delete process.env[name];
			else process.env[name] = saved[key];
		}
		while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true });
	});

	function load(fileConfig: object = {}) {
		const root = mkdtempSync(join(tmpdir(), "nycode-mcp-autocm-"));
		dirs.push(root);
		const agentDir = join(root, "agent");
		const cwd = join(root, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
		setManagedSettingsPath(join(root, "managed-settings.json"));
		writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { s: { command: "x" } }, ...fileConfig }));
		return loadMcpConfig({ agentDir, cwd, projectTrusted: false });
	}

	it("leaves autoEnableCodemode unset by default", () => {
		const loaded = load();
		expect(loaded.autoEnableCodemode).toBeUndefined();
		expect(loaded.autoEnableToolSearch).toBeUndefined();
	});

	it("=0 sets it to false over the file value", () => {
		process.env.NYCODE_MCP_AUTO_CODEMODE = "0";
		expect(load({ autoEnableCodemode: true }).autoEnableCodemode).toBe(false);
	});

	it("any other value keeps the file value", () => {
		process.env.NYCODE_MCP_AUTO_CODEMODE = "1";
		expect(load({ autoEnableCodemode: false }).autoEnableCodemode).toBe(false);
		expect(load({ autoEnableCodemode: true }).autoEnableCodemode).toBe(true);
	});

	it("pairs with NYCODE_MCP_TOOL_SEARCH=1 for the tool_search-only arm", () => {
		process.env.NYCODE_MCP_AUTO_CODEMODE = "0";
		process.env.NYCODE_MCP_TOOL_SEARCH = "1";
		const loaded = load();
		expect(loaded.autoEnableCodemode).toBe(false);
		expect(loaded.autoEnableToolSearch).toBe(true);
	});

	it("applies to a managed-exclusive config too", () => {
		process.env.NYCODE_MCP_AUTO_CODEMODE = "0";
		const root = mkdtempSync(join(tmpdir(), "nycode-mcp-autocm-"));
		dirs.push(root);
		const managedMcpFile = join(root, "managed-mcp.json");
		writeFileSync(managedMcpFile, JSON.stringify({ mcpServers: { m: { command: "x" } } }));
		setManagedSettingsPath(join(root, "managed-settings.json"));
		const loaded = loadMcpConfig({ agentDir: root, cwd: root, projectTrusted: false, managedMcpFile });
		expect(loaded.managedExclusive).toBe(true);
		expect(loaded.autoEnableCodemode).toBe(false);
	});
});
