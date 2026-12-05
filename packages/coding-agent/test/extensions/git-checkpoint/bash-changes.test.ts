import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
	type GitRunner,
	removeShellCreated,
	repoTop,
	shellFingerprint,
	statusPaths,
} from "../../../src/extensions/git-checkpoint/bash-changes.ts";
import { YES_REMOVE_FILES } from "../../../src/extensions/git-checkpoint/checkpoints.ts";
import { git, makeRoot, startSession } from "./checkpoint-session-driver.ts";

const area = makeRoot();
let seq = 0;
const ON = { experimental: { checkpointShellChanges: true } };
const start = (extra: { settings?: Record<string, unknown>; noGit?: boolean; subdir?: string } = { settings: ON }) =>
	startSession({ ...area, name: `shell-${++seq}`, ...extra });

afterEach(() => vi.unstubAllEnvs());
afterAll(() => area.dispose());

describe("bash changes in the checkpoint (experimental.checkpointShellChanges)", () => {
	it("rewinds a tracked file a bash command rewrote, back to HEAD", async () => {
		const s = await start();
		s.write("tracked.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.write("tracked.txt", "by bash")));
		await s.run("u2");
		expect(s.read("tracked.txt")).toBe("by bash");

		await s.rewind(1, "code");
		expect(s.read("tracked.txt")).toBe("head");
	});

	it("restores an already-dirty file to its pre-command content, not to HEAD", async () => {
		const s = await start();
		s.write("dirty.txt", "head");
		s.commitAll();
		s.write("dirty.txt", "my uncommitted work");
		await s.run("u1", () => s.bash(() => s.write("dirty.txt", "by bash")));
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.read("dirty.txt")).toBe("my uncommitted work");
	});

	it("restores a file bash deleted", async () => {
		const s = await start();
		s.write("gone.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.remove("gone.txt")));
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.read("gone.txt")).toBe("head");
	});

	it("leaves alone a dirty file the command did not touch (another session may own it)", async () => {
		const s = await start();
		s.write("other.txt", "head");
		s.write("mine.txt", "head");
		s.commitAll();
		s.write("other.txt", "dirty");
		await s.run("u1", () => s.bash(() => s.write("mine.txt", "by bash")));
		s.write("other.txt", "edited later by someone else");
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.read("mine.txt")).toBe("head");
		expect(s.read("other.txt")).toBe("edited later by someone else");
	});

	it("removes a file bash created only after the user confirms the list", async () => {
		const s = await start();
		s.write("keep.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.write("generated/new.txt", "x")));
		await s.run("u2");
		expect(s.appended.some((e) => JSON.stringify(e.data).includes("generated/new.txt"))).toBe(true);

		s.answers.push(YES_REMOVE_FILES);
		await s.rewind(1, "code");
		expect(s.prompts.at(-1)).toContain("generated/new.txt");
		expect(s.exists("generated/new.txt")).toBe(false);
		expect(s.exists("keep.txt")).toBe(true);
	});

	it("keeps a created file that was edited after the command that made it, and says so", async () => {
		const s = await start();
		s.write("keep.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.write("made.txt", "by bash")));
		await s.run("u2");
		s.write("made.txt", "edited later by another session");

		s.answers.push(YES_REMOVE_FILES);
		await s.rewind(1, "code");
		expect(s.read("made.txt")).toBe("edited later by another session");
		expect(s.notes.some(([text, level]) => level === "warning" && text.includes("made.txt"))).toBe(true);
	});

	it("keeps a created file whose path now goes through a symlink", async () => {
		const s = await start();
		s.write("keep.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.write("dir/made.txt", "by bash")));
		await s.run("u2");
		// The directory is swapped for a link to another place holding a file of the same name.
		const elsewhere = join(s.work, "..", `elsewhere-${seq}`);
		mkdirSync(elsewhere, { recursive: true });
		writeFileSync(join(elsewhere, "made.txt"), "by bash");
		rmSync(join(s.work, "dir"), { recursive: true });
		symlinkSync(elsewhere, join(s.work, "dir"));

		s.answers.push(YES_REMOVE_FILES);
		await s.rewind(1, "code");
		expect(readFileSync(join(elsewhere, "made.txt"), "utf8")).toBe("by bash");
		expect(s.notes.some(([text, level]) => level === "warning" && text.includes("symlink"))).toBe(true);
	});

	it("keeps the created file when the user declines", async () => {
		const s = await start();
		s.write("keep.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.write("new.txt", "x")));
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.exists("new.txt")).toBe(true);
	});

	it("records files created in a later turn of the same run on the existing checkpoint", async () => {
		const s = await start();
		s.write("keep.txt", "head");
		s.commitAll();
		await s.run("u1");
		// A second turn of u1: the checkpoint exists, bash then creates a file.
		await s.fire("turn_start");
		await s.bash(() => s.write("late.txt", "x"));
		await s.fire("turn_end");
		await s.run("u2");

		s.answers.push(YES_REMOVE_FILES);
		await s.rewind(1, "code");
		expect(s.exists("late.txt")).toBe(false);
	});

	it("does nothing with the flag off", async () => {
		vi.stubEnv("NYCODE_EXP_CHECKPOINT_SHELL", "0");
		const s = await start({ settings: {} });
		s.write("tracked.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.write("tracked.txt", "by bash")));
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.read("tracked.txt")).toBe("by bash");
	});

	it("does nothing outside a git repository", async () => {
		const s = await start({ settings: ON, noGit: true });
		s.write("tracked.txt", "plain");
		await s.run("u1", () => s.bash(() => s.write("tracked.txt", "by bash")));
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.read("tracked.txt")).toBe("by bash");
	});

	it("only sees changes under the session cwd", async () => {
		const s = await start({ settings: ON, subdir: "pkg" });
		s.write("inside.txt", "head");
		s.commitAll();
		const outside = join(s.work, "..", "outside.txt");
		await s.run("u1", () =>
			s.bash(() => {
				s.write("inside.txt", "by bash");
				writeFileSync(outside, "by bash");
			}),
		);
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.read("inside.txt")).toBe("head");
		expect(s.appended.some((e) => JSON.stringify(e.data).includes("outside.txt"))).toBe(false);
	});
});

describe("statusPaths", () => {
	it("reads ordinary, renamed, unmerged and untracked entries, spaces in names included", () => {
		const out = [
			"# branch.oid x",
			"1 .M N... 100644 100644 100644 aaa bbb dir/my file.txt",
			"2 R. N... 100644 100644 100644 aaa bbb R100 new name.txt",
			"old name.txt",
			"u UU N... 100644 100644 100644 100644 a b c conflict.txt",
			"? untracked.txt",
			"",
		].join("\0");
		expect(statusPaths(out)).toEqual([
			"dir/my file.txt",
			"new name.txt",
			"old name.txt",
			"conflict.txt",
			"untracked.txt",
		]);
	});

	it("is empty for a clean tree", () => {
		expect(statusPaths("")).toEqual([]);
	});
});

describe("shellFingerprint", () => {
	it("lists dirty and untracked files with a stamp, and changes when a file changes", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fingerprint-"));
		try {
			git(dir, "init", "-q", "-b", "main");
			writeFileSync(join(dir, "a.txt"), "1");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "x");
			mkdirSync(join(dir, "sub"));
			const runner: GitRunner = async (args, cwd) => {
				try {
					return { code: 0, stdout: git(cwd, ...args) };
				} catch {
					return { code: 1, stdout: "" };
				}
			};
			const top = await repoTop(runner, dir);
			if (!top) throw new Error("expected repoTop");
			expect((await shellFingerprint(runner, dir, top)).size).toBe(0);

			writeFileSync(join(dir, "a.txt"), "22");
			writeFileSync(join(dir, "sub", "new.txt"), "n");
			const dirty = await shellFingerprint(runner, dir, top);
			expect([...dirty.keys()].sort()).toEqual(["a.txt", "sub/new.txt"]);

			writeFileSync(join(dir, "a.txt"), "333");
			expect((await shellFingerprint(runner, dir, top)).get("a.txt")).not.toBe(dirty.get("a.txt"));
			expect(await repoTop(runner, tmpdir())).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("removeShellCreated", () => {
	it("keeps the files when there is no UI to confirm", async () => {
		const dir = mkdtempSync(join(tmpdir(), "created-"));
		try {
			writeFileSync(join(dir, "x.txt"), "x");
			const select = vi.fn(async () => undefined);
			await removeShellCreated({ hasUI: false, ui: { select, notify: vi.fn() } }, dir, ["x.txt"], {});
			expect(select).not.toHaveBeenCalled();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("caps the listed files", async () => {
		const dir = mkdtempSync(join(tmpdir(), "created-"));
		try {
			const names = Array.from({ length: 20 }, (_, i) => `f${i}.txt`);
			for (const name of names) writeFileSync(join(dir, name), "x");
			const select = vi.fn(async (_title: string) => "no");
			await removeShellCreated({ hasUI: true, ui: { select, notify: vi.fn() } }, dir, names, {});
			expect(select.mock.calls[0]?.[0]).toContain("… e mais 5");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
