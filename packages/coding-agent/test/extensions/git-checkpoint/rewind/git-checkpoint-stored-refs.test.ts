// The session file is untrusted: a checkpoint ref that is not a commit id or checkpoint ref must never reach git.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import * as ckpt from "../../../../src/extensions/git-checkpoint/checkpoints.ts";
import { real, tmp } from "./real-session.ts";

const SHA = "a".repeat(40);
const entry = (entryId: string, data: object) => ({
	type: "custom",
	customType: "git-checkpoint",
	data: { entryId, prompt: entryId, createdAt: new Date().toISOString(), ...data },
});
const ctxOf = (entries: object[]) => ({ sessionManager: { getEntries: () => entries } }) as never;

test("storedCheckpoints keeps commit ids, checkpoint refs and empty refs and drops anything else", () => {
	const kept = ckpt.storedCheckpoints(
		ctxOf([
			entry("sha1", { ref: SHA }),
			entry("sha256", { ref: "b".repeat(64), endRef: SHA }),
			entry("named", { ref: `${ckpt.CHECKPOINT_REF_PREFIX}/lx3k9-2` }),
			entry("none", { ref: "" }),
			entry("opt", { ref: "--output=/tmp/x" }),
			entry("opt-end", { ref: SHA, endRef: "--output=/tmp/x" }),
			entry("rev", { ref: "HEAD~1" }),
			entry("outside", { ref: "refs/heads/main" }),
			entry("number", { ref: 7 }),
		]),
	);
	assert.deepEqual(
		kept.map((c) => c.entryId),
		["sha1", "sha256", "named", "none"],
	);
});

test("a session checkpoint whose ref is `--output=<file>` is ignored and the file stays untouched", async () => {
	const victim = join(tmp, "victim.txt");
	writeFileSync(victim, "precious");
	const evil = `--output=${victim}`;
	const s = await real({
		stored: [entry("u1", { ref: evil, endRef: evil }), entry("u2", { ref: evil, endRef: evil })],
	});
	s.ctx.ui.select = async () => undefined;
	s.ctx.navigateTree = async () => ({ cancelled: false });
	await s.commands.get("rewind").handler("", s.ctx);
	assert.equal(readFileSync(victim, "utf8"), "precious");
	assert.ok(!s.execs.some((args) => args.some((a) => a.includes("--output"))));
});

test("every revision operand of the checkpoint git calls follows --end-of-options", async () => {
	const s = await real();
	writeFileSync(join(s.work, "a.txt"), "a0");
	await s.run("u1", () => s.edit("a.txt", "a1"));
	await s.fire("agent_end");
	await s.run("u2", () => s.edit("a.txt", "a2"));
	await s.fire("agent_end");
	s.ctx.ui.select = async (title: string, options: string[]) =>
		title === "Voltar para:"
			? options[options.length - 1]
			: ckpt.RESTORE_CHOICES.find((c) => c.mode === "code")?.label;
	s.ctx.navigateTree = async () => ({ cancelled: false });
	await s.commands.get("rewind").handler("", s.ctx);
	assert.equal(s.read("a.txt"), "a0");
	const refLike = /^(?:refs\/nycode\/checkpoints\/|[0-9a-f]{40})/;
	let checked = 0;
	for (const args of s.execs.filter((a) => a.some((x) => ["ls-tree", "checkout", "diff"].includes(x)))) {
		args.forEach((arg, i) => {
			if (!refLike.test(arg)) return;
			checked++;
			assert.ok(
				i > args.indexOf("--end-of-options") && args.includes("--end-of-options"),
				`ref operand not guarded in: ${args.join(" ")}`,
			);
		});
	}
	assert.ok(checked > 0);
});
