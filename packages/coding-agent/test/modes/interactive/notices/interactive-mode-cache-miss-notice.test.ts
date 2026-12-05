import { type AssistantMessage, normalizeContext, type Tool } from "@nycode/ai";
import { Container } from "@nycode/tui";
import { beforeAll, describe, expect, test } from "vitest";
import { type CacheMiss, RequestFingerprintTracker } from "../../../../src/core/prompt-cache/cache-stats.ts";
import type { SessionEntry } from "../../../../src/core/session/session-manager.ts";
import { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../src/text/ansi.ts";

type Notice = {
	chatContainer: Container;
	settingsManager: { getNotices(): { cacheMisses: boolean } };
	sessionManager: { getEntries(): SessionEntry[] };
	session: { modelRuntime: { getModel(): { cost: { cacheRead: number } } }; requestFingerprintPair: unknown };
	addCacheMissNotice(miss: CacheMiss): void;
};

const proto = InteractiveMode.prototype;
const addCacheMissNotice = Reflect.get(proto, "addCacheMissNotice") as (this: Notice, miss: CacheMiss) => void;
const maybeShowCacheMissNotice = Reflect.get(proto, "maybeShowCacheMissNotice") as (
	this: Notice,
	message: AssistantMessage,
) => void;

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

function assistant(cacheRead: number, cacheWrite: number, cost: number, timestamp: number): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "anthropic-messages",
		provider: "test",
		model: "test-model",
		usage: { input: 0, output: 10, cacheRead, cacheWrite, totalTokens: 0, cost: { ...zeroCost, cacheWrite: cost } },
		stopReason: "stop",
		timestamp,
	} as AssistantMessage;
}

function entry(message: AssistantMessage): SessionEntry {
	return { type: "message", id: "x", parentId: null, timestamp: "", message } as SessionEntry;
}

const miss = (overrides: Partial<CacheMiss> = {}): CacheMiss => ({
	missedTokens: 50_000,
	missedCost: 0.5,
	idleMs: 0,
	modelChanged: false,
	cause: "prefix_mutated",
	...overrides,
});

function fake(enabled = true, pair: unknown = {}, entries: SessionEntry[] = []): Notice {
	return {
		chatContainer: new Container(),
		settingsManager: { getNotices: () => ({ cacheMisses: enabled }) },
		sessionManager: { getEntries: () => entries },
		session: { modelRuntime: { getModel: () => ({ cost: { cacheRead: 0.3 } }) }, requestFingerprintPair: pair },
		addCacheMissNotice,
	};
}

const render = (notice: Notice) => stripAnsi(notice.chatContainer.render(120).join("\n"));

beforeAll(() => initTheme("dark"));

describe("InteractiveMode cache miss notice names the component behind the miss", () => {
	test("appends the changed component to the label", () => {
		for (const [component, suffix] of [
			["tools", " (tools changed)"],
			["system", " (system changed)"],
		] as const) {
			const notice = fake();
			addCacheMissNotice.call(notice, miss({ component }));
			expect(render(notice)).toContain(`Cache miss${suffix}: `);
		}
		const notice = fake();
		addCacheMissNotice.call(notice, miss({ component: "messages", firstDivergentIndex: 4 }));
		expect(render(notice)).toContain("Cache miss (message #4 changed): ");
	});

	test("keeps the model-switch and idle labels and adds the component after them", () => {
		const switched = fake();
		addCacheMissNotice.call(switched, miss({ modelChanged: true, component: "tools" }));
		expect(render(switched)).toContain("Cache miss after model switch (tools changed): ");

		const idle = fake();
		addCacheMissNotice.call(idle, miss({ idleMs: 10 * 60_000, component: "system" }));
		expect(render(idle)).toContain("Cache miss after 10m idle (system changed): ");
	});

	test("adds nothing when no component is known, and ignores a miss below both thresholds", () => {
		const plain = fake();
		addCacheMissNotice.call(plain, miss());
		expect(render(plain)).toMatch(/Cache miss: .*tokens re-billed/);
		expect(render(plain)).not.toContain("changed");

		const small = fake();
		addCacheMissNotice.call(small, miss({ missedTokens: 19_999, missedCost: 0.09 }));
		expect(small.chatContainer.children).toHaveLength(0);
	});

	test("a completed message that paid for a miss is annotated with the session's request fingerprint diff", () => {
		const tool = (name: string): Tool => ({
			name,
			description: name,
			parameters: { type: "object", properties: {} } as unknown as Tool["parameters"],
		});
		const tracker = new RequestFingerprintTracker();
		const messages = [{ role: "user" as const, content: "a", timestamp: 1 }];
		tracker.record(normalizeContext({ systemPrompt: "s", tools: [tool("read")], messages }));
		tracker.record(normalizeContext({ systemPrompt: "s", tools: [tool("read"), tool("bash")], messages }));

		const history = [entry(assistant(0, 100_000, 0.375, 0)), entry(assistant(100_000, 5_000, 0.05, 60_000))];
		const missTurn = assistant(0, 110_000, 0.4125, 120_000);

		const notice = fake(true, tracker.snapshot(), history);
		maybeShowCacheMissNotice.call(notice, missTurn);
		expect(render(notice)).toContain("Cache miss (tools changed): ");

		const withoutFingerprints = fake(true, {}, history);
		maybeShowCacheMissNotice.call(withoutFingerprints, missTurn);
		expect(render(withoutFingerprints)).toMatch(/Cache miss: /);
	});

	test("stays silent when the setting is off or the turn was a healthy cache hit", () => {
		const history = [entry(assistant(0, 100_000, 0.375, 0))];
		const off = fake(false, {}, history);
		maybeShowCacheMissNotice.call(off, assistant(0, 110_000, 0.4125, 120_000));
		expect(off.chatContainer.children).toHaveLength(0);

		const healthy = fake(true, {}, history);
		maybeShowCacheMissNotice.call(healthy, assistant(100_000, 5_000, 0.02, 60_000));
		expect(healthy.chatContainer.children).toHaveLength(0);
	});
});
