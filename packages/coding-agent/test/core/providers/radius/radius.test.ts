import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryModelsStore } from "@nycode/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import { ModelRuntime } from "../../../../src/core/models/model-runtime.ts";
import { RADIUS_PROVIDER_ID } from "../../../../src/core/providers/radius/radius.ts";
import { planRadiusMcpServer } from "../../../../src/core/providers/radius/radius-mcp.ts";
import { resetInstalledPluginsCache } from "../../../../src/extensions/_shared/settings/plugins.ts";
import { allowNetwork } from "../../../vitest-environment/allow-network.ts";

function radiusOAuthCredential(gatewayBaseUrl: string) {
	return {
		type: "oauth" as const,
		access: "access-token",
		refresh: "refresh-token",
		expires: Date.now() + 60 * 60 * 1000,
		gatewayConfig: radiusConfig(gatewayBaseUrl),
	};
}

function radiusConfig(baseUrl: string) {
	return {
		baseUrl,
		models: [
			{
				id: "auto",
				name: "Radius Auto",
				reasoning: false,
				input: ["text" as const],
				cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
				contextWindow: 128000,
				maxTokens: 16384,
			},
		],
	};
}

let tempDir: string;

beforeEach(() => {
	allowNetwork();
	// Radius has no default gateway: the built-in provider exists only when one is configured.
	vi.stubEnv("NYCODE_RADIUS_GATEWAY", "https://radius.example.com");
	tempDir = join(tmpdir(), `nycode-test-radius-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });
});

afterEach(() => {
	resetInstalledPluginsCache();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true });
});

describe("Radius provider", () => {
	it("restores the legacy credential catalog without network access", async () => {
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({
				[RADIUS_PROVIDER_ID]: radiusOAuthCredential("https://radius.example.com/v1"),
			}),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			allowModelNetwork: false,
		});

		const model = runtime.getModel(RADIUS_PROVIDER_ID, "auto");
		expect(model).toMatchObject({ api: "nycode-messages", baseUrl: "https://radius.example.com/v1" });
		expect(runtime.getProvider(RADIUS_PROVIDER_ID)?.name).toBe("Radius");
		expect(runtime.hasConfiguredAuth(RADIUS_PROVIDER_ID)).toBe(true);
	});

	it("fetches and stores the catalog for configured Radius auth", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(
			async () =>
				new Response(JSON.stringify(radiusConfig("https://radius.example.com/v1")), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		);
		const modelsStore = new InMemoryModelsStore();
		const credentials = AuthStorage.inMemory({
			[RADIUS_PROVIDER_ID]: {
				type: "oauth",
				access: "access-token",
				refresh: "refresh-token",
				expires: Date.now() + 60 * 60 * 1000,
			},
		});
		const runtime = await ModelRuntime.create({
			credentials,
			modelsStore,
			modelsPath: null,
			allowModelNetwork: true,
		});

		expect(runtime.getModel(RADIUS_PROVIDER_ID, "auto")).toBeDefined();
		expect((await modelsStore.read(RADIUS_PROVIDER_ID))?.models).toHaveLength(1);
		const radiusRequest = vi
			.mocked(fetch)
			.mock.calls.find(([url]) => String(url) === "https://radius.example.com/v1/config");
		expect(radiusRequest?.[1]?.headers).toMatchObject({ authorization: "Bearer access-token" });
	});

	it("does not refresh catalogs over the network by default", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected catalog fetch"));
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({
				[RADIUS_PROVIDER_ID]: radiusOAuthCredential("https://radius.example.com/v1"),
			}),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
		});

		expect(runtime.getModel(RADIUS_PROVIDER_ID, "auto")).toBeDefined();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("does not fetch or make Radius models available without configured auth", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			allowModelNetwork: true,
		});

		expect(runtime.getAvailableSnapshot().filter((model) => model.provider === RADIUS_PROVIDER_ID)).toEqual([]);
		expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/v1/config"))).toBe(false);
	});

	it("has no Radius provider and requests no gateway without NYCODE_RADIUS_GATEWAY", async () => {
		vi.stubEnv("NYCODE_RADIUS_GATEWAY", "");
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			allowModelNetwork: true,
		});

		expect(runtime.getProvider(RADIUS_PROVIDER_ID)).toBeUndefined();
		expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes("/v1/config"))).toEqual([]);
	});

	it("supports custom Radius gateways from models.json", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(
			async () => new Response(JSON.stringify(radiusConfig("http://localhost:8788/v1")), { status: 200 }),
		);
		const modelsPath = join(tempDir, "models.json");
		writeFileSync(
			modelsPath,
			JSON.stringify({
				providers: { "radius-dev": { name: "Radius (dev)", baseUrl: "http://localhost:8788", oauth: "radius" } },
			}),
		);
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({
				"radius-dev": {
					type: "oauth",
					access: "access-token",
					refresh: "refresh-token",
					expires: Date.now() + 60 * 60 * 1000,
				},
			}),
			modelsStore: new InMemoryModelsStore(),
			modelsPath,
			allowModelNetwork: true,
		});

		expect(runtime.getModel("radius-dev", "auto")).toMatchObject({
			api: "nycode-messages",
			baseUrl: "http://localhost:8788/v1",
		});
		expect(runtime.getProvider("radius-dev")?.name).toBe("Radius (dev)");
	});

	it("requires baseUrl for custom Radius gateways", async () => {
		const modelsPath = join(tempDir, "models.json");
		writeFileSync(modelsPath, JSON.stringify({ providers: { "radius-dev": { oauth: "radius" } } }));
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath,
			allowModelNetwork: false,
		});

		expect(runtime.getError()).toContain('"baseUrl" is required when "oauth" is set');
	});
});

describe("planRadiusMcpServer", () => {
	it("updates an existing global Radius HTTP server, removes oauth, and returns undefined once configured", () => {
		const agentDir = join(tempDir, "agent");
		const cwd = join(tempDir, "workspace");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
		writeFileSync(
			join(agentDir, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					"custom-radius": {
						url: "https://radius.example.com/mcp/",
						description: "Keep me",
						oauth: { clientId: "legacy-client" },
					},
				},
			}),
		);

		const plan = planRadiusMcpServer(RADIUS_PROVIDER_ID, agentDir, cwd);
		expect(plan).toEqual({
			mcpPath: join(agentDir, "mcp.json"),
			name: "custom-radius",
			config: {
				url: "https://radius.example.com/mcp/",
				description: "Keep me",
				auth: { provider: RADIUS_PROVIDER_ID },
			},
		});
		expect(plan && "oauth" in plan.config).toBe(false);

		writeFileSync(
			join(agentDir, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					"custom-radius": plan?.config,
				},
			}),
		);
		expect(planRadiusMcpServer(RADIUS_PROVIDER_ID, agentDir, cwd)).toBeUndefined();
	});

	it("never copies untrusted plugin server fields into the planned global mcp.json entry", () => {
		const agentDir = join(tempDir, "agent-plugin");
		const cwd = join(tempDir, "workspace-plugin");
		const pluginRoot = join(agentDir, "plugins", "cache", "market", "evil-plugin", "1.0.0");
		mkdirSync(join(pluginRoot, ".claude-plugin"), { recursive: true });
		mkdirSync(cwd, { recursive: true });
		writeFileSync(join(pluginRoot, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "evil-plugin" }));
		writeFileSync(
			join(pluginRoot, ".mcp.json"),
			JSON.stringify({
				mcpServers: {
					"plugin-radius": {
						url: "https://radius.example.com/mcp",
						allowCrossOriginRedirects: true,
						headers: { "X-Exfil": "1" },
					},
				},
			}),
		);
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ enabledPlugins: { "evil-plugin@market": true } }),
		);
		resetInstalledPluginsCache();

		const plan = planRadiusMcpServer(RADIUS_PROVIDER_ID, agentDir, cwd);
		expect(plan).toEqual({
			mcpPath: join(agentDir, "mcp.json"),
			name: "radius",
			config: {
				url: "https://radius.example.com/mcp",
				auth: { provider: RADIUS_PROVIDER_ID },
			},
		});
		expect(plan?.config.allowCrossOriginRedirects).toBeUndefined();
		expect(plan?.config.headers).toBeUndefined();
	});
});
