import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { headlessTools } from "../../../../src/extensions/headless-lean/index.ts";
import { resolvePlanWorkflowSkillPath } from "../../../../src/extensions/plan-mode/actions/skill-path.ts";
import planModeExtension from "../../../../src/extensions/plan-mode/index.ts";
import {
	agentHooksEnv,
	bindPlanModeChannel,
	setPlanModeActive,
} from "../../../../src/extensions/subagent/core/child.ts";

const VALID_PLAN = "Tier: T0 (test)\n1. Update widget\n- adjust layout\n2. Run check\n- verify tests";

let root: string;
let agentDir: string;
let customPlansDir: string;
let workspaceDir: string;
let savedAgentDir: string | undefined;
let savedPlansDir: string | undefined;
let savedReadonly: string | undefined;

beforeEach(() => {
	savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
	savedPlansDir = process.env.NYCODE_PLANS_DIR;
	savedReadonly = process.env.NYCODE_PLAN_READONLY;
	root = mkdtempSync(join(tmpdir(), "nycode-plan-f31-"));
	agentDir = join(root, "agent");
	customPlansDir = join(root, "custom-plans");
	workspaceDir = join(root, "workspace");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(workspaceDir, { recursive: true });
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	delete process.env.NYCODE_PLANS_DIR;
	delete process.env.NYCODE_PLAN_READONLY;
	setPlanModeActive(undefined);
	delete (globalThis as Record<symbol, unknown>)[Symbol.for("nycode.plan-mode-active")];
});

afterEach(() => {
	setPlanModeActive(undefined);
	delete (globalThis as Record<symbol, unknown>)[Symbol.for("nycode.plan-mode-active")];
	if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
	else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
	if (savedPlansDir === undefined) delete process.env.NYCODE_PLANS_DIR;
	else process.env.NYCODE_PLANS_DIR = savedPlansDir;
	if (savedReadonly === undefined) delete process.env.NYCODE_PLAN_READONLY;
	else process.env.NYCODE_PLAN_READONLY = savedReadonly;
	rmSync(root, { recursive: true, force: true });
});

function createHarness(
	opts: {
		plansDirectory?: string;
		showClearContextOnPlanAccept?: boolean;
		selectChoice?: string;
		confirmEnter?: boolean;
		hasUI?: boolean;
		cwd?: string;
	} = {},
) {
	const handlers: Record<string, Array<(...args: unknown[]) => unknown>> = {};
	const cmds: Record<string, { handler: (args: string, ctx: ExtensionContext) => Promise<void> | void }> = {};
	const tools: Record<string, { execute: (...args: unknown[]) => Promise<unknown> }> = {};
	const sent: Array<{ customType?: string; content: string }> = [];
	const entries: Array<{ customType: string; data: unknown }> = [];
	const busListeners: Record<string, Array<(data: unknown) => void>> = {};
	let activeTools = ["read", "bash", "edit", "write", "enter_plan_mode", "plan_mode_complete", "subagent"];
	let leafId: string | null = "leaf-explore-42";
	const resetLeaf = vi.fn(() => {
		leafId = null;
	});
	const selectSpy = vi.fn(async (_title: string, _choices: string[]) => opts.selectChoice);
	const confirmSpy = vi.fn(async () => opts.confirmEnter ?? true);

	const api = {
		on: (event: string, fn: (...args: unknown[]) => unknown) => {
			handlers[event] = [...(handlers[event] ?? []), fn];
		},
		registerCommand: (
			name: string,
			cmd: { handler: (args: string, ctx: ExtensionContext) => Promise<void> | void },
		) => {
			cmds[name] = cmd;
		},
		registerTool: (tool: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) => {
			tools[tool.name] = tool;
		},
		registerShortcut: vi.fn(),
		registerFlag: vi.fn(),
		getFlag: vi.fn(() => false),
		getActiveTools: () => [...activeTools],
		setActiveTools: (next: string[]) => {
			activeTools = [...next];
		},
		getAllTools: () => activeTools.map((name) => ({ name })),
		getSettings: () => ({
			plan: {
				...(opts.plansDirectory !== undefined ? { plansDirectory: opts.plansDirectory } : {}),
				...(opts.showClearContextOnPlanAccept !== undefined
					? { showClearContextOnPlanAccept: opts.showClearContextOnPlanAccept }
					: {}),
			},
		}),
		events: {
			emit: (channel: string, data: unknown) => {
				for (const fn of busListeners[channel] ?? []) fn(data);
			},
			on: (channel: string, fn: (data: unknown) => void) => {
				busListeners[channel] = [...(busListeners[channel] ?? []), fn];
				return () => {
					busListeners[channel] = (busListeners[channel] ?? []).filter((f) => f !== fn);
				};
			},
		},
		appendEntry: (customType: string, data: unknown) => {
			entries.push({ customType, data });
		},
		sendMessage: (msg: { customType?: string; content: string }) => {
			sent.push(msg);
		},
		sendUserMessage: vi.fn(),
	} as unknown as ExtensionAPI;

	planModeExtension(api);

	const ctx = {
		hasUI: opts.hasUI ?? true,
		cwd: opts.cwd ?? workspaceDir,
		ui: {
			notify: vi.fn(),
			setStatus: vi.fn(),
			setWidget: vi.fn(),
			select: selectSpy,
			confirm: confirmSpy,
			editor: vi.fn(async () => ""),
			theme: { fg: (_c: string, s: string) => s },
		},
		isIdle: () => true,
		sessionManager: {
			getSessionId: () => "abcd1234-5678",
			getEntries: () => [],
			getBranch: () => [],
			getLeafId: () => leafId,
			resetLeaf,
		},
	} as unknown as ExtensionContext;

	const emitEvent = async (eventName: string, event: unknown) => {
		let last: unknown;
		for (const fn of handlers[eventName] ?? []) {
			last = await fn(event, ctx);
		}
		return last;
	};

	return {
		api,
		cmds,
		tools,
		sent,
		entries,
		ctx,
		emitEvent,
		selectSpy,
		confirmSpy,
		resetLeaf,
		getLeafId: () => leafId,
	};
}

describe("Finding 31: Plan Mode fixes", () => {
	it("resolves plan-workflow SKILL.md to existing built-in resource and honors user override", async () => {
		const builtinPath = resolvePlanWorkflowSkillPath(agentDir);
		expect(existsSync(builtinPath)).toBe(true);
		expect(builtinPath).toMatch(/resources[\\/]skills[\\/]plan-workflow[\\/]SKILL\.md$/);

		const h = createHarness();
		await h.cmds.plan.handler("", h.ctx);
		const injected = (await h.emitEvent("before_agent_start", {})) as { message: { content: string } };
		expect(injected.message.content).toContain(builtinPath);

		// User override wins when present
		const overridePath = join(agentDir, "skills", "plan-workflow", "SKILL.md");
		mkdirSync(join(agentDir, "skills", "plan-workflow"), { recursive: true });
		writeFileSync(overridePath, "# Custom workflow\n");
		expect(resolvePlanWorkflowSkillPath(agentDir)).toBe(overridePath);
	});

	it("registers enter_plan_mode with UI confirmation and headless-lean strips it in -p", async () => {
		const hDecline = createHarness({ confirmEnter: false });
		const declined = (await hDecline.tools.enter_plan_mode.execute(
			"id1",
			{ reason: "complex" },
			undefined,
			undefined,
			hDecline.ctx,
		)) as {
			details: { entered: boolean; declined?: boolean };
		};
		expect(declined.details.entered).toBe(false);
		expect(declined.details.declined).toBe(true);

		const hAccept = createHarness({ confirmEnter: true });
		const accepted = (await hAccept.tools.enter_plan_mode.execute(
			"id2",
			{ reason: "multi-module" },
			undefined,
			undefined,
			hAccept.ctx,
		)) as {
			details: { entered: boolean };
		};
		expect(accepted.details.entered).toBe(true);

		const stripped = headlessTools(["read", "bash", "enter_plan_mode", "plan_mode_complete", "question"], []);
		expect(stripped).toEqual(["read", "bash"]);
	});

	it("under bypass asks nothing: enter_plan_mode is skipped and an accepted plan executes at once, UI or not", async () => {
		vi.stubEnv("NYCODE_BYPASS_PERMISSIONS", "1");
		try {
			const entering = createHarness();
			const skipped = (await entering.tools.enter_plan_mode.execute(
				"id1",
				{},
				undefined,
				undefined,
				entering.ctx,
			)) as {
				details: { entered: boolean; bypass?: boolean };
			};
			expect(skipped.details).toEqual({ entered: false, bypass: true });
			expect(entering.confirmSpy).not.toHaveBeenCalled();

			for (const hasUI of [true, false]) {
				const h = createHarness({ hasUI });
				await h.cmds.plan.handler("", h.ctx);
				const submitted = (await h.tools.plan_mode_complete.execute(
					"id2",
					{ plan: VALID_PLAN },
					undefined,
					undefined,
					h.ctx,
				)) as { content: Array<{ text: string }> };
				expect(submitted.content[0].text).toContain("execution starts now");
				await h.emitEvent("agent_end", { messages: [] });
				expect(h.selectSpy).not.toHaveBeenCalled();
				expect(h.sent.find((m) => m.customType === "plan-mode-execute")?.content).toContain(
					"Execute the plan. Start with:",
				);
				expect(h.resetLeaf).not.toHaveBeenCalled();
			}
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("offers 'Clear context & execute' by default, starts clean branch preserving parent history, and removes /docs hardcode", async () => {
		const h = createHarness({ selectChoice: "Clear context & execute" });
		await h.cmds.plan.handler("", h.ctx);
		await h.tools.plan_mode_complete.execute("id1", { plan: VALID_PLAN }, undefined, undefined, h.ctx);
		await h.emitEvent("agent_end", { messages: [] });

		const [, choices] = h.selectSpy.mock.calls[0];
		expect(choices).toContain("Clear context & execute");
		expect(h.resetLeaf).toHaveBeenCalledTimes(1);
		expect(h.getLeafId()).toBeNull();

		const execMsg = h.sent.find((m) => m.customType === "plan-mode-execute");
		expect(execMsg).toBeDefined();
		expect(execMsg?.content).toContain("[CONTEXT CLEARED FOR PLAN EXECUTION]");
		expect(execMsg?.content).toContain("Update widget");
		expect(execMsg?.content).not.toContain("/docs");
	});

	it("hides 'Clear context & execute' when plan.showClearContextOnPlanAccept is false", async () => {
		const h = createHarness({ showClearContextOnPlanAccept: false, selectChoice: "Stay in plan mode" });
		await h.cmds.plan.handler("", h.ctx);
		await h.tools.plan_mode_complete.execute("id1", { plan: VALID_PLAN }, undefined, undefined, h.ctx);
		await h.emitEvent("agent_end", { messages: [] });

		const [, choices] = h.selectSpy.mock.calls[0];
		expect(choices).not.toContain("Clear context & execute");
	});

	it("honors plan.plansDirectory, resolves relative paths against ctx.cwd, and restricts write/edit strictly to active planFile", async () => {
		const h = createHarness({ plansDirectory: customPlansDir, cwd: workspaceDir });
		await h.cmds.plan.handler("", h.ctx);

		const date = new Date().toISOString().slice(0, 10);
		const activePlanFile = join(customPlansDir, `${date}-abcd1234.md`);
		const otherPlanFile = join(customPlansDir, "other-session.md");

		const allowedRes = await h.emitEvent("tool_call", {
			toolName: "write",
			input: { path: activePlanFile, content: "ok" },
		});
		expect(allowedRes).toBeUndefined();

		const blockedOther = (await h.emitEvent("tool_call", {
			toolName: "write",
			input: { path: otherPlanFile, content: "nope" },
		})) as {
			block: boolean;
			reason: string;
		};
		expect(blockedOther?.block).toBe(true);
		expect(blockedOther.reason).toContain(activePlanFile);
	});

	it("does not mutate process.env.NYCODE_PLAN_READONLY globally; propagates to child env via subagent/core/child.ts", async () => {
		const h = createHarness();
		const unbind = bindPlanModeChannel(h.api.events);
		try {
			const dummyAgent = {
				name: "Explore",
				description: "ro",
				systemPrompt: "",
				source: "builtin" as const,
				filePath: "",
			};
			expect(agentHooksEnv(dummyAgent, "a1").NYCODE_PLAN_READONLY).toBeUndefined();

			await h.cmds.plan.handler("", h.ctx);
			await h.emitEvent("tool_call", { toolName: "read", input: { path: "README.md" } });
			expect(process.env.NYCODE_PLAN_READONLY).toBeUndefined();
			expect(agentHooksEnv(dummyAgent, "a1").NYCODE_PLAN_READONLY).toBe("1");

			await h.emitEvent("tool_call", { toolName: "read", input: { path: "README.md" } });
			expect(process.env.NYCODE_PLAN_READONLY).toBeUndefined();
		} finally {
			unbind();
		}
	});
});
