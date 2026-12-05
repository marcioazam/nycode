// K04: a subagent running in an isolated worktree cannot write outside it (NYCODE_SUBAGENT_WORKTREE), even with bypass.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { setBypassState } from "../../../../src/core/permissions/bypass-state.ts";
import { type GateHost, gateToolCall } from "../../../../src/core/permissions/gate.ts";
import { clearPermissionPolicyCache } from "../../../../src/core/permissions/policy.ts";
import { setManagedSettingsPath } from "../../../../src/extensions/_shared/settings/managed-settings.ts";

let root: string;
let worktree: string;
let savedEnv: Record<string, string | undefined>;
const KEYS = ["HOME", "NYCODE_CODING_AGENT_DIR", "NYCODE_SUBAGENT_WORKTREE", "NYCODE_PERMISSION_MODE"] as const;

beforeEach(() => {
	savedEnv = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
	root = realpathSync(mkdtempSync(join(tmpdir(), "nycode-wt-guard-")));
	const agentDir = join(root, "home", ".nycode", "agent");
	worktree = join(root, "worktree");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(worktree, "src"), { recursive: true });
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ permissions: { engine: "native" } }));
	process.env.HOME = join(root, "home");
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	delete process.env.NYCODE_PERMISSION_MODE;
	setManagedSettingsPath(join(root, "no-managed-settings.json"));
	clearPermissionPolicyCache();
});

afterEach(() => {
	setBypassState(false);
	setManagedSettingsPath(undefined);
	clearPermissionPolicyCache();
	for (const [k, v] of Object.entries(savedEnv)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	rmSync(root, { recursive: true, force: true });
});

function host(): GateHost {
	const ctx = { cwd: worktree, hasUI: false, ui: {}, isProjectTrusted: () => true } as unknown as ExtensionContext;
	return { runner: { createContext: () => ctx } };
}

describe("isolated subagent write boundary", () => {
	for (const bypass of [false, true]) {
		it(`blocks writes outside the worktree and allows inside (bypass ${bypass})`, async () => {
			process.env.NYCODE_SUBAGENT_WORKTREE = worktree;
			setBypassState(bypass);
			const outside = await gateToolCall("edit", { path: "../outside.txt", edits: [] }, host());
			expect(outside?.block).toBe(true);
			expect(outside?.block && outside.reason).toContain("worktree");
			expect((await gateToolCall("write", { path: join(root, "x.txt"), content: "x" }, host()))?.block).toBe(true);
			// /tmp is outside the worktree too: the boundary is stricter than the usual temp-dir allowance.
			expect((await gateToolCall("write", { path: "/tmp/nycode-escape.txt", content: "x" }, host()))?.block).toBe(
				true,
			);
			expect(await gateToolCall("write", { path: "src/ok.ts", content: "x" }, host())).toBeUndefined();
			expect(
				await gateToolCall("edit", { path: join(worktree, "src", "ok.ts"), edits: [] }, host()),
			).toBeUndefined();
		});
	}

	it("blocks a symlink inside the worktree that points outside", async () => {
		process.env.NYCODE_SUBAGENT_WORKTREE = worktree;
		symlinkSync(root, join(worktree, "escape"));
		expect((await gateToolCall("write", { path: "escape/new.txt", content: "x" }, host()))?.block).toBe(true);
	});

	it("is unchanged without the variable", async () => {
		delete process.env.NYCODE_SUBAGENT_WORKTREE;
		// Outside the worktree but under the temp dir: allowed by the usual rules.
		expect(await gateToolCall("write", { path: join(root, "x.txt"), content: "x" }, host())).toBeUndefined();
		expect(await gateToolCall("write", { path: "src/ok.ts", content: "x" }, host())).toBeUndefined();
	});
});
