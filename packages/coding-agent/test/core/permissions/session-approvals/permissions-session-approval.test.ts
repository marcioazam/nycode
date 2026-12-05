// K03: "Permitir nesta sessão" keeps the narrow saved rule in memory, per session, below every deny and ask.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { type GateHost, gateToolCall, setPermissionPromptsEnabled } from "../../../../src/core/permissions/gate.ts";
import { clearPermissionPolicyCache } from "../../../../src/core/permissions/policy.ts";
import { SessionApprovals } from "../../../../src/core/permissions/saved.ts";

const { initialAgentDir, initialBypass } = vi.hoisted(() => ({
	initialAgentDir: process.env.NYCODE_CODING_AGENT_DIR,
	initialBypass: process.env.NYCODE_BYPASS_PERMISSIONS,
}));

const SESSION = "Permitir nesta sessão";
const ALWAYS = "Permitir sempre (neste projeto)";

let agentDir: string;
let project: string;

beforeEach(() => {
	agentDir = mkdtempSync(join(tmpdir(), "session-agent-"));
	project = mkdtempSync(join(tmpdir(), "session-project-"));
	mkdirSync(join(project, ".nycode"), { recursive: true });
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	delete process.env.NYCODE_BYPASS_PERMISSIONS;
	delete process.env.NYCODE_PERMISSION_MODE;
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ permissions: { engine: "native" } }));
	clearPermissionPolicyCache();
});

afterEach(() => {
	setPermissionPromptsEnabled(true);
	rmSync(agentDir, { recursive: true });
	rmSync(project, { recursive: true });
	clearPermissionPolicyCache();
	if (initialAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
	else process.env.NYCODE_CODING_AGENT_DIR = initialAgentDir;
	if (initialBypass === undefined) delete process.env.NYCODE_BYPASS_PERMISSIONS;
	else process.env.NYCODE_BYPASS_PERMISSIONS = initialBypass;
});

type Select = (title: string, options: string[]) => Promise<string | undefined>;

/** One "session": a gate host that owns its own approval set (AgentSession passes the same shape). */
function sessionHost(
	approvals: SessionApprovals,
	ui: { hasUI: boolean; select?: Select } = { hasUI: false },
): GateHost {
	const ctx = {
		cwd: project,
		hasUI: ui.hasUI,
		ui: { select: ui.select, confirm: async () => false, notify: vi.fn() },
		isProjectTrusted: () => true,
	} as unknown as ExtensionContext;
	return { runner: { createContext: () => ctx }, sessionApprovals: approvals };
}

const localFile = () => join(project, ".nycode", "settings.local.json");

describe("Permitir nesta sessão", () => {
	it("offers the session choice between allow once and allow always", async () => {
		const select = vi.fn<Select>(async () => "Permitir");
		await gateToolCall("bash", { command: "sudo ls" }, sessionHost(new SessionApprovals(), { hasUI: true, select }));
		expect(select).toHaveBeenCalledWith(expect.stringContaining("Bash(sudo ls)"), [
			"Permitir",
			SESSION,
			ALWAYS,
			"Negar",
		]);
	});

	it("labels the rule neutrally: the session option saves nothing, so the title never says 'Saved rule'", async () => {
		const select = vi.fn<Select>(async () => "Permitir");
		await gateToolCall("bash", { command: "sudo ls" }, sessionHost(new SessionApprovals(), { hasUI: true, select }));
		const title = select.mock.calls[0]?.[0] ?? "";
		expect(title).not.toContain("Saved rule");
		expect(title).toContain("\nRule: Bash(sudo ls)");
	});

	it("allows the identical call without UI after the choice and writes nothing to disk", async () => {
		const approvals = new SessionApprovals();
		const select = vi.fn<Select>(async () => SESSION);
		const first = await gateToolCall("bash", { command: "sudo ls" }, sessionHost(approvals, { hasUI: true, select }));
		expect(first).toBeUndefined();
		expect(select).toHaveBeenCalledTimes(1);

		expect(await gateToolCall("bash", { command: "sudo ls" }, sessionHost(approvals))).toBeUndefined();
		expect(existsSync(localFile())).toBe(false);
	});

	it("still asks for a different command", async () => {
		const approvals = new SessionApprovals();
		await gateToolCall(
			"bash",
			{ command: "sudo ls" },
			sessionHost(approvals, { hasUI: true, select: async () => SESSION }),
		);
		expect(await gateToolCall("bash", { command: "sudo ls -l" }, sessionHost(approvals))).toMatchObject({
			block: true,
		});
	});

	it("never allows a call the built-in always-deny refuses, even with a matching session rule", async () => {
		const approvals = new SessionApprovals();
		approvals.add("Bash(*)");
		expect(await gateToolCall("bash", { command: "rm -rf /" }, sessionHost(approvals))).toMatchObject({
			block: true,
		});
	});

	it("never allows a call a declarative deny rule refuses, even with a matching session rule", async () => {
		writeFileSync(localFile(), JSON.stringify({ permissions: { deny: ["Bash(sudo ls)"] } }));
		const approvals = new SessionApprovals();
		approvals.add("Bash(sudo ls)");
		expect(await gateToolCall("bash", { command: "sudo ls" }, sessionHost(approvals))).toMatchObject({
			block: true,
			reason: expect.stringContaining("regra declarativa"),
		});
	});

	it("keeps a declarative ask rule above the session rule", async () => {
		writeFileSync(localFile(), JSON.stringify({ permissions: { ask: ["Bash(sudo ls)"] } }));
		const approvals = new SessionApprovals();
		approvals.add("Bash(sudo ls)");
		expect(await gateToolCall("bash", { command: "sudo ls" }, sessionHost(approvals))).toMatchObject({ block: true });
	});

	it("does not leak an approval into another session", async () => {
		const sessionA = new SessionApprovals();
		const sessionB = new SessionApprovals();
		await gateToolCall(
			"bash",
			{ command: "sudo ls" },
			sessionHost(sessionA, { hasUI: true, select: async () => SESSION }),
		);
		expect(await gateToolCall("bash", { command: "sudo ls" }, sessionHost(sessionA))).toBeUndefined();
		expect(await gateToolCall("bash", { command: "sudo ls" }, sessionHost(sessionB))).toMatchObject({ block: true });
	});

	it("forgets the rules on clear", async () => {
		const approvals = new SessionApprovals();
		approvals.add("Bash(sudo ls)");
		approvals.clear();
		expect(await gateToolCall("bash", { command: "sudo ls" }, sessionHost(approvals))).toMatchObject({ block: true });
	});

	it("does not offer the session choice when the host has no session to keep it in", async () => {
		const select = vi.fn<Select>(async () => "Permitir");
		const host = sessionHost(new SessionApprovals(), { hasUI: true, select });
		await gateToolCall("bash", { command: "sudo ls" }, { runner: host.runner });
		expect(select).toHaveBeenCalledWith(expect.any(String), ["Permitir", ALWAYS, "Negar"]);
	});
});
