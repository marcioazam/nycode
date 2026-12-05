import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Api, fauxAssistantMessage, type Model } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import { AuthStorage, readStoredCredential } from "../../../src/core/auth/auth-storage.ts";
import {
	CREDENTIAL_PIN_ENTRY,
	credentialPinHash,
	getBranchCredentialPins,
} from "../../../src/core/auth/credential-pin.ts";
import { resolveModelCompactionLimit } from "../../../src/core/compaction/triggers/threshold.ts";
import { ModelRuntime } from "../../../src/core/models/model-runtime.ts";
import type { SessionEntry } from "../../../src/core/session/session-manager.ts";
import {
	createFallbackVirtualModel,
	isFallbackChainsBlocked,
	parseModelSelector,
} from "../../../src/extensions/fallback-chains/index.ts";

function makeModel(provider: string, id: string, contextWindow = 200_000): Model<Api> {
	return {
		id,
		name: `${provider}/${id}`,
		api: "anthropic-messages",
		provider,
		baseUrl: "https://example.invalid",
		reasoning: true,
		input: ["text"],
		cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: 8192,
	};
}

describe("resolveModelCompactionLimit", () => {
	it("resolves precedence NYCODE_COMPACT_AT > exact modelThresholds > modelOverrides.maxContextTokens > wildcard > base", () => {
		const model = { provider: "anthropic", id: "claude-opus-4-6" };
		const settings = {
			modelThresholds: {
				"anthropic/*": 180_000,
				"anthropic/claude-opus-4-6": 450_000,
			},
			modelOverrides: {
				"openai/gpt-5": { maxContextTokens: 220_000 },
			},
		};

		expect(resolveModelCompactionLimit(model, 120_000, settings, {})).toBe(450_000);
		expect(
			resolveModelCompactionLimit({ provider: "anthropic", id: "claude-haiku-4-5" }, 120_000, settings, {}),
		).toBe(180_000);
		expect(resolveModelCompactionLimit({ provider: "openai", id: "gpt-5" }, 120_000, settings, {})).toBe(220_000);
		expect(resolveModelCompactionLimit({ provider: "google", id: "gemini-2.5-pro" }, 120_000, settings, {})).toBe(
			120_000,
		);
		expect(resolveModelCompactionLimit(model, 120_000, settings, { NYCODE_COMPACT_AT: "90000" })).toBe(90_000);
	});
});

describe("ModelRuntime acquireProviderSlot concurrency control", () => {
	it("queues requests in FIFO order per provider and cleans up aborted waiters without leaking slots", async () => {
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory({}),
			modelsPath: null,
			refreshOnCreate: false,
		});
		runtime.setMaxInFlightRequests({ anthropic: 1, "*": 2 });

		const order: string[] = [];
		const release1 = await runtime.acquireProviderSlot("anthropic");
		order.push("acquired-1");

		const abortController = new AbortController();
		const abortedWaiter = runtime.acquireProviderSlot("anthropic", abortController.signal);
		abortController.abort(new Error("cancelled"));
		await expect(abortedWaiter).rejects.toThrow("cancelled");

		let secondResolved = false;
		const p2 = runtime.acquireProviderSlot("anthropic").then((rel) => {
			secondResolved = true;
			order.push("acquired-2");
			return rel;
		});

		await Promise.resolve();
		expect(secondResolved).toBe(false);

		release1();
		const release2 = await p2;
		expect(secondResolved).toBe(true);
		expect(order).toEqual(["acquired-1", "acquired-2"]);
		release2();
	});
});

describe("declarative fallback chains virtual model", () => {
	it("fails over on transient 529/429 errors, skips models with too-small contextWindow, and reverts after cooldown", async () => {
		const virtualModel = makeModel("virtual", "coding-main");
		const primary = makeModel("anthropic", "claude-opus-4-6", 200_000);
		const smallBackup = makeModel("openai", "gpt-small", 100);
		const backup = makeModel("google", "gemini-2.5-pro", 1_000_000);
		const models = new Map<string, Model<Api>>([
			["anthropic/claude-opus-4-6", primary],
			["openai/gpt-small", smallBackup],
			["google/gemini-2.5-pro", backup],
		]);

		let now = 1_000;
		const def = createFallbackVirtualModel({
			chainKey: "virtual/coding-main",
			config: {
				models: ["anthropic/claude-opus-4-6", "openai/gpt-small", "google/gemini-2.5-pro"],
				cooldownMs: 30_000,
			},
			registry: {
				find: (p, id) => models.get(`${p}/${id}`),
				hasConfiguredAuth: () => true,
			},
			env: {},
			now: () => now,
		});

		expect(parseModelSelector("openrouter/anthropic/claude-sonnet-4")).toEqual({
			provider: "openrouter",
			id: "anthropic/claude-sonnet-4",
		});

		const bigPrompt = "x".repeat(2_000); // ~500 tokens > smallBackup's 100 token contextWindow
		const messages = [{ role: "user" as const, content: bigPrompt, timestamp: 1 }];

		const r1 = await def.route({
			model: virtualModel,
			reason: "user",
			messages,
			thinkingLevel: "high",
			state: undefined,
		});
		expect(r1.model).toBe(primary);

		// Primary fails with 529 overloaded -> smallBackup skipped due to contextWindow -> routes to backup
		const r2 = await def.route({
			model: virtualModel,
			reason: "retry",
			messages,
			thinkingLevel: "high",
			state: r1.state,
			failed: {
				model: primary,
				thinkingLevel: "high",
				message: fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" }),
			},
		});
		expect(r2.model).toBe(backup);

		// Advance clock past cooldown -> reverts to primary automatically
		now += 31_000;
		const r3 = await def.route({
			model: virtualModel,
			reason: "user",
			messages,
			thinkingLevel: "high",
			state: r2.state,
		});
		expect(r3.model).toBe(primary);
	});

	it("never fails over when NYCODE_MODEL_LOCK or NYCODE_BENCH=1 is set", async () => {
		expect(isFallbackChainsBlocked({ NYCODE_MODEL_LOCK: "anthropic/claude-opus-4-6" })).toBe(true);
		expect(isFallbackChainsBlocked({ NYCODE_BENCH: "1" })).toBe(true);
		expect(isFallbackChainsBlocked({})).toBe(false);

		const virtualModel = makeModel("virtual", "locked");
		const primary = makeModel("anthropic", "claude-opus-4-6");
		const backup = makeModel("openai", "gpt-5");
		const def = createFallbackVirtualModel({
			chainKey: "virtual/locked",
			config: { models: ["anthropic/claude-opus-4-6", "openai/gpt-5"] },
			registry: {
				find: (p, id) => (p === "anthropic" ? primary : id === "gpt-5" ? backup : undefined),
				hasConfiguredAuth: () => true,
			},
			env: { NYCODE_BENCH: "1" },
		});

		const r = await def.route({
			model: virtualModel,
			reason: "retry",
			messages: [],
			thinkingLevel: "medium",
			state: undefined,
			failed: {
				model: primary,
				thinkingLevel: "medium",
				message: fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" }),
			},
		});
		expect(r.model).toBe(primary);
	});
});

describe("AuthStorage multi-account pool, session affinity pins, and quota rotation", () => {
	it("persists pool in auth.json, pins session affinity, rotates on quota error, and blocks rotation in NYCODE_BENCH", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-auth-pool-"));
		try {
			const authPath = join(dir, "auth.json");
			const auth = AuthStorage.create(authPath);
			const accA = { type: "api_key" as const, key: "sk-ant-account-a", label: "team-a" };
			const accB = { type: "api_key" as const, key: "sk-ant-account-b", label: "team-b" };

			await auth.setCredentialPool("anthropic", [accA, accB]);
			expect(readStoredCredential("anthropic", authPath)?.type).toBe("api_key");

			// Restore pin for accB on session resume via getBranchCredentialPins
			const pinB = credentialPinHash("anthropic", accB);
			const branchEntries: SessionEntry[] = [
				{
					type: "custom",
					id: "e1",
					parentId: null,
					timestamp: new Date().toISOString(),
					customType: CREDENTIAL_PIN_ENTRY,
					data: { provider: "anthropic", hash: pinB },
				},
			];
			auth.setSessionAffinity("sess-1", getBranchCredentialPins(branchEntries));
			expect(await auth.read("anthropic")).toMatchObject({ type: "api_key", key: "sk-ant-account-b" });

			// Blocked in NYCODE_BENCH=1
			expect(await auth.rotateOnQuotaError("anthropic", { env: { NYCODE_BENCH: "1" } })).toBe(false);
			expect(await auth.read("anthropic")).toMatchObject({ key: "sk-ant-account-b" });

			// Allowed in normal interactive session -> rotates to accA
			expect(await auth.rotateOnQuotaError("anthropic", { env: {}, now: 1000, cooldownMs: 5000 })).toBe(true);
			expect(await auth.read("anthropic")).toMatchObject({ key: "sk-ant-account-a" });

			// modify() updates only the active pooled account without clobbering siblings
			await auth.modify("anthropic", async (current) => {
				expect(current).toMatchObject({ key: "sk-ant-account-a" });
				return { type: "api_key" as const, key: "sk-ant-account-a-refreshed" };
			});
			expect(await auth.read("anthropic")).toMatchObject({ key: "sk-ant-account-a-refreshed" });

			// Rotate back to accB after cooldown expires
			expect(await auth.rotateOnQuotaError("anthropic", { env: {}, now: 7000, cooldownMs: 5000 })).toBe(true);
			expect(await auth.read("anthropic")).toMatchObject({ key: "sk-ant-account-b" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
