import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertInternalDependenciesHideDocumentation, chownTree } from "../docker/entrypoint.ts";

describe("eval docker entrypoint assertInternalDependenciesHideDocumentation (U10F-001)", () => {
	function withScope(files: readonly string[], check: (scope: string) => void): void {
		const scope = mkdtempSync(join(tmpdir(), "nycode-eval-scope-"));
		try {
			for (const file of files) {
				mkdirSync(join(scope, file, ".."), { recursive: true });
				writeFileSync(join(scope, file), "x");
			}
			check(scope);
		} finally {
			rmSync(scope, { recursive: true });
		}
	}

	it("lets the with_docs coding-agent keep its documentation", () => {
		withScope(["coding-agent/README.md", "coding-agent/docs/models.md", "ai/dist/index.js"], (scope) => {
			expect(() => assertInternalDependenciesHideDocumentation(scope, join(scope, "coding-agent"))).not.toThrow();
		});
	});

	it("rejects documentation or source in any other internal dependency", () => {
		withScope(["coding-agent/dist/index.js", "ai/README.md"], (scope) => {
			expect(() => assertInternalDependenciesHideDocumentation(scope, join(scope, "coding-agent"))).toThrow(
				"model-visible: ai/README.md",
			);
		});
		withScope(["tui/src/index.ts"], (scope) => {
			expect(() => assertInternalDependenciesHideDocumentation(scope, join(scope, "coding-agent"))).toThrow(
				"model-visible: tui/src",
			);
		});
	});
});

describe("eval docker entrypoint chownTree (U10F-013)", () => {
	it("re-owns a tree the sandbox user wrote to without following the symlinks it planted", () => {
		const root = mkdtempSync(join(tmpdir(), "nycode-eval-artifacts-"));
		try {
			mkdirSync(join(root, "nested"));
			writeFileSync(join(root, "nested", "vitest.json"), "{}");
			// A link to a path that does not exist: chown (which follows links) fails on it, lchown does not.
			symlinkSync(join(root, "missing-target"), join(root, "planted-link"));
			const { uid, gid } = statSync(root);
			expect(() => chownTree(root, uid, gid)).not.toThrow();
		} finally {
			rmSync(root, { recursive: true });
		}
	});
});
