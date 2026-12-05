import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { AssistantMessage, ToolResultMessage } from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import {
	canonicalJson,
	IMAGE_OFFLOAD_STUB,
	isEmptyAssistantResponse,
	planImageOffload,
	ToolLoopGuard,
} from "../../src/core/agent-session/turn/turn-guards.ts";
import {
	estimateAnchoredContextTokens,
	estimateProjectedContextTokens,
} from "../../src/core/compaction/estimation/context-tokens.ts";
import {
	PRUNE_THRESHOLD_CHARS,
	planToolResultPrune,
	pruneText,
} from "../../src/core/compaction/pruning/head-tail-prune.ts";
import type { ExtensionAPI, ExtensionContext } from "../../src/core/extensions/types.ts";
import { dedupeContextFiles } from "../../src/core/resources/resource-loader/context-files.ts";
import { SessionManager } from "../../src/core/session/session-manager.ts";
import { SessionSearchIndex, toFtsQuery } from "../../src/core/session/session-search.ts";
import {
	EXPERIMENTAL_ENV,
	type ExperimentalFeature,
	experimentalEnabled,
	resolveNycodeSettings,
} from "../../src/core/settings/settings-nycode.ts";
import type { Settings } from "../../src/core/settings/settings-schema.ts";
import memoryExtension, { INDEX_FILE, memoryDir } from "../../src/extensions/memory/index.ts";
import { subagentParams } from "../../src/extensions/subagent/core/params.ts";
import {
	completedTurnPrefix,
	delegationFlags,
	delegationOf,
	OUTPUT_FILE_ENV,
	OUTPUT_SCHEMA_ENV,
	outputSchemaError,
	readStructuredOutput,
	registerStructuredOutput,
	toolSchemaFor,
	withForkModel,
	withStructuredOutputTool,
	writeForkSession,
} from "../../src/extensions/subagent/delegation.ts";

const dirs: string[] = [];
const temp = (prefix: string): string => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const usage = (total: number) => ({
	input: total,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: total,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});
const assistant = (
	content: AssistantMessage["content"],
	total = 100,
	stopReason: AssistantMessage["stopReason"] = "stop",
) =>
	({
		role: "assistant",
		content,
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: usage(total),
		stopReason,
		timestamp: Date.now(),
	}) as AssistantMessage;
const toolResult = (id: string, text: string): ToolResultMessage => ({
	role: "toolResult",
	toolCallId: id,
	toolName: "read",
	content: [{ type: "text", text }],
	isError: false,
	timestamp: Date.now(),
});

describe("experimental settings", () => {
	it("are off by default; the variable wins over settings.json", () => {
		const settings = { experimental: { loopGuard: true } } as Settings;
		expect(experimentalEnabled({} as Settings, {}, "loopGuard")).toBe(false);
		expect(experimentalEnabled(settings, {}, "loopGuard")).toBe(true);
		expect(experimentalEnabled(settings, { NYCODE_EXP_LOOP_GUARD: "0" }, "loopGuard")).toBe(false);
		expect(experimentalEnabled({} as Settings, { NYCODE_EXP_SESSION_SEARCH: "1" }, "sessionSearch")).toBe(true);
		const all = resolveNycodeSettings({} as Settings, {}).experimental;
		expect(Object.values(all).every((value) => value === false)).toBe(true);
	});

	it("turns each feature on through its own variable only", () => {
		for (const [feature, variable] of Object.entries(EXPERIMENTAL_ENV) as [ExperimentalFeature, string][]) {
			const resolved = resolveNycodeSettings({} as Settings, { [variable]: "1" }).experimental;
			expect(Object.entries(resolved).filter(([, on]) => on)).toEqual([[feature, true]]);
		}
	});
});

describe("turn guards (Achados 09 and 11)", () => {
	it("detects empty responses only for completed turns without content", () => {
		expect(isEmptyAssistantResponse(assistant([]))).toBe(true);
		expect(isEmptyAssistantResponse(assistant([{ type: "text", text: "  " }]))).toBe(true);
		expect(isEmptyAssistantResponse(assistant([{ type: "thinking", thinking: "" }]))).toBe(true);
		expect(isEmptyAssistantResponse(assistant([{ type: "text", text: "ok" }]))).toBe(false);
		expect(isEmptyAssistantResponse(assistant([], 0, "length"))).toBe(false);
		expect(isEmptyAssistantResponse(assistant([{ type: "toolCall", id: "c", name: "read", arguments: {} }]))).toBe(
			false,
		);
	});

	it("reminds at the 3rd, 5th and 8th identical call regardless of key order", () => {
		expect(canonicalJson({ b: 1, a: [{ d: 2, c: null }] })).toBe('{"a":[{"c":null,"d":2}],"b":1}');
		expect(canonicalJson(undefined)).toBe("null");
		const guard = new ToolLoopGuard();
		const notes = Array.from({ length: 8 }, (_, i) => guard.record("read", i % 2 ? { p: 1, q: 2 } : { q: 2, p: 1 }));
		expect(notes.map((note) => note !== undefined)).toEqual([false, false, true, false, true, false, false, true]);
		expect(notes[2]).toMatch(/3th consecutive identical read/);
		expect(guard.record("read", { p: 9 })).toBeUndefined();
		guard.record("read", { p: 9 });
		guard.reset();
		expect(guard.record("read", { p: 9 })).toBeUndefined();
	});

	it("offloads the images of every image-bearing entry but the newest", () => {
		const session = SessionManager.inMemory("/tmp");
		const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
		const first = session.appendMessage({
			role: "user",
			content: [{ type: "text", text: "a" }, image],
			timestamp: 1,
		});
		session.appendMessage(assistant([{ type: "text", text: "seen" }]));
		session.appendMessage({ role: "user", content: [image], timestamp: 2 });
		const edits = planImageOffload(session.buildSessionProjection());
		expect(edits).toHaveLength(1);
		expect(edits[0]?.targetId).toBe(first);
		expect(edits[0]?.content).toEqual([
			{ type: "text", text: "a" },
			{ type: "text", text: IMAGE_OFFLOAD_STUB },
		]);
		expect(planImageOffload(SessionManager.inMemory("/tmp").buildSessionProjection())).toEqual([]);
	});
});

describe("tool result pruner (Achado 07)", () => {
	it("prunes old large text results and never the recent tail", () => {
		const session = SessionManager.inMemory("/tmp");
		const big = "x".repeat(PRUNE_THRESHOLD_CHARS * 2);
		session.appendMessage({ role: "user", content: "go", timestamp: 1 });
		session.appendMessage(assistant([{ type: "toolCall", id: "c1", name: "read", arguments: {} }]));
		const oldId = session.appendMessage(toolResult("c1", big));
		session.appendMessage(assistant([{ type: "toolCall", id: "c2", name: "read", arguments: {} }]));
		session.appendMessage(toolResult("c2", big));
		const projection = session.buildSessionProjection();
		const edits = planToolResultPrune(projection, 3000);
		expect(edits.map((edit) => edit.targetId)).toEqual([oldId]);
		expect(edits[0]?.savedChars).toBeGreaterThan(PRUNE_THRESHOLD_CHARS);
		expect(planToolResultPrune(projection, 1_000_000)).toEqual([]);
		expect(pruneText(big)).toMatch(/characters of this old tool result were pruned/);
	});
});

describe("anchored context delta (Achado 32)", () => {
	it("anchors on the last usage and moves by the estimate delta after an edit", () => {
		const session = SessionManager.inMemory("/tmp");
		session.appendMessage({ role: "user", content: "go", timestamp: 1 });
		session.appendMessage(assistant([{ type: "toolCall", id: "c1", name: "read", arguments: {} }], 50_000));
		const resultId = session.appendMessage(toolResult("c1", "y".repeat(40_000)));
		session.appendMessage(assistant([{ type: "text", text: "done" }], 60_000));
		session.appendContextEdit(resultId, { content: "short" });
		const projection = session.buildSessionProjection();
		const branch = session.getBranch();
		const anchored = estimateAnchoredContextTokens(projection, branch);
		expect(anchored?.usageTokens).toBe(60_000);
		expect(anchored?.trailingTokens).toBeLessThan(-9_000);
		expect(estimateProjectedContextTokens(projection, branch, { anchored: true }).tokens).toBe(anchored?.tokens);
		expect(estimateProjectedContextTokens(projection, branch).usageTokens).toBe(0);
		expect(
			estimateAnchoredContextTokens(SessionManager.inMemory("/tmp").buildSessionProjection(), []),
		).toBeUndefined();
	});
});

describe("prefix cache stability (Achado 08)", () => {
	it("loads identical context files once", () => {
		const files = [
			{ path: "/a/AGENTS.md", content: "rules\n" },
			{ path: "/b/CLAUDE.md", content: "  rules" },
			{ path: "/c/AGENTS.md", content: "other" },
		];
		expect(dedupeContextFiles(files).map((file) => file.path)).toEqual(["/a/AGENTS.md", "/c/AGENTS.md"]);
	});

	it("keeps the memory index of the session start until compaction", async () => {
		// The freeze itself is always on since #471; this PR adds the refresh after compaction.
		const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>();
		const api = new Proxy(
			{
				on: (name: string, handler: (event: unknown, ctx?: unknown) => unknown) => void handlers.set(name, handler),
				getSettings: () => ({}),
			},
			{ get: (target, key) => (key in target ? target[key as keyof typeof target] : () => undefined) },
		) as unknown as ExtensionAPI;
		memoryExtension(api);
		const dir = memoryDir(process.cwd());
		mkdirSync(dir, { recursive: true });
		const index = join(dir, INDEX_FILE);
		writeFileSync(join(dir, "one.md"), "first\n");
		writeFileSync(index, "- [one](one.md): first\n");
		const prompt = async () =>
			(
				(await handlers.get("before_agent_start")?.({ systemPrompt: "base", systemPromptOptions: {} })) as
					| { systemPrompt: string }
					| undefined
			)?.systemPrompt ?? "";
		expect(await prompt()).toContain("first");
		writeFileSync(join(dir, "two.md"), "second\n");
		writeFileSync(index, "- [two](two.md): second\n");
		utimesSync(index, new Date(), new Date(Date.now() + 5000));
		expect(await prompt()).not.toContain("second");
		handlers.get("session_compact")?.({});
		expect(await prompt()).toContain("second");
		rmSync(dir, { recursive: true, force: true });
	});
});

describe("session search (Achado 15)", () => {
	const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
	const session = (dir: string, name: string, text: string) =>
		writeFileSync(
			join(dir, name),
			line({ type: "session", version: 3, id: name, timestamp: "2025-01-01T00:00:00Z", cwd: "/w" }) +
				line({
					type: "message",
					id: "e1",
					parentId: null,
					timestamp: "t",
					message: { role: "user", content: text },
				}) +
				line({
					type: "message",
					id: "e2",
					parentId: "e1",
					timestamp: "t",
					message: { role: "assistant", content: [{ type: "text", text: `answer about ${text}` }] },
				}) +
				"{torn",
		);

	it("opens lazily, finds matches, re-indexes changed files and drops removed ones", () => {
		const dir = temp("nycode-search-");
		session(dir, "a.jsonl", "flaky websocket reconnect");
		session(dir, "b.jsonl", "database migration");
		const index = new SessionSearchIndex(join(dir, "cache", "index.sqlite"));
		expect(index.isOpen).toBe(false);
		const hits = index.search(dir, "websocket");
		expect(index.isOpen).toBe(true);
		expect(hits.map((hit) => hit.sessionFile)).toEqual([join(dir, "a.jsonl"), join(dir, "a.jsonl")]);
		expect(hits[0]?.snippet).toContain("[websocket]");
		expect(index.refresh(dir)).toBe(0);
		session(dir, "b.jsonl", "websocket again and again");
		expect(index.search(dir, "again").length).toBeGreaterThan(0);
		rmSync(join(dir, "a.jsonl"));
		expect(index.search(dir, "reconnect")).toEqual([]);
		expect(index.search(dir, "   ")).toEqual([]);
		expect(index.refresh(join(dir, "missing"))).toBe(0);
		index.close();
		expect(toFtsQuery('a "b" c')).toBe('"a" """b""" "c"');
	});
	it("keeps each project's rows in the shared index and never returns another project's sessions", () => {
		const root = temp("nycode-search-shared-");
		const projectA = join(root, "sessions", "a");
		const projectB = join(root, "sessions", "a_b");
		mkdirSync(projectA, { recursive: true });
		mkdirSync(projectB, { recursive: true });
		session(projectA, "s.jsonl", "websocket in project a");
		session(projectB, "s.jsonl", "websocket in project b");
		const index = new SessionSearchIndex(join(root, "cache", "index.sqlite"));
		const hitsA = index.search(projectA, "websocket");
		expect(hitsA.length).toBeGreaterThan(0);
		expect(hitsA.every((hit) => hit.sessionFile.startsWith(`${projectA}${sep}`))).toBe(true);
		const hitsB = index.search(projectB, "websocket");
		expect(hitsB.length).toBeGreaterThan(0);
		expect(hitsB.every((hit) => hit.sessionFile.startsWith(`${projectB}${sep}`))).toBe(true);
		// Searching B did not drop A's rows: A's next refresh re-indexes nothing.
		expect(index.refresh(projectA)).toBe(0);
		expect(index.refresh(projectB)).toBe(0);
		index.close();
	});
});

describe("subagent delegation (Achados 10 and 31)", () => {
	it("forks only the completed turns and resumes as a valid session", () => {
		const session = SessionManager.inMemory("/tmp");
		session.appendMessage({ role: "user", content: "read it", timestamp: 1 });
		session.appendMessage(assistant([{ type: "toolCall", id: "c1", name: "read", arguments: {} }]));
		session.appendMessage(toolResult("c1", "content"));
		const doneId = session.appendMessage(assistant([{ type: "text", text: "read" }]));
		session.appendMessage({ role: "user", content: "now delegate", timestamp: 2 });
		session.appendMessage(assistant([{ type: "toolCall", id: "c2", name: "subagent", arguments: {} }]));
		const prefix = completedTurnPrefix(session.getBranch());
		expect(prefix.at(-1)?.id).toBe(doneId);
		const dir = temp("nycode-fork-");
		const file = writeForkSession(dir, "fork-1", "/tmp", prefix);
		const reopened = SessionManager.open(file, dir, undefined, { readOnly: true });
		expect(reopened.getSessionId()).toBe("fork-1");
		expect(reopened.buildSessionContext().messages.map((m) => m.role)).toEqual([
			"user",
			"assistant",
			"toolResult",
			"assistant",
		]);
		expect(withForkModel(["--mode", "json", "--model", "x", "--thinking", "high", "task"], "p/m:low")).toEqual([
			"--mode",
			"json",
			"task",
			"--model",
			"p/m:low",
		]);
	});

	it("validates schemas and captures structured output once", async () => {
		expect(outputSchemaError([])).toMatch(/JSON Schema object/);
		expect(outputSchemaError({ type: "object", description: "x".repeat(40_000) })).toMatch(/over/);
		expect(outputSchemaError({ type: "object" })).toBeUndefined();
		expect(toolSchemaFor({ type: "string" })).toEqual({
			schema: { type: "object", properties: { result: { type: "string" } }, required: ["result"] },
			wrapped: true,
		});
		const dir = temp("nycode-structured-");
		const file = join(dir, "out.json");
		let tool: { execute: (id: string, params: unknown) => Promise<unknown> } | undefined;
		const handlers = new Map<string, (event: unknown) => unknown>();
		const api = {
			registerTool: (definition: typeof tool) => {
				tool = definition;
			},
			on: (name: string, handler: (event: unknown) => unknown) => void handlers.set(name, handler),
		} as unknown as ExtensionAPI;
		registerStructuredOutput(api, {});
		expect(tool).toBeUndefined();
		const childEnv: NodeJS.ProcessEnv = {
			[OUTPUT_SCHEMA_ENV]: JSON.stringify({ type: "number" }),
			[OUTPUT_FILE_ENV]: file,
		};
		registerStructuredOutput(api, childEnv);
		// Grandchildren and shell commands inherit the environment; the parent's contract must not reach them.
		expect(childEnv).toEqual({});
		await tool?.execute("1", { result: 42 });
		await expect(tool?.execute("2", { result: 7 })).rejects.toThrow(/already captured/);
		expect(readStructuredOutput(file)).toBe(42);
		expect(readStructuredOutput(join(dir, "missing.json"))).toBeUndefined();
		expect(
			(
				handlers.get("before_agent_start")?.({ systemPrompt: "base", systemPromptOptions: {} }) as {
					systemPrompt: string;
				}
			).systemPrompt,
		).toContain("structured_output");
	});

	it("adds structured_output to a tools allowlist and leaves an open selection alone", () => {
		expect(withStructuredOutputTool({ tools: ["read"] }).tools).toEqual(["read", "structured_output"]);
		expect(withStructuredOutputTool({ tools: ["read", "structured_output"] }).tools).toEqual([
			"read",
			"structured_output",
		]);
		expect(withStructuredOutputTool<{ tools?: string[] }>({}).tools).toBeUndefined();
		expect(withStructuredOutputTool({ tools: [] }).tools).toEqual([]);
	});

	it("adds the delegation fields to the schema only when enabled", () => {
		expect(Object.keys(subagentParams().properties)).not.toContain("forkContext");
		const props = Object.keys(subagentParams(false, { fork: true, schema: true }).properties);
		expect(props).toContain("forkContext");
		expect(props).toContain("outputSchema");
	});

	it("decides each call's delegation and refuses calls that cannot carry it", () => {
		const flags = { fork: true, schema: true };
		const ctx = (percent: number) =>
			({
				sessionManager: { getBranch: () => [] },
				model: { provider: "p", id: "m" },
				thinkingLevel: "high",
				getContextUsage: () => ({ tokens: 1, contextWindow: 100, percent }),
			}) as unknown as ExtensionContext;
		expect(delegationOf({}, flags, ctx(10), false)).toBeUndefined();
		expect(delegationOf({ forkContext: true }, { fork: false, schema: false }, ctx(10), false)).toBeUndefined();
		expect(delegationOf({ forkContext: true }, flags, ctx(10), true)).toMatch(/single foreground call/);
		expect(delegationOf({ forkContext: true, background: true }, flags, ctx(10), false)).toMatch(/single foreground/);
		expect(delegationOf({ outputSchema: { type: "object", x: "y".repeat(40_000) } }, flags, ctx(10), false)).toMatch(
			/over/,
		);
		expect(delegationOf({ forkContext: true }, flags, ctx(70), false)).toMatch(/70% of the context window/);
		expect(delegationOf({ forkContext: true, outputSchema: { type: "object" } }, flags, ctx(10), false)).toEqual({
			fork: { entries: [], model: "p/m:high" },
			outputSchema: { type: "object" },
		});
		const throwing = {
			getSettings: () => {
				throw new Error("not bound");
			},
		} as unknown as ExtensionAPI;
		expect(delegationFlags(throwing)).toEqual({ fork: false, schema: false });
		const enabled = {
			getSettings: () => ({ experimental: { subagentForkContext: true, subagentOutputSchema: false } }),
		} as unknown as ExtensionAPI;
		expect(delegationFlags(enabled)).toEqual({ fork: true, schema: false });
	});
});
