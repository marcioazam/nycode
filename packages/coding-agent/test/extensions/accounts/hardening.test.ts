import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, Model, Provider } from "@nycode/ai";
import { createAssistantMessageEventStream, normalizeContext } from "@nycode/ai";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aliasProvider } from "../../../src/extensions/accounts/alias.ts";
import { emptyMeta, readAccounts, writeAccounts } from "../../../src/extensions/accounts/config.ts";
import { poolProvider } from "../../../src/extensions/accounts/pool.ts";
import { DEFAULT_COOLDOWN_MS, MAX_COOLDOWN_MS, readState, resetAt } from "../../../src/extensions/accounts/state.ts";

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);

function makeModel(provider: string): Model<"openai-completions"> {
	return {
		id: "m1",
		name: "Model 1",
		api: "openai-completions",
		provider,
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 8192,
		maxTokens: 1024,
	};
}

function makeAssistantMessage(
	provider: string,
	stopReason: AssistantMessage["stopReason"],
	errorMessage?: string,
): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-completions",
		provider,
		model: "m1",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		...(errorMessage !== undefined ? { errorMessage } : {}),
		timestamp: NOW,
	};
}

describe("accounts hardening", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-ext27-accounts-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("rejects reserved prototype keys in multi-accounts.json", () => {
		const file = join(dir, "multi-accounts.json");
		writeFileSync(
			file,
			'{"__proto__":["__proto__2"],"constructor":["constructor2"],"$meta":{"labels":{"__proto__":"bad","anthropic2":"ok"}}}',
		);
		const loaded = readAccounts(file);
		expect(Object.hasOwn(loaded.accounts, "__proto__")).toBe(false);
		expect(Object.hasOwn(loaded.accounts, "constructor")).toBe(false);
		expect(Object.hasOwn(loaded.meta.labels, "__proto__")).toBe(false);
		expect(loaded.meta.labels.anthropic2).toBe("ok");
		expect(loaded.problems.length).toBeGreaterThanOrEqual(3);
	});

	it("writes multi-accounts.json atomically with 0600 permissions and no leftover temp files", () => {
		const file = join(dir, "multi-accounts.json");
		writeAccounts(file, { anthropic: ["anthropic2"] }, emptyMeta());
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(readdirSync(dir)).toEqual(["multi-accounts.json"]);
	});

	it("ignores reserved prototype keys and non-finite entries in state.json", () => {
		const file = join(dir, "state.json");
		writeFileSync(
			file,
			'{"cooldowns":{"__proto__":9999999999999,"a2":' +
				String(NOW + 60_000) +
				'},"sticky":{"constructor":{"id":"a2","at":' +
				String(NOW) +
				"}}}",
		);
		const state = readState(file, NOW);
		expect(Object.hasOwn(state.cooldowns, "__proto__")).toBe(false);
		expect(state.cooldowns.a2).toBe(NOW + 60_000);
		expect(Object.hasOwn(state.sticky, "constructor")).toBe(false);
	});

	it("matches rate-limit headers case-insensitively and rejects out-of-range UTC clocks", () => {
		expect(resetAt({ "Retry-After": "90" }, "", NOW)).toBe(NOW + 90_000);
		expect(resetAt(undefined, "rate limit (at 25:99 UTC)", NOW)).toBe(NOW + DEFAULT_COOLDOWN_MS);
	});

	it("property: resetAt always returns a finite timestamp bounded by [now, now + MAX_COOLDOWN_MS]", () => {
		fc.assert(
			fc.property(
				fc.option(fc.dictionary(fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 })), { nil: undefined }),
				fc.string({ maxLength: 120 }),
				fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
				(headers, text, now) => {
					const until = resetAt(headers, text, now);
					expect(Number.isFinite(until)).toBe(true);
					expect(until).toBeGreaterThan(now);
					expect(until).toBeLessThanOrEqual(now + MAX_COOLDOWN_MS);
				},
			),
		);
	});

	it("aliasProvider relay ends cleanly without unhandledRejection when inner.result rejects", async () => {
		const inner = createAssistantMessageEventStream();
		const rejecting = Object.assign(inner, {
			result: () => Promise.reject(new Error("boom")),
		});
		const base: Provider = {
			id: "acme",
			name: "Acme",
			auth: { apiKey: { name: "Acme", resolve: async () => undefined } },
			getModels: () => [makeModel("acme")],
			stream: () => rejecting,
			streamSimple: () => rejecting,
		};
		const alias = aliasProvider(base, "acme2", () => base);
		inner.end();
		const out = alias.streamSimple(makeModel("acme2"), normalizeContext({ messages: [] }));
		const events = [];
		for await (const event of out) events.push(event);
		expect(events).toEqual([]);
	});

	it("poolProvider stops failover when the request signal is aborted", async () => {
		const called: string[] = [];
		const abort = new AbortController();
		const makeMemberStream = (id: string) => {
			called.push(id);
			const stream = createAssistantMessageEventStream();
			abort.abort(new Error("cancelled"));
			const err = makeAssistantMessage(id, "error", "429 rate limit exceeded");
			stream.push({ type: "error", reason: "error", error: err });
			stream.end(err);
			return stream;
		};
		const base: Provider = {
			id: "acme",
			name: "Acme",
			auth: { apiKey: { name: "Acme", resolve: async () => undefined } },
			getModels: () => [makeModel("acme")],
			stream: () => makeMemberStream("acme"),
			streamSimple: () => makeMemberStream("acme"),
		};
		const pool = poolProvider(base, () => base, {
			members: () => ["acme", "acme2"],
			registry: () => ({
				getProvider: () => base,
				getProviderAuthStatus: () => ({ configured: true, source: "stored" }),
				stream: (m) => makeMemberStream(m.provider),
				streamSimple: (m) => makeMemberStream(m.provider),
			}),
			statePath: join(dir, "pool-state.json"),
			now: () => NOW,
		});
		const out = pool.streamSimple(makeModel("acme-pool"), normalizeContext({ messages: [] }), {
			signal: abort.signal,
		});
		const result = await out.result();
		expect(result.stopReason).toBe("error");
		expect(called).toEqual(["acme"]);
	});
});
