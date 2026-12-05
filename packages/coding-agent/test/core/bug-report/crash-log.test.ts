import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	findExtensionStackMatches,
	readCrashLog,
	recordCrash,
	takeUnnotifiedCrash,
} from "../../../src/core/bug-report/crash-log.ts";

type StackExtension = Parameters<typeof findExtensionStackMatches>[1][number];

function packageExtension(source: string, baseDir: string, entry = "extensions/index.ts"): StackExtension {
	const normalizedBaseDir = baseDir.replace(/\\/g, "/");
	const resolvedPath = `${normalizedBaseDir}/${entry}`;
	return {
		path: resolvedPath,
		resolvedPath,
		sourceInfo: {
			path: resolvedPath,
			source,
			scope: "user",
			origin: "package",
			baseDir,
		},
	};
}

describe("extension crash attribution", () => {
	test("matches stack frames beneath loaded package roots", () => {
		const memory = packageExtension(
			"npm:pi-observational-memory",
			"/home/fedora/.nycode/agent/npm/node_modules/nycode-observational-memory",
		);
		const unrelated = packageExtension("npm:unrelated", "/home/fedora/.nycode/agent/npm/node_modules/unrelated");
		const stack =
			"TypeError: Cannot read properties of undefined (reading 'runtime')\n" +
			"    at streamSimple (file:///home/fedora/.local/lib/node_modules/@nycode/coding-agent/dist/bundle/chunks/chunk-CMRUVXTE.js:1093:16944)\n" +
			"    at /home/fedora/.nycode/agent/npm/node_modules/nycode-observational-memory/src/agents/worker-stream.ts:43:45";

		expect(findExtensionStackMatches(stack, [memory, unrelated])).toEqual(["npm:pi-observational-memory"]);
	});

	test("normalizes Windows paths and deduplicates package extensions", () => {
		const root = "C:\\Users\\reporter\\.nycode\\agent\\npm\\node_modules\\@scope\\memory";
		const first = packageExtension("npm:@scope/memory", root, "extensions/first.ts");
		const second = packageExtension("npm:@scope/memory", root, "extensions/second.ts");
		const stack =
			"Error: broken\n" +
			"    at run (c:\\users\\reporter\\.nycode\\agent\\npm\\node_modules\\@scope\\memory\\src\\worker.ts:4:2)";

		expect(findExtensionStackMatches(stack, [first, second])).toEqual(["npm:@scope/memory"]);
	});

	test("does not attribute sibling single-file packages", () => {
		const extension = (name: string): StackExtension => ({
			path: `/plugins/${name}.ts`,
			resolvedPath: `/plugins/${name}.ts`,
			sourceInfo: {
				path: `/plugins/${name}.ts`,
				source: `/plugins/${name}.ts`,
				scope: "user",
				origin: "package",
				baseDir: "/plugins",
			},
		});
		const stack = "Error: broken\n    at run (file:///plugins/b.ts:4:2)";

		expect(findExtensionStackMatches(stack, [extension("a"), extension("b")])).toEqual(["/plugins/b.ts"]);
	});

	test("ignores extension paths in the error message", () => {
		const extension = packageExtension("npm:memory", "/tmp/node_modules/memory");
		const stack = `Error: Failed to read ${extension.resolvedPath}\n    at run (file:///opt/nycode/dist/core.js:4:2)`;

		expect(findExtensionStackMatches(stack, [extension])).toEqual([]);
	});

	test("decodes frame paths independently from malformed error text", () => {
		const extension: StackExtension = {
			path: "/Users/reporter/.nycode/agent/extensions/local memory/index.ts",
			resolvedPath: "/Users/reporter/.nycode/agent/extensions/local memory/index.ts",
			sourceInfo: {
				path: "/Users/reporter/.nycode/agent/extensions/local memory/index.ts",
				source: "local",
				scope: "user",
				origin: "top-level",
				baseDir: "/Users/reporter/.nycode/agent/extensions",
			},
		};
		const stack =
			"Error: progress 100%\n    at run (file:///Users/reporter/.nycode/agent/extensions/local%20memory/worker.ts:4:2)";

		expect(findExtensionStackMatches(stack, [extension])).toEqual([extension.path]);
	});
});

describe("crash log records", () => {
	test("keeps the kind so the next start can tell a lost terminal from a crash (#12317)", () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-crash-log-"));
		try {
			const path = join(dir, "crashes.json");
			const error = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });

			recordCrash({ kind: "terminal_lost", error, cwd: dir }, path);

			expect(takeUnnotifiedCrash(path)).toMatchObject({ kind: "terminal_lost", message: "write EPIPE" });
			expect(takeUnnotifiedCrash(path)).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	// U01-RB-015
	test("drops corrupted crash log entries with invalid stack, kind, or metadata types", () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-crash-log-"));
		try {
			const path = join(dir, "crashes.json");
			writeFileSync(
				path,
				JSON.stringify([
					{
						timestamp: "2026-01-01T00:00:00.000Z",
						message: "bad stack",
						stack: 123,
						kind: "fatal_error",
						version: "1",
						sessionFile: null,
						cwd: dir,
					},
					{
						timestamp: "2026-01-01T00:00:00.000Z",
						message: "bad kind",
						stack: null,
						kind: "other",
						version: "1",
						sessionFile: null,
						cwd: dir,
					},
					{
						timestamp: "2026-01-01T00:00:00.000Z",
						message: "valid",
						stack: null,
						kind: "fatal_error",
						version: "1",
						sessionFile: null,
						cwd: dir,
					},
				]),
			);
			const records = readCrashLog(path);
			expect(records).toHaveLength(1);
			expect(records[0]?.message).toBe("valid");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
