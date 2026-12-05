import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { YES_REMOVE_FILES } from "../../../src/extensions/git-checkpoint/checkpoints.ts";
import { makeRoot, startSession } from "./checkpoint-session-driver.ts";

const area = makeRoot();
let seq = 0;
const start = (name = `redo-${++seq}`, settings?: Record<string, unknown>) =>
	startSession({ ...area, name, ...(settings !== undefined ? { settings } : {}) });
const SHELL_ON = { experimental: { checkpointShellChanges: true } };

afterEach(() => vi.unstubAllEnvs());
afterAll(() => area.dispose());

describe("/redo", () => {
	it("restores the files a code rewind overwrote", async () => {
		const s = await start();
		s.write("a.txt", "orig");
		await s.run("u1", () => s.edit("a.txt", "v1"));
		await s.run("u2", () => s.edit("a.txt", "v2"));

		await s.rewind(1, "code");
		expect(s.read("a.txt")).toBe("orig");

		await s.redo();
		expect(s.read("a.txt")).toBe("v2");
		expect(s.notes.at(-1)?.[0]).toContain("Refeito");
	});

	it("is one level: a second /redo has nothing to do", async () => {
		const s = await start();
		s.write("a.txt", "orig");
		await s.run("u1", () => s.edit("a.txt", "v1"));
		await s.run("u2");
		await s.rewind(1, "code");
		await s.redo();
		s.write("a.txt", "later");

		await s.redo();
		expect(s.notes.at(-1)).toEqual(["Nada para refazer", "info"]);
		expect(s.read("a.txt")).toBe("later");
	});

	it("says so when no rewind happened", async () => {
		const s = await start();
		await s.redo();
		expect(s.notes.at(-1)).toEqual(["Nada para refazer", "info"]);
	});

	it("navigates back to the leaf the conversation rewind left", async () => {
		const s = await start();
		await s.run("u1");
		await s.run("u2");
		s.state.leaf = "assistant-9";

		await s.rewind(1, "conversation");
		expect(s.navigated).toEqual(["u1"]);

		await s.redo();
		expect(s.navigated).toEqual(["u1", "assistant-9"]);
		expect(s.state.leaf).toBe("assistant-9");
	});

	it("is discarded when a new checkpoint is recorded", async () => {
		const s = await start();
		s.write("a.txt", "orig");
		await s.run("u1", () => s.edit("a.txt", "v1"));
		await s.run("u2", () => s.edit("a.txt", "v2"));
		await s.rewind(1, "code");

		await s.run("u3");
		await s.redo();
		expect(s.notes.at(-1)).toEqual(["Nada para refazer", "info"]);
		expect(s.read("a.txt")).toBe("orig");
	});

	it("removes a file the rewind recreated only after the user confirms", async () => {
		const confirmed = await start();
		confirmed.write("b.txt", "b0");
		await confirmed.run("u1", () => confirmed.edit("b.txt", "b1"));
		confirmed.remove("b.txt");
		await confirmed.run("u2");
		await confirmed.rewind(1, "code");
		expect(confirmed.read("b.txt")).toBe("b0");

		confirmed.answers.push(YES_REMOVE_FILES);
		await confirmed.redo();
		expect(confirmed.exists("b.txt")).toBe(false);
		expect(confirmed.prompts.at(-1)).toContain("b.txt");

		const declined = await start();
		declined.write("b.txt", "b0");
		await declined.run("u1", () => declined.edit("b.txt", "b1"));
		declined.remove("b.txt");
		await declined.run("u2");
		await declined.rewind(1, "code");
		await declined.redo(); // default answer is the last option: keep
		expect(declined.read("b.txt")).toBe("b0");
	});

	it("keeps a recreated file that was edited after the rewind, and says so", async () => {
		const s = await start();
		s.write("b.txt", "b0");
		await s.run("u1", () => s.edit("b.txt", "b1"));
		s.remove("b.txt");
		await s.run("u2");
		await s.rewind(1, "code");
		s.write("b.txt", "my own work after the rewind");

		s.answers.push(YES_REMOVE_FILES);
		await s.redo();
		expect(s.read("b.txt")).toBe("my own work after the rewind");
		expect(s.notes.some(([text, level]) => level === "warning" && text.includes("b.txt"))).toBe(true);
	});
});

describe("apply_patch in the checkpoint", () => {
	const patch = [
		"*** Begin Patch",
		"*** Update File: mod.txt",
		"@@",
		"-old",
		"+new",
		"*** Add File: added.txt",
		"+fresh",
		"*** Delete File: gone.txt",
		"*** Update File: from.txt",
		"*** Move to: moved.txt",
		"*** End Patch",
	].join("\n");

	it("rewinds the files it changed, deleted and moved; /redo brings the patched state back", async () => {
		const s = await start();
		s.write("mod.txt", "old");
		s.write("gone.txt", "doomed");
		s.write("from.txt", "moving");
		await s.run("u1", () =>
			s.applyPatch(patch, () => {
				s.write("mod.txt", "new");
				s.write("added.txt", "fresh");
				s.remove("gone.txt");
				s.remove("from.txt");
				s.write("moved.txt", "moving");
			}),
		);
		await s.run("u2");

		await s.rewind(1, "code");
		expect(s.read("mod.txt")).toBe("old");
		expect(s.read("gone.txt")).toBe("doomed");
		expect(s.read("from.txt")).toBe("moving");
		// Like a file the write tool created, a new file stays: a rewind restores edited files only.
		expect(s.read("added.txt")).toBe("fresh");

		s.answers.push(YES_REMOVE_FILES);
		await s.redo();
		expect(s.read("mod.txt")).toBe("new");
		expect(s.exists("gone.txt")).toBe(false);
		expect(s.exists("from.txt")).toBe(false);
	});

	it("ignores an invalid patch: the tool fails and nothing is tracked", async () => {
		const s = await start();
		s.write("mod.txt", "old");
		await s.run("u1", () => s.applyPatch("not a patch", () => {}));
		await s.run("u2");
		s.write("mod.txt", "other");
		await s.rewind(1, "code");
		expect(s.read("mod.txt")).toBe("other");
	});
});

describe("/redo and bash-created files", () => {
	it("brings back a file bash created and the rewind removed", async () => {
		const s = await start(undefined, SHELL_ON);
		s.write("keep.txt", "head");
		s.commitAll();
		await s.run("u1", () => s.bash(() => s.write("made.txt", "by bash")));
		await s.run("u2");

		s.answers.push(YES_REMOVE_FILES);
		await s.rewind(1, "code");
		expect(s.exists("made.txt")).toBe(false);

		await s.redo();
		expect(s.read("made.txt")).toBe("by bash");
	});
});
