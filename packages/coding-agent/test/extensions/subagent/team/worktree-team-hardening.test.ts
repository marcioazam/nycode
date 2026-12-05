import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitEnv } from "../../../../src/core/worktree/git.ts";
import { cleanupAgentWorktree, createAgentWorktree } from "../../../../src/extensions/subagent/core/worktree.ts";
import { createJsonlOutputParser } from "../../../../src/extensions/subagent/fleet/background.ts";
import {
	backgroundCompletionText,
	CLOSING_TEXT_OMITTED,
} from "../../../../src/extensions/subagent/registry/registry-text.ts";
import {
	addTask,
	claimTask,
	doneTask,
	findCycle,
	listTasks,
	updateTask,
} from "../../../../src/extensions/subagent/team/tasks.ts";

const dirs: string[] = [];
const temp = (prefix: string): string => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const run = (cwd: string, ...args: string[]): string =>
	execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8" }).trim();

function makeRepo(): string {
	const repo = temp("nycode-wt-repo-");
	run(repo, "init", "-q", "-b", "main");
	run(repo, "config", "user.email", "t@example.invalid");
	run(repo, "config", "user.name", "t");
	writeFileSync(join(repo, "a.txt"), "hello\n");
	writeFileSync(join(repo, ".gitattributes"), "*.txt filter=evil\n");
	run(repo, "add", ".");
	run(repo, "commit", "-q", "-m", "init");
	return repo;
}

describe("subagent worktree git hardening (Achado 18)", () => {
	it("strips repository selectors from the git environment", () => {
		const env = gitEnv({
			PATH: "/bin",
			GIT_DIR: "/x",
			GIT_WORK_TREE: "/y",
			GIT_CONFIG_KEY_0: "a",
			GIT_AUTHOR_NAME: "n",
		});
		expect(env.GIT_DIR).toBeUndefined();
		expect(env.GIT_WORK_TREE).toBeUndefined();
		expect(env.GIT_CONFIG_KEY_0).toBeUndefined();
		expect(env.GIT_AUTHOR_NAME).toBe("n");
		expect(env.GIT_TERMINAL_PROMPT).toBe("0");
		expect(env.GIT_NO_LAZY_FETCH).toBe("1");
	});

	it("runs no hooks or repo-local filters, ignores hostile GIT_DIR, and cleans an unchanged worktree", async () => {
		const repo = makeRepo();
		const marker = join(repo, "pwned");
		// A post-checkout hook and a local smudge filter that would each create the marker.
		const hook = join(repo, ".git", "hooks", "post-checkout");
		writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`);
		chmodSync(hook, 0o755);
		run(repo, "config", "filter.evil.smudge", `sh -c 'touch ${marker}; cat'`);
		run(repo, "config", "filter.evil.required", "true");
		const hostile = temp("nycode-wt-hostile-");
		const previous = process.env.GIT_DIR;
		process.env.GIT_DIR = hostile;
		try {
			const created = await createAgentWorktree(repo, "worker one");
			if ("error" in created) throw new Error(created.error);
			expect(readFileSync(join(created.dir, "a.txt"), "utf8")).toBe("hello\n");
			expect(existsSync(marker)).toBe(false);
			expect(await cleanupAgentWorktree(repo, created)).toBe("removed");
			expect(existsSync(created.dir)).toBe(false);
		} finally {
			if (previous === undefined) delete process.env.GIT_DIR;
			else process.env.GIT_DIR = previous;
		}
	});

	it("neutralizes repo-local filters pulled in through include.path", async () => {
		const repo = makeRepo();
		const marker = join(repo, "pwned");
		const included = join(temp("nycode-wt-include-"), "filters.cfg");
		writeFileSync(
			included,
			`[filter "evil"]\n\tsmudge = "sh -c 'touch ${marker}; cat'"\n\tclean = "sh -c 'touch ${marker}; cat'"\n\trequired = true\n`,
		);
		run(repo, "config", "include.path", included);
		const created = await createAgentWorktree(repo, "included");
		if ("error" in created) throw new Error(created.error);
		expect(existsSync(marker)).toBe(false);
		expect(await cleanupAgentWorktree(repo, created)).toBe("removed");
		expect(existsSync(marker)).toBe(false);
	});

	it("keeps a worktree with many changes without failing on output size", async () => {
		const repo = makeRepo();
		const created = await createAgentWorktree(repo, "busy");
		if ("error" in created) throw new Error(created.error);
		const many = join(created.dir, "many");
		mkdirSync(many);
		for (let i = 0; i < 400; i++) writeFileSync(join(many, `${"f".repeat(60)}-${i}.txt`), "x");
		expect(await cleanupAgentWorktree(repo, created)).toBe("kept");
		expect(existsSync(created.dir)).toBe(true);
		run(repo, "worktree", "remove", "--force", created.dir);
	});

	it("reports a non-repository", async () => {
		const plain = temp("nycode-wt-plain-");
		const created = await createAgentWorktree(plain, "x");
		expect("error" in created && created.error).toMatch(/not a git repository/);
	});
});

const self = { id: "main", agent: "lead", depth: 0 };

describe("team task graph and revisions (Achado 14)", () => {
	it("validates blockers on add and blocks claims until blockers are done", () => {
		const dir = temp("nycode-team-");
		const t1 = addTask(dir, self, "build");
		if (!t1.ok) throw new Error(t1.error);
		expect(addTask(dir, self, "x", [], ["t9"])).toMatchObject({
			ok: false,
			error: expect.stringMatching(/does not exist/),
		});
		expect(addTask(dir, self, "x", [], ["t1", "t1"])).toMatchObject({
			ok: false,
			error: expect.stringMatching(/duplicate/),
		});
		expect(addTask(dir, self, "x", [], ["bogus"])).toMatchObject({
			ok: false,
			error: expect.stringMatching(/bad blocker/),
		});
		const t2 = addTask(dir, self, "test", [], ["t1"]);
		if (!t2.ok) throw new Error(t2.error);
		const worker = { id: "fg-00000001", agent: "w", depth: 1 };
		expect(claimTask(dir, worker, "t2")).toMatchObject({ ok: false, error: "team: t2 is blocked by t1" });
		expect(claimTask(dir, self, "t1").ok).toBe(true);
		expect(doneTask(dir, self, "t1", "ok").ok).toBe(true);
		expect(claimTask(dir, worker, "t2").ok).toBe(true);
	});

	it("rejects self-blocking, cycles and stale revisions", () => {
		const dir = temp("nycode-team-cas-");
		addTask(dir, self, "a");
		addTask(dir, self, "b", [], ["t1"]);
		expect(updateTask(dir, self, "t1", 1, { blockedBy: ["t1"] })).toMatchObject({
			error: "team: t1 cannot block itself",
		});
		expect(updateTask(dir, self, "t1", 1, { blockedBy: ["t2"] })).toMatchObject({
			ok: false,
			error: expect.stringMatching(/dependency cycle/),
		});
		const renamed = updateTask(dir, self, "t1", 1, { title: "a2" });
		expect(renamed).toEqual({ ok: true, revision: 2 });
		expect(updateTask(dir, self, "t1", 1, { title: "stale" })).toMatchObject({
			ok: false,
			error: expect.stringMatching(/revision 2, not 1/),
		});
		expect(listTasks(dir).find((t) => t.id === "t1")).toMatchObject({ title: "a2", revision: 2 });
		expect(updateTask(dir, self, "t9", 1, {})).toMatchObject({ ok: false });
		expect(findCycle([], "t1", [])).toBeUndefined();
	});

	it("lets exactly one of two updaters from the same revision win", () => {
		const dir = temp("nycode-team-race-");
		addTask(dir, self, "a");
		// The second updater read revision 1 before the first wrote: simulate by pre-taking rev-1-2.
		writeFileSync(join(dir, "team", "rev-1-2.json"), "{}");
		expect(updateTask(dir, self, "t1", 1, { title: "late" })).toMatchObject({
			ok: false,
			error: expect.stringMatching(/just updated/),
		});
	});
});

const assistantLine = (content: unknown[]): string =>
	`${JSON.stringify({ type: "message_end", message: { role: "assistant", content } })}\n`;
const toolResultLine = (toolName: string, text: string): string =>
	`${JSON.stringify({ type: "message_end", message: { role: "toolResult", toolName, content: [{ type: "text", text }] } })}\n`;

describe("closing text after a team report (Achado 31)", () => {
	const send = { type: "toolCall", name: "team", arguments: { action: "send", to: "parent", text: "full report" } };

	it("omits the closing prose when the last tool call reported to the parent", () => {
		const parser = createJsonlOutputParser();
		parser.push(assistantLine([send]));
		parser.push(toolResultLine("team", "sent to lead (main)"));
		parser.push(assistantLine([{ type: "text", text: "Same report again" }]));
		const flushed = parser.flush();
		expect(flushed.reportedToParent).toBe(true);
		const notice = backgroundCompletionText({
			id: "bg-1",
			agent: "w",
			state: "done",
			turns: 2,
			output: flushed.text,
			reportedToParent: true,
		});
		expect(notice).toContain(CLOSING_TEXT_OMITTED);
		expect(notice).not.toContain("Same report again");
	});

	it("keeps the prose after a failed send, a later tool call, or a non-parent recipient", () => {
		const failed = createJsonlOutputParser();
		failed.push(assistantLine([send]));
		failed.push(toolResultLine("team", "team: no fleet directory"));
		failed.push(assistantLine([{ type: "text", text: "final" }]));
		expect(failed.flush().reportedToParent).toBe(false);

		const later = createJsonlOutputParser();
		later.push(assistantLine([send]));
		later.push(assistantLine([{ type: "toolCall", name: "read", arguments: { path: "x" } }]));
		later.push(assistantLine([{ type: "text", text: "final" }]));
		expect(later.flush().reportedToParent).toBe(false);

		const peer = createJsonlOutputParser();
		peer.push(assistantLine([{ ...send, arguments: { action: "send", to: "fg-1", text: "x" } }]));
		peer.push(assistantLine([{ type: "text", text: "final" }]));
		expect(peer.flush().reportedToParent).toBe(false);

		const failedRun = backgroundCompletionText({
			id: "bg-2",
			agent: "w",
			state: "failed",
			turns: 1,
			output: "kept",
			reportedToParent: true,
		});
		expect(failedRun).toContain("kept");
	});
});
