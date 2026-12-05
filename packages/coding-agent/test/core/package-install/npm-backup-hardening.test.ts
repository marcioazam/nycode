import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { backupNpmProject } from "../../../src/core/package-install/npm-backup.ts";

const dirs: string[] = [];
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "npm-backup-hardening-"));
	dirs.push(dir);
	return dir;
};

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("backupNpmProject hardening", () => {
	// U01-RB-004
	it("places the backup beside installRoot even when installRoot has a trailing separator", () => {
		const parent = temp();
		const installRoot = join(parent, "npm");
		mkdirSync(join(installRoot, "node_modules", "pkg"), { recursive: true });
		writeFileSync(join(installRoot, "package.json"), '{"dependencies":{"pkg":"1.0.0"}}\n');
		writeFileSync(join(installRoot, "node_modules", "pkg", "index.js"), "v1");

		const backup = backupNpmProject(`${installRoot}${sep}`, ["pkg"]);
		try {
			expect(dirname(backup.dir)).toBe(resolve(parent));
			const rel = relative(resolve(installRoot), backup.dir);
			expect(rel.startsWith("..")).toBe(true);

			writeFileSync(join(installRoot, "package.json"), '{"dependencies":{"pkg":"2.0.0"}}\n');
			backup.restore();
			expect(readFileSync(join(installRoot, "node_modules", "pkg", "index.js"), "utf8")).toBe("v1");
			expect(existsSync(backup.dir)).toBe(false);
		} finally {
			if (existsSync(backup.dir)) backup.discard();
		}
	});

	it("property: refuses any package name with path traversal segments or backslashes", () => {
		const root = join(temp(), "npm");
		mkdirSync(root, { recursive: true });
		fc.assert(
			fc.property(
				fc.oneof(
					fc.constant(".."),
					fc.constant("."),
					fc.string().map((s) => `../${s}`),
					fc.string().map((s) => `@scope/../../${s}`),
					fc.string().map((s) => `a\\${s}`),
				),
				(badName) => {
					expect(() => backupNpmProject(root, [badName])).toThrow(/not a valid npm package name/);
				},
			),
			{ numRuns: 50 },
		);
	});
});
