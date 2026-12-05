// The npm backup joins `node_modules/<name>`: a name that is not an npm package name must be refused before any fs op.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backupNpmProject } from "../../../src/core/package-install/npm-backup.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): { base: string; root: string } {
	const base = mkdtempSync(join(tmpdir(), "nycode-npm-backup-"));
	dirs.push(base);
	const root = join(base, "npm");
	mkdirSync(join(root, "node_modules", "example"), { recursive: true });
	writeFileSync(join(root, "node_modules", "example", "index.js"), "old");
	return { base, root };
}

describe("backupNpmProject names", () => {
	it.each([
		"../../x",
		"@scope/../../x",
		"..",
		".",
		"a/b",
		"/abs",
		"@scope",
		"",
		"x/../../y",
	])("refuses %j and moves nothing", (name) => {
		const { base, root } = project();
		const outside = join(base, "x");
		mkdirSync(outside);
		writeFileSync(join(outside, "keep.txt"), "keep");
		expect(() => backupNpmProject(root, ["example", name])).toThrow(/not a valid npm package name/);
		expect(readFileSync(join(root, "node_modules", "example", "index.js"), "utf-8")).toBe("old");
		expect(readFileSync(join(outside, "keep.txt"), "utf-8")).toBe("keep");
		expect(existsSync(`${root}.backup`)).toBe(false);
	});

	it("backs up and restores plain and scoped names", () => {
		const { root } = project();
		mkdirSync(join(root, "node_modules", "@scope", "pkg"), { recursive: true });
		writeFileSync(join(root, "node_modules", "@scope", "pkg", "i.js"), "scoped");
		const backup = backupNpmProject(root, ["example", "@scope/pkg"]);
		expect(existsSync(join(root, "node_modules", "example"))).toBe(false);
		backup.restore();
		expect(readFileSync(join(root, "node_modules", "example", "index.js"), "utf-8")).toBe("old");
		expect(readFileSync(join(root, "node_modules", "@scope", "pkg", "i.js"), "utf-8")).toBe("scoped");
	});
});
