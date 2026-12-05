// Achado 15 (B-05), experimental.subagentV2: the timeout_ms deadline (steer at 80%, stop at 100%), the tool ceiling that
// only narrows down the tree, and `## Allowed edit surfaces` enforced in the child and checked by the harness after the
// run. Grouping close background completions came from main's NotificationCoalescer (#465).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import { applyToolCeiling, ceilingEnv, TOOL_CEILING_ENV, toolCeiling } from "../../../../src/core/subagent/ceiling.ts";
import { armDeadline, deadlineMs, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS } from "../../../../src/core/subagent/deadline.ts";
import {
	changedFiles,
	childSurfaces,
	EDIT_SURFACES_ENV,
	editSurfaces,
	parseEditSurfaces,
	surfaceRefusal,
	surfacesEnv,
	verifiedChangesLine,
} from "../../../../src/core/subagent/surfaces.ts";
import { subagentParams } from "../../../../src/extensions/subagent/core/params.ts";
import { watchRun } from "../../../../src/extensions/subagent/nesting/limits.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";
import { resolveSpawn, setRoutingSession } from "../../../../src/extensions/subagent/routing/apply.ts";
import { registerSurfaceGuard } from "../../../../src/extensions/tool-guards/surface-guard.ts";

const dirs: string[] = [];
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	setRoutingSession({ catalog: [] });
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const gitRepo = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "tree-limits-"));
	dirs.push(dir);
	execFileSync("git", ["init", "-q"], { cwd: dir });
	return dir;
};

describe("deadline", () => {
	it("clamps timeout_ms and ignores anything that is not a positive number", () => {
		expect(deadlineMs(undefined)).toBeUndefined();
		expect(deadlineMs(-5)).toBeUndefined();
		expect(deadlineMs("100")).toBeUndefined();
		expect(deadlineMs(1)).toBe(MIN_TIMEOUT_MS);
		expect(deadlineMs(1e12)).toBe(MAX_TIMEOUT_MS);
		expect(deadlineMs(60_000.7)).toBe(60_000);
	});

	it("steers at 80%, stops at 100%, and disarms", () => {
		vi.useFakeTimers();
		const steer = vi.fn();
		const stop = vi.fn();
		armDeadline(100_000, { steer, stop });
		vi.advanceTimersByTime(79_999);
		expect(steer).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(steer).toHaveBeenCalledWith(expect.stringContaining("about 20s left"));
		expect(stop).not.toHaveBeenCalled();
		vi.advanceTimersByTime(20_000);
		expect(stop).toHaveBeenCalledOnce();
		const later = vi.fn();
		armDeadline(100_000, { steer: later, stop: later })();
		vi.advanceTimersByTime(200_000);
		expect(later).not.toHaveBeenCalled();
		expect(() => armDeadline(undefined, { steer: later, stop: later })()).not.toThrow();
	});

	it("watchRun marks a run the deadline stopped and lists what it changed", () => {
		vi.useFakeTimers();
		const repo = gitRepo();
		const watch = watchRun("fg-unknown1", repo, "brief", { timeoutMs: 10_000 });
		writeFileSync(join(repo, "new.txt"), "x");
		vi.advanceTimersByTime(10_000);
		expect(watch?.deadlineHit).toBe(true);
		const notes = watch?.finish() ?? [];
		expect(notes[0]).toContain("timeout_ms deadline (10000 ms)");
		expect(notes[1]).toContain("[harness verified] files changed during this run");
		expect(notes[1]).toContain("new.txt");
		expect(watch?.finish()).toEqual([]);
		expect(watchRun("fg-x", repo, "brief", undefined)).toBeUndefined();
	});
});

describe("tool ceiling", () => {
	it("only ever narrows and passes the child's list down", () => {
		expect(toolCeiling({})).toBeUndefined();
		expect(toolCeiling({ [TOOL_CEILING_ENV]: "read,grep" })).toEqual(["read", "grep"]);
		expect(toolCeiling({ [TOOL_CEILING_ENV]: "" })).toEqual([]);
		expect(applyToolCeiling(["read", "write"], undefined)).toEqual(["read", "write"]);
		expect(applyToolCeiling(undefined, undefined)).toBeUndefined();
		expect(applyToolCeiling(["read", "write"], ["read", "grep"])).toEqual(["read"]);
		expect(applyToolCeiling(undefined, ["read"])).toEqual(["read"]);
		expect(ceilingEnv(undefined)).toEqual({});
		expect(ceilingEnv(["read"])).toEqual({ [TOOL_CEILING_ENV]: "read" });
	});

	it("resolveSpawn applies it under the flag, and an inherited ceiling binds even without it", () => {
		const agent: AgentConfig = {
			name: "w",
			description: "",
			systemPrompt: "",
			source: "user",
			filePath: "/w.md",
			tools: ["read", "write", "bash"],
		};
		const brief = "Do it.\n## Allowed edit surfaces\n- src/a/**\n- `docs/x.md`\n## Other\n- not a glob";
		const env = { NYCODE_SUBAGENT_ROUTING_FILE: "/nonexistent/policy.json" };
		expect(resolveSpawn(agent, undefined, brief, env).env[TOOL_CEILING_ENV]).toBeUndefined();
		const inherited = resolveSpawn(agent, undefined, brief, { ...env, [TOOL_CEILING_ENV]: "read,bash" });
		expect(inherited.agent.tools).toEqual(["read", "bash"]);
		expect(inherited.env[TOOL_CEILING_ENV]).toBe("read,bash");
		setRoutingSession({ catalog: [], treeLimits: true });
		const flagged = resolveSpawn(agent, undefined, brief, env);
		expect(flagged.env[TOOL_CEILING_ENV]).toBe("read,write,bash");
		expect(JSON.parse(flagged.env[EDIT_SURFACES_ENV] ?? "[]")).toEqual(["src/a/**", "docs/x.md"]);
	});
});

describe("edit surfaces", () => {
	it("parses the brief section, never widens an inherited scope, and refuses edits outside", () => {
		expect(parseEditSurfaces("no section")).toBeUndefined();
		expect(parseEditSurfaces("## Allowed edit surfaces\n\n## Next")).toBeUndefined();
		expect(parseEditSurfaces("### allowed edit surfaces\n* lib/*.ts")).toEqual(["lib/*.ts"]);
		const inherited = { [EDIT_SURFACES_ENV]: JSON.stringify(["src/**"]) };
		expect(childSurfaces("## Allowed edit surfaces\n- **", inherited)).toEqual(["src/**"]);
		expect(childSurfaces("## Allowed edit surfaces\n- a.ts", {})).toEqual(["a.ts"]);
		expect(editSurfaces({ [EDIT_SURFACES_ENV]: "not json" })).toBeUndefined();
		expect(editSurfaces({ [EDIT_SURFACES_ENV]: '{"a":1}' })).toBeUndefined();
		expect(surfacesEnv(undefined)).toEqual({});
		const globs = ["src/**", "README.md"];
		expect(surfaceRefusal("edit", "src/x/y.ts", "/r", globs)).toBeUndefined();
		expect(surfaceRefusal("write", "/r/docs/README.md", "/r", globs)).toBeUndefined();
		expect(surfaceRefusal("write", "lib/z.ts", "/r", globs)).toContain("lib/z.ts is outside");
		expect(surfaceRefusal("write", "../escape.ts", "/r", globs)).toContain("../escape.ts is outside");
		expect(surfaceRefusal("read", "lib/z.ts", "/r", globs)).toBeUndefined();
		expect(surfaceRefusal("write", "lib/z.ts", "/r", undefined)).toBeUndefined();
	});

	it("the child's guard blocks only when its env carries surfaces", () => {
		const hooks: Array<(event: unknown, ctx: unknown) => unknown> = [];
		const api = {
			on: (_: string, fn: (event: unknown, ctx: unknown) => unknown) => hooks.push(fn),
		} as unknown as ExtensionAPI;
		registerSurfaceGuard(api);
		expect(hooks).toHaveLength(0);
		vi.stubEnv(EDIT_SURFACES_ENV, JSON.stringify(["src/**"]));
		registerSurfaceGuard(api);
		expect(hooks[0]?.({ toolName: "write", input: { path: "lib/a.ts" } }, { cwd: "/r" })).toMatchObject({
			block: true,
		});
		expect(hooks[0]?.({ toolName: "write", input: { path: "src/a.ts" } }, { cwd: "/r" })).toBeUndefined();
	});

	it("reports changed files and flags those outside the surfaces", () => {
		const repo = gitRepo();
		writeFileSync(join(repo, "before.txt"), "x");
		const before = changedFiles(repo);
		writeFileSync(join(repo, "a.ts"), "x");
		writeFileSync(join(repo, "b.md"), "x");
		const line = verifiedChangesLine(before, changedFiles(repo), ["*.ts"]) ?? "";
		expect(line).toContain("a.ts, b.md");
		expect(line).toContain("outside the allowed edit surfaces: b.md");
		expect(verifiedChangesLine(before, before)).toBeUndefined();
		expect(changedFiles(tmpdir() === "/" ? "/nonexistent" : join(tmpdir(), "no-such-dir-xyz"))).toEqual(new Set());
	});
});

describe("schema", () => {
	it("carries timeout_ms only under the flag", () => {
		expect(Object.keys(subagentParams(false).properties)).not.toContain("timeout_ms");
		expect(Object.keys(subagentParams(false, { fork: false, schema: false, v2: true }).properties)).toContain(
			"timeout_ms",
		);
	});
});
