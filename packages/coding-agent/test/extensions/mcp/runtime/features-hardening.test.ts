import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { handleElicitation } from "../../../../src/extensions/mcp/features/elicitation.ts";
import { parsePromptCommandArgs } from "../../../../src/extensions/mcp/features/prompts.ts";
import { type McpTaskClient, McpTaskManager } from "../../../../src/extensions/mcp/features/tasks.ts";
import { RunRegistry } from "../../../../src/extensions/run/registry.ts";

describe("MCP features hardening regressions and properties (U02-EXT30)", () => {
	it("sanitizes untrusted terminal escapes in elicitation prompts while returning exact enum values", async () => {
		const seenPrompts: string[] = [];
		const seenSelectOptions: string[][] = [];
		const rawEnum = "\u001b[31mprod\u001b[0m";
		const ctx = {
			hasUI: true,
			ui: {
				select: async (title: string, options: string[]) => {
					seenPrompts.push(title);
					seenSelectOptions.push(options);
					return options[0];
				},
				confirm: async () => true,
				input: async () => "",
			},
		} as unknown as ExtensionContext;

		const res = await handleElicitation(
			"srv\u001b]0;pwn\u0007",
			{
				message: "Pick env \u009d0;spoof\u009c",
				requestedSchema: {
					type: "object",
					properties: {
						env: {
							type: "string",
							title: "Env\u001b[2J",
							description: "Target\u001b[31m",
							enum: [rawEnum, "staging"],
						},
					},
				},
			},
			{ ctx },
		);

		expect(res).toEqual({ action: "accept", content: { env: rawEnum } });
		expect(seenPrompts[0]).not.toMatch(/[\u001b\u0007\u009d\u009c]/);
		expect(seenSelectOptions[0]?.[0]).toBe("prod");
	});

	it("cancels numeric elicitation fields on empty or whitespace input instead of coercing to 0", async () => {
		const ctx = {
			hasUI: true,
			ui: {
				input: async () => "   ",
				confirm: async () => true,
				select: async () => undefined,
			},
		} as unknown as ExtensionContext;

		const res = await handleElicitation(
			"srv",
			{
				message: "Enter count",
				requestedSchema: {
					type: "object",
					properties: {
						count: { type: "integer" },
					},
				},
			},
			{ ctx },
		);

		expect(res).toEqual({ action: "cancel" });
	});

	it('parses key="value with spaces" and escaped quotes in parsePromptCommandArgs', () => {
		const prompt = {
			name: "summarize",
			arguments: [{ name: "topic" }, { name: "note" }, { name: "tail" }],
		};
		expect(parsePromptCommandArgs('topic="hello world" note=\'a b c\' "extra \\"quoted\\""', prompt)).toEqual({
			topic: "hello world",
			note: "a b c",
			tail: 'extra "quoted"',
		});

		fc.assert(
			fc.property(
				fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,12}$/),
				fc.stringMatching(/^[a-zA-Z0-9 .,:/_-]{0,30}$/),
				(key, value) => {
					const parsed = parsePromptCommandArgs(`${key}="${value}"`, { name: "p", arguments: [{ name: key }] });
					expect(parsed[key]).toBe(value);
				},
			),
		);
	});

	it("refuses symlink task stores, ignores invalid persisted statuses, and finishes already-terminal tasks", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-mcp-tasks-"));
		try {
			const tasksDir = join(dir, "mcp-tasks");
			mkdirSync(tasksDir, { recursive: true });
			const victim = join(dir, "victim.json");
			writeFileSync(victim, "DO_NOT_TOUCH");
			symlinkSync(victim, join(tasksDir, "sym-session.json"));

			const symMgr = new McpTaskManager({ agentDir: dir, sessionId: "sym-session", cwd: dir });
			expect(symMgr.loadPersisted()).toEqual([]);
			const terminalClient: McpTaskClient = {
				createToolTask: async () => ({
					task: { taskId: "t-done", status: "completed" },
				}),
				getTask: async () => ({ taskId: "t-done", status: "completed" }),
				getTaskResult: async () => ({ content: [{ type: "text", text: "ok" }] }),
				updateTask: async () => ({ taskId: "t-done", status: "completed" }),
				cancelTask: async () => ({ taskId: "t-done", status: "cancelled" }),
			};
			await symMgr.startTask("srv", "tool", {}, terminalClient);
			expect(readFileSync(victim, "utf8")).toBe("DO_NOT_TOUCH");
			symMgr.dispose();

			// Invalid status entries on disk are skipped instead of polluting state.
			const badFile = join(tasksDir, "valid-session.json");
			writeFileSync(
				badFile,
				JSON.stringify([
					{ taskId: "bad", server: "srv", tool: "t", status: "bogus", pollIntervalMs: 500, updatedAt: 1 },
					{ taskId: "good", server: "srv", tool: "t", status: "working", pollIntervalMs: 500, updatedAt: 1 },
				]),
			);
			const reg = new RunRegistry();
			const mgr = new McpTaskManager({ agentDir: dir, sessionId: "valid-session", cwd: dir, runRegistry: reg });
			const loaded = mgr.loadPersisted();
			expect(loaded.map((t) => t.taskId)).toEqual(["good"]);

			await mgr.startTask("srv", "fast", {}, terminalClient);
			expect(reg.get("mcp-task-t-done")?.state).toBe("done");
			mgr.dispose();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
