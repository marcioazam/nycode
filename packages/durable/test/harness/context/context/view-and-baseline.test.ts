// Conversation context views: heads, edits, system messages, the baseline, forks and earlier entries.

import { describe, expect, it } from "vitest";
import { assistant, describeMessage, system, toolResult, user } from "../../../support/harness-support.ts";
import { context } from "../../../support/session-support.ts";
import { ids, setup } from "./context-test-support.ts";

describe("conversation context", () => {
	it("returns the whole transcript without a head and excludes model-less entries from messages", async () => {
		const { root, append, message } = await setup();
		const first = await message(user("hi"));
		const note = await append({ kind: "note", data: { text: "display only" } });
		const answer = await message(assistant("hello"));
		const view = await root.context(context);
		expect(view.head).toBeUndefined();
		expect(ids(view.entries)).toEqual([first.id, note.id, answer.id]);
		expect(view.messages.map(describeMessage)).toEqual(["user:hi", "assistant:hello"]);
	});

	it("excludes aborted, error, and deferred assistant messages but keeps their raw entries", async () => {
		const { root, message } = await setup();
		await message(user("q"));
		const aborted = await message(assistant("partial", { stopReason: "aborted" }));
		await message(assistant("failed", { stopReason: "error" }));
		await message(assistant("later", { stopReason: "deferred" }));
		await message(assistant("done", { stopReason: "length" }));
		const view = await root.context(context);
		expect(view.entries).toHaveLength(5);
		expect(view.entries[1]!.id).toBe(aborted.id);
		expect(view.messages.map(describeMessage)).toEqual(["user:q", "assistant:done"]);
	});

	it("resolves self heads and uses the newest head marker", async () => {
		const { root, append, message } = await setup();
		await message(user("old"));
		const reset = await append({ kind: "reset", head: "self", model: [user("fresh start")] });
		expect(reset.head).toBe(reset.id);
		const after = await message(assistant("after reset"));
		let view = await root.context(context);
		expect(view.head?.id).toBe(reset.id);
		expect(ids(view.entries)).toEqual([reset.id, after.id]);
		expect(view.messages.map(describeMessage)).toEqual(["user:fresh start", "assistant:after reset"]);

		// A compaction summary heads an earlier kept entry; older head markers in range drop out.
		const summary = await append({ kind: "summary", head: after.id, model: [user("summary")] });
		const tail = await message(user("next"));
		view = await root.context(context);
		expect(view.head?.id).toBe(summary.id);
		expect(ids(view.entries)).toEqual([summary.id, after.id, tail.id]);
		expect(view.messages.map(describeMessage)).toEqual(["user:summary", "assistant:after reset", "user:next"]);
	});

	it("applies the newest edit per target within the active range", async () => {
		const { root, append, message } = await setup();
		const first = await message(user("first"));
		const second = await message(user("second"));
		await append({ kind: "edit", edits: [{ target: first.id, action: "replace", messages: [user("first v2")] }] });
		await append({ kind: "edit", edits: [{ target: first.id, action: "replace", messages: [user("first v3")] }] });
		await append({ kind: "edit", edits: [{ target: second.id, action: "omit" }] });
		let view = await root.context(context);
		expect(view.entries).toHaveLength(5);
		expect(view.messages.map(describeMessage)).toEqual(["user:first v3"]);

		// Edits before the active range no longer apply.
		const reset = await append({ kind: "reset", head: second.id });
		view = await root.context(context);
		expect(view.head?.id).toBe(reset.id);
		expect(view.messages.map(describeMessage)).toEqual([]);
		await append({ kind: "edit", edits: [{ target: second.id, action: "replace", messages: [user("second v2")] }] });
		view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual(["user:second v2"]);
	});

	it("keeps positional system messages and orders tool results by call order", async () => {
		const { root, message, append } = await setup();
		await message(system({ preamble: "You help." }), "nycode.system");
		await message(user("run tools"));
		await message(assistant("calling", { calls: ["b", "a"] }));
		await message(toolResult("a"));
		await append({ kind: "nycode.system", model: [system({ cwd: "/repo" })] });
		await message(toolResult("b"));
		await message(toolResult("zz"));
		await message(assistant("done"));
		const view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"system:preamble",
			"user:run tools",
			"assistant:calling",
			"result:b:result b",
			"result:a:result a",
			"system:cwd",
			"assistant:done",
		]);
	});

	// #10542
	it("leads with a system message that only user messages precede, and keeps later ones in place", async () => {
		const { root, message, append } = await setup();
		await message(user("first"));
		await message(user("steered"));
		await message(system({ preamble: "You help." }), "nycode.system");
		await message(assistant("answer"));
		await message(user("next"));
		await message(system({ cwd: "/repo" }), "nycode.system");
		let view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"system:preamble",
			"user:first",
			"user:steered",
			"assistant:answer",
			"user:next",
			"system:cwd",
		]);
		// Stored order and contributions stay as committed.
		expect(view.contributions.flat().map(describeMessage).slice(0, 3)).toEqual([
			"user:first",
			"user:steered",
			"system:preamble",
		]);

		// After a reset, the baseline written after the handoff leads too.
		await append({ kind: "reset", head: "self", model: [user("handoff")] });
		await message(system({ preamble: "Baseline." }), "nycode.system");
		view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual(["system:preamble", "user:handoff"]);
	});

	// #10904
	it("leads with the baseline after a compaction that keeps assistant messages", async () => {
		const { root, message, append } = await setup();
		await message(user("old"));
		const kept = await message(user("kept"));
		await message(assistant("calling", { calls: ["a"] }));
		await message(toolResult("a"));
		await message(assistant("answer"));
		await append({ kind: "summary", head: kept.id, model: [user("summary")] });
		await message(user("next"));
		await message(system({ preamble: "Baseline." }), "nycode.system");
		let view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"system:preamble",
			"user:summary",
			"user:kept",
			"assistant:calling",
			"result:a:result a",
			"assistant:answer",
			"user:next",
		]);

		// Later system messages stay in place.
		await message(assistant("done"));
		await message(system({ cwd: "/repo" }), "nycode.system");
		view = await root.context(context);
		expect(view.messages.map(describeMessage).slice(0, 2)).toEqual(["system:preamble", "user:summary"]);
		expect(view.messages.map(describeMessage).slice(-2)).toEqual(["assistant:done", "system:cwd"]);
	});

	// #10904
	it("leads with a baseline written after the first answers, when the agent had no section or tool before", async () => {
		const { root, message } = await setup();
		await message(user("first"), "nycode.user");
		await message(assistant("answer"), "nycode.assistant");
		await message(user("next"), "nycode.user");
		await message(system({ plan: "Plan." }), "nycode.system");
		const view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"system:plan",
			"user:first",
			"assistant:answer",
			"user:next",
		]);
	});

	// #10904
	it("keeps system messages other than the baseline in place once an assistant message precedes them", async () => {
		const { root, message, append } = await setup();
		await message(user("first"));
		await message(assistant("answer"));
		// Another kind's system message is positional; the baseline after it is not the first system message.
		await message(system({ note: "From here on." }), "host.note");
		await message(system({ preamble: "Baseline." }), "nycode.system");
		let view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"user:first",
			"assistant:answer",
			"system:note",
			"system:preamble",
		]);

		// After a compaction that keeps the other kind's system message, the new baseline does not move ahead of it.
		const kept = await message(user("kept"));
		await message(assistant("kept answer"));
		await message(system({ mode: "plan" }), "host.note");
		await append({ kind: "summary", head: kept.id, model: [user("summary")] });
		await message(user("next"));
		await message(system({ preamble: "Baseline." }), "nycode.system");
		view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"user:summary",
			"user:kept",
			"assistant:kept answer",
			"system:mode",
			"user:next",
			"system:preamble",
		]);
	});

	// #10904
	it("does not lead with a first system entry written after another system message, even once that is omitted", async () => {
		const { root, message, append } = await setup();
		const host = await message(system({ legacy: "Use the legacy format." }), "host.system");
		await message(user("first"));
		await message(assistant("answer"));
		// Generation wrote this entry against the host's message: it only removes a section, so it is no baseline.
		await message(system({ legacy: null }), "nycode.system");
		await append({ kind: "edit", edits: [{ target: host.id, action: "omit" }] });
		let view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual(["user:first", "assistant:answer", "system:legacy"]);

		// The same holds for a system message an edit put before it.
		const other = await setup();
		const first = await other.message(user("first"));
		await other.append({
			kind: "edit",
			edits: [{ target: first.id, action: "replace", messages: [user("first"), system({ note: "Note." })] }],
		});
		await other.message(assistant("answer"));
		await other.message(system({ note: null }), "nycode.system");
		await other.append({ kind: "edit", edits: [{ target: first.id, action: "replace", messages: [user("first")] }] });
		view = await other.root.context(context);
		expect(view.messages.map(describeMessage)).toEqual(["user:first", "assistant:answer", "system:note"]);
	});

	// #10904
	it("does not lead with a retained, edited, or later system entry in place of the baseline", async () => {
		const { root, message, append } = await setup();
		const kept = await message(user("kept"));
		await message(assistant("answer"));
		const retained = await message(system({ cwd: "/repo" }), "nycode.system");
		// Before generation writes the baseline after the head marker, a retained system entry stays in place.
		await append({ kind: "summary", head: kept.id, model: [user("summary")] });
		await message(user("next"));
		let view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"user:summary",
			"user:kept",
			"assistant:answer",
			"system:cwd",
			"user:next",
		]);

		// The baseline omits the retained entry, as generation writes it, and leads.
		const baseline = await append({
			kind: "nycode.system",
			model: [system({ preamble: "Baseline." })],
			edits: [{ target: retained.id, action: "omit" }],
		});
		await message(assistant("done"));
		await message(system({ preamble: null }), "nycode.system");
		view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"system:preamble",
			"user:summary",
			"user:kept",
			"assistant:answer",
			"user:next",
			"assistant:done",
			"system:preamble",
		]);

		// An omitted baseline leaves no message to lead; the delta after it is not a baseline and stays in place.
		await append({ kind: "edit", edits: [{ target: baseline.id, action: "omit" }] });
		view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"user:summary",
			"user:kept",
			"assistant:answer",
			"user:next",
			"assistant:done",
			"system:preamble",
		]);

		// A replacement of the baseline is not one either.
		await append({
			kind: "edit",
			edits: [{ target: baseline.id, action: "replace", messages: [system({ other: "Other." })] }],
		});
		view = await root.context(context);
		expect(view.messages.map(describeMessage)).toEqual([
			"user:summary",
			"user:kept",
			"assistant:answer",
			"user:next",
			"system:other",
			"assistant:done",
			"system:preamble",
		]);
	});

	it("synthesizes missing tool results after a fork and drops results cut from their call", async () => {
		const { root, message } = await setup();
		await message(user("go"));
		const call = await message(assistant("calling", { calls: ["x", "y"] }));
		await message(toolResult("x"));
		const second = await message(toolResult("y"));
		const child = await root.fork(call.id, { ownership: { kind: "ownerless" } }, context);
		const childView = await child.context(context);
		expect(childView.messages.map(describeMessage)).toEqual([
			"user:go",
			"assistant:calling",
			"result:x:error",
			"result:y:error",
		]);
		const missing = childView.messages[2]!;
		expect(missing).toMatchObject({
			role: "toolResult",
			toolName: "tool-x",
			details: { reason: "missing_result" },
		});

		// A head between a call and its results leaves stray results that are not sent.
		await root.commit((tx) => tx.appendEntry(root.id, { kind: "reset", head: second.id }), context);
		const parentView = await root.context(context);
		expect(parentView.messages.map(describeMessage)).toEqual([]);
		expect(parentView.entries.map((entry) => entry.kind)).toEqual(["reset", "message"]);
	});

	// #10512
	it("reads the context as of an earlier entry, as a fork at that entry starts", async () => {
		const { root, append, message } = await setup();
		const first = await message(user("first"));
		const call = await message(assistant("calling", { calls: ["x", "y"] }));
		const result = await message(toolResult("x"));
		await message(toolResult("y"));
		const edit = await append({
			kind: "edit",
			edits: [{ target: first.id, action: "replace", messages: [user("first v2")] }],
		});
		const reset = await append({ kind: "reset", head: "self", model: [user("fresh start")] });
		const tail = await message(assistant("after reset"));

		for (const at of [first, call, result, edit, reset, tail]) {
			const fork = await root.fork(at.id, { ownership: { kind: "ownerless" } }, context);
			expect(await root.context(context, { at: at.id })).toEqual(await fork.context(context));
		}
		// Stepped back before the edit and the reset: neither applies, and a cut call gets synthesized results.
		expect((await root.context(context, { at: call.id })).messages.map(describeMessage)).toEqual([
			"user:first",
			"assistant:calling",
			"result:x:error",
			"result:y:error",
		]);
		expect(await root.context(context, { at: tail.id })).toEqual(await root.context(context));
		expect(await root.context(context, {})).toEqual(await root.context(context));

		const other = await root.fork(first.id, { ownership: { kind: "ownerless" } }, context);
		await expect(other.context(context, { at: tail.id })).rejects.toThrow("is not visible");
	});
});
