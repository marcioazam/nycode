// Achado 11 (B-04), experimental.contextIndex: large tool output is indexed (FTS5 porter + trigram, RRF) and replaced by
// its head, the chunks matching the request, its tail and a handle; context_search finds the rest; after a compaction
// a <=2 KiB journal of requests, edited files and open errors comes back once.
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionJournal, STATE_MAX_BYTES } from "../../../src/core/context-index/journal.ts";
import { postReplace, REPLACE_TRIGGER_BYTES } from "../../../src/core/context-index/replace.ts";
import { CHUNK_BYTES, ContextIndex, chunkText } from "../../../src/core/context-index/store.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { registerContextIndex } from "../../../src/extensions/compaction-controls/context-index.ts";

const log = (n: number, hit: string) =>
	Array.from({ length: n }, (_, i) => (i === Math.floor(n / 2) ? hit : `line ${i} passed ok in module_${i}`)).join(
		"\n",
	);

describe("store", () => {
	it("cuts chunks at line ends within the byte cap, splitting an overlong line", () => {
		const chunks = chunkText(`${"a".repeat(10)}\n${"b".repeat(9000)}\nc`, CHUNK_BYTES);
		expect(chunks.every((c) => Buffer.byteLength(c) <= CHUNK_BYTES)).toBe(true);
		expect(chunks.join("")).toContain("a".repeat(10));
		expect(chunks.at(-1)).toContain("c");
	});

	it("terminates when max is smaller than a code point and never splits UTF-16 surrogate pairs", () => {
		expect(chunkText("😀a", 2)).toEqual(["😀", "a"]);
		const chunks = chunkText("a😀b", 4);
		expect(chunks).toEqual(["a", "😀", "b"]);
		expect(chunks.every((c) => c.isWellFormed())).toBe(true);
	});

	it("finds words (stemmed), substrings and identifiers, fusing both rankings, per handle", () => {
		const index = new ContextIndex();
		expect(index.search("x")).toEqual([]);
		const a = index.add("bash", log(400, "FAILED test_parseConfigFile: expected 3 got 4"));
		const b = index.add("bash", "unrelated output about something else");
		expect(index.size).toBe(2);
		expect(index.search("parseConfig")[0]?.text).toContain("FAILED test_parseConfigFile");
		expect(index.search("failing tests", { handle: a })[0]?.text).toContain("FAILED");
		expect(index.search("something", { handle: a })).toEqual([]);
		expect(index.search("something")[0]).toMatchObject({ handle: b, source: "bash", chunk: 0 });
		index.close();
		expect(index.size).toBe(0);
		expect(index.search("FAILED")).toEqual([]);
	});
});

describe("postReplace", () => {
	const run = (output: Partial<Parameters<typeof postReplace>[1]>, intent = "why did parseConfig fail") =>
		postReplace(
			new ContextIndex(),
			{ toolName: "bash", input: {}, content: [{ type: "text", text: "x" }], isError: false, ...output },
			intent,
		);

	it.each([
		[{ toolName: "todo" }, "excluded tool"],
		[{ content: [{ type: "image" }] }, "non-text content"],
		[{ toolName: "read", input: { offset: 10 } }, "paged read"],
		[{ isError: true, content: [{ type: "text", text: "boom" }] }, "short error"],
		[{ content: [{ type: "text", text: "a".repeat(REPLACE_TRIGGER_BYTES) }] }, "small"],
		// R2 achado 03: nested calls (codemode scripts) stay intact
		[{ parentToolCallId: "codemode-1", content: [{ type: "text", text: "a".repeat(20_000) }] }, "nested tool call"],
		// R2 achado 03: an already-indexed receipt is never indexed again, however large the carrying result
		[
			{
				content: [
					{
						type: "text",
						text: `${"snippet line\n".repeat(1200)}[context index: 20000 bytes of bash output indexed as ctx-7; context_search({"query": "...", "handle": "ctx-7"}) finds the rest]\n`,
					},
				],
			},
			"already indexed",
		],
	])("keeps %j as it is (%s)", (output, reason) => {
		expect(run(output as never)).toEqual({ kind: "passthrough", reason });
	});

	it("indexes large output that only mentions a receipt in the middle of its text", () => {
		const receipt =
			'[context index: 9 bytes of bash output indexed as ctx-7; context_search({"query": "..."}) finds the rest]';
		const text = `${receipt}\n${"filler line\n".repeat(2000)}`;
		expect(run({ content: [{ type: "text", text }] }).kind).toBe("replaced");
	});

	it("replaces large output with head, matching chunks, tail and the handle", () => {
		const text = log(2000, "FAILED test_parseConfigFile: expected 3 got 4");
		const decision = run({ content: [{ type: "text", text }] });
		if (decision.kind !== "replaced") throw new Error("expected a replacement");
		expect(decision.handle).toBe("ctx-1");
		expect(decision.text.startsWith("line 0 passed")).toBe(true);
		expect(decision.text).toContain("[chunks matching the request]");
		expect(decision.text).toContain("FAILED test_parseConfigFile");
		expect(decision.text).toContain("line 1999 passed");
		expect(decision.text).toContain('context_search({"query": "...", "handle": "ctx-1"})');
		expect(Buffer.byteLength(decision.text)).toBeLessThan(Buffer.byteLength(text) / 5);
		const noIntent = run({ content: [{ type: "text", text }] }, "  ");
		expect(noIntent.kind === "replaced" && noIntent.text.includes("[chunks matching")).toBe(false);
	});

	it("never splits multi-byte UTF-8 characters in head or tail excerpts", () => {
		const text = `${"a".repeat(1499)}😀${"b".repeat(7000)}😀${"c".repeat(1499)}`;
		const decision = run({ content: [{ type: "text", text }] }, " ");
		if (decision.kind !== "replaced") throw new Error("expected a replacement");
		expect(decision.text).not.toContain("\uFFFD");
		expect(decision.text.isWellFormed()).toBe(true);
	});
});

describe("journal", () => {
	it("keeps recent requests, edit counts and open errors within 2 KiB", () => {
		const journal = new SessionJournal();
		expect(journal.snapshot()).toBeUndefined();
		journal.recordPrompt("fix the parser");
		journal.recordPrompt("  ");
		journal.recordEdit("src/a.ts");
		journal.recordEdit("src/a.ts");
		journal.recordError("bash", "TypeError: x is undefined\nat foo");
		journal.recordError("read", "ENOENT");
		journal.recordSuccess("read");
		const state = journal.snapshot() ?? "";
		expect(state).toMatch(/^<context_mode_state>\n[\s\S]*\n<\/context_mode_state>$/);
		expect(state).toContain("error bash: TypeError: x is undefined");
		expect(state).not.toContain("ENOENT");
		expect(state).toContain("request: fix the parser");
		expect(state).toContain("edited src/a.ts (2x)");
		for (let i = 0; i < 50; i++) {
			journal.recordPrompt(`request number ${i} ${"x".repeat(200)}`);
			journal.recordEdit(`src/file${i}.ts`);
			journal.recordError("bash", `error ${i} ${"y".repeat(200)}`);
		}
		const big = journal.snapshot() ?? "";
		expect(Buffer.byteLength(big)).toBeLessThanOrEqual(STATE_MAX_BYTES);
		for (const section of ["error ", "request: ", "edited "]) expect(big).toContain(section);
		expect(journal.snapshot(10)).toBeUndefined();
	});

	it("preserves valid UTF-16 surrogate pairs when clipping long lines", () => {
		const journal = new SessionJournal();
		journal.recordPrompt(`${"a".repeat(239)}😀tail`);
		const state = journal.snapshot() ?? "";
		expect(state.isWellFormed()).toBe(true);
	});
});

describe("extension wiring", () => {
	afterEach(() => vi.unstubAllEnvs());

	function setup(flag: string | undefined) {
		if (flag !== undefined) vi.stubEnv("NYCODE_EXP_CONTEXT_INDEX", flag);
		const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>();
		const tools = new Map<
			string,
			{ execute: (id: string, params: unknown) => Promise<{ content: { text: string }[] }> }
		>();
		registerContextIndex({
			on: (name: string, fn: (event: unknown) => unknown) => handlers.set(name, fn),
			registerTool: (tool: { name: string; execute: never }) => tools.set(tool.name, tool),
			getSettings: () => ({}),
		} as unknown as ExtensionAPI);
		handlers.get("session_start")?.({});
		const result = (event: Record<string, unknown>) =>
			handlers.get("tool_result")?.({ input: {}, isError: false, toolName: "bash", ...event }) as
				| { content: { text: string }[] }
				| undefined;
		return { handlers, tools, result };
	}

	it("does nothing while the flag is off", () => {
		const { tools, result, handlers } = setup(undefined);
		expect(tools.size).toBe(0);
		expect(result({ content: [{ type: "text", text: "z".repeat(20_000) }] })).toBeUndefined();
		handlers.get("session_compact")?.({});
		expect(handlers.get("before_agent_start")?.({})).toBeUndefined();
	});

	it("replaces large output, searches it, and restores the journal once after a compaction", async () => {
		const { tools, result, handlers } = setup("1");
		handlers.get("input")?.({ source: "interactive", text: "why did parseConfig fail" });
		handlers.get("input")?.({ source: "extension", text: "ignored" });
		const replaced = result({ content: [{ type: "text", text: log(2000, "FAILED test_parseConfigFile") }] });
		expect(replaced?.content[0]?.text).toContain("ctx-1");
		expect(
			result({ toolName: "edit", input: { path: "src/a.ts" }, content: [{ type: "text", text: "ok" }] }),
		).toBeUndefined();
		result({ isError: true, content: [{ type: "text", text: "TypeError: boom" }] });
		const found = await tools.get("context_search")?.execute("id", { query: "parseConfig", handle: "ctx-1" });
		expect(found?.content[0]?.text).toContain("FAILED test_parseConfigFile");
		const none = await tools.get("context_search")?.execute("id", { query: "qqqqzz" });
		expect(none?.content[0]?.text).toBe("No indexed output matches.");
		expect(handlers.get("before_agent_start")?.({})).toBeUndefined();
		handlers.get("session_compact")?.({});
		const state = handlers.get("before_agent_start")?.({}) as { message: { content: string; customType: string } };
		expect(state.message.customType).toBe("context-mode-state");
		expect(state.message.content).toContain("edited src/a.ts (1x)");
		expect(state.message.content).toContain("error bash: TypeError: boom");
		expect(handlers.get("before_agent_start")?.({})).toBeUndefined();
		handlers.get("session_shutdown")?.({});
	});
});
