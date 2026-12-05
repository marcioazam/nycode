// /ralph-loop runs the embedded script (D-54), no installed package: the `!` span of the command names a file under
// the resources root, and running it with the command's heredoc writes the loop state the embedded Stop hook reads.
// The iteration limit defaults to 20 (0 = unlimited) and /ralph-help does not exist.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBuiltinResourcesRoot, resolveResourcesMarker } from "../../../../src/core/resources/builtin-resources.ts";

const command = readFileSync(join(getBuiltinResourcesRoot(), "commands", "ralph-loop.md"), "utf8");
const span = /```!\n([\s\S]*?)\n```/.exec(command)?.[1] ?? "";
const setupScript = join(getBuiltinResourcesRoot(), "ralph-loop", "scripts", "setup-ralph-loop.sh");
const stopHookScript = join(getBuiltinResourcesRoot(), "ralph-loop", "hooks", "stop-hook.sh");

let work: string;
beforeEach(() => {
	work = mkdtempSync(join(tmpdir(), "ralph-cmd-"));
});
afterEach(() => rmSync(work, { recursive: true }));

describe("/ralph-loop command", () => {
	it("names an executable script of the embedded resources, not an installed package", () => {
		const script = /^"([^"]+)"/.exec(resolveResourcesMarker(span))?.[1] ?? "";
		expect(script.startsWith(getBuiltinResourcesRoot())).toBe(true);
		expect(() => accessSync(script, constants.X_OK)).not.toThrow();
		expect(span).not.toContain(".nycode/agent/git");
	});

	it("starts a loop: the heredoc text becomes the state file with the session id and the limits", () => {
		const text = resolveResourcesMarker(span.replace(/'\$\{CLAUDE_SESSION_ID\}'/, "'sess-1'")).replace(
			"$ARGUMENTS",
			`fix <promise>DONE</promise> it --max-iterations 3 --completion-promise "DONE"`,
		);
		const result = spawnSync("bash", ["-c", text], { cwd: work, encoding: "utf8" });
		expect(result.status, result.stderr).toBe(0);
		const state = join(work, ".claude", "ralph-loop.local.md");
		expect(existsSync(state)).toBe(true);
		const body = readFileSync(state, "utf8");
		expect(body).toContain("session_id: sess-1");
		expect(body).toContain("max_iterations: 3");
		expect(body).toContain("fix <promise>DONE</promise> it");
	});

	const start = (args: string) => {
		const text = resolveResourcesMarker(span.replace(/'\$\{CLAUDE_SESSION_ID\}'/, "'sess-1'")).replace(
			"$ARGUMENTS",
			args,
		);
		const result = spawnSync("bash", ["-c", text], { cwd: work, encoding: "utf8" });
		expect(result.status, result.stderr).toBe(0);
		return readFileSync(join(work, ".claude", "ralph-loop.local.md"), "utf8");
	};

	it("limits the loop to 20 iterations unless --max-iterations says otherwise", () => {
		expect(start("fix the bug")).toContain("max_iterations: 20");
	});

	it("keeps 0 as the explicit unlimited", () => {
		expect(start("fix the bug --max-iterations 0")).toContain("max_iterations: 0");
	});

	it("rejects a limit that is not a non-negative integer", () => {
		const text = resolveResourcesMarker(span).replace("$ARGUMENTS", "fix it --max-iterations 2.5");
		const result = spawnSync("bash", ["-c", text], { cwd: work, encoding: "utf8" });
		expect(result.status).not.toBe(0);
		expect(existsSync(join(work, ".claude", "ralph-loop.local.md"))).toBe(false);
	});

	it("ships /ralph-loop and /cancel-ralph, not /ralph-help", () => {
		const dir = join(getBuiltinResourcesRoot(), "commands");
		expect(existsSync(join(dir, "ralph-loop.md"))).toBe(true);
		expect(existsSync(join(dir, "cancel-ralph.md"))).toBe(true);
		expect(existsSync(join(dir, "ralph-help.md"))).toBe(false);
	});

	it("normalizes repeated, edge, and multiline whitespace in completion promises so stop-hook matches (S02R3-7)", () => {
		const transcript = join(work, "transcript.jsonl");
		const runCase = (rawPromise: string, assistantOutput: string, expectedCanonical: string) => {
			rmSync(join(work, ".claude", "ralph-loop.local.md"), { force: true });
			const setup = spawnSync("bash", [setupScript, "fix the build", "--completion-promise", rawPromise], {
				cwd: work,
				env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-ws" },
				encoding: "utf8",
			});
			expect(setup.status, setup.stderr).toBe(0);
			const stateBody = readFileSync(join(work, ".claude", "ralph-loop.local.md"), "utf8");
			expect(stateBody).toContain(`completion_promise: "${expectedCanonical}"`);

			writeFileSync(
				transcript,
				`${JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: assistantOutput }] } })}\n`,
			);
			const stop = spawnSync("bash", [stopHookScript], {
				cwd: work,
				input: JSON.stringify({ session_id: "sess-ws", transcript_path: transcript }),
				encoding: "utf8",
			});
			expect(stop.status, stop.stderr).toBe(0);
			expect(stop.stdout).toContain(`Detected <promise>${expectedCanonical}</promise>`);
			expect(existsSync(join(work, ".claude", "ralph-loop.local.md"))).toBe(false);
		};

		runCase("TASK  COMPLETE", "<promise>TASK  COMPLETE</promise>", "TASK COMPLETE");
		runCase("  DONE  ", "<promise>  DONE  </promise>", "DONE");
		runCase("LINE1\nLINE2", "<promise>LINE1\nLINE2</promise>", "LINE1 LINE2");
	});

	it("rejects whitespace-only completion promises (S02R3-7)", () => {
		const setup = spawnSync("bash", [setupScript, "fix the build", "--completion-promise", "   \n\t  "], {
			cwd: work,
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-ws" },
			encoding: "utf8",
		});
		expect(setup.status).not.toBe(0);
		expect(existsSync(join(work, ".claude", "ralph-loop.local.md"))).toBe(false);
	});

	it("refuses to overwrite another session's active loop without --force and preserves its stop hook (S02R3-8)", () => {
		const first = spawnSync("bash", [setupScript, "task-one"], {
			cwd: work,
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-A" },
			encoding: "utf8",
		});
		expect(first.status, first.stderr).toBe(0);

		const second = spawnSync("bash", [setupScript, "task-two"], {
			cwd: work,
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-B" },
			encoding: "utf8",
		});
		expect(second.status).not.toBe(0);
		expect(second.stderr).toContain("sess-A");
		expect(second.stderr).toContain("/cancel-ralph");
		expect(second.stderr).toContain("--force");

		// Session A's state is still intact and its stop hook still blocks with task-one.
		const transcript = join(work, "transcript.jsonl");
		writeFileSync(
			transcript,
			`${JSON.stringify({ role: "assistant", message: { content: [{ type: "text", text: "working" }] } })}\n`,
		);
		const stopA = spawnSync("bash", [stopHookScript], {
			cwd: work,
			input: JSON.stringify({ session_id: "sess-A", transcript_path: transcript }),
			encoding: "utf8",
		});
		expect(stopA.status, stopA.stderr).toBe(0);
		const stopAJson = JSON.parse(stopA.stdout) as { decision: string; reason: string };
		expect(stopAJson.decision).toBe("block");
		expect(stopAJson.reason.trim()).toBe("task-one");

		// Same session can update its own loop without --force.
		const restartA = spawnSync("bash", [setupScript, "task-one-v2"], {
			cwd: work,
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-A" },
			encoding: "utf8",
		});
		expect(restartA.status, restartA.stderr).toBe(0);
		expect(readFileSync(join(work, ".claude", "ralph-loop.local.md"), "utf8")).toContain("task-one-v2");

		// Another session can explicitly override with --force.
		const forcedB = spawnSync("bash", [setupScript, "--force", "task-two"], {
			cwd: work,
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-B" },
			encoding: "utf8",
		});
		expect(forcedB.status, forcedB.stderr).toBe(0);
		const finalState = readFileSync(join(work, ".claude", "ralph-loop.local.md"), "utf8");
		expect(finalState).toContain("session_id: sess-B");
		expect(finalState).toContain("task-two");
	});
});
