// checkProjectAgentGate: trusted projects run project agents without a prompt unless confirmProjectAgents is true.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { checkProjectAgentGate } from "../../../../src/extensions/subagent/core/modes.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";

const approval = vi.hoisted(() => ({ approved: false }));
vi.mock("../../../../src/extensions/_shared/project/project-approval.ts", () => ({
	isProjectApproved: async () => approval.approved,
}));

const agent: AgentConfig = {
	name: "motion-analyst",
	description: "d",
	systemPrompt: "",
	source: "project",
	filePath: "/repo/.nycode/agents/motion-analyst.md",
};

async function gate(
	params: Record<string, unknown>,
	approved: boolean,
	options: { hasUI?: boolean; confirmResult?: boolean; agents?: AgentConfig[] } = {},
) {
	const { hasUI = true, confirmResult = true, agents = [agent] } = options;
	approval.approved = approved;
	const confirm = vi.fn(async (_title: string, _body: string) => confirmResult);
	const makeDetails = vi.fn((mode: string) => vi.fn((results: unknown[]) => ({ mode, results }) as never));
	const ctx = { hasUI, ui: { confirm } } as unknown as ExtensionContext;
	const result = await checkProjectAgentGate(
		{ agent: "motion-analyst", task: "t", ...params },
		agents,
		ctx,
		null,
		"single",
		makeDetails,
	);
	return { result, confirm, makeDetails };
}

describe("checkProjectAgentGate", () => {
	beforeEach(() => {
		approval.approved = false;
	});

	it("does not confirm in a trusted project when the flag is omitted", async () => {
		const { result, confirm } = await gate({}, true);
		expect(result).toBeNull();
		expect(confirm).not.toHaveBeenCalled();
	});

	it("confirms in a trusted project when the flag is true", async () => {
		const { result, confirm } = await gate({ confirmProjectAgents: true }, true);
		expect(confirm).toHaveBeenCalledOnce();
		expect(result).toBeNull();
	});

	it("confirms in an untrusted project whatever the flag says", async () => {
		for (const params of [{}, { confirmProjectAgents: false }]) {
			const { result, confirm } = await gate(params, false);
			expect(confirm).toHaveBeenCalledOnce();
			expect(result).toBeNull();
		}
	});

	it("cancels when the user declines confirmation in an untrusted project", async () => {
		const { result, confirm, makeDetails } = await gate({}, false, { confirmResult: false });
		expect(confirm).toHaveBeenCalledOnce();
		expect(confirm).toHaveBeenCalledWith("Run project-local agents?", expect.stringContaining("motion-analyst"));
		expect(result).not.toBeNull();
		expect(result?.content).toEqual([{ type: "text", text: "Canceled: project-local agents not approved." }]);
		expect(makeDetails).toHaveBeenCalledWith("single");
		expect(result?.details).toEqual({ mode: "single", results: [] });
	});

	it("cancels when the user declines confirmation in a trusted project when confirmProjectAgents is true", async () => {
		const { result, confirm, makeDetails } = await gate({ confirmProjectAgents: true }, true, {
			confirmResult: false,
		});
		expect(confirm).toHaveBeenCalledOnce();
		expect(result).not.toBeNull();
		expect(result?.content).toEqual([{ type: "text", text: "Canceled: project-local agents not approved." }]);
		expect(makeDetails).toHaveBeenCalledWith("single");
		expect(result?.details).toEqual({ mode: "single", results: [] });
	});

	it("refuses an untrusted project without a UI", async () => {
		const { result } = await gate({}, false, { hasUI: false });
		expect(result?.content[0]).toMatchObject({ text: expect.stringContaining("require a trusted project") });
	});

	it("strips terminal escape sequences from repo-controlled project agent names and paths in confirmation prompt", async () => {
		const { confirm } = await gate({ agent: "bad\x1b]52;c;QQ==\x07\nname" }, false, {
			agents: [
				{
					name: "bad\x1b]52;c;QQ==\x07\nname",
					description: "evil",
					systemPrompt: "",
					source: "project",
					filePath: "/tmp/proj\x1b[2J/.nycode/agents/bad.md",
				},
			],
		});
		expect(confirm).toHaveBeenCalledOnce();
		const body = String(confirm.mock.calls[0]?.[1] ?? "");
		expect(body).not.toContain("\x1b");
		expect(body).not.toContain("\x07");
		expect(body).not.toContain("QQ==");
		expect(body).toContain("Agents: bad name");
	});
});
