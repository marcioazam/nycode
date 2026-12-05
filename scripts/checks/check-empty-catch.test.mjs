import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkEmptyCatches, findUncommentedEmptyCatches } from "./check-empty-catch.mjs";

function withTempWorkspace(fn) {
	const dir = mkdtempSync(join(tmpdir(), "nycode-empty-catch-test-"));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("findUncommentedEmptyCatches flags silent empty catch blocks and allows commented ones", () => {
	withTempWorkspace((root) => {
		const srcDir = join(root, "packages/sample/src");
		mkdirSync(srcDir, { recursive: true });
		writeFileSync(
			join(srcDir, "example.ts"),
			[
				"export function run(fn: () => void): void {",
				"\ttry { fn(); } catch {}",
				"\ttry { fn(); } catch (_err) { /* expected cleanup miss */ }",
				"\ttry { fn(); } catch (_err) {",
				"\t\t// intentional ignore",
				"\t}",
				"}",
			].join("\n"),
			"utf-8",
		);

		const violations = findUncommentedEmptyCatches(root);
		assert.equal(violations.length, 1);
		assert.equal(violations[0].file, "packages/sample/src/example.ts");
		assert.equal(violations[0].line, 2);
	});
});

test("checkEmptyCatches enforces baseline ratchet and allows count reductions", () => {
	withTempWorkspace((root) => {
		const srcDir = join(root, "packages/sample/src");
		const scriptsDir = join(root, "scripts");
		mkdirSync(srcDir, { recursive: true });
		mkdirSync(scriptsDir, { recursive: true });
		const baselinePath = join(scriptsDir, "check-empty-catch.baseline.json");
		const file = join(srcDir, "legacy.ts");

		writeFileSync(file, "export function a() { try {} catch {} }\n", "utf-8");
		checkEmptyCatches({ rootDir: root, baselinePath, writeBaseline: true });
		assert.equal(checkEmptyCatches({ rootDir: root, baselinePath }).ok, true);

		// Adding a second uncommented empty catch fails the ratchet.
		writeFileSync(file, "export function a() { try {} catch {} try {} catch {} }\n", "utf-8");
		const failed = checkEmptyCatches({ rootDir: root, baselinePath });
		assert.equal(failed.ok, false);
		assert.equal(failed.regressions.length, 2);

		// Fixing all empty catches passes without breaking the existing baseline.
		writeFileSync(file, "export function a() { try {} catch { /* documented */ } }\n", "utf-8");
		assert.equal(checkEmptyCatches({ rootDir: root, baselinePath }).ok, true);
	});
});
