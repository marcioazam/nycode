// Wave-3 wiring in createAgentSession (OpenCode audit): hideDeniedTools (12), openaiLowVerbosity (13) and the
// parent's cache affinity key (22). Each case checks the flagged path and that the default request is unchanged.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	getCurrentTools,
	InMemoryModelsStore,
	type SimpleStreamOptions,
} from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentSession } from "../../../../src/core/agent-session/sdk.ts";
import { AuthStorage } from "../../../../src/core/auth/auth-storage.ts";
import type { ToolDefinition } from "../../../../src/core/extensions/types.ts";
import { ModelRuntime } from "../../../../src/core/models/model-runtime.ts";
import { clearPermissionPolicyCache } from "../../../../src/core/permissions/policy.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { type Settings, SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { createTestResourceLoader } from "../../../session-builders/session-builders.ts";

const ENV_KEYS = ["HOME", "NYCODE_CODING_AGENT_DIR", "NYCODE_CACHE_AFFINITY_KEY"] as const;

let dir: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
	saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
	dir = mkdtempSync(join(tmpdir(), "nycode-wiring-sdk-"));
	mkdirSync(join(dir, "agent"), { recursive: true });
	process.env.HOME = dir;
	process.env.NYCODE_CODING_AGENT_DIR = join(dir, "agent");
	delete process.env.NYCODE_CACHE_AFFINITY_KEY;
	clearPermissionPolicyCache();
});

afterEach(() => {
	for (const key of ENV_KEYS) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	clearPermissionPolicyCache();
	rmSync(dir, { recursive: true, force: true });
});

interface Seen {
	options: SimpleStreamOptions | undefined;
	toolNames: string[];
}

/** Runs one prompt through createAgentSession with the faux provider and reports what the request carried. */
async function runPrompt(
	settings: Partial<Settings>,
	customTools: ToolDefinition[] = [],
): Promise<{ seen: Seen; sessionId: string }> {
	const runtime = await ModelRuntime.create({
		credentials: AuthStorage.inMemory(),
		modelsStore: new InMemoryModelsStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	const faux = fauxProvider({ models: [{ id: "m", contextWindow: 10_000, maxTokens: 1000, input: ["text"] }] });
	runtime.registerNativeProvider(faux.provider);
	const seen: Seen = { options: undefined, toolNames: [] };
	faux.setResponses([
		(context, options) => {
			seen.options = options;
			seen.toolNames = getCurrentTools(context.messages).map((tool) => tool.name);
			return fauxAssistantMessage("ok");
		},
	]);
	const { session } = await createAgentSession({
		cwd: dir,
		agentDir: join(dir, "agent"),
		modelRuntime: runtime,
		sessionManager: SessionManager.inMemory(dir),
		settingsManager: SettingsManager.inMemory(settings),
		resourceLoader: createTestResourceLoader(),
		model: runtime.getModel("faux", "m"),
		customTools,
	});
	try {
		if (customTools.length > 0) session.setActiveToolsByName(["read", ...customTools.map((tool) => tool.name)]);
		await session.prompt("hi");
		return { seen, sessionId: session.sessionId };
	} finally {
		session.dispose();
	}
}

describe("hideDeniedTools (finding 12)", () => {
	const denyEdit = () =>
		writeFileSync(
			join(dir, "agent", "settings.json"),
			JSON.stringify({ permissions: { engine: "native", deny: ["Edit", "Bash(rm *)"] } }),
		);

	it("keeps a fully denied tool out of the initial schema when on", async () => {
		denyEdit();
		const { seen } = await runPrompt({ experimental: { hideDeniedTools: true } });
		expect(seen.toolNames).toContain("read");
		expect(seen.toolNames).not.toContain("edit");
		// `Bash(rm *)` has a specifier, so bash stays declared.
		expect(seen.toolNames).toContain("bash");
	});

	it("declares every default tool when off, and when on with nothing denied", async () => {
		denyEdit();
		expect((await runPrompt({})).seen.toolNames).toContain("edit");
		writeFileSync(join(dir, "agent", "settings.json"), JSON.stringify({ permissions: { engine: "native" } }));
		clearPermissionPolicyCache();
		expect((await runPrompt({ experimental: { hideDeniedTools: true } })).seen.toolNames).toContain("edit");
	});
});

describe("hideDeniedTools covers tools registered after the initial set", () => {
	const customTool = (name: string): ToolDefinition => ({
		name,
		label: name,
		description: name,
		parameters: Type.Object({}),
		execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
	});
	const tools = () => [customTool("mcp__srv__x"), customTool("foo"), customTool("mcp__other__y")];
	const denyThem = () =>
		writeFileSync(
			join(dir, "agent", "settings.json"),
			JSON.stringify({ permissions: { engine: "native", deny: ["mcp__srv", "foo"] } }),
		);

	it("keeps fully denied extension and MCP tools inactive, even when activated explicitly, when on", async () => {
		denyThem();
		const { seen } = await runPrompt({ experimental: { hideDeniedTools: true } }, tools());
		expect(seen.toolNames).toContain("mcp__other__y");
		expect(seen.toolNames).not.toContain("mcp__srv__x");
		expect(seen.toolNames).not.toContain("foo");
	});

	it("declares them when off", async () => {
		denyThem();
		const { seen } = await runPrompt({}, tools());
		expect(seen.toolNames).toEqual(expect.arrayContaining(["mcp__srv__x", "foo", "mcp__other__y"]));
	});
});

describe("openaiLowVerbosity (finding 13)", () => {
	it("passes textVerbosity low to the stream options only when on", async () => {
		expect((await runPrompt({ experimental: { openaiLowVerbosity: true } })).seen.options?.textVerbosity).toBe("low");
		const off = (await runPrompt({})).seen.options;
		expect(off).toBeDefined();
		expect(off && "textVerbosity" in off).toBe(false);
	});
});

describe("cache affinity key (finding 22)", () => {
	it("routes requests with the parent's key and leaves the session id alone", async () => {
		process.env.NYCODE_CACHE_AFFINITY_KEY = "parent-session-key";
		const { seen, sessionId } = await runPrompt({});
		expect(seen.options?.sessionId).toBe("parent-session-key");
		expect(sessionId).not.toBe("parent-session-key");
	});

	it("uses the session id without the key, and ignores an empty key", async () => {
		const plain = await runPrompt({});
		expect(plain.seen.options?.sessionId).toBe(plain.sessionId);
		process.env.NYCODE_CACHE_AFFINITY_KEY = "";
		const empty = await runPrompt({});
		expect(empty.seen.options?.sessionId).toBe(empty.sessionId);
	});
});
