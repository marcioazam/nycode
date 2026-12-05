// Pure pieces of the wave-3 wiring: the tool alias map (01) and the precompute host mapping (06).
import { describe, expect, it, vi } from "vitest";
import type { CompactionSettings } from "../../../../src/core/compaction/compaction.ts";
import {
	createPrecomputeHost,
	type PrecomputeSession,
} from "../../../../src/core/compaction/triggers/precompute-host.ts";
import { buildToolNameAliases } from "../../../../src/core/tools/tool-aliases.ts";

describe("buildToolNameAliases", () => {
	const aliases = buildToolNameAliases(["read", "bash", "edit", "subagent", "ls", "mcp__srv__tool"]);

	it("maps Claude spellings, aliases and lowercase forms to the registered tool", () => {
		expect(aliases.get("Bash")).toBe("bash");
		expect(aliases.get("MultiEdit")).toBe("edit");
		expect(aliases.get("multiedit")).toBe("edit");
		expect(aliases.get("Task")).toBe("subagent");
		expect(aliases.get("Agent")).toBe("subagent");
		expect(aliases.get("LS")).toBe("ls");
	});

	it("never maps a registered name, an unregistered target or an MCP tool", () => {
		expect(aliases.get("bash")).toBeUndefined();
		expect(aliases.get("read")).toBeUndefined();
		expect(aliases.get("Write")).toBeUndefined();
		expect(aliases.get("WebFetch")).toBeUndefined();
		expect([...aliases.values()]).not.toContain("mcp__srv__tool");
	});

	it("is empty without registered tools", () => {
		expect(buildToolNameAliases([]).size).toBe(0);
	});
});

describe("createPrecomputeHost", () => {
	const settings: CompactionSettings = { enabled: true, reserveTokens: 16_000, keepRecentTokens: 20_000 };
	const model = { provider: "anthropic", id: "m", api: "anthropic-messages", promptCache: { short: 300, long: 3600 } };

	function host(overrides: Partial<PrecomputeSession> = {}) {
		const session: PrecomputeSession = {
			isEnabled: () => true,
			isCompacting: () => false,
			model: () => model as never,
			contextWindow: () => 200_000,
			contextTokens: () => 150_000,
			compactionSettings: () => settings,
			hasBeforeCompactHandler: () => false,
			messages: () => [
				{ role: "user", content: "a", timestamp: 1 },
				{ role: "assistant", timestamp: 7 } as never,
				{ role: "user", content: "b", timestamp: 9 },
			],
			leafId: () => "leaf",
			onBranch: (id) => id === "kept",
			summarize: async () => ({ summary: "s", firstKeptEntryId: "kept", tokensBefore: 1 }),
			onError: () => {},
			...overrides,
		};
		return { session, host: createPrecomputeHost(session) };
	}

	it("reads the session's current state", () => {
		const { host: h } = host();
		expect(h.isEnabled()).toBe(true);
		expect(h.isVirtualModel()).toBe(false);
		expect(h.getReserveTokens()).toBe(16_000);
		expect(h.getTailBudgetTokens()).toBe(20_000);
		expect(h.getLastAssistantAt()).toBe(7);
		expect(h.getCacheTtlMs()).toBe(300_000);
		expect(h.getModelKey()).toBe("anthropic/m");
		expect(h.isOnBranch("kept")).toBe(true);
		expect(h.isOnBranch("gone")).toBe(false);
		expect(h.getContextWindow()).toBe(200_000);
		expect(h.getLeafId()).toBe("leaf");
	});

	it("treats a missing model as virtual, with no budget, ttl or reserve", () => {
		const { host: h } = host({ model: () => undefined });
		expect(h.isVirtualModel()).toBe(true);
		expect(h.getReserveTokens()).toBe(0);
		expect(h.getTailBudgetTokens()).toBe(0);
		expect(h.getCacheTtlMs()).toBeUndefined();
		expect(h.getModelKey()).toBe("none");
	});

	it("has no last assistant time without an assistant message, and delegates the request and errors", async () => {
		const onError = vi.fn();
		const summarize = vi.fn(async () => ({ summary: "s", firstKeptEntryId: "kept", tokensBefore: 1 }));
		const { host: h } = host({ messages: () => [], onError, summarize });
		expect(h.getLastAssistantAt()).toBeUndefined();
		const signal = new AbortController().signal;
		await h.run(signal);
		expect(summarize).toHaveBeenCalledWith(signal);
		h.onError?.(new Error("x"));
		expect(onError).toHaveBeenCalled();
	});
});
