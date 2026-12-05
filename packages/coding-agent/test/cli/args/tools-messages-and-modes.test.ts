// parseArgs: tool flags, messages and file args, equals syntax, combinations, governance, wave 3 and 4 flags, and --mode acp.

import { describe, expect, test } from "vitest";
import { parseArgs } from "../../../src/cli/args/args.ts";

describe("parseArgs", () => {
	describe("tool flags", () => {
		test("parses --no-tools flag", () => {
			const result = parseArgs(["--no-tools"]);
			expect(result.noTools).toBe(true);
		});

		test("parses -nt shorthand", () => {
			const result = parseArgs(["-nt"]);
			expect(result.noTools).toBe(true);
		});

		test("parses --no-builtin-tools flag", () => {
			const result = parseArgs(["--no-builtin-tools"]);
			expect(result.noBuiltinTools).toBe(true);
		});

		test("parses -nbt shorthand", () => {
			const result = parseArgs(["-nbt"]);
			expect(result.noBuiltinTools).toBe(true);
		});

		test("parses --tools flag", () => {
			const result = parseArgs(["--tools", "read,bash"]);
			expect(result.tools).toEqual(["read", "bash"]);
		});

		test("parses -t shorthand", () => {
			const result = parseArgs(["-t", "read,bash"]);
			expect(result.tools).toEqual(["read", "bash"]);
		});

		test("parses +name and -name tool modifiers", () => {
			const result = parseArgs(["-t", "+codemode,-write"]);
			expect(result.tools).toEqual(["+codemode", "-write"]);
			expect(result.diagnostics).toEqual([]);
		});

		test("rejects tool names mixed with modifiers", () => {
			const result = parseArgs(["--tools", "read,+codemode"]);
			expect(result.tools).toBeUndefined();
			expect(result.diagnostics).toEqual([
				{ type: "error", message: "--tools: tool names cannot be mixed with +name or -name entries" },
			]);
		});

		test("rejects patterns in tool modifiers", () => {
			const result = parseArgs(["-t", "+mcp__radius__*"]);
			expect(result.tools).toBeUndefined();
			expect(result.diagnostics).toEqual([
				{
					type: "error",
					message: "-t: +name and -name entries take exact tool names, not patterns: +mcp__radius__*",
				},
			]);
		});

		test("parses --exclude-tools flag", () => {
			const result = parseArgs(["--exclude-tools", "read,bash"]);
			expect(result.excludeTools).toEqual(["read", "bash"]);
		});

		test("parses -xt shorthand", () => {
			const result = parseArgs(["-xt", "read,bash"]);
			expect(result.excludeTools).toEqual(["read", "bash"]);
		});

		test("parses --no-tools with explicit --tools flags", () => {
			const result = parseArgs(["--no-tools", "--tools", "read,bash"]);
			expect(result.noTools).toBe(true);
			expect(result.tools).toEqual(["read", "bash"]);
		});

		test("parses --no-builtin-tools with explicit --tools flags", () => {
			const result = parseArgs(["--no-builtin-tools", "--tools", "read,bash"]);
			expect(result.noBuiltinTools).toBe(true);
			expect(result.tools).toEqual(["read", "bash"]);
		});
	});

	describe("messages and file args", () => {
		test("parses plain text messages", () => {
			const result = parseArgs(["hello", "world"]);
			expect(result.messages).toEqual(["hello", "world"]);
		});

		test("parses @file arguments", () => {
			const result = parseArgs(["@README.md", "@src/main.ts"]);
			expect(result.fileArgs).toEqual(["README.md", "src/main.ts"]);
		});

		test("parses mixed messages and file args", () => {
			const result = parseArgs(["@file.txt", "explain this", "@image.png"]);
			expect(result.fileArgs).toEqual(["file.txt", "image.png"]);
			expect(result.messages).toEqual(["explain this"]);
		});

		test("captures unknown long flags with string values", () => {
			const result = parseArgs(["--unknown-flag", "message"]);
			expect(result.messages).toEqual([]);
			expect(result.unknownFlags.get("unknown-flag")).toBe("message");
		});

		test("captures unknown boolean long flags", () => {
			const result = parseArgs(["--unknown-flag"]);
			expect(result.unknownFlags.get("unknown-flag")).toBe(true);
		});

		test("captures unknown long flags with equals syntax", () => {
			const result = parseArgs(["--unknown-flag=value"]);
			expect(result.unknownFlags.get("unknown-flag")).toBe("value");
		});

		test("does not let built-in boolean extension flags swallow a following positional prompt", () => {
			const planResult = parseArgs(["-p", "--plan", "summarize repo"]);
			expect(planResult.print).toBe(true);
			expect(planResult.unknownFlags.get("plan")).toBe(true);
			expect(planResult.messages).toEqual(["summarize repo"]);
			expect(planResult.diagnostics).toEqual([]);

			const strictMcpResult = parseArgs(["-p", "--strict-mcp-config", "check servers"]);
			expect(strictMcpResult.print).toBe(true);
			expect(strictMcpResult.unknownFlags.get("strict-mcp-config")).toBe(true);
			expect(strictMcpResult.messages).toEqual(["check servers"]);
			expect(strictMcpResult.diagnostics).toEqual([]);
		});

		test("preserves positional prompt after custom boolean extension flags when flag types are provided", () => {
			const extensionFlags = new Map<string, { type: "boolean" | "string" }>([
				["custom-bool", { type: "boolean" }],
				["custom-str", { type: "string" }],
			]);
			const boolResult = parseArgs(["-p", "--custom-bool", "summarize repo"], extensionFlags);
			expect(boolResult.print).toBe(true);
			expect(boolResult.unknownFlags.get("custom-bool")).toBe(true);
			expect(boolResult.messages).toEqual(["summarize repo"]);

			const strResult = parseArgs(["-p", "--custom-str", "val", "summarize repo"], extensionFlags);
			expect(strResult.print).toBe(true);
			expect(strResult.unknownFlags.get("custom-str")).toBe("val");
			expect(strResult.messages).toEqual(["summarize repo"]);
		});
	});

	describe("equals-syntax headless flags", () => {
		test.each(["text", "json", "rpc"] as const)("parses --mode=%s", (mode) => {
			const result = parseArgs([`--mode=${mode}`]);
			expect(result.mode).toBe(mode);
			expect(result.unknownFlags.size).toBe(0);
			expect(result.diagnostics).toEqual([]);
		});

		test.each(["yaml", ""])("rejects invalid --mode=%s", (mode) => {
			const result = parseArgs([`--mode=${mode}`]);
			expect(result.mode).toBeUndefined();
			expect(result.unknownFlags.size).toBe(0);
			expect(result.diagnostics).toEqual([
				{ type: "error", message: `Invalid mode "${mode}". Valid values: text, json, rpc, acp` },
			]);
		});

		test("parses --export=value and rejects empty --export=", () => {
			const ok = parseArgs(["--export=session.jsonl", "out.html"]);
			expect(ok.export).toBe("session.jsonl");
			expect(ok.messages).toEqual(["out.html"]);
			expect(ok.unknownFlags.size).toBe(0);
			expect(ok.diagnostics).toEqual([]);

			const empty = parseArgs(["--export="]);
			expect(empty.export).toBeUndefined();
			expect(empty.unknownFlags.size).toBe(0);
			expect(empty.diagnostics).toEqual([{ type: "error", message: "--export requires a file path" }]);
		});

		test("parses --list-models=pattern and empty --list-models=", () => {
			const withPattern = parseArgs(["--list-models=claude"]);
			expect(withPattern.listModels).toBe("claude");
			expect(withPattern.unknownFlags.size).toBe(0);
			expect(withPattern.diagnostics).toEqual([]);

			const empty = parseArgs(["--list-models="]);
			expect(empty.listModels).toBe(true);
			expect(empty.unknownFlags.size).toBe(0);
			expect(empty.diagnostics).toEqual([]);
		});
	});

	describe("complex combinations", () => {
		test("parses multiple flags together", () => {
			const result = parseArgs([
				"--provider",
				"anthropic",
				"--model",
				"claude-sonnet",
				"--print",
				"--thinking",
				"high",
				"@prompt.md",
				"Do the task",
			]);
			expect(result.provider).toBe("anthropic");
			expect(result.model).toBe("claude-sonnet");
			expect(result.print).toBe(true);
			expect(result.thinking).toBe("high");
			expect(result.fileArgs).toEqual(["prompt.md"]);
			expect(result.messages).toEqual(["Do the task"]);
		});
	});

	describe("governance flags", () => {
		test("parses valid --max-budget-usd and --max-turns", () => {
			const result = parseArgs(["--max-budget-usd", "2.5", "--max-turns", "4"]);
			expect(result.maxBudgetUsd).toBe(2.5);
			expect(result.maxTurns).toBe(4);
			expect(result.diagnostics).toEqual([]);
		});

		test("rejects invalid --max-budget-usd and --max-turns values", () => {
			for (const bad of [
				["--max-budget-usd", "0"],
				["--max-budget-usd", "-1"],
				["--max-budget-usd", "abc"],
				["--max-turns", "0"],
				["--max-turns", "1.5"],
				["--max-turns", "-2"],
			]) {
				const result = parseArgs(bad);
				expect(result.diagnostics.some((d) => d.type === "error")).toBe(true);
			}
		});

		test("parses --bare, --safe-mode, --restricted, and permission prompt flags", () => {
			const a = parseArgs(["--bare", "--safe-mode", "--no-permission-prompts"]);
			expect(a.bare).toBe(true);
			expect(a.safeMode).toBe(true);
			expect(a.permissionPrompts).toBe(false);
			expect(a.diagnostics).toEqual([]);

			const b = parseArgs(["--restricted", "--permission-prompts", "none"]);
			expect(b.restricted).toBe(true);
			expect(b.permissionPrompts).toBe(false);
			expect(b.diagnostics).toEqual([]);

			const c = parseArgs(["--permission-prompts", "auto"]);
			expect(c.permissionPrompts).toBe(true);
			expect(c.diagnostics).toEqual([]);

			const bad = parseArgs(["--permission-prompts", "invalid"]);
			expect(bad.diagnostics.some((d) => d.type === "error")).toBe(true);
		});

		test("rejects contradictory --safe-mode or --restricted with --bypass / --dangerously-skip-permissions", () => {
			expect(parseArgs(["--safe-mode", "--bypass"]).diagnostics.some((d) => d.type === "error")).toBe(true);
			expect(
				parseArgs(["--restricted", "--dangerously-skip-permissions"]).diagnostics.some((d) => d.type === "error"),
			).toBe(true);
		});

		test("parses --fallback-model and --exclude-dynamic-system-prompt-sections", () => {
			const result = parseArgs([
				"--fallback-model",
				"anthropic/claude-sonnet-4-6",
				"--exclude-dynamic-system-prompt-sections",
			]);
			expect(result.fallbackModel).toBe("anthropic/claude-sonnet-4-6");
			expect(result.excludeDynamicSystemPromptSections).toBe(true);
			expect(result.diagnostics).toEqual([]);

			const missingValue = parseArgs(["--fallback-model"]);
			expect(missingValue.fallbackModel).toBeUndefined();
			expect(missingValue.diagnostics.some((d) => d.type === "error")).toBe(true);
		});
	});

	describe("Wave 3 CLI flags", () => {
		test("parses --prompt-file and rejects missing values", () => {
			const ok = parseArgs(["--prompt-file", "/tmp/nycode-prompt-1.txt"]);
			expect(ok.promptFile).toBe("/tmp/nycode-prompt-1.txt");
			expect(ok.diagnostics).toEqual([]);

			const missing = parseArgs(["--prompt-file"]);
			expect(missing.promptFile).toBeUndefined();
			expect(missing.diagnostics.some((d) => d.type === "error")).toBe(true);
		});

		test("parses --fork-from-snapshot and rejects missing values", () => {
			const ok = parseArgs(["--fork-from-snapshot", "/tmp/snapshot/manifest.json"]);
			expect(ok.forkFromSnapshot).toBe("/tmp/snapshot/manifest.json");
			expect(ok.diagnostics).toEqual([]);

			const missing = parseArgs(["--fork-from-snapshot", "--print"]);
			expect(missing.forkFromSnapshot).toBeUndefined();
			expect(missing.print).toBe(true);
			expect(missing.diagnostics.some((d) => d.type === "error")).toBe(true);
		});

		test("parses --managed-only, --forward-subagent-text, and --include-hook-events", () => {
			const result = parseArgs(["--managed-only", "--forward-subagent-text", "--include-hook-events"]);
			expect(result.managedOnly).toBe(true);
			expect(result.forwardSubagentText).toBe(true);
			expect(result.includeHookEvents).toBe(true);
			expect(result.unknownFlags.size).toBe(0);
			expect(result.diagnostics).toEqual([]);
		});

		test("parses --json-schema inline JSON and @path and rejects missing values", () => {
			const inline = parseArgs(["--json-schema", '{"type":"object"}']);
			expect(inline.jsonSchemaRaw).toBe('{"type":"object"}');
			expect(inline.diagnostics).toEqual([]);

			const atPath = parseArgs(["--json-schema", "@schema.json"]);
			expect(atPath.jsonSchemaRaw).toBe("@schema.json");
			expect(atPath.fileArgs).toEqual([]);
			expect(atPath.diagnostics).toEqual([]);

			const missing = parseArgs(["--json-schema"]);
			expect(missing.jsonSchemaRaw).toBeUndefined();
			expect(missing.diagnostics.some((d) => d.type === "error")).toBe(true);
		});

		test("parses --output-format and derives mode appropriately", () => {
			const streamJson = parseArgs(["--output-format", "stream-json"]);
			expect(streamJson.outputFormat).toBe("stream-json");
			expect(streamJson.mode).toBe("json");
			expect(streamJson.diagnostics).toEqual([]);

			const singleJson = parseArgs(["-p", "--output-format", "json", "hi"]);
			expect(singleJson.outputFormat).toBe("json");
			expect(singleJson.mode).toBe("json");
			expect(singleJson.messages).toEqual(["hi"]);
			expect(singleJson.diagnostics).toEqual([]);

			const textPrint = parseArgs(["--output-format", "text", "-p", "hi"]);
			expect(textPrint.outputFormat).toBe("text");
			expect(textPrint.mode).toBe("text");
			expect(textPrint.diagnostics).toEqual([]);

			const explicitRpc = parseArgs(["--mode", "rpc", "--output-format", "json"]);
			expect(explicitRpc.mode).toBe("rpc");
			expect(explicitRpc.outputFormat).toBe("json");

			const invalid = parseArgs(["--output-format", "yaml"]);
			expect(invalid.outputFormat).toBeUndefined();
			expect(invalid.diagnostics.some((d) => d.type === "error")).toBe(true);

			const missing = parseArgs(["--output-format"]);
			expect(missing.outputFormat).toBeUndefined();
			expect(missing.diagnostics.some((d) => d.type === "error")).toBe(true);
		});

		test("--verbatim-prompts pre-scans before @file tokens and stops at --", () => {
			const beforeFlag = parseArgs(["@README.md", "explain", "--verbatim-prompts"]);
			expect(beforeFlag.verbatimPrompts).toBe(true);
			expect(beforeFlag.fileArgs).toEqual([]);
			expect(beforeFlag.messages).toEqual(["@README.md", "explain"]);

			const withPrint = parseArgs(["-p", "@README.md", "--verbatim-prompts"]);
			expect(withPrint.verbatimPrompts).toBe(true);
			expect(withPrint.fileArgs).toEqual([]);
			expect(withPrint.messages).toEqual(["@README.md"]);

			const afterDashDash = parseArgs(["--verbatim-prompts", "--", "@README.md"]);
			expect(afterDashDash.verbatimPrompts).toBe(true);
			expect(afterDashDash.fileArgs).toEqual([]);
			expect(afterDashDash.messages).toEqual(["@README.md"]);

			const flagAfterDashDash = parseArgs(["@README.md", "--", "--verbatim-prompts"]);
			expect(flagAfterDashDash.verbatimPrompts).toBeUndefined();
			expect(flagAfterDashDash.fileArgs).toEqual(["README.md"]);
			expect(flagAfterDashDash.messages).toEqual(["--verbatim-prompts"]);
		});
	});

	describe("Wave 4 CLI flags", () => {
		test("parses -w / --worktree bare, with name, with equals, and does not eat multi-word prompts", () => {
			const bare = parseArgs(["-w"]);
			expect(bare.worktree).toBe(true);
			expect(bare.diagnostics).toEqual([]);

			const named = parseArgs(["-w", "feat/auth", "Implement OAuth"]);
			expect(named.worktree).toBe("feat/auth");
			expect(named.messages).toEqual(["Implement OAuth"]);
			expect(named.diagnostics).toEqual([]);

			const withEquals = parseArgs(["--worktree=fix-123", "Run tests"]);
			expect(withEquals.worktree).toBe("fix-123");
			expect(withEquals.messages).toEqual(["Run tests"]);

			const withPromptAfterBare = parseArgs(["--worktree", "Fix the bug in auth"]);
			expect(withPromptAfterBare.worktree).toBe(true);
			expect(withPromptAfterBare.messages).toEqual(["Fix the bug in auth"]);

			const withFlagAndFile = parseArgs(["-w", "--tmux", "@README.md"]);
			expect(withFlagAndFile.worktree).toBe(true);
			expect(withFlagAndFile.tmux).toBe(true);
			expect(withFlagAndFile.fileArgs).toEqual(["README.md"]);
		});

		test("parses --bg / --background and --tmux", () => {
			const bg = parseArgs(["--bg", "-w", "agent-1"]);
			expect(bg.background).toBe(true);
			expect(bg.worktree).toBe("agent-1");
			expect(bg.unknownFlags.size).toBe(0);

			const background = parseArgs(["--background", "--tmux"]);
			expect(background.background).toBe(true);
			expect(background.tmux).toBe(true);
			expect(background.unknownFlags.size).toBe(0);
		});

		test("parses --from-pr bare, with value, with equals, and preserves multi-word prompts", () => {
			const bare = parseArgs(["--from-pr"]);
			expect(bare.fromPr).toBe(true);
			expect(bare.diagnostics).toEqual([]);

			const byNum = parseArgs(["--from-pr", "42", "Review changes"]);
			expect(byNum.fromPr).toBe("42");
			expect(byNum.messages).toEqual(["Review changes"]);

			const byUrl = parseArgs(["--from-pr", "https://github.com/acme/nycode/pull/42"]);
			expect(byUrl.fromPr).toBe("https://github.com/acme/nycode/pull/42");

			const byEquals = parseArgs(["--from-pr=#99"]);
			expect(byEquals.fromPr).toBe("#99");

			const bareWithPrompt = parseArgs(["--from-pr", "Check CI status"]);
			expect(bareWithPrompt.fromPr).toBe(true);
			expect(bareWithPrompt.messages).toEqual(["Check CI status"]);
		});
	});
});

// Audit finding 21: ACP is a run mode.
describe("parseArgs --mode acp", () => {
	test("accepts acp", () => {
		const result = parseArgs(["--mode", "acp"]);
		expect(result.mode).toBe("acp");
		expect(result.diagnostics).toEqual([]);
	});
});

describe("parseArgs resumeFlags", () => {
	test("records restriction and resource flags as typed, in order, with their values", () => {
		const result = parseArgs([
			"-t",
			"read,grep",
			"--no-extensions",
			"-e",
			"./ext.ts",
			"--extension",
			"/abs/other.ts",
			"--skill",
			"./skills",
			"--append-system-prompt",
			"Be terse",
			"-na",
		]);

		expect(result.resumeFlags).toEqual([
			"-t",
			"read,grep",
			"--no-extensions",
			"-e",
			"./ext.ts",
			"--extension",
			"/abs/other.ts",
			"--skill",
			"./skills",
			"--append-system-prompt",
			"Be terse",
			"-na",
		]);
	});

	test("leaves out flags kept in the session, session pickers, secrets, cosmetics and messages", () => {
		const result = parseArgs([
			"--model",
			"sonnet",
			"--thinking",
			"high",
			"--api-key",
			"secret",
			"--session",
			"abc",
			"-c",
			"--offline",
			"--tools",
			"read",
			"@notes.md",
			"hello",
			"--",
			"--no-tools",
		]);

		expect(result.resumeFlags).toEqual(["--tools", "read"]);
	});
});
