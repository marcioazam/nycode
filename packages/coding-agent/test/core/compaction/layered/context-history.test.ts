// Achado 12 (B-10): experimental.layeredCompaction archives what a compaction summarizes and adds the preservation
// rules to its prompt; compaction_archive searches the archive; /diagnostico attributes cache misses to their cause.
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	type Message,
	type TranscriptContext,
} from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	appendArchive,
	archiveNote,
	archivePath,
	materializeBlock,
	readArchive,
	recordArchive,
	searchArchive,
} from "../../../../src/core/compaction/layered/archive.ts";
import { PRESERVATION_RULES, withPreservationRules } from "../../../../src/core/compaction/layered/preservation.ts";
import type { ExtensionAPI, ToolDefinition } from "../../../../src/core/extensions/types.ts";
import { attributeCacheMisses, type CacheCall, missCounts } from "../../../../src/core/prompt-cache/cache-miss.ts";
import { SessionManager } from "../../../../src/core/session/session-manager.ts";
import { registerArchiveTool } from "../../../../src/extensions/compaction-controls/archive-tool.ts";
import { criarTrilha } from "../../../../src/extensions/diagnostics/observability/span-trail.ts";
import { createHarness, type Harness } from "../../../suite/harness.ts";

const dirs: string[] = [];
const harnesses: Harness[] = [];
const temp = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "context-history-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	vi.unstubAllEnvs();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: 0 });
const toolResult = (text: string): Message => ({
	role: "toolResult",
	toolCallId: "c1",
	toolName: "bash",
	content: [
		{ type: "text", text },
		{ type: "image", data: "AAAA", mimeType: "image/png" },
	],
	isError: false,
	timestamp: 0,
});

describe("compaction archive", () => {
	it("appends 0600 blocks with a checksum, searches them and writes one to a file", () => {
		const file = archivePath(join(temp(), "2026_session.jsonl"));
		expect(file.endsWith("2026_session.archive.ndjson")).toBe(true);
		const first = appendArchive(file, [user("run the tests"), toolResult("Error: boom at src/a.ts:12:3")], 1000, 1);
		const second = appendArchive(file, [user("later work")], 500, 2);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		const records = readArchive(file);
		expect(records.map((r) => r.foldId)).toEqual([first, second]);
		expect(records[0]?.messages[1]).toEqual({
			role: "toolResult",
			toolName: "bash",
			text: "Error: boom at src/a.ts:12:3\n[image]",
		});
		expect(searchArchive(records, "BOOM a.ts")[0]).toMatchObject({ foldId: first, index: 1, role: "toolResult" });
		expect(searchArchive(records, "absent")).toEqual([]);
		expect(searchArchive(records, "  ")).toEqual([]);
		const firstRecord = records[0];
		if (!firstRecord) throw new Error("expected archive record");
		const out = materializeBlock(firstRecord, join(temp(), "blocks"));
		expect(readFileSync(out, "utf8")).toContain("## 1 toolResult (bash)\n\nError: boom");
		expect(statSync(out).mode & 0o777).toBe(0o600);
	});

	it("skips a tampered or unparsable line and refuses a symlinked archive", () => {
		const dir = temp();
		const file = join(dir, "s.archive.ndjson");
		appendArchive(file, [user("kept")], 1);
		const tampered = JSON.stringify({ foldId: "bx", at: 1, tokensBefore: 1, sha256: "0", messages: [] });
		writeFileSync(file, `${readFileSync(file, "utf8")}${tampered}\nnot json\n`);
		expect(readArchive(file).map((r) => r.messages[0]?.text)).toEqual(["kept"]);
		const link = join(dir, "link.archive.ndjson");
		symlinkSync(file, link);
		expect(readArchive(link)).toEqual([]);
		expect(() => appendArchive(link, [user("x")], 1)).toThrow();
		expect(readArchive(join(dir, "missing.ndjson"))).toEqual([]);
	});
});

// Achado 19: the archive's outcome has explicit states, and the summary says which one happened.
describe("archive outcome", () => {
	it("is confirmed, failed or unavailable, and each state reads differently", () => {
		const dir = temp();
		const ok = recordArchive(join(dir, "s.archive.ndjson"), [user("x")], 1);
		expect(ok).toMatchObject({ kind: "confirmed", foldId: expect.stringMatching(/^b/) });
		expect(recordArchive(undefined, [user("x")], 1)).toEqual({
			kind: "unavailable",
			reason: "the session is not saved to a file",
		});
		symlinkSync(join(dir, "s.archive.ndjson"), join(dir, "link.ndjson"));
		const failed = recordArchive(join(dir, "link.ndjson"), [user("x")], 1);
		expect(failed.kind).toBe("failed");
		expect(archiveNote(ok)).toMatch(/^Compaction archive: confirmed \(block b/);
		expect(archiveNote(failed)).toMatch(/^Compaction archive: failed \(/);
		expect(archiveNote({ kind: "unavailable", reason: "r" })).toContain("only in this summary");
		expect(archiveNote({ kind: "unknown", reason: "r" })).toContain("may be incomplete");
	});

	it.skipIf(process.platform !== "linux")("is unknown when the write fails after the file opened", () => {
		// /dev/full opens and then refuses every write (ENOSPC): the block may be partial.
		expect(recordArchive("/dev/full", [user("x")], 1)).toMatchObject({ kind: "unknown" });
	});
});

describe("preservation rules", () => {
	it("append to custom instructions or stand alone", () => {
		expect(withPreservationRules(undefined)).toBe(PRESERVATION_RULES);
		expect(withPreservationRules("focus on tests")).toBe(`focus on tests\n\n${PRESERVATION_RULES}`);
		expect(PRESERVATION_RULES).toContain("TASK AS OF THIS BLOCK:");
		expect(PRESERVATION_RULES).toContain("Open objectives:");
	});
});

describe("cache miss attribution", () => {
	const call = (at: number, over: Partial<CacheCall> = {}): CacheCall => ({
		at,
		model: "m1",
		input: 1000,
		cacheRead: 0,
		cacheWrite: 1000,
		...over,
	});

	it("names each cause in order of precedence", () => {
		const calls = [
			call(0),
			call(10_000, { input: 100, cacheRead: 9000, cacheWrite: 0 }),
			call(20_000, { model: "m2" }),
			call(30_000, { model: "m2" }),
			call(40_000, { model: "m2" }),
			call(400_000, { model: "m2" }),
			call(410_000, { model: "m2", longTtl: true }),
			call(3_000_000, { model: "m2" }),
		];
		expect(attributeCacheMisses(calls, [25_000]).map((a) => a.kind)).toEqual([
			"cold_start",
			"hit",
			"model_switched",
			"compaction_or_fold",
			"prefix_mutation",
			"ttl_expired",
			"prefix_mutation",
			"prefix_mutation",
		]);
		expect(attributeCacheMisses(calls, [])[5]).toEqual({ kind: "ttl_expired", idleSeconds: 360 });
		expect(missCounts(attributeCacheMisses(calls, [25_000]))).toEqual({
			model_switched: 1,
			compaction_or_fold: 1,
			prefix_mutation: 3,
			ttl_expired: 1,
		});
		expect(attributeCacheMisses([call(0, { input: 0, cacheWrite: 0 })], [])).toEqual([{ kind: "cold_start" }]);
	});

	it("feeds the /diagnostico summary from chat spans and compaction events", () => {
		let now = 0;
		const trilha = criarTrilha({ agora: () => now });
		const chat = (usage: { input: number; cacheRead: number; cacheWrite: number }) => {
			const id = trilha.abrir("chat m", { "gen_ai.operation.name": "chat", "gen_ai.request.model": "m" });
			trilha.fechar(id, {
				"gen_ai.usage.input_tokens": usage.input,
				"gen_ai.usage.cache_read.input_tokens": usage.cacheRead,
				"gen_ai.usage.cache_creation.input_tokens": usage.cacheWrite,
			});
		};
		chat({ input: 100, cacheRead: 0, cacheWrite: 900 });
		now = 1000;
		trilha.evento("session_compact");
		now = 2000;
		chat({ input: 100, cacheRead: 0, cacheWrite: 900 });
		expect(trilha.resumo().cache).toEqual({ compaction_or_fold: 1 });
	});
});

describe("compaction_archive tool", () => {
	it("searches the session's archive and writes a block to a file", async () => {
		const sessionFile = join(temp(), "s.jsonl");
		const foldId = appendArchive(archivePath(sessionFile), [toolResult("Traceback: KeyError 'x'")], 10);
		let tool: ToolDefinition | undefined;
		registerArchiveTool({
			registerTool: (t: ToolDefinition) => {
				tool = t;
			},
		} as unknown as ExtensionAPI);
		expect(tool?.exposure).toBe("deferred");
		const run = async (params: unknown, file: string | undefined) => {
			const ctx = { sessionManager: { getSessionFile: () => file, getSessionId: () => "sid" } };
			const result = await tool?.execute("id", params as never, undefined, undefined, ctx as never);
			const block = result?.content[0];
			return block?.type === "text" ? block.text : "";
		};
		expect(await run({ query: "keyerror" }, sessionFile)).toContain(`${foldId}#0 [toolResult] Traceback`);
		expect(await run({ query: "nothing" }, sessionFile)).toContain(
			`No archived message matches. Blocks: ${foldId} (1)`,
		);
		expect(await run({ block: foldId }, sessionFile)).toMatch(/written to .*\.md; read it with read/);
		expect(await run({ block: "nope" }, sessionFile)).toContain("No archived block nope");
		expect(await run({ query: "x" }, undefined)).toContain("not saved");
		expect(await run({ query: "x" }, join(temp(), "empty.jsonl"))).toContain("No compaction has been archived");
	});
});

describe("compaction under experimental.layeredCompaction", () => {
	async function compactOnce(flag: boolean): Promise<{ archive: string; prompt: string; summary: string }> {
		if (flag) vi.stubEnv("NYCODE_EXP_LAYERED_COMPACTION", "1");
		const sessionManager = SessionManager.create(temp(), temp());
		const harness = await createHarness({ sessionManager });
		harnesses.push(harness);
		harness.settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1 } });
		const model = harness.getModel();
		sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "stack trace ZZTOP" }],
			timestamp: 1,
		});
		const assistant: AssistantMessage = {
			...fauxAssistantMessage("answer"),
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 100,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 100,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		};
		sessionManager.appendMessage(assistant);
		harness.session.agent.state.messages = sessionManager.buildSessionContext().messages;
		let prompt = "";
		harness.session.agent.streamFunction = (m, context: TranscriptContext) => {
			prompt = JSON.stringify(context.messages);
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() =>
				stream.push({
					type: "done",
					reason: "stop",
					message: {
						...assistant,
						...fauxAssistantMessage("summary"),
						api: m.api,
						provider: m.provider,
						model: m.id,
						usage: assistant.usage,
					},
				}),
			);
			return stream;
		};
		await harness.session.compact();
		const file = sessionManager.getSessionFile();
		let archive = "";
		try {
			archive = file ? readFileSync(archivePath(file), "utf8") : "";
		} catch {
			archive = "";
		}
		const entry = sessionManager.getEntries().findLast((e) => e.type === "compaction");
		return { archive, prompt, summary: entry?.type === "compaction" ? entry.summary : "" };
	}

	it("archives the summarized messages and sends the preservation rules", async () => {
		const { archive, prompt, summary } = await compactOnce(true);
		expect(archive).toContain("stack trace ZZTOP");
		expect(prompt).toContain("TASK AS OF THIS BLOCK");
		expect(summary).toMatch(/Compaction archive: confirmed \(block b/);
	});

	it("does neither while the flag is off", async () => {
		const { archive, prompt, summary } = await compactOnce(false);
		expect(archive).toBe("");
		expect(prompt).not.toContain("TASK AS OF THIS BLOCK");
		expect(summary).not.toContain("Compaction archive:");
	});
});
