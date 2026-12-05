// Usage records.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssistantMessage, fauxAssistantMessage, type ToolResultMessage, type Usage } from "@nycode/ai";
import type { Op } from "@nycode/chord/delta";
import { LiveDoc, MemoryStorage, ToolTask, UsageDoc } from "@nycode/durable";
import { describe, expect, it } from "vitest";
import { recordUsage } from "../../../../src/harness/documents/usage.ts";
import { openNodeSqliteStorage } from "../../../../src/storage/sqlite/node.ts";
import { allEntries, chatSetup, openChat, waitFor } from "../../../support/chat-support.ts";
import { addHooks } from "../../../support/harness-support.ts";
import { context, documentValues } from "../../../support/session-support.ts";
import { deferred } from "../../../support/task-support.ts";
import { answer, directories, HOLD, holdTool } from "./inbox-test-support.ts";

describe("usage", () => {
	it("totals assistant usage per model and tool usage per tool, and sums the Session", async () => {
		const setup = chatSetup();
		const spent: Usage = {
			input: 1,
			output: 2,
			cacheRead: 3,
			cacheWrite: 4,
			totalTokens: 10,
			cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 },
		};
		const gate = deferred();
		gate.resolve();
		holdTool(setup, gate, { output: [], usage: spent });
		setup.faux.setResponses([HOLD, answer("done"), answer("other")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		await (await root.submit({ type: "input", content: "a" }, context)).wait(context);
		const entries = await allEntries(root);
		const assistants = entries.flatMap((entry) =>
			entry.kind === "nycode.assistant" ? [entry.model![0] as AssistantMessage] : [],
		);
		const expected = assistants.reduce(
			(sum, message) => ({
				input: sum.input + message.usage.input,
				output: sum.output + message.usage.output,
				totalTokens: sum.totalTokens + message.usage.totalTokens,
			}),
			{ input: 0, output: 0, totalTokens: 0 },
		);
		const usage = (await harness.snapshot(UsageDoc, root.id, context))!;
		expect(usage.models["faux/faux-1"]).toMatchObject(expected);
		expect(usage.tools).toEqual({ hold: spent });
		const result = entries.find((entry) => entry.kind === "nycode.tool-result")!.model![0] as ToolResultMessage;
		expect(result.usage).toEqual(spent);

		// A fork starts at zero; the Session total adds every conversation once.
		const fork = await root.fork(entries.at(-1)!.id, { ownership: { kind: "ownerless" } }, context);
		expect(await harness.snapshot(UsageDoc, fork.id, context)).toEqual({ models: {}, tools: {} });
		await (await fork.submit({ type: "input", content: "b" }, context)).wait(context);
		const forkUsage = (await harness.snapshot(UsageDoc, fork.id, context))!.models["faux/faux-1"]!;
		const total = await harness.usage(context);
		expect(total.models["faux/faux-1"]!.output).toBe(expected.output + forkUsage.output);
		expect(total.tools).toEqual({ hold: spent });
		await harness.close(context);
	});

	it("counts failed attempts, converted partials, and tool usage replaced by afterTool", async () => {
		const setup = chatSetup({ tokensPerSecond: 200, tokenSize: { min: 1, max: 1 } });
		const spent: Usage = {
			input: 5,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 5,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		const gate = deferred();
		gate.resolve();
		holdTool(setup, gate);
		addHooks(setup.registry, ToolTask, { afterTool: (_call, result) => ({ ...result, usage: spent }) });
		const retryable = fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 Service Unavailable" });
		setup.faux.setResponses([retryable, HOLD, answer("done"), answer("x".repeat(400))]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		setup.settings.retry = { enabled: true, maxRetries: 1, baseDelayMs: 1 };
		await (await root.submit({ type: "input", content: "a" }, context)).wait(context);
		expect((await harness.snapshot(UsageDoc, root.id, context))!.tools).toEqual({ hold: spent });

		// A partial committed while streaming becomes an aborted entry on abort; its usage counts too.
		const input = await root.submit({ type: "input", content: "b" }, context);
		await waitFor(async () => (await harness.snapshot(LiveDoc, root.id, context))?.generation?.message !== undefined);
		await harness.abortTask((await harness.snapshot(LiveDoc, root.id, context))!.run!.taskId, context);
		await input.wait(context);
		const assistants = (await allEntries(root)).flatMap((entry) =>
			entry.kind === "nycode.assistant" ? [entry.model![0] as AssistantMessage] : [],
		);
		expect(assistants.map((message) => message.stopReason)).toEqual(["error", "toolUse", "stop", "aborted"]);
		const output = assistants.reduce((sum, message) => sum + message.usage.output, 0);
		expect((await harness.snapshot(UsageDoc, root.id, context))!.models["faux/faux-1"]!.output).toBe(output);
		await harness.close(context);
	});

	it("keeps tools named like object prototype keys in the ledger and the Session total", async () => {
		const { harness, root } = await openChat(new MemoryStorage(), chatSetup());
		const usage: Usage = {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		};
		const names = ["constructor", "__proto__", "toString"];
		for (const name of names) {
			await root.commit((tx) => recordUsage(tx, root.id, "tools", name, usage), context);
			await root.commit((tx) => recordUsage(tx, root.id, "tools", name, usage), context);
		}
		const total = await harness.usage(context);
		expect(Object.keys(total.tools)).toEqual(names);
		for (const name of names) expect(Object.getOwnPropertyDescriptor(total.tools, name)?.value.output).toBe(2);
		await harness.close(context);
	});

	it("keeps usage totals exact across reopen, counting a partial converted after reopen once", async () => {
		const directory = await mkdtemp(join(tmpdir(), "nycode-durable-usage-"));
		directories.add(directory);
		const path = join(directory, "session.sqlite");
		const setup = chatSetup({ tokensPerSecond: 200, tokenSize: { min: 1, max: 1 } });
		setup.faux.setResponses([answer("first"), answer("x".repeat(400)), answer("again")]);
		let opened = await openChat(await openNodeSqliteStorage(path), setup);
		await (await opened.root.submit({ type: "input", content: "a" }, context)).wait(context);
		await opened.root.submit({ type: "input", content: "b" }, context);
		const live = opened.harness;
		await waitFor(
			async () => (await live.snapshot(LiveDoc, opened.root.id, context))?.generation?.message !== undefined,
		);
		// Closing mid-stream keeps the committed partial; the reopened request converts it into an aborted entry.
		await opened.harness.close(context);
		opened = await openChat(await openNodeSqliteStorage(path), setup);
		opened.harness.resume();
		await opened.harness.waitForIdle(context);
		const assistants = (await allEntries(opened.root)).flatMap((entry) =>
			entry.kind === "nycode.assistant" ? [entry.model![0] as AssistantMessage] : [],
		);
		expect(assistants.map((message) => message.stopReason)).toEqual(["stop", "aborted", "stop"]);
		const total = (await opened.harness.usage(context)).models["faux/faux-1"]!;
		const sum = (field: "input" | "output" | "totalTokens") =>
			assistants.reduce((value, message) => value + message.usage[field], 0);
		expect([total.input, total.output, total.totalTokens]).toEqual([sum("input"), sum("output"), sum("totalTokens")]);
		await opened.harness.close(context);
	});

	it("records usage as numeric sets on the ledger in the entry's commit", async () => {
		const setup = chatSetup();
		setup.faux.setResponses([answer("one"), answer("two")]);
		const { harness, root } = await openChat(new MemoryStorage(), setup);
		const commits: { entries: number; ops: readonly Op[] }[] = [];
		harness.observeCommits({
			advance: (publication) => {
				for (const change of documentValues(publication)) {
					if (change.record.kind !== "nycode.usage") continue;
					const entries = publication.changes.filter((other) => other.type === "entry").length;
					commits.push({ entries, ops: change.ops });
				}
			},
			end: () => {},
		});
		await (await root.submit({ type: "input", content: "a" }, context)).wait(context);
		await (await root.submit({ type: "input", content: "b" }, context)).wait(context);
		expect(commits).toHaveLength(2);
		expect(commits[0]!.ops).toEqual([["s", ["models", "faux/faux-1"], expect.any(Object)]]);
		expect(commits[1]!.ops.every((op) => op[0] === "s" && op[1][1] === "faux/faux-1")).toBe(true);
		expect(commits.every((commit) => commit.entries >= 1)).toBe(true);
		await harness.close(context);
	});
});
