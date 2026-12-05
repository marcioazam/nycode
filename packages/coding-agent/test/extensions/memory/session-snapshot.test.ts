import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ToolDefinition } from "../../../src/core/extensions/types.ts";
import memoryExtension, { INDEX_FILE, memoryDir } from "../../../src/extensions/memory/index.ts";

describe("memory extension session-frozen prompt snapshot", () => {
	const tempDirs: string[] = [];
	const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;

	afterEach(() => {
		if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
		else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
		delete process.env.NYCODE_SUBAGENT;
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	function createHarness() {
		const agentDir = mkdtempSync(join(tmpdir(), "mem-snap-agent-"));
		const projectDir = mkdtempSync(join(tmpdir(), "mem-snap-proj-"));
		tempDirs.push(agentDir, projectDir);
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;

		const handlers = new Map<string, (event: any, ctx: any) => any>();
		let tool: ToolDefinition<any> | undefined;
		const api = {
			on: (event: string, fn: (event: any, ctx: any) => any) => {
				handlers.set(event, fn);
				return () => {};
			},
			registerTool: (def: ToolDefinition<any>) => {
				tool = def;
			},
			registerCommand: () => {},
			getSettings: () => ({}),
		} as unknown as ExtensionAPI;

		memoryExtension(api);
		const ctx = {
			cwd: projectDir,
			hasUI: false,
			ui: {
				notify: () => {},
				theme: { fg: (_c: string, s: string) => s, bold: (s: string) => s },
			},
		};
		return { agentDir, projectDir, handlers, tool: tool!, ctx };
	}

	it("keeps <memory> prompt section byte-identical across mid-session saves and refreshes on next session_start", async () => {
		const { projectDir, handlers, tool, ctx } = createHarness();
		const storeDir = memoryDir(projectDir);
		mkdirSync(storeDir, { recursive: true });
		writeFileSync(join(storeDir, "initial.md"), "Initial note\n");
		writeFileSync(join(storeDir, INDEX_FILE), "# Memory index\n- [initial](initial.md): Initial note\n");

		handlers.get("session_start")?.({}, ctx);

		const turn1 = handlers.get("before_agent_start")?.({ systemPrompt: "base" }, ctx);
		expect(turn1?.systemPrompt).toContain("Initial note");

		await tool.execute(
			"call_1",
			{
				action: "save",
				name: "new-decision",
				description: "Mid-session decision",
				content: "---\ntype: project\n---\nDetails",
			},
			undefined,
			undefined,
			ctx as any,
		);

		// Same session: prompt section stays frozen so the 1h prefix cache is preserved.
		const turn2 = handlers.get("before_agent_start")?.({ systemPrompt: "base" }, ctx);
		expect(turn2?.systemPrompt).toBe(turn1?.systemPrompt);
		expect(turn2?.systemPrompt).not.toContain("Mid-session decision");

		// Next session_start loads the newly saved memory.
		handlers.get("session_start")?.({}, ctx);
		const nextSession = handlers.get("before_agent_start")?.({ systemPrompt: "base" }, ctx);
		expect(nextSession?.systemPrompt).toContain("Mid-session decision");
	});

	it("does not inject a new <memory> section mid-session when the session started with an empty index", async () => {
		const { handlers, tool, ctx } = createHarness();
		handlers.get("session_start")?.({}, ctx);

		expect(handlers.get("before_agent_start")?.({ systemPrompt: "base" }, ctx)).toBeUndefined();

		await tool.execute(
			"call_1",
			{
				action: "save",
				name: "first-note",
				description: "First memory",
				content: "Body",
			},
			undefined,
			undefined,
			ctx as any,
		);

		expect(handlers.get("before_agent_start")?.({ systemPrompt: "base" }, ctx)).toBeUndefined();
	});
});
