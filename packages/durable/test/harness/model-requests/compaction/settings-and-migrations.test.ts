// Context contributions, compaction overrides per model and per conversation, and nycode.live migrations.

import {
	AgentDoc,
	type CompactionResult,
	type CompactionSettings,
	createSession,
	defineDoc,
	type JsonObject,
	LiveDoc,
	type LiveState,
	MemoryStorage,
	type SubmissionId,
	type TaskId,
} from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { context } from "../../../support/session-support.ts";
import { withUndefinedKey } from "../../../support/undefined-key.ts";
import {
	answer,
	BLOCKING,
	failure,
	history,
	MANUAL,
	OVERFLOW,
	open,
	result,
	summary,
	text,
	turn,
	user,
	userText,
} from "./compaction-test-support.ts";

describe("context contributions", () => {
	it("apply edits carried by an older head marker in the range", async () => {
		const chat = await open();
		const ids = await chat.root.commit(async (tx) => {
			const a = await tx.appendEntry(chat.root.id, { kind: "app.note", model: [user("a")] });
			const b = await tx.appendEntry(chat.root.id, { kind: "app.note", model: [user("b")] });
			// An older marker that omits b, then a newer one whose range still contains the older marker.
			await tx.appendEntry(chat.root.id, {
				kind: "app.head",
				head: a.id,
				edits: [{ target: b.id, action: "omit" }],
			});
			const c = await tx.appendEntry(chat.root.id, { kind: "app.note", model: [user("c")] });
			await tx.appendEntry(chat.root.id, { kind: "app.head", head: a.id, model: [user("H")] });
			return { a: a.id, b: b.id, c: c.id };
		}, context);
		const view = await chat.root.context(context);
		expect(view.entries.map((record) => record.id).slice(1)).toEqual([ids.a, ids.b, ids.c]);
		expect(view.contributions.map((messages) => messages.map(userText))).toEqual([["H"], ["a"], [], ["c"]]);
		expect(view.messages.map(userText)).toEqual(["H", "a", "c"]);
		// The summarizer sees the same contributions: the omitted entry stays out.
		chat.setup.settings.compaction = { ...MANUAL, keepRecentTokens: 1 };
		chat.faux.summaries.push(summary());
		await result(chat, await chat.root.compact(undefined, context));
		const prompt = userText(chat.faux.summaryRequests[0]!.messages[1]);
		expect(prompt).toContain("<conversation>\n[User]: H\n\n[User]: a\n</conversation>");
		await chat.harness.close(context);
	});
});

// #10942: per-model compaction settings.
describe("per-model compaction overrides", () => {
	it("applies the current model's override to the blocking threshold", async () => {
		for (const key of ["faux/faux-1", "faux/other"]) {
			const chat = await open({ contextWindow: 1000 });
			await history(chat);
			// Harness-wide: blocking only above the full window; the override for faux-1 blocks above 700.
			chat.setup.settings.compaction = {
				...BLOCKING,
				reserveTokens: 0,
				modelOverrides: { [key]: { reserveTokens: 300 } },
			};
			chat.faux.summaries.push(summary());
			await turn(chat, text("u4", 200), "a4");
			expect(chat.faux.summaryRequests).toHaveLength(key === "faux/faux-1" ? 1 : 0);
			await chat.harness.close(context);
		}
	});

	it("applies the request model's override on a context overflow", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.compaction = { ...MANUAL, modelOverrides: { "faux/faux-1": { enabled: true } } };
		chat.faux.summaries.push(summary());
		chat.faux.agent.push(failure(OVERFLOW), answer("fits"));
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		expect((await input.wait(context)).status).toBe("done");
		expect(chat.faux.summaryRequests).toHaveLength(1);
		await chat.harness.close(context);
	});

	it("applies the model's override when a compaction selects and sizes its summary", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.compaction = {
			...MANUAL,
			keepRecentTokens: 100_000,
			modelOverrides: { "faux/faux-1": { keepRecentTokens: 150, reserveTokens: 500 } },
		};
		chat.faux.summaries.push(summary());
		expect((await result(chat, await chat.root.compact(undefined, context))).status).toBe("completed");
		// 0.8 * 500 from the override, below the model's 900.
		expect(chat.faux.summaryRequests[0]!.options?.maxTokens).toBe(400);
		const messages = (await chat.root.context(context)).messages;
		expect(messages.slice(1).map(userText)).toEqual([text("u3", 100), text("a3", 100)]);
		await chat.harness.close(context);
	});
});

// #11771: per-conversation compaction settings.
describe("per-conversation compaction settings", () => {
	it("resolves model-specific over general, and the conversation over the harness at the same level", async () => {
		// The summary's maxTokens is 0.8 * the resolved reserveTokens, below the model's 900.
		const cases: {
			readonly harness: CompactionSettings;
			readonly conversation: CompactionSettings;
			readonly maxTokens: number;
		}[] = [
			{ harness: {}, conversation: { reserveTokens: 500 }, maxTokens: 400 },
			// A reserve of 0 is valid: the summary may use the model's whole output limit, not 0 tokens.
			{ harness: {}, conversation: { reserveTokens: 0 }, maxTokens: 900 },
			{
				harness: { modelOverrides: { "faux/faux-1": { reserveTokens: 250 } } },
				conversation: { reserveTokens: 500 },
				maxTokens: 200,
			},
			{
				harness: { modelOverrides: { "faux/faux-1": { reserveTokens: 250 } } },
				conversation: { reserveTokens: 500, modelOverrides: { "faux/faux-1": { reserveTokens: 125 } } },
				maxTokens: 100,
			},
			{
				harness: {},
				conversation: { reserveTokens: 500, modelOverrides: { "faux/other": { reserveTokens: 125 } } },
				maxTokens: 400,
			},
		];
		for (const { harness, conversation, maxTokens } of cases) {
			const chat = await open();
			await history(chat);
			chat.setup.settings.compaction = { ...MANUAL, ...harness };
			await chat.root.configure({ compaction: conversation }, context);
			chat.faux.summaries.push(summary());
			expect((await result(chat, await chat.root.compact(undefined, context))).status).toBe("completed");
			expect(chat.faux.summaryRequests[0]!.options?.maxTokens).toBe(maxTokens);
			await chat.harness.close(context);
		}
	});

	it("lets the conversation's enabled: false beat the harness's model override, and its own model override beat that", async () => {
		const harness: CompactionSettings = {
			...BLOCKING,
			reserveTokens: 0,
			modelOverrides: { "faux/faux-1": { enabled: true, reserveTokens: 300 } },
		};
		const cases: { readonly conversation: CompactionSettings | null; readonly summaries: number }[] = [
			{ conversation: null, summaries: 1 },
			{ conversation: { enabled: false }, summaries: 0 },
			{ conversation: { enabled: false, modelOverrides: { "faux/faux-1": { enabled: true } } }, summaries: 1 },
		];
		for (const { conversation, summaries } of cases) {
			const chat = await open({ contextWindow: 1000 });
			await history(chat);
			chat.setup.settings.compaction = harness;
			await chat.root.configure({ compaction: conversation }, context);
			chat.faux.summaries.push(summary());
			await turn(chat, text("u4", 200), "a4");
			expect(chat.faux.summaryRequests).toHaveLength(summaries);
			await chat.harness.close(context);
		}
	});

	it("skips overflow compaction when the conversation turns compaction off", async () => {
		const chat = await open();
		await history(chat);
		chat.setup.settings.compaction = { ...MANUAL, enabled: true };
		await chat.root.configure({ compaction: { enabled: false } }, context);
		chat.faux.agent.push(failure(OVERFLOW));
		const input = await chat.root.submit({ type: "input", content: text("u4", 100) }, context);
		expect((await input.wait(context)).status).toBe("unanswered");
		expect(chat.faux.summaryRequests).toHaveLength(0);
		await chat.harness.close(context);
	});

	it("drops undefined fields, rejects token counts that are not integers 0 or more, and clears on null", async () => {
		const chat = await open();
		// A JavaScript caller can send `enabled: undefined`; the type forbids writing it in a literal.
		const settings: CompactionSettings = withUndefinedKey(
			{ keepRecentTokens: 0, modelOverrides: { "faux/faux-1": { reserveTokens: 10 } } },
			"enabled",
		);
		await chat.root.configure({ compaction: settings }, context);
		const stored = async () => (await chat.harness.snapshot(AgentDoc, chat.root.id, context))?.compaction;
		const expected = { keepRecentTokens: 0, modelOverrides: { "faux/faux-1": { reserveTokens: 10 } } };
		expect(await stored()).toStrictEqual(expected);
		for (const bad of [{ reserveTokens: -1 }, { modelOverrides: { "faux/faux-1": { backgroundTokens: 1.5 } } }]) {
			await expect(chat.root.configure({ compaction: bad }, context)).rejects.toThrow(RangeError);
		}
		// A rejected change leaves the stored settings as they were.
		expect(await stored()).toEqual(expected);
		await chat.root.configure({ compaction: null }, context);
		expect(await stored()).toBeUndefined();
		await chat.harness.close(context);
	});
});

describe("nycode.live migrations", () => {
	it("reads a version 1 value with each compaction's `reason` as `trigger`, and stores it migrated on its next write", async () => {
		const storage = new MemoryStorage();
		const session = createSession(storage);
		// `nycode.live` as version 1 wrote it.
		const LiveV1 = defineDoc<JsonObject>({
			kind: "nycode.live",
			version: 1,
			scope: "conversation",
			history: "latest",
			fork: "initial",
			initial: () => ({}),
			checkpointWhen: () => false,
		});
		const conversationId = await session.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		await session.commit(async (tx) => {
			const live = await tx.doc(LiveV1, conversationId);
			live.run = { taskId: 9, inputs: [4] };
			live.compactions = [{ taskId: 7, reason: "threshold", blocking: true, attempt: 2 }];
			live.compactionFailure = { taskId: 5, reason: "manual", error: "no model" };
		}, context);
		// The version 2 token reloads the stored value and migrates it.
		const stored = async () => {
			const record = await storage.findDocument(
				{ kind: "nycode.live", scope: { kind: "conversation", conversationId } },
				"current",
				context,
			);
			return (await storage.document(record!.id, "current", context))!;
		};
		const migrated: LiveState = {
			// A run in flight across the upgrade counts its turns from 0 (#11043).
			run: { taskId: 9 as TaskId, inputs: [4 as SubmissionId], turns: 0 },
			compactions: [{ taskId: 7 as TaskId<CompactionResult>, trigger: "threshold", blocking: true, attempt: 2 }],
			compactionFailure: { taskId: 5 as TaskId<CompactionResult>, trigger: "manual", error: "no model" },
		};
		const read = await session.snapshot(LiveDoc, conversationId, context);
		expect(read).toEqual(migrated);
		expect(Object.keys(read!.compactions![0]!)).toEqual(["taskId", "trigger", "blocking", "attempt"]);
		// A read migrates in memory only: Storage keeps the version 1 value.
		expect(await stored()).toMatchObject({
			version: 1,
			value: { compactions: [{ reason: "threshold" }], compactionFailure: { reason: "manual" } },
		});
		await session.commit(async (tx) => {
			(await tx.doc(LiveDoc, conversationId)).compactions![0]!.attempt = 3;
		}, context);
		expect(await stored()).toMatchObject({
			version: 3,
			value: { compactions: [{ trigger: "threshold", attempt: 3 }], compactionFailure: { trigger: "manual" } },
		});
		await session.close(context);
	});

	// #11043: an unreleased build stored version 2 without `run.turns`; a run in flight then counted NaN turns.
	it("gives a version 2 run without turns a count of 0", async () => {
		const storage = new MemoryStorage();
		const session = createSession(storage);
		const LiveV2 = defineDoc<JsonObject>({
			kind: "nycode.live",
			version: 2,
			scope: "conversation",
			history: "latest",
			fork: "initial",
			initial: () => ({}),
			checkpointWhen: () => false,
		});
		const conversationId = await session.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		await session.commit(async (tx) => {
			const live = await tx.doc(LiveV2, conversationId);
			live.run = { taskId: 9, inputs: [4] };
			live.compactions = [{ taskId: 7, trigger: "threshold", blocking: true, attempt: 2 }];
		}, context);
		expect(await session.snapshot(LiveDoc, conversationId, context)).toEqual({
			run: { taskId: 9, inputs: [4], turns: 0 },
			compactions: [{ taskId: 7, trigger: "threshold", blocking: true, attempt: 2 }],
		});
		// A version 2 run that has a count keeps it.
		await session.commit(async (tx) => {
			(await tx.doc(LiveV2, conversationId)).run = { taskId: 9, inputs: [4], turns: 3 };
		}, context);
		expect((await session.snapshot(LiveDoc, conversationId, context))?.run?.turns).toBe(3);
		await session.close(context);
	});
});
