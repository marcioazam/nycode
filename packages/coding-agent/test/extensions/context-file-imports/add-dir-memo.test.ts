// Regression (S02R0-007): context-imports memo revalidation for --add-dir must track
// .claude/CLAUDE.md and .claude/rules/*.md inside each additional directory, not only
// the top-level add-dir directory mtime.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import contextFileImportsExtension from "../../../src/extensions/context-file-imports/index.ts";

let tmp = "";
let savedEnv: string | undefined;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "context-imports-memo-"));
	savedEnv = process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD;
	process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD = "1";
});

afterEach(() => {
	if (savedEnv === undefined) delete process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD;
	else process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD = savedEnv;
	rmSync(tmp, { recursive: true, force: true });
});

function setup(cwd: string, addDir: string) {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const api = {
		on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, handler),
		events: { on: () => () => {}, emit: () => {} },
		registerFlag: () => {},
		getFlag: (name: string) => (name === "add-dir" ? addDir : undefined),
	};
	contextFileImportsExtension(api as unknown as ExtensionAPI);
	const ctx = {
		cwd,
		hasUI: false,
		ui: { notify: () => {}, confirm: async () => true },
		isProjectTrusted: () => true,
	};
	return { handlers, ctx };
}

async function runBeforeAgentStart(
	handlers: Map<string, (event: unknown, ctx: unknown) => unknown>,
	ctx: unknown,
	cwd: string,
): Promise<string> {
	const handler = handlers.get("before_agent_start");
	expect(handler).toBeDefined();
	const result = (await handler?.(
		{
			type: "before_agent_start",
			prompt: "hi",
			systemPrompt: "BASE",
			systemPromptOptions: { cwd, contextFiles: [] },
		},
		ctx,
	)) as { systemPrompt?: string } | undefined;
	return result?.systemPrompt ?? "BASE";
}

describe("context-imports --add-dir memo invalidation", () => {
	it("invalidates memo when .claude/rules/x.md and .claude/CLAUDE.md are created inside an existing .claude subdir", async () => {
		const cwd = join(tmp, "project");
		const addDir = join(tmp, "extra");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(join(addDir, ".claude", "rules"), { recursive: true });

		const { handlers, ctx } = setup(cwd, addDir);
		await handlers.get("session_start")?.({}, ctx);

		// First expansion populates the memo while .claude/rules is empty.
		const first = await runBeforeAgentStart(handlers, ctx, cwd);
		expect(first).not.toContain("RULE_X_CONTENT");

		// Creating a rule inside .claude/rules does not change addDir's root mtime.
		writeFileSync(join(addDir, ".claude", "rules", "x.md"), "RULE_X_CONTENT\n");
		const second = await runBeforeAgentStart(handlers, ctx, cwd);
		expect(second).toContain("RULE_X_CONTENT");

		// Creating .claude/CLAUDE.md does not change addDir's root mtime either.
		writeFileSync(join(addDir, ".claude", "CLAUDE.md"), "DOT_CLAUDE_CONTENT\n");
		const third = await runBeforeAgentStart(handlers, ctx, cwd);
		expect(third).toContain("RULE_X_CONTENT");
		expect(third).toContain("DOT_CLAUDE_CONTENT");
	});

	it("invalidates memo when .claude/rules/y.md is created inside a previously absent .claude subdir", async () => {
		const cwd = join(tmp, "project-2");
		const addDir = join(tmp, "extra-2");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(addDir, { recursive: true });

		const { handlers, ctx } = setup(cwd, addDir);
		await handlers.get("session_start")?.({}, ctx);

		const first = await runBeforeAgentStart(handlers, ctx, cwd);
		expect(first).not.toContain("RULE_Y_CONTENT");

		mkdirSync(join(addDir, ".claude", "rules"), { recursive: true });
		writeFileSync(join(addDir, ".claude", "rules", "y.md"), "RULE_Y_CONTENT\n");
		const second = await runBeforeAgentStart(handlers, ctx, cwd);
		expect(second).toContain("RULE_Y_CONTENT");
	});
});
