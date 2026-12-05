// Regression test for S02R3-5: model-invoked forked plugin skills (`plugin_skill` tool)
// must propagate the tool execute AbortSignal through expandSkillInvocation -> runForkedSkill -> runAgent.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import { type AgentRunRequest, setAgentRunner } from "../../../../src/extensions/_shared/seams/agent-run.ts";
import skillsExtension from "../../../../src/extensions/claude-skills/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "plugin-skill-abort-"));
const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
const agentDir = join(tmp, "agent");
const root = join(agentDir, "plugins", "cache", "mk", "demo", "1.0.0");

function write(file: string, text: string): void {
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text);
}

beforeAll(() => {
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	write(join(agentDir, "settings.json"), JSON.stringify({ enabledPlugins: { "demo@mk": true } }));
	write(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo" }));
	write(
		join(root, "skills", "forked", "SKILL.md"),
		"---\ndescription: run forked work\ncontext: fork\n---\nDo work for $ARGUMENTS\n",
	);
});

afterEach(() => {
	setAgentRunner(undefined);
});

afterAll(() => {
	if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
	else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
	rmSync(tmp, { recursive: true });
});

describe("S02R3-5: plugin_skill forked cancellation", () => {
	it("propagates the tool AbortSignal to runAgent and stops mid-run when aborted", async () => {
		const tools: Array<{
			name: string;
			execute: (
				id: string,
				params: { command: string },
				signal: AbortSignal | undefined,
				onUpdate: unknown,
				ctx: unknown,
			) => Promise<{ content: Array<{ text: string }> }>;
		}> = [];
		const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
		const api = {
			on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, handler),
			events: { on: () => () => {}, emit: () => {} },
			registerCommand: () => {},
			registerTool: (tool: (typeof tools)[number]) => tools.push(tool),
			getCommands: () => [],
			sendUserMessage: () => {},
			sendMessage: () => {},
			getSettings: () => ({}),
		};
		skillsExtension(api as unknown as ExtensionAPI);
		const ctx = {
			cwd: tmp,
			hasUI: false,
			isIdle: () => true,
			ui: { notify() {} },
			sessionManager: { getEntries: () => [], getBranch: () => [] },
			isProjectTrusted: () => false,
		};
		await handlers.get("session_start")?.({}, ctx);

		const tool = tools.find((t) => t.name === "skill");
		expect(tool).toBeDefined();

		let receivedRequest: AgentRunRequest | undefined;
		let abortedObserved = false;
		const started = Promise.withResolvers<void>();
		const fallbackRelease = Promise.withResolvers<string>();

		setAgentRunner(async (request) => {
			receivedRequest = request;
			started.resolve();
			return new Promise<string>((resolve, reject) => {
				if (request.signal) {
					const onAbort = () => {
						abortedObserved = true;
						reject(new Error("aborted"));
					};
					if (request.signal.aborted) {
						onAbort();
						return;
					}
					request.signal.addEventListener("abort", onAbort, { once: true });
				}
				void fallbackRelease.promise.then(resolve);
			});
		});

		if (!tool) return;
		const controller = new AbortController();
		const pending = tool.execute("call-1", { command: "/demo:forked task-1" }, controller.signal, undefined, ctx);

		await started.promise;
		controller.abort();

		// If the signal was not propagated, release after a short tick so the test fails cleanly instead of hanging.
		const timer = setTimeout(() => fallbackRelease.resolve("continued-after-abort"), 50);
		try {
			const result = await pending;
			expect(receivedRequest?.signal).toBe(controller.signal);
			expect(receivedRequest?.signal?.aborted).toBe(true);
			expect(abortedObserved).toBe(true);
			expect(result.content[0]?.text).not.toContain("continued-after-abort");
		} finally {
			clearTimeout(timer);
		}
	});
});
