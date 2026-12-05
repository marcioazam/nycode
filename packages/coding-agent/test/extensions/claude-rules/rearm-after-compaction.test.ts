// Characterises the lazy attach of path-scoped rules and its re-arming. The rule body lives in the tool result that
// attached it; compaction folds that result into a summary and /tree moves to a branch that never had it, so the
// extension must attach the rule again on the next matching touch (docs/audits/engenharia-harness-pesquisa, topic 7).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../src/core/extensions/types.ts";
import claudeRulesExtension from "../../../src/extensions/claude-rules/index.ts";

const RULE_BODY = "Migrations are append-only: never edit an applied one.";
const MATCHING = "db/schema.sql";
const NON_MATCHING = "src/app.ts";
const TOOL_OUTPUT = "file contents";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type TextPart = { type: string; text?: string };

let home: string;
let project: string;
let savedHome: string | undefined;
let savedAgentDir: string | undefined;

beforeEach(() => {
	savedHome = process.env.HOME;
	savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
	home = mkdtempSync(join(tmpdir(), "rearm-home-"));
	project = mkdtempSync(join(tmpdir(), "rearm-proj-"));
	// A user-level scoped rule: its globs are relative to cwd and it needs no project approval.
	mkdirSync(join(home, ".nycode", "agent", "rules"), { recursive: true });
	writeFileSync(join(home, ".nycode", "agent", "rules", "db.md"), `---\npaths: db/**\n---\n${RULE_BODY}\n`);
	for (const file of [MATCHING, NON_MATCHING]) {
		mkdirSync(join(project, file, ".."), { recursive: true });
		writeFileSync(join(project, file), "x\n");
	}
	process.env.HOME = home; // read when the factory runs, not at import
	delete process.env.NYCODE_CODING_AGENT_DIR;
});

afterEach(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
	else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
	rmSync(home, { recursive: true });
	rmSync(project, { recursive: true });
});

/** Starts a session in the temp project; `touch` returns the text of the tool result as the extension leaves it. */
async function startSession() {
	const handlers = new Map<string, Handler>();
	const api = { on: (name: string, fn: Handler) => handlers.set(name, fn), events: { emit: () => {} } };
	claudeRulesExtension(api as unknown as ExtensionAPI);
	const ctx = {
		cwd: project,
		hasUI: false,
		isProjectTrusted: () => false,
		ui: { notify: () => {} },
	} as unknown as ExtensionContext;
	await handlers.get("session_start")?.({}, ctx);
	const fire = (name: string, event: unknown): unknown => {
		const handler = handlers.get(name);
		if (handler === undefined) throw new Error(`claude-rules registered no ${name} handler`);
		return handler(event, ctx);
	};
	const touch = async (toolName: string, file: string): Promise<string> => {
		const content: TextPart[] = [{ type: "text", text: TOOL_OUTPUT }];
		const event = { type: "tool_result", toolName, toolCallId: "call", input: { path: file }, content };
		const result = (await fire("tool_result", event)) as { content?: TextPart[] } | undefined;
		// No return value means the result is left as the tool produced it.
		return (result?.content ?? content).map((part) => part.text ?? "").join("\n");
	};
	return { touch, emit: (name: string) => fire(name, {}) };
}

describe("claude-rules attaches a path-scoped rule and arms it again when its tool result leaves the context", () => {
	it("appends the rule body to the result of the first tool call touching a matching file", async () => {
		const { touch } = await startSession();
		const text = await touch("read", MATCHING);
		expect(text).toContain(TOOL_OUTPUT);
		expect(text.split(RULE_BODY)).toHaveLength(2); // exactly once
	});

	it("does not attach it again on a second matching touch", async () => {
		const { touch } = await startSession();
		expect(await touch("read", MATCHING)).toContain(RULE_BODY);
		expect(await touch("edit", MATCHING)).toBe(TOOL_OUTPUT);
		expect(await touch("write", "db/other.sql")).toBe(TOOL_OUTPUT);
	});

	it("attaches it again on the next matching touch after session_compact", async () => {
		const { touch, emit } = await startSession();
		expect(await touch("read", MATCHING)).toContain(RULE_BODY);
		await emit("session_compact");
		expect((await touch("read", MATCHING)).split(RULE_BODY)).toHaveLength(2);
		expect(await touch("read", MATCHING)).toBe(TOOL_OUTPUT); // once per arming
	});

	it("attaches it again on the next matching touch after session_tree", async () => {
		const { touch, emit } = await startSession();
		expect(await touch("edit", MATCHING)).toContain(RULE_BODY);
		await emit("session_tree");
		expect((await touch("edit", MATCHING)).split(RULE_BODY)).toHaveLength(2);
		expect(await touch("edit", MATCHING)).toBe(TOOL_OUTPUT);
	});

	it("never attaches it to a non-matching path, before or after compaction", async () => {
		const { touch, emit } = await startSession();
		expect(await touch("read", NON_MATCHING)).toBe(TOOL_OUTPUT);
		await emit("session_compact");
		expect(await touch("write", NON_MATCHING)).toBe(TOOL_OUTPUT);
		// The rule was still armed all along: the miss came from the path, not from a missing rule.
		expect(await touch("read", MATCHING)).toContain(RULE_BODY);
	});
});
