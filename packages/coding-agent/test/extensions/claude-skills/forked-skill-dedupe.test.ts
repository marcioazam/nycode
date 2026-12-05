// Regression: two rapid invocations of one `context: fork` skill must not let the
// expansion order decide the outcome. The first invocation is the background instance
// and the second, seeing the skill already running, takes the inline duplicate path —
// the reservation must exist before the expansion await, or whichever expansion
// finishes first wins the background slot and the FIRST invocation blocks inline.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExtensionAPI, InputEventResult } from "../../../src/core/extensions/types.ts";
import { setAgentRunner } from "../../../src/extensions/_shared/seams/agent-run.ts";
import skillsExtension from "../../../src/extensions/claude-skills/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "forked-skill-dedupe-"));
const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
const agentDir = join(tmp, "agent");

beforeAll(() => {
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	mkdirSync(join(agentDir, "skills", "forktest"), { recursive: true });
	writeFileSync(
		join(agentDir, "skills", "forktest", "SKILL.md"),
		"---\ndescription: fork test skill\ncontext: fork\n---\nWork: !`echo $ARGUMENTS`\n",
	);
	writeFileSync(join(agentDir, "settings.json"), "{}");
});
afterAll(() => {
	setAgentRunner(undefined);
	if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
	else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
	rmSync(tmp, { recursive: true });
});

async function flush(times = 5): Promise<void> {
	for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
	for (let i = 0; i < 500; i++) {
		if (condition()) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
	throw new Error(`timed out waiting for ${label}`);
}

interface Harness {
	handlers: Map<string, (event: unknown, ctx: unknown) => unknown>;
	ctx: unknown;
	sentMessages: Array<{ message: unknown; options: unknown }>;
	/** Resolve the pending shell span whose script carries the marker (slow/fast/fail). */
	finishSpan: (marker: string, result: { stdout: string; stderr: string; code: number }) => void;
	spanPending: (marker: string) => boolean;
}

function setup(): Harness {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const sentMessages: Array<{ message: unknown; options: unknown }> = [];
	const spanResolvers = new Map<string, (result: { stdout: string; stderr: string; code: number }) => void>();
	const api = {
		on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, handler),
		events: { on: () => () => {}, emit: () => {} },
		registerCommand: () => {},
		registerTool: () => {},
		getCommands: () => [],
		sendUserMessage: () => {},
		sendMessage: (message: unknown, options: unknown) => sentMessages.push({ message, options }),
		getSettings: () => ({}),
		exec: (_command: string, args: string[]) =>
			new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
				const script = args.join(" ");
				const marker = ["slow", "fast", "fail"].find((word) => script.includes(`echo ${word}`)) ?? "other";
				spanResolvers.set(marker, resolve);
			}),
	};
	skillsExtension(api as unknown as ExtensionAPI);
	const ctx = {
		cwd: tmp,
		hasUI: true,
		isIdle: () => true,
		ui: { notify() {}, confirm: async () => true },
		sessionManager: { getEntries: () => [], getBranch: () => [] },
		isProjectTrusted: () => false,
	};
	return {
		handlers,
		ctx,
		sentMessages,
		finishSpan: (marker, result) => {
			const resolve = spanResolvers.get(marker);
			spanResolvers.delete(marker);
			resolve?.(result);
		},
		spanPending: (marker) => spanResolvers.has(marker),
	};
}

function invoke(harness: Harness, text: string): Promise<InputEventResult | undefined> {
	const handler = harness.handlers.get("input");
	if (!handler) throw new Error("input handler not registered");
	return Promise.resolve(
		handler({ type: "input", text, source: "interactive" }, harness.ctx) as InputEventResult | undefined,
	);
}

describe("forked skill dedupe", () => {
	it("backgrounds the FIRST invocation and runs the concurrent duplicate inline", async () => {
		setAgentRunner(async () => "fork-result-text");
		const harness = setup();
		await harness.handlers.get("session_start")?.({}, harness.ctx);

		// Both invocations enter expansion before either finishes: `echo slow` stays
		// pending while `echo fast` completes, so expansion completion order inverts
		// invocation order. The dedupe must still honor invocation order.
		const first = invoke(harness, "/skill:forktest slow");
		await waitFor(() => harness.spanPending("slow"), "first span to start");
		const second = invoke(harness, "/skill:forktest fast");
		await waitFor(() => harness.spanPending("fast"), "second span to start");

		harness.finishSpan("fast", { stdout: "fast-output", stderr: "", code: 0 });
		const secondResult = await second;
		harness.finishSpan("slow", { stdout: "slow-output", stderr: "", code: 0 });
		const firstResult = await first;

		// Exactly one background instance: the first invocation. The duplicate waits
		// inline and carries the subagent result in its transformed skill block.
		expect(firstResult).toEqual({ action: "handled" });
		expect(secondResult?.action).toBe("transform");
		expect(secondResult?.action === "transform" && secondResult.text).toContain("fork-result-text");

		await waitFor(() => harness.sentMessages.length === 1, "background result delivery");
		await flush();
	});

	it("releases the reservation when expansion fails, so the skill is not blocked forever", async () => {
		setAgentRunner(async () => "fork-result-text");
		const harness = setup();
		await harness.handlers.get("session_start")?.({}, harness.ctx);

		const failed = invoke(harness, "/skill:forktest fail");
		await waitFor(() => harness.spanPending("fail"), "failing span to start");
		harness.finishSpan("fail", { stdout: "", stderr: "boom", code: 2 });
		expect(await failed).toEqual({ action: "handled" });

		// The failed expansion must not leave the skill reserved: a later invocation
		// backgrounds normally instead of reading as a duplicate.
		const retry = invoke(harness, "/skill:forktest fast");
		await waitFor(() => harness.spanPending("fast"), "retry span to start");
		harness.finishSpan("fast", { stdout: "fast-output", stderr: "", code: 0 });
		expect(await retry).toEqual({ action: "handled" });

		await waitFor(() => harness.sentMessages.length === 1, "background result delivery");
		await flush();
	});

	it("backgrounds a single invocation and can run the skill again after it completes", async () => {
		setAgentRunner(async () => "fork-result-text");
		const harness = setup();
		await harness.handlers.get("session_start")?.({}, harness.ctx);

		const first = invoke(harness, "/skill:forktest fast");
		await waitFor(() => harness.spanPending("fast"), "span to start");
		harness.finishSpan("fast", { stdout: "fast-output", stderr: "", code: 0 });
		expect(await first).toEqual({ action: "handled" });
		await waitFor(() => harness.sentMessages.length === 1, "background result delivery");
		await flush();

		// The finished background run released the name: the next invocation is not a duplicate.
		const second = invoke(harness, "/skill:forktest fast");
		await waitFor(() => harness.spanPending("fast"), "second span to start");
		harness.finishSpan("fast", { stdout: "fast-output", stderr: "", code: 0 });
		expect(await second).toEqual({ action: "handled" });
		await waitFor(() => harness.sentMessages.length === 2, "second background result delivery");
		await flush();
	});

	it("forwards frontmatter model on background forked skills", async () => {
		mkdirSync(join(agentDir, "skills", "forkmodel"), { recursive: true });
		writeFileSync(
			join(agentDir, "skills", "forkmodel", "SKILL.md"),
			"---\ndescription: fork model test\ncontext: fork\nmodel: claude-haiku-4-5\n---\nRun task\n",
		);
		let seenModel: string | undefined;
		setAgentRunner(async (request) => {
			seenModel = request.model;
			return "model-ok";
		});
		const harness = setup();
		await harness.handlers.get("session_start")?.({}, harness.ctx);

		expect(await invoke(harness, "/skill:forkmodel")).toEqual({ action: "handled" });
		await waitFor(() => harness.sentMessages.length === 1, "background model result delivery");
		expect(seenModel).toBe("claude-haiku-4-5");
		await flush();
	});

	it("releases runningForks reservation if ctx.ui.notify throws when starting a background fork", async () => {
		let calls = 0;
		setAgentRunner(async () => {
			calls += 1;
			return `run-${calls}`;
		});
		const harness = setup();
		await harness.handlers.get("session_start")?.({}, harness.ctx);
		const ctx = harness.ctx as { ui: { notify: () => void; confirm: () => Promise<boolean> } };
		const origNotify = ctx.ui.notify;
		ctx.ui.notify = () => {
			throw new Error("ui-down");
		};

		const first = invoke(harness, "/skill:forktest fast");
		await waitFor(() => harness.spanPending("fast"), "first span");
		harness.finishSpan("fast", { stdout: "fast-out", stderr: "", code: 0 });
		await expect(first).rejects.toThrow("ui-down");

		// Restore notify: a subsequent invocation must background rather than treat the failed run as still active.
		ctx.ui.notify = origNotify;
		const second = invoke(harness, "/skill:forktest fast");
		await waitFor(() => harness.spanPending("fast"), "second span after notify failure");
		harness.finishSpan("fast", { stdout: "fast-out", stderr: "", code: 0 });
		expect(await second).toEqual({ action: "handled" });
		await waitFor(() => harness.sentMessages.length === 1, "recovery background delivery");
		await flush();
	});
});
