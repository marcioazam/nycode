import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { canonical, patchFileCalls, resolveOp } from "../../../../src/extensions/_shared/patch/calls.ts";
import { parsePatch } from "../../../../src/extensions/_shared/patch/parser.ts";

const tempDirs: string[] = [];

function mkTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "nycode-patch-calls-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("patch/calls confinement (dangling symlinks and loops)", () => {
	it("refuses a dangling symlink inside cwd pointing to a non-existent file outside cwd", async () => {
		const base = mkTmp();
		const cwd = join(base, "repo");
		const outside = join(base, "outside");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(outside, { recursive: true });
		const realCwd = realpathSync(cwd);
		const outsideTarget = join(outside, "pwned.txt");
		symlinkSync(outsideTarget, join(cwd, "escape.txt"));

		const resolved = await canonical(join(cwd, "escape.txt"));
		expect(resolved).toBe(join(realpathSync(outside), "pwned.txt"));

		await expect(resolveOp({ kind: "add", path: "escape.txt", lines: ["hi"] }, cwd, realCwd)).rejects.toThrow(
			/outside the working directory/,
		);
	});

	it("refuses a relative dangling symlink escaping cwd", async () => {
		const base = mkTmp();
		const cwd = join(base, "repo");
		const sub = join(cwd, "sub");
		mkdirSync(sub, { recursive: true });
		const realCwd = realpathSync(cwd);
		symlinkSync("../../outside-rel.txt", join(sub, "link.txt"));

		await expect(resolveOp({ kind: "add", path: "sub/link.txt", lines: ["x"] }, cwd, realCwd)).rejects.toThrow(
			/outside the working directory/,
		);
	});

	it("rejects symlink loops instead of hanging or bypassing confinement", async () => {
		const base = mkTmp();
		const cwd = join(base, "repo");
		mkdirSync(cwd, { recursive: true });
		const realCwd = realpathSync(cwd);
		symlinkSync("b.txt", join(cwd, "a.txt"));
		symlinkSync("a.txt", join(cwd, "b.txt"));

		await expect(canonical(join(cwd, "a.txt"))).rejects.toThrow(/symbolic links/i);
		await expect(resolveOp({ kind: "add", path: "a.txt", lines: ["x"] }, cwd, realCwd)).rejects.toThrow();
		expect(await patchFileCalls("*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch", cwd)).toEqual([]);
	});

	it("allows creating a new regular file inside cwd", async () => {
		const base = mkTmp();
		const cwd = join(base, "repo");
		mkdirSync(cwd, { recursive: true });
		const realCwd = realpathSync(cwd);

		const res = await resolveOp({ kind: "add", path: "nested/new.txt", lines: ["ok"] }, cwd, realCwd);
		expect(res.abs).toBe(join(realCwd, "nested", "new.txt"));
	});
});

describe("parsePatch property tests", () => {
	it("round-trips valid Add File patches for arbitrary safe filenames and lines", () => {
		const safePath = fc
			.stringMatching(/^[a-z0-9_-]{1,12}(\/[a-z0-9_-]{1,12}){0,2}\.txt$/)
			.filter((p) => p.length > 0);
		const safeLine = fc.stringMatching(/^[^\r\n]{0,40}$/);

		fc.assert(
			fc.property(safePath, fc.array(safeLine, { minLength: 1, maxLength: 6 }), (filePath, lines) => {
				const body = lines.map((line) => `+${line}`).join("\n");
				const patch = `*** Begin Patch\n*** Add File: ${filePath}\n${body}\n*** End Patch`;
				const ops = parsePatch(patch);
				expect(ops).toEqual([{ kind: "add", path: filePath, lines }]);
			}),
			{ numRuns: 50 },
		);
	});
});
