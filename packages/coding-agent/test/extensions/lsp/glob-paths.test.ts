// Glob matching, project-root discovery, URI conversion and placeholder expansion used by the lsp extension.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { globToRegExp, isPathIncluded, matchesAnyGlob, matchesGlob } from "../../../src/extensions/lsp/_shared/glob.ts";
import {
	filePathToUri,
	findProjectRoot,
	findUp,
	isSubPathOrSame,
	normalizeRelativePath,
	resolveCommand,
	toAbsolutePath,
	uriToFilePath,
} from "../../../src/extensions/lsp/_shared/paths.ts";
import { findExecutable, isExecutableAvailable } from "../../../src/extensions/lsp/_shared/runner.ts";
import { applyTemplate, applyTemplateRecord } from "../../../src/extensions/lsp/_shared/template.ts";

describe("globs", () => {
	it("matches ** across directories and * within one segment", () => {
		expect(matchesGlob("**/*.ts", "a.ts")).toBe(true);
		expect(matchesGlob("**/*.ts", "src/deep/b.ts")).toBe(true);
		expect(matchesGlob("**/*.ts", "a.js")).toBe(false);
		expect(matchesGlob("*.ts", "src/b.ts")).toBe(false);
		expect(matchesGlob("**/node_modules/**", "pkg/node_modules/x/y.js")).toBe(true);
	});

	it("normalizes backslashes and a leading ./", () => {
		expect(matchesGlob("**/*.py", ".\\pkg\\m.py")).toBe(true);
		expect(matchesGlob("src/*.ts", "./src/a.ts")).toBe(true);
	});

	it("matchesAnyGlob is false without patterns", () => {
		expect(matchesAnyGlob(undefined, "a.ts")).toBe(false);
		expect(matchesAnyGlob([], "a.ts")).toBe(false);
	});

	it("include narrows and exclude wins", () => {
		expect(isPathIncluded("a.ts")).toBe(true);
		expect(isPathIncluded("a.py", ["**/*.ts"])).toBe(false);
		expect(isPathIncluded("dist/a.ts", ["**/*.ts"], ["dist/**"])).toBe(false);
		expect(isPathIncluded("src/a.ts", ["**/*.ts"], ["dist/**"])).toBe(true);
	});
});

describe("paths", () => {
	const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "lsp-paths-")));
	const nested = path.join(tmp, "pkg", "src");
	mkdirSync(nested, { recursive: true });
	writeFileSync(path.join(tmp, "pkg", "marker.json"), "{}");
	writeFileSync(path.join(nested, "a.txt"), "x");

	it("finds the nearest directory that holds a root marker", () => {
		expect(findProjectRoot(path.join(nested, "a.txt"), ["marker.json"], tmp)).toBe(path.join(tmp, "pkg"));
	});

	it("returns undefined when no marker exists up to the filesystem root, and the fallback without markers", () => {
		expect(findProjectRoot(path.join(nested, "a.txt"), ["no-such-marker.zz"], tmp)).toBeUndefined();
		expect(findProjectRoot(path.join(nested, "a.txt"), undefined, tmp)).toBe(tmp);
	});

	it("findUp walks parents for a relative file", () => {
		expect(findUp(nested, path.join("pkg", "marker.json"))).toBe(path.join(tmp, "pkg", "marker.json"));
		expect(findUp(nested, "no-such-file.zz")).toBeUndefined();
	});

	it("resolves relative inputs against cwd and normalizes separators", () => {
		expect(toAbsolutePath("a/b.ts", "/w")).toBe(path.resolve("/w", "a/b.ts"));
		expect(toAbsolutePath("/x/../y.ts", "/w")).toBe("/y.ts");
		expect(normalizeRelativePath("")).toBe(".");
	});

	it("round-trips a file path through a file URI", () => {
		const file = path.join(nested, "a b.txt");
		expect(uriToFilePath(filePathToUri(file))).toBe(file);
	});

	it("expands placeholders in the command, its arguments, cwd and env", () => {
		const resolved = resolveCommand(
			"srv",
			{
				bin: "{root}/bin/srv",
				args: ["--file", "{relFile}", "--ws={workspace}"],
				cwd: "{root}",
				env: { D: "{dir}" },
			},
			{ workspace: "/ws", root: "/ws/pkg", file: "/ws/pkg/src/a.ts" },
		);
		expect(resolved.bin).toBe("/ws/pkg/bin/srv");
		expect(resolved.args).toEqual(["--file", "src/a.ts", "--ws=/ws"]);
		expect(resolved.cwd).toBe("/ws/pkg");
		expect(resolved.env).toEqual({ D: "/ws/pkg/src" });
	});

	it("keeps a bare binary name for PATH lookup and resolves a relative path against the root", () => {
		const options = { workspace: "/ws", root: "/ws/pkg", file: "/ws/pkg/a.ts" };
		expect(resolveCommand("s", { bin: "tsserver" }, options).bin).toBe("tsserver");
		expect(resolveCommand("s", { bin: "./bin/s" }, options).bin).toBe("/ws/pkg/bin/s");
		expect(resolveCommand("s", { bin: "s" }, options).cwd).toBe("/ws/pkg");
	});

	it("accepts child paths whose filename starts with .. while rejecting parent traversal", () => {
		expect(isSubPathOrSame("/ws/pkg", "/ws/pkg")).toBe(true);
		expect(isSubPathOrSame("/ws/pkg", "/ws/pkg/..config.ts")).toBe(true);
		expect(isSubPathOrSame("/ws/pkg", "/ws/pkg/sub/..env.ts")).toBe(true);
		expect(isSubPathOrSame("/ws/pkg", "/ws")).toBe(false);
		expect(isSubPathOrSame("/ws/pkg", "/ws/pkg-other/a.ts")).toBe(false);
	});

	it("collapses repeated ** segments so glob matching stays linear on slash-heavy paths", () => {
		const pathological = `${"**/".repeat(30)}target.ts`;
		const input = `${"a/".repeat(28)}miss.js`;
		const start = Date.now();
		expect(matchesGlob(pathological, input)).toBe(false);
		expect(Date.now() - start).toBeLessThan(200);
		expect(matchesGlob(pathological, "a/b/c/target.ts")).toBe(true);
	});

	it("rejects directories in findExecutable and isExecutableAvailable", () => {
		const dirAsBin = path.join(tmp, "not-a-binary");
		mkdirSync(dirAsBin, { recursive: true });
		expect(findExecutable(dirAsBin)).toBeUndefined();
		expect(isExecutableAvailable(dirAsBin)).toBe(false);
	});

	it("property: globToRegExp never throws and literal paths match themselves", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 }), (pattern, candidate) => {
				expect(() => globToRegExp(pattern).test(candidate)).not.toThrow();
			}),
			{ numRuns: 100 },
		);
		fc.assert(
			fc.property(
				// `.` and `..` are not literal names: `..` leaves the root, which isSubPathOrSame rightly rejects.
				fc.array(
					fc.stringMatching(/^[a-z0-9._-]+$/).filter((segment) => segment !== "." && segment !== ".."),
					{ minLength: 1, maxLength: 5 },
				),
				(segments) => {
					const rel = segments.join("/");
					expect(matchesGlob(rel, rel)).toBe(true);
					expect(isSubPathOrSame("/root", path.join("/root", rel))).toBe(true);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("property: applyTemplate substitutes {root} and applyTemplateRecord skips __proto__", () => {
		const placeholders = {
			workspace: "/ws",
			root: "/ws/pkg",
			file: "/ws/pkg/a.ts",
			relFile: "a.ts",
			dir: "/ws/pkg",
			relDir: ".",
			config: "",
			configDir: "",
		};
		fc.assert(
			fc.property(fc.stringMatching(/^[a-zA-Z0-9._/-]{0,20}$/), (suffix) => {
				expect(applyTemplate(`{root}/${suffix}`, placeholders)).toBe(`/ws/pkg/${suffix}`);
			}),
			{ numRuns: 50 },
		);
		const record = applyTemplateRecord(
			Object.defineProperty({ OK: "{root}" }, "__proto__", { value: "polluted", enumerable: true }) as Record<
				string,
				string
			>,
			placeholders,
		);
		expect(record?.OK).toBe("/ws/pkg");
		expect(Object.hasOwn(record ?? {}, "__proto__")).toBe(false);
	});
});
