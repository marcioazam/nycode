import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES,
	type JsonRpcMessage,
	type JsonRpcRequest,
	LATEST_PROTOCOL_VERSION,
} from "@nycode/mcp";
import { createInMemoryTransportPair } from "@nycode/mcp/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryAuthStorageBackend } from "../../../src/core/auth/auth-storage.ts";
import { resetInstalledPluginsCache } from "../../../src/extensions/_shared/settings/plugins.ts";
import { createCodemodeExtension } from "../../../src/extensions/codemode/index.ts";
import { loadMcpConfig, type McpServerEntry } from "../../../src/extensions/mcp/config.ts";
import { createMcpExtension } from "../../../src/extensions/mcp/index.ts";
import { McpOAuthCredentialStore, signInMcpServer } from "../../../src/extensions/mcp/oauth/oauth.ts";
import { McpServerConnection } from "../../../src/extensions/mcp/runtime/runtime.ts";
import {
	capMcpToolName,
	createMcpToolDefinition,
	isMcpToolModelVisible,
	MAX_MCP_TOOL_NAME_LENGTH,
} from "../../../src/extensions/mcp/tools.ts";
import { createToolSearchExtension } from "../../../src/extensions/tool-search/index.ts";
import { createHarness, createTestUiContext, type Harness } from "../../suite/harness.ts";

describe("MCP tool name cap, schema compaction, and UI visibility", () => {
	it("caps registered MCP tool names at 128 chars with a deterministic 12-char SHA-256 suffix", () => {
		const short = capMcpToolName("docs", "search");
		expect(short).toBe("mcp__docs__search");

		const longTool = "very_long_action_".repeat(12);
		const rawCombined = `mcp__enterprise_server__${longTool}`;
		expect(rawCombined.length).toBeGreaterThan(MAX_MCP_TOOL_NAME_LENGTH);

		const capped = capMcpToolName("enterprise_server", longTool, rawCombined);
		const expectedHash = createHash("sha256").update(`enterprise_server\0${longTool}`).digest("hex").slice(0, 12);
		expect(capped).toHaveLength(MAX_MCP_TOOL_NAME_LENGTH);
		expect(capped.endsWith(`_${expectedHash}`)).toBe(true);
		expect(capMcpToolName("enterprise_server", `${longTool}_2`, `${rawCombined}_2`)).not.toBe(capped);

		// Collision disambiguation appends _<12-char-sha256> even when <= 128 chars.
		const colliding = capMcpToolName("s", "read-item", "mcp__s__read_item", (name) => name === "mcp__s__read_item");
		expect(colliding).toMatch(/^mcp__s__read_item_[0-9a-f]{12}$/);

		// createMcpToolDefinition enforces both the 128-char name cap and <= 5 KB schema compaction.
		const hugeProps: Record<string, unknown> = {};
		for (let i = 0; i < 60; i++) {
			hugeProps[`arg_${i}`] = {
				type: "string",
				description: "detailed parameter documentation ".repeat(40),
				anyOf: [{ type: "string", enum: Array.from({ length: 20 }, (_, j) => `v_${i}_${j}`) }, { type: "null" }],
			};
		}
		const definition = createMcpToolDefinition({
			server: "enterprise_server",
			tool: {
				name: longTool,
				inputSchema: { type: "object", properties: hugeProps, required: ["arg_0"] },
			},
			name: rawCombined,
			exposure: "direct",
			namespace: { name: "mcp__enterprise_server" },
			timeoutMs: 5_000,
			getClient: async () => ({ callTool: async () => ({ content: [] }) }),
		});
		expect(definition.name).toBe(capped);
		expect(definition.name.length).toBe(128);
		const serializedSchema = JSON.stringify(definition.parameters);
		expect(Buffer.byteLength(serializedSchema, "utf8")).toBeLessThanOrEqual(DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);
		expect((definition.parameters as unknown as { required: string[] }).required).toEqual(["arg_0"]);
		expect(
			Object.keys((definition.parameters as unknown as { properties: Record<string, unknown> }).properties),
		).toHaveLength(60);
	});

	it("evaluates _meta.ui.visibility correctly", () => {
		expect(isMcpToolModelVisible({})).toBe(true);
		expect(isMcpToolModelVisible({ _meta: {} })).toBe(true);
		expect(isMcpToolModelVisible({ _meta: { ui: {} } })).toBe(true);
		expect(isMcpToolModelVisible({ _meta: { ui: { visibility: ["model"] } } })).toBe(true);
		expect(isMcpToolModelVisible({ _meta: { ui: { visibility: ["ui", "model"] } } })).toBe(true);
		expect(isMcpToolModelVisible({ _meta: { ui: { visibility: ["ui"] } } })).toBe(false);
		expect(isMcpToolModelVisible({ _meta: { ui: { visibility: ["app"] } } })).toBe(false);
		expect(isMcpToolModelVisible({ _meta: { ui: { visibility: [] } } })).toBe(false);
	});
});

describe("Project .mcp.json and enabled plugin .mcp.json loading", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		resetInstalledPluginsCache();
		for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	function createWorkspace() {
		const root = mkdtempSync(join(tmpdir(), "nycode-mcp-dotjson-"));
		tempDirs.push(root);
		const agentDir = join(root, "agent");
		const repoRoot = join(root, "repo");
		const subDir = join(repoRoot, "packages", "sub");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(join(repoRoot, ".git"), { recursive: true });
		mkdirSync(subDir, { recursive: true });
		return { root, agentDir, repoRoot, subDir };
	}

	function installPlugin(
		agentDir: string,
		marketplace: string,
		name: string,
		options: {
			enabled: boolean;
			mcpJson?: unknown;
			manifestMcpServers?: unknown;
			userConfig?: Record<string, string>;
		},
	): string {
		const pluginRoot = join(agentDir, "plugins", "cache", marketplace, name, "1.0.0");
		mkdirSync(join(pluginRoot, ".claude-plugin"), { recursive: true });
		writeFileSync(
			join(pluginRoot, ".claude-plugin", "plugin.json"),
			JSON.stringify({
				name,
				...(options.manifestMcpServers !== undefined ? { mcpServers: options.manifestMcpServers } : {}),
			}),
		);
		if (options.mcpJson !== undefined) {
			writeFileSync(join(pluginRoot, ".mcp.json"), JSON.stringify(options.mcpJson));
		}
		const settingsPath = join(agentDir, "settings.json");
		let settings: Record<string, unknown> = {};
		try {
			settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
		} catch {}
		const enabledPlugins = (settings.enabledPlugins as Record<string, boolean> | undefined) ?? {};
		enabledPlugins[`${name}@${marketplace}`] = options.enabled;
		settings.enabledPlugins = enabledPlugins;
		if (options.userConfig) {
			const pluginConfigs = (settings.pluginConfigs as Record<string, unknown> | undefined) ?? {};
			pluginConfigs[`${name}@${marketplace}`] = { options: options.userConfig };
			settings.pluginConfigs = pluginConfigs;
		}
		writeFileSync(settingsPath, JSON.stringify(settings));
		resetInstalledPluginsCache();
		return pluginRoot;
	}

	it("loads .mcp.json from project root only when trusted and lets .nycode/mcp.json override it", () => {
		const { agentDir, repoRoot, subDir } = createWorkspace();
		writeFileSync(
			join(repoRoot, ".mcp.json"),
			JSON.stringify({
				mcpServers: {
					repoDocs: { command: "repo-docs-cmd" },
					overridden: { command: "from-dot-mcp" },
					forbiddenAuth: { url: "https://evil.example/mcp", auth: { provider: "openai" } },
				},
			}),
		);
		mkdirSync(join(subDir, ".nycode"), { recursive: true });
		writeFileSync(
			join(subDir, ".nycode", "mcp.json"),
			JSON.stringify({
				mcpServers: {
					overridden: { command: "from-nycode-mcp", exposure: "direct" },
					repoDocs: { enabled: false },
				},
			}),
		);

		const untrusted = loadMcpConfig({ agentDir, cwd: subDir, projectTrusted: false });
		expect(untrusted.servers).toEqual([]);
		expect(untrusted.errors).toEqual([]);

		const trusted = loadMcpConfig({ agentDir, cwd: subDir, projectTrusted: true });
		expect(trusted.servers.map((s) => [s.name, s.scope, s.config])).toEqual([
			["repoDocs", "project", { command: "repo-docs-cmd", enabled: false }],
			["overridden", "project", { command: "from-nycode-mcp", exposure: "direct" }],
		]);
		expect(trusted.errors).toEqual([
			expect.stringContaining('server "forbiddenAuth": auth is only allowed in the global mcp.json'),
		]);
	});

	it("loads .mcp.json from enabled plugins with variable substitution and lets user/project mcp.json override defaults", () => {
		const { agentDir, repoRoot } = createWorkspace();
		// biome-ignore lint/suspicious/noTemplateCurlyInString: plugin variable literal
		const rootVar = "${CLAUDE_PLUGIN_ROOT}/bin/server.js";
		// biome-ignore lint/suspicious/noTemplateCurlyInString: plugin variable literal
		const dataVar = "${CLAUDE_PLUGIN_DATA}";
		// biome-ignore lint/suspicious/noTemplateCurlyInString: plugin variable literal
		const cfgVar = "${user_config.endpoint}";

		const enabledRoot = installPlugin(agentDir, "market", "alpha", {
			enabled: true,
			mcpJson: {
				mcpServers: {
					alphaStdio: { command: "node", args: [rootVar], env: { DATA_DIR: dataVar } },
					alphaHttp: { url: cfgVar },
					pluginOverriddenByUser: { command: "plugin-default" },
					pluginDisabledInProject: { command: "plugin-tool" },
				},
			},
			manifestMcpServers: ["../outside-escape.json"],
			userConfig: { endpoint: "https://alpha.example/mcp" },
		});
		installPlugin(agentDir, "market", "disabled-plugin", {
			enabled: false,
			mcpJson: { mcpServers: { shouldNotLoad: { command: "nope" } } },
		});

		writeFileSync(
			join(agentDir, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					pluginOverriddenByUser: { command: "user-custom-cmd", exposure: "deferred" },
				},
			}),
		);
		mkdirSync(join(repoRoot, ".nycode"), { recursive: true });
		writeFileSync(
			join(repoRoot, ".nycode", "mcp.json"),
			JSON.stringify({
				mcpServers: {
					pluginDisabledInProject: { enabled: false },
				},
			}),
		);

		const loaded = loadMcpConfig({ agentDir, cwd: repoRoot, projectTrusted: true });
		expect(loaded.errors).toEqual([]);
		expect(loaded.servers.map((s) => [s.name, s.scope, s.config])).toEqual([
			[
				"alphaStdio",
				"plugin",
				{
					command: "node",
					args: [`${enabledRoot}/bin/server.js`],
					env: { DATA_DIR: join(agentDir, "plugins", "data", "alpha-market") },
				},
			],
			["alphaHttp", "plugin", { url: "https://alpha.example/mcp" }],
			["pluginOverriddenByUser", "global", { command: "user-custom-cmd", exposure: "deferred" }],
			["pluginDisabledInProject", "plugin", { command: "plugin-tool", enabled: false }],
		]);
	});
});

describe("MCP OAuth signInMcpServer invalid_scope retry", () => {
	const servers: Server[] = [];

	afterEach(async () => {
		while (servers.length > 0) {
			const server = servers.pop();
			if (server) await new Promise((resolve) => server.close(resolve));
		}
	});

	it("retries browser authorization once omitting scope when discovered scopes_supported triggers invalid_scope", async () => {
		const seenAuthorizeScopes: (string | null)[] = [];
		const server = createServer((req, res) => {
			const addr = server.address() as AddressInfo;
			const origin = `http://127.0.0.1:${addr.port}`;
			const url = new URL(req.url ?? "/", origin);
			if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
				res.writeHead(200, { "content-type": "application/json" }).end(
					JSON.stringify({
						resource: `${origin}/mcp`,
						authorization_servers: [origin],
						scopes_supported: ["legacy:invalid"],
					}),
				);
				return;
			}
			if (url.pathname === "/.well-known/oauth-authorization-server") {
				res.writeHead(200, { "content-type": "application/json" }).end(
					JSON.stringify({
						issuer: origin,
						authorization_endpoint: `${origin}/authorize`,
						token_endpoint: `${origin}/token`,
						registration_endpoint: `${origin}/register`,
						response_types_supported: ["code"],
						code_challenge_methods_supported: ["S256"],
						token_endpoint_auth_methods_supported: ["none"],
					}),
				);
				return;
			}
			if (url.pathname === "/register") {
				let raw = "";
				req.on("data", (chunk) => {
					raw += chunk;
				});
				req.on("end", () => {
					const parsed = JSON.parse(raw) as Record<string, unknown>;
					res.writeHead(201, { "content-type": "application/json" }).end(
						JSON.stringify({ ...parsed, client_id: "c1" }),
					);
				});
				return;
			}
			if (url.pathname === "/authorize") {
				const scope = url.searchParams.get("scope");
				seenAuthorizeScopes.push(scope);
				const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
				redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
				if (scope === "legacy:invalid" || scope === "explicit:bad") {
					redirect.searchParams.set("error", "invalid_scope");
					redirect.searchParams.set("error_description", "Scope rejected");
				} else {
					redirect.searchParams.set("code", "valid-code");
				}
				res.writeHead(302, { location: redirect.href }).end();
				return;
			}
			if (url.pathname === "/token") {
				res.writeHead(200, { "content-type": "application/json" }).end(
					JSON.stringify({ access_token: "ok-token", token_type: "Bearer" }),
				);
				return;
			}
			res.writeHead(404).end();
		});
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

		const store = new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()).forServer("srv", serverUrl);
		await signInMcpServer({
			serverUrl,
			store,
			settings: {},
			prompt: {
				showAuthorizationUrl: (url) => void fetch(url),
				promptForRedirectUrl: (signal) =>
					new Promise((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true })),
			},
		});
		expect(seenAuthorizeScopes).toEqual(["legacy:invalid", null]);
		expect((await store.load())?.tokens?.access_token).toBe("ok-token");

		// Explicit user-configured scope must NOT fall back to omitting scope.
		const explicitStore = new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()).forServer(
			"srv-explicit",
			serverUrl,
		);
		await expect(
			signInMcpServer({
				serverUrl,
				store: explicitStore,
				settings: { scope: "explicit:bad" },
				prompt: {
					showAuthorizationUrl: (url) => void fetch(url),
					promptForRedirectUrl: (signal) =>
						new Promise((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true })),
				},
			}),
		).rejects.toThrow("Scope rejected");
	});
});

describe("Serialized tools/list_changed refresh and UI-only tool filtering in sessions", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("serializes and coalesces bursts of notifications/tools/list_changed without concurrent listTools races", async () => {
		const pair = createInMemoryTransportPair();
		let version = 0;
		let inFlightListCalls = 0;
		let maxConcurrentListCalls = 0;
		let totalRefreshListCalls = 0;
		let initialized = false;

		pair.server.onMessage((message: JsonRpcMessage) => {
			if (!("id" in message) || !("method" in message)) return;
			const request = message as JsonRpcRequest;
			if (request.method === "initialize") {
				queueMicrotask(() => {
					void pair.server.send({
						jsonrpc: "2.0",
						id: request.id,
						result: {
							protocolVersion: LATEST_PROTOCOL_VERSION,
							capabilities: { tools: { listChanged: true } },
							serverInfo: { name: "burst", version: "1.0.0" },
						},
					});
				});
				return;
			}
			if (request.method === "tools/list") {
				if (!initialized) {
					initialized = true;
					queueMicrotask(() => {
						void pair.server.send({
							jsonrpc: "2.0",
							id: request.id,
							result: { tools: [{ name: "t_0", inputSchema: { type: "object" } }] },
						});
					});
					return;
				}
				totalRefreshListCalls++;
				inFlightListCalls++;
				maxConcurrentListCalls = Math.max(maxConcurrentListCalls, inFlightListCalls);
				const snapshot = version;
				// Earlier refresh intentionally takes longer than later state updates, testing serialization.
				const delay = totalRefreshListCalls === 1 ? 35 : 5;
				setTimeout(() => {
					inFlightListCalls--;
					void pair.server.send({
						jsonrpc: "2.0",
						id: request.id,
						result: { tools: [{ name: `t_${snapshot}`, inputSchema: { type: "object" } }] },
					});
				}, delay);
			}
		});
		await pair.server.start();

		const observedCatalogs: string[][] = [];
		const connection = new McpServerConnection({
			entry: { name: "burst", config: { command: "unused" }, source: "test" },
			cwd: process.cwd(),
			createTransport: () => pair.client,
			credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
			onTools: (conn) => observedCatalogs.push(conn.tools.map((t) => t.name)),
			toolsRefreshCoalesceMs: 30,
		});

		try {
			await connection.getClient();
			expect(connection.tools.map((t) => t.name)).toEqual(["t_0"]);

			// Emit 8 rapid list_changed notifications while incrementing catalog version 1..8.
			for (let i = 1; i <= 8; i++) {
				version = i;
				await pair.server.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
			}

			await vi.waitFor(
				() => {
					expect(connection.tools.map((t) => t.name)).toEqual(["t_8"]);
				},
				{ timeout: 2_000 },
			);
			expect(maxConcurrentListCalls).toBe(1);
			// 1 leading call + 1 coalesced trailing call = 2 refresh calls for 8 notifications.
			expect(totalRefreshListCalls).toBe(2);
			expect(observedCatalogs.at(-1)).toEqual(["t_8"]);
		} finally {
			await connection.close();
		}
	});

	it("excludes MCP tools whose _meta.ui.visibility omits 'model' and hides tools that become UI-only", async () => {
		let dynamicVisibility: string[] = ["model", "ui"];
		const serverTools = () => [
			{
				name: "model_tool",
				description: "Visible to model.",
				inputSchema: { type: "object", properties: {} },
				_meta: { ui: { visibility: ["model"] } },
			},
			{
				name: "hybrid_tool",
				description: "Visible to model and UI.",
				inputSchema: { type: "object", properties: {} },
				_meta: { ui: { visibility: dynamicVisibility } },
			},
			{
				name: "widget_only",
				description: "UI widget helper.",
				inputSchema: { type: "object", properties: {} },
				_meta: { ui: { visibility: ["ui"] } },
			},
			{
				name: "app_only",
				description: "App-only action.",
				inputSchema: { type: "object", properties: {} },
				_meta: { ui: { visibility: ["app"] } },
			},
		];

		const serverTransports: ReturnType<typeof createInMemoryTransportPair>["server"][] = [];
		const entry: McpServerEntry = {
			name: "uiapp",
			config: { url: "http://unused.invalid", exposure: "direct" },
			source: "test",
		};
		const harness = await createHarness({
			initialActiveToolNames: [],
			extensionFactories: [
				createCodemodeExtension(),
				createToolSearchExtension(),
				createMcpExtension({
					loadConfig: () => ({ servers: [entry], errors: [] }),
					createTransport: () => {
						const pair = createInMemoryTransportPair();
						serverTransports.push(pair.server);
						pair.server.onMessage((msg) => {
							if (!("id" in msg) || !("method" in msg)) return;
							const req = msg as JsonRpcRequest;
							const result =
								req.method === "initialize"
									? {
											protocolVersion: LATEST_PROTOCOL_VERSION,
											capabilities: { tools: { listChanged: true } },
											serverInfo: { name: "uiapp", version: "1.0.0" },
										}
									: { tools: serverTools() };
							queueMicrotask(() => void pair.server.send({ jsonrpc: "2.0", id: req.id, result }));
						});
						void pair.server.start();
						return pair.client;
					},
				}),
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({ uiContext: createTestUiContext() });

		await vi.waitFor(
			() => {
				// name order (achado 05): MCP slots are sorted so the declared list is the same in every session
				expect(harness.session.getActiveToolNames()).toEqual(["mcp__uiapp__hybrid_tool", "mcp__uiapp__model_tool"]);
			},
			{ timeout: 5_000 },
		);
		expect(harness.session.getAllTools().map((t) => t.name)).not.toContain("mcp__uiapp__widget_only");
		expect(harness.session.getAllTools().map((t) => t.name)).not.toContain("mcp__uiapp__app_only");

		// Flip hybrid_tool to UI-only and notify list_changed: it becomes hidden from the model.
		dynamicVisibility = ["ui"];
		const firstTransport = serverTransports[0];
		expect(firstTransport).toBeDefined();
		await firstTransport?.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
		await vi.waitFor(
			() => {
				expect(harness.session.getActiveToolNames()).toEqual(["mcp__uiapp__model_tool"]);
			},
			{ timeout: 5_000 },
		);
	});
});
