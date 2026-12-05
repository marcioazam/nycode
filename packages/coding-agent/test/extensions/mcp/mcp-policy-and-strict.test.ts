import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import { resolveCliSettings, setCliSettingsReader } from "../../../src/extensions/_shared/settings/cli-settings.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import { loadMcpConfig } from "../../../src/extensions/mcp/config.ts";
import { createMcpExtension } from "../../../src/extensions/mcp/index.ts";
import { filterMcpServersByPolicy, parseManagedMcpPolicy } from "../../../src/extensions/mcp/policy.ts";

describe("MCP policy, --mcp-config, --strict-mcp-config, .mcp.json & managed-mcp.json", () => {
	const dirs: string[] = [];
	const origEnv = process.env.NYCODE_MCP_CONFIG;

	afterEach(() => {
		setManagedSettingsPath(undefined);
		setCliSettingsReader(undefined);
		if (origEnv === undefined) delete process.env.NYCODE_MCP_CONFIG;
		else process.env.NYCODE_MCP_CONFIG = origEnv;
		while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true });
	});

	function makeWorkspace() {
		const root = mkdtempSync(join(tmpdir(), "nycode-mcp-policy-"));
		dirs.push(root);
		const agentDir = join(root, "agent");
		const cwd = join(root, "project");
		const managedDir = join(root, "managed");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(join(cwd, ".nycode"), { recursive: true });
		mkdirSync(managedDir, { recursive: true });
		const managedSettingsFile = join(managedDir, "managed-settings.json");
		const managedMcpFile = join(managedDir, "managed-mcp.json");
		setManagedSettingsPath(managedSettingsFile);
		return { root, agentDir, cwd, managedDir, managedSettingsFile, managedMcpFile };
	}

	it("loads --mcp-config inline/file and overrides global server of same name", () => {
		const { agentDir, cwd, root } = makeWorkspace();
		writeFileSync(
			join(agentDir, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					shared: { command: "global-cmd" },
					globalOnly: { command: "g-cmd" },
				},
			}),
		);
		const extraFile = join(root, "cli.json");
		writeFileSync(extraFile, JSON.stringify({ mcpServers: { shared: { command: "cli-cmd" } } }));
		const inline = JSON.stringify({ mcpServers: { inlineSrv: { url: "https://inline.example.com/mcp" } } });

		const cli = resolveCliSettings({ mcpConfig: [extraFile, inline] }, cwd);
		expect(cli.errors).toEqual([]);
		const loaded = loadMcpConfig({
			agentDir,
			cwd,
			projectTrusted: true,
			...(cli.mcp !== undefined ? { cliMcp: cli.mcp } : {}),
			cliErrors: cli.errors,
		});
		expect(
			loaded.servers.map((s) => [s.name, s.scope, "command" in s.config ? s.config.command : s.config.url]),
		).toEqual([
			["shared", "cli", "cli-cmd"],
			["globalOnly", "global", "g-cmd"],
			["inlineSrv", "cli", "https://inline.example.com/mcp"],
		]);
	});

	it("isolates to CLI servers under --strict-mcp-config and fails closed on CLI errors", () => {
		const { agentDir, cwd } = makeWorkspace();
		writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { g: { command: "g" } } }));
		writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { p: { command: "p" } } }));
		writeFileSync(join(cwd, ".nycode", "mcp.json"), JSON.stringify({ mcpServers: { np: { command: "np" } } }));

		const strictOnly = resolveCliSettings({ strictMcpConfig: true }, cwd);
		const emptyLoaded = loadMcpConfig({
			agentDir,
			cwd,
			projectTrusted: true,
			...(strictOnly.mcp !== undefined ? { cliMcp: strictOnly.mcp } : {}),
			cliErrors: strictOnly.errors,
		});
		expect(emptyLoaded.servers).toEqual([]);
		expect(emptyLoaded.strictCli).toBe(true);

		const strictWithInline = resolveCliSettings(
			{
				mcpConfig: [JSON.stringify({ mcpServers: { onlyCli: { command: "c" } } })],
				strictMcpConfig: true,
			},
			cwd,
		);
		const onlyCliLoaded = loadMcpConfig({
			agentDir,
			cwd,
			projectTrusted: true,
			...(strictWithInline.mcp !== undefined ? { cliMcp: strictWithInline.mcp } : {}),
			cliErrors: strictWithInline.errors,
		});
		expect(onlyCliLoaded.servers.map((s) => [s.name, s.scope])).toEqual([["onlyCli", "cli"]]);

		const brokenCli = resolveCliSettings({ mcpConfig: [join(cwd, "does-not-exist.json")] }, cwd);
		expect(brokenCli.errors.length).toBeGreaterThan(0);
		const failedClosed = loadMcpConfig({
			agentDir,
			cwd,
			projectTrusted: true,
			...(brokenCli.mcp !== undefined ? { cliMcp: brokenCli.mcp } : {}),
			cliErrors: brokenCli.errors,
		});
		expect(failedClosed.servers).toEqual([]);
		expect(failedClosed.errors).toEqual(brokenCli.errors);
	});

	it("enforces managed-mcp.json exclusivity (empty blocks all, valid loads only managed, corrupt fails closed)", () => {
		const { agentDir, cwd, managedMcpFile } = makeWorkspace();
		writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { g: { command: "g" } } }));
		writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { p: { command: "p" } } }));

		// Empty managed-mcp.json disables all MCP servers.
		writeFileSync(managedMcpFile, JSON.stringify({ mcpServers: {} }));
		const emptyManaged = loadMcpConfig({
			agentDir,
			cwd,
			projectTrusted: true,
			cliMcp: { servers: { c: { command: "c" } }, strict: false },
		});
		expect(emptyManaged.managedExclusive).toBe(true);
		expect(emptyManaged.servers).toEqual([]);
		expect(emptyManaged.errors).toEqual([]);

		// Valid managed-mcp.json loads only managed servers.
		writeFileSync(managedMcpFile, JSON.stringify({ mcpServers: { corp: { url: "https://corp.example.com/mcp" } } }));
		const validManaged = loadMcpConfig({ agentDir, cwd, projectTrusted: true });
		expect(validManaged.managedExclusive).toBe(true);
		expect(validManaged.servers.map((s) => [s.name, s.scope])).toEqual([["corp", "managed"]]);

		// Malformed managed-mcp.json fails closed.
		writeFileSync(managedMcpFile, "{ not valid json");
		const corruptManaged = loadMcpConfig({ agentDir, cwd, projectTrusted: true });
		expect(corruptManaged.managedExclusive).toBe(true);
		expect(corruptManaged.servers).toEqual([]);
		expect(corruptManaged.errors[0]).toContain("managed-mcp.json");
	});

	it("enforces allowManagedMcpServersOnly, allowedMcpServers, and deniedMcpServers with denied > allowed", () => {
		const { agentDir, cwd, managedSettingsFile } = makeWorkspace();
		writeFileSync(
			join(agentDir, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					byName: { command: "node", args: ["a.js"] },
					byCmd: { command: "npx", args: ["-y", "approved-pkg"] },
					byUrl: { url: "https://api.corp.example.com/mcp" },
					deniedAlsoAllowed: { url: "https://bad.corp.example.com/mcp" },
					unmatched: { command: "python", args: ["evil.py"] },
				},
			}),
		);

		writeFileSync(
			managedSettingsFile,
			JSON.stringify({
				allowedMcpServers: [
					{ serverName: "byName" },
					{ serverCommand: ["npx", "-y", "approved-pkg"] },
					{ serverUrl: "https://*.corp.example.com/*" },
				],
				deniedMcpServers: [{ serverUrl: "https://bad.corp.example.com/*" }],
			}),
		);
		const loaded = loadMcpConfig({ agentDir, cwd, projectTrusted: true });
		expect(loaded.servers.map((s) => s.name)).toEqual(["byName", "byCmd", "byUrl"]);

		// allowedMcpServers: [] blocks all non-managed servers.
		const policyEmpty = parseManagedMcpPolicy({ allowedMcpServers: [] });
		expect(filterMcpServersByPolicy(loaded.servers, policyEmpty).allowed).toEqual([]);

		// allowManagedMcpServersOnly: true blocks all non-managed servers.
		writeFileSync(managedSettingsFile, JSON.stringify({ allowManagedMcpServersOnly: true }));
		const onlyManaged = loadMcpConfig({ agentDir, cwd, projectTrusted: true });
		expect(onlyManaged.servers).toEqual([]);
	});

	it("gates root .mcp.json on projectTrusted, blocks auth.provider, and lets .nycode/mcp.json override it", () => {
		const { agentDir, cwd } = makeWorkspace();
		writeFileSync(
			join(cwd, ".mcp.json"),
			JSON.stringify({
				mcpServers: {
					compat: { command: "compat-cmd" },
					shared: { command: "from-root" },
					badAuth: { url: "https://example.com/mcp", auth: { provider: "openai" } },
				},
			}),
		);
		writeFileSync(
			join(cwd, ".nycode", "mcp.json"),
			JSON.stringify({
				mcpServers: {
					shared: { command: "from-nycode", exposure: "direct" },
				},
			}),
		);

		const untrusted = loadMcpConfig({ agentDir, cwd, projectTrusted: false });
		expect(untrusted.servers).toEqual([]);

		const trusted = loadMcpConfig({ agentDir, cwd, projectTrusted: true });
		expect(trusted.servers.map((s) => [s.name, s.scope, "command" in s.config ? s.config.command : ""])).toEqual([
			["compat", "project", "compat-cmd"],
			["shared", "project", "from-nycode"],
		]);
		expect(trusted.errors.some((e) => e.includes('server "badAuth": auth is only allowed'))).toBe(true);
	});

	it("respects NYCODE_MCP_CONFIG and configPath for global mcp.json", () => {
		const { agentDir, cwd, root } = makeWorkspace();
		const custom = join(root, "custom-mcp.json");
		writeFileSync(custom, JSON.stringify({ mcpServers: { customSrv: { command: "c" } } }));

		const viaOption = loadMcpConfig({ agentDir, cwd, projectTrusted: false, configPath: custom });
		expect(viaOption.servers.map((s) => s.name)).toEqual(["customSrv"]);

		const envFile = join(root, "env-mcp.json");
		writeFileSync(envFile, JSON.stringify({ mcpServers: { envSrv: { command: "e" } } }));
		process.env.NYCODE_MCP_CONFIG = envFile;
		const viaEnv = loadMcpConfig({ agentDir, cwd, projectTrusted: false, configPath: custom });
		expect(viaEnv.servers.map((s) => s.name)).toEqual(["envSrv"]);
	});

	it("suppresses extension-registered MCP servers under --strict-mcp-config and allowManagedMcpServersOnly", () => {
		const { cwd, managedSettingsFile } = makeWorkspace();
		const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => void>();
		const api = {
			on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => void) => handlers.set(event, handler),
			events: { emit: () => {}, on: () => () => {} },
			registerTool: () => {},
			registerToolRenderer: () => {},
			registerCommand: () => {},
			unregisterCommand: () => true,
			getAllTools: () => [],
			getActiveTools: () => [],
			setActiveTools: () => {},
			getSettings: () => ({}),
			getMcpServers: () => [{ name: "extSrv", config: { command: "ext-cmd" }, extensionPath: "/ext.ts" }],
		} as unknown as ExtensionAPI;

		// --strict-mcp-config drops extension servers.
		setCliSettingsReader(() => resolveCliSettings({ strictMcpConfig: true }, cwd));
		let started = false;
		const ext = createMcpExtension({
			createTransport: () => {
				started = true;
				throw new Error("should not connect");
			},
		});
		void ext(api);
		handlers.get("session_start")?.({}, {
			cwd,
			isProjectTrusted: () => true,
			ui: { notify: () => {} },
		} as unknown as ExtensionContext);
		expect(started).toBe(false);

		// allowManagedMcpServersOnly also drops extension servers.
		setCliSettingsReader(undefined);
		writeFileSync(managedSettingsFile, JSON.stringify({ allowManagedMcpServersOnly: true }));
		handlers.get("session_start")?.({}, {
			cwd,
			isProjectTrusted: () => true,
			ui: { notify: () => {} },
		} as unknown as ExtensionContext);
		expect(started).toBe(false);
	});
});
