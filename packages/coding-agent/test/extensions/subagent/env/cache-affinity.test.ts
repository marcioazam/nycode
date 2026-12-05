// Cache affinity (audit finding 22, experimental.subagentCacheAffinity): with the flag the child gets the parent's
// session id as NYCODE_CACHE_AFFINITY_KEY, or the key the parent itself inherited; without it, nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import {
	CACHE_AFFINITY_ENV,
	childRunEnv,
	configureChildEnv,
} from "../../../../src/extensions/subagent/env/child-env.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";

const agent: AgentConfig = { name: "a", description: "d", systemPrompt: "x", source: "user", filePath: "/a.md" };

function configure(settings: object, sessionId = "parent-session"): void {
	configureChildEnv({ getSettings: () => settings } as unknown as ExtensionAPI, { getSessionId: () => sessionId });
}

beforeEach(() => {
	vi.stubEnv("NYCODE_EXP_SUBAGENT_CACHE_AFFINITY", "");
	vi.stubEnv(CACHE_AFFINITY_ENV, "");
	vi.stubEnv("NYCODE_EXP_MAXTURNS_SUMMARY", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("cache affinity env", () => {
	it("is absent with the flag off", () => {
		configure({});
		expect(childRunEnv(agent)).toEqual({});
	});

	it("carries the parent's session id with the setting on", () => {
		configure({ experimental: { subagentCacheAffinity: true } }, "sess-42");
		expect(childRunEnv(agent)).toEqual({ [CACHE_AFFINITY_ENV]: "sess-42" });
	});

	it("carries it with the env variable on, and follows a session switch", () => {
		vi.stubEnv("NYCODE_EXP_SUBAGENT_CACHE_AFFINITY", "1");
		configure({}, "first");
		expect(childRunEnv(agent)[CACHE_AFFINITY_ENV]).toBe("first");
		configure({}, "second");
		expect(childRunEnv(agent)[CACHE_AFFINITY_ENV]).toBe("second");
	});

	it("keeps the root's key when the parent is itself a child", () => {
		vi.stubEnv(CACHE_AFFINITY_ENV, "root-session");
		configure({ experimental: { subagentCacheAffinity: true } }, "child-session");
		expect(childRunEnv(agent)).toEqual({ [CACHE_AFFINITY_ENV]: "root-session" });
	});

	it("is off when the settings cannot be read (stale api after a reload)", () => {
		configureChildEnv(
			{
				getSettings: () => {
					throw new Error("stale");
				},
			} as unknown as ExtensionAPI,
			{ getSessionId: () => "s" },
		);
		expect(childRunEnv(agent)).toEqual({});
	});
});
