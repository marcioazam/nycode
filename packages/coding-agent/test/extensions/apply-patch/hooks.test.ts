// SEC4 (OpenCode audit finding 17): the PreToolUse/PostToolUse hooks matched on Edit or Write judge each file of an
// apply_patch, and one block refuses the whole patch before anything is written.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import applyPatchExtension from "../../../src/extensions/apply-patch/index.ts";
import { registerToolEvents } from "../../../src/extensions/claude-hooks/bridge/tool-events.ts";
import type { HookCommand, HooksConfig } from "../../../src/extensions/claude-hooks/config.ts";
import type { HookRunResult } from "../../../src/extensions/claude-hooks/runners.ts";
import type { ExtensionAPI } from "../../../src/index.ts";
import { createHarness, type Harness } from "../../suite/harness.ts";

const PATCH = [
	"*** Begin Patch",
	"*** Update File: src/x.ts",
	"@@",
	" const a = 1;",
	"-const b = 2;",
	"+const b = 3;",
	"*** Add File: out/new.txt",
	"+hi",
	"*** End Patch",
].join("\n");

let harness: Harness | undefined;

afterEach(() => {
	harness?.cleanup();
	harness = undefined;
	vi.unstubAllEnvs();
});

interface Seen {
	event: string;
	tool: string;
	file: unknown;
}

/** A session with apply_patch active and one hook per event; `blockPath` makes the Edit PreToolUse hook exit 2. */
async function start(blockPath?: string) {
	const seen: Seen[] = [];
	const hook = { type: "command", command: "h" } as HookCommand;
	const config: HooksConfig = {
		PreToolUse: [{ matcher: "Edit", hooks: [hook] }],
		PostToolUse: [{ matcher: "Write", hooks: [hook] }],
	};
	const runner = async (_hook: HookCommand, payload: unknown): Promise<HookRunResult> => {
		const { hook_event_name, tool_name, tool_input } = payload as {
			hook_event_name: string;
			tool_name: string;
			tool_input: { file_path?: string };
		};
		seen.push({ event: hook_event_name, tool: tool_name, file: tool_input.file_path });
		const blocked = blockPath !== undefined && tool_input.file_path?.endsWith(blockPath) === true;
		return { code: blocked ? 2 : 0, stdout: "", stderr: blocked ? "path is protected" : "", timedOut: false };
	};
	harness = await createHarness({
		models: [{ id: "gpt-5.1" }],
		settings: { experimental: { applyPatch: true } } as never,
		extensionFactories: [
			(nycode: ExtensionAPI) => {
				registerToolEvents(nycode, {
					getConfig: () => config,
					getProjectDir: () => "",
					boundRunner: () => runner,
					mcpAliases: new Map(),
				});
				applyPatchExtension(nycode, {});
			},
		],
	});
	await harness.session.bindExtensions({});
	mkdirSync(join(harness.tempDir, "src"));
	writeFileSync(join(harness.tempDir, "src/x.ts"), "const a = 1;\nconst b = 2;\n");
	harness.setResponses([
		fauxAssistantMessage(fauxToolCall("apply_patch", { patchText: PATCH }), { stopReason: "toolUse" }),
		fauxAssistantMessage("done"),
	]);
	await harness.session.prompt("patch it");
	return { h: harness, seen };
}

describe("apply_patch and PreToolUse/PostToolUse hooks", () => {
	it("a PreToolUse Edit hook that blocks src/x.ts refuses the whole patch and writes nothing", async () => {
		const { h, seen } = await start("src/x.ts");
		expect(readFileSync(join(h.tempDir, "src/x.ts"), "utf8")).toBe("const a = 1;\nconst b = 2;\n");
		expect(existsSync(join(h.tempDir, "out/new.txt"))).toBe(false);
		expect(seen.filter((s) => s.event === "PreToolUse")).toHaveLength(1);
		expect(seen.some((s) => s.event === "PostToolUse")).toBe(false);
	});

	it("a hook that approves lets the patch apply, then PostToolUse runs once per matching file", async () => {
		const { h, seen } = await start();
		expect(readFileSync(join(h.tempDir, "src/x.ts"), "utf8")).toBe("const a = 1;\nconst b = 3;\n");
		expect(readFileSync(join(h.tempDir, "out/new.txt"), "utf8")).toBe("hi\n");
		expect(seen).toEqual([
			{ event: "PreToolUse", tool: "Edit", file: join(h.tempDir, "src/x.ts") },
			{ event: "PostToolUse", tool: "Write", file: join(h.tempDir, "out/new.txt") },
		]);
	});

	it("does not run Edit or Write hooks for a patch that does not parse", async () => {
		const { seen } = await start();
		seen.length = 0;
		harness?.setResponses([
			fauxAssistantMessage(fauxToolCall("apply_patch", { patchText: "garbage" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await harness?.session.prompt("again");
		expect(seen).toEqual([]);
	});
});
