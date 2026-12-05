import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { loadProjectContextFiles } from "../../../src/core/resources/resource-loader/context-files.ts";
import { collectImports } from "../../../src/extensions/context-file-imports/imports.ts";
import {
	type NestedLoadContext,
	nestedContextAttachments,
} from "../../../src/extensions/context-file-imports/nested.ts";
import { additionalDirContextFiles } from "../../../src/extensions/context-file-imports/sources.ts";

const tempDirs: string[] = [];
function mkTemp(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "nycode-nested-agents-")));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
	vi.restoreAllMocks();
});

describe("WP-01 & WP-02: nested AGENTS.md, escaped @imports, and startup context safety", () => {
	test("attaches nested AGENTS.md shallowest-first once, honors AGENTS.override.md and empty fallthrough", () => {
		const root = mkTemp();
		const sub = join(root, "sub");
		const deep = join(sub, "deep");
		mkdirSync(deep, { recursive: true });
		writeFileSync(join(sub, "AGENTS.override.md"), "   \n");
		writeFileSync(join(sub, "AGENTS.md"), "Sub AGENTS rule");
		writeFileSync(join(deep, "AGENTS.override.md"), "Deep OVERRIDE rule");
		writeFileSync(join(deep, "AGENTS.md"), "Deep AGENTS ignored");

		const loaded = new Set<string>();
		const load: NestedLoadContext = {
			home: root,
			cwd: root,
			realCwd: root,
			projectRoot: root,
			excludeGlobs: [],
			touched: join(deep, "index.ts"),
			launchLoaded: [],
		};

		const first = nestedContextAttachments(deep, load, loaded, false);
		expect(first.bodies).toHaveLength(2);
		expect(first.bodies[0]).toContain("Sub AGENTS rule");
		expect(first.bodies[1]).toContain("Deep OVERRIDE rule");
		expect(first.bodies.join("\n")).not.toContain("Deep AGENTS ignored");

		const second = nestedContextAttachments(deep, load, loaded, false);
		expect(second.bodies).toHaveLength(0);
	});

	test("deduplicates symlinked CLAUDE.md -> AGENTS.md and @AGENTS.md imports inside sibling CLAUDE.md", () => {
		const root = mkTemp();
		const sub = join(root, "sub");
		const linked = join(root, "linked");
		mkdirSync(sub, { recursive: true });
		mkdirSync(linked, { recursive: true });
		writeFileSync(join(sub, "AGENTS.md"), "Shared sub rule");
		writeFileSync(join(sub, "CLAUDE.md"), "@AGENTS.md\nClaude extra");
		writeFileSync(join(linked, "AGENTS.md"), "Linked rule");
		symlinkSync(join(linked, "AGENTS.md"), join(linked, "CLAUDE.md"));

		const loaded = new Set<string>();
		const resSub = nestedContextAttachments(
			sub,
			{
				home: root,
				cwd: root,
				realCwd: root,
				projectRoot: root,
				excludeGlobs: [],
				touched: join(sub, "a.ts"),
				launchLoaded: [],
			},
			loaded,
			false,
		);
		const joined = resSub.bodies.join("\n");
		expect(joined.match(/Shared sub rule/g)).toHaveLength(1);
		expect(joined).toContain("Claude extra");

		const resLinked = nestedContextAttachments(
			linked,
			{
				home: root,
				cwd: root,
				realCwd: root,
				projectRoot: root,
				excludeGlobs: [],
				touched: join(linked, "b.ts"),
				launchLoaded: [],
			},
			loaded,
			false,
		);
		expect(resLinked.bodies).toHaveLength(1);
		expect(resLinked.bodies[0]).toContain("Linked rule");
	});

	test("additionalDirContextFiles discovers AGENTS.override.md / AGENTS.md and deduplicates symlinks (M6)", () => {
		const dir = mkTemp();
		writeFileSync(join(dir, "AGENTS.md"), "Extra dir agents");
		symlinkSync(join(dir, "AGENTS.md"), join(dir, "CLAUDE.md"));
		const files = additionalDirContextFiles(dir, false);
		expect(files).toHaveLength(1);
		expect(files[0].path.endsWith("AGENTS.md")).toBe(true);
		expect(files[0].content).toContain("Extra dir agents");
	});

	test("collectImports supports backslash-escaped spaces in @path targets", () => {
		const root = mkTemp();
		const docsDir = join(root, "Design Docs");
		mkdirSync(docsDir, { recursive: true });
		writeFileSync(join(docsDir, "api spec.md"), "API Spec Content");

		const imported = collectImports("See @Design\\ Docs/api\\ spec.md for details.", root, root, [root], new Set());
		expect(imported).toHaveLength(1);
		expect(imported[0].body).toBe("API Spec Content");
	});

	test("loadProjectContextFiles skips empty AGENTS.override.md and warns above 32 KiB", () => {
		const root = mkTemp();
		const agentDir = join(root, "agent");
		const projDir = join(root, "proj");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(projDir, { recursive: true });
		writeFileSync(join(projDir, "AGENTS.override.md"), "   \n");
		writeFileSync(join(projDir, "AGENTS.md"), "a".repeat(33 * 1024));

		const warn = vi.spyOn(console, "error").mockImplementation(() => {});
		const files = loadProjectContextFiles({ cwd: projDir, agentDir });
		expect(files).toHaveLength(1);
		expect(files[0].path).toBe(join(projDir, "AGENTS.md"));
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("32768 bytes"));
	});
});
