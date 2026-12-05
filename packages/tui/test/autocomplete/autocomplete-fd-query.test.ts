import assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, test } from "node:test";
import { CombinedAutocompleteProvider } from "../../src/autocomplete/autocomplete.ts";
import { buildFdPathQuery } from "../../src/autocomplete/fd-walker.ts";
import { getSuggestions, isFdInstalled, requireFdPath, setupFolder } from "./autocomplete-test-helpers.ts";

describe("buildFdPathQuery", () => {
	it("trims leading and trailing separators and joins segments", () => {
		assert.strictEqual(buildFdPathQuery("//src/ui/"), "src[\\\\/]ui[\\\\/]");
		assert.strictEqual(buildFdPathQuery("///"), "///");
		assert.strictEqual(buildFdPathQuery("a.b"), "a\\.b");
	});

	it("stays linear on long runs of separators (CodeQL #247)", () => {
		const query = `a${"/".repeat(100_000)}b`;
		const t0 = performance.now();
		assert.strictEqual(buildFdPathQuery(query), "a[\\\\/]b");
		const ms = performance.now() - t0;
		assert.ok(ms < 1000, `took ${ms} ms`);
	});
});

// A shell script stands in for fd, so these run where fd is not installed and control what "fd" does.
describe("fd process handling", { skip: process.platform === "win32" }, () => {
	let dir = "";

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-fake-fd-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const fakeFd = (body: string): string => {
		const path = join(dir, "fd");
		writeFileSync(path, `#!/bin/sh\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	};

	// U09F-003: stderr was piped and never read, so fd blocked once it filled the pipe and the walk never settled.
	it("completes when fd writes more than a pipe buffer to stderr", async () => {
		const provider = new CombinedAutocompleteProvider(
			[],
			dir,
			fakeFd("yes warning | head -c 200000 >&2\necho a.txt"),
		);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 3000);
		try {
			const result = await provider.getSuggestions(["@"], 0, 1, { signal: controller.signal });
			assert.ok(result?.items.some((item) => item.value === "@a.txt"));
		} finally {
			clearTimeout(timer);
		}
	});

	// U09F-004: a query starting with "-" reached fd as an option instead of the search pattern.
	it("passes a query starting with a dash as the pattern after --", async () => {
		const log = join(dir, "argv.log");
		const provider = new CombinedAutocompleteProvider([], dir, fakeFd(`printf '%s\\n' "$@" >> '${log}'`));
		await provider.getSuggestions(["@-foo"], 0, 5, { signal: new AbortController().signal });
		const args = readFileSync(log, "utf-8").trim().split("\n");
		const patterns = args.flatMap((arg, i) => (arg === "-foo" ? [args[i - 1]] : []));
		assert.ok(patterns.length > 0, args.join(" "));
		assert.ok(
			patterns.every((before) => before === "--"),
			args.join(" "),
		);
	});
});

describe("CombinedAutocompleteProvider", () => {
	describe("fd @ file suggestions", { skip: !isFdInstalled }, () => {
		let rootDir = "";
		let baseDir = "";
		let outsideDir = "";

		beforeEach(() => {
			rootDir = mkdtempSync(join(tmpdir(), "nycode-autocomplete-root-"));
			baseDir = join(rootDir, "cwd");
			outsideDir = join(rootDir, "outside");
			mkdirSync(baseDir, { recursive: true });
			mkdirSync(outsideDir, { recursive: true });
		});

		afterEach(() => {
			rmSync(rootDir, { recursive: true, force: true });
		});

		test("returns all files and folders for empty @ query", async () => {
			setupFolder(baseDir, {
				dirs: ["src"],
				files: {
					"README.md": "readme",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value).sort();
			assert.deepStrictEqual(values, ["@README.md", "@src/"].sort());
		});

		test("recognizes @ after CJK punctuation without consuming the preceding text", async () => {
			setupFolder(baseDir, { files: { "README.md": "readme" } });
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["查看，", "\u3000", ..."，．：；！？（）［］｛｝“”‘’…—。、「」『』《》【】"]) {
				for (const force of [false, true]) {
					const line = `${before}@REA`;
					const result = await getSuggestions(provider, [line], 0, line.length, force);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, "@REA");
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						["@README.md"],
					);
					const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
					assert.strictEqual(applied.lines[0], `${before}@README.md `);
					assert.strictEqual(applied.cursorCol, applied.lines[0]!.length);
				}
			}
		});

		test("recognizes @ after opening wrappers like ( and backticks", async () => {
			setupFolder(baseDir, { files: { "README.md": "readme" } });
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["(", "see (", "[", "`", "<", "{"]) {
				const line = `${before}@REA`;
				const result = await getSuggestions(provider, [line], 0, line.length);
				assert.ok(result, line);
				assert.strictEqual(result.prefix, "@REA");
				const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
				assert.strictEqual(applied.lines[0], `${before}@README.md `);
			}
			const embedded = "foo(@REA";
			assert.strictEqual(await getSuggestions(provider, [embedded], 0, embedded.length), null);
		});

		test("preserves CJK characters and embedded @ in attachment paths", async () => {
			setupFolder(baseDir, {
				files: { "文档/说明.md": "text", "文档@备份/说明.md": "backup" },
			});
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["", "查看，"]) {
				for (const directory of ["文档", "文档@备份"]) {
					const prefix = `@${directory}/说`;
					const line = before + prefix;
					const result = await getSuggestions(provider, [line], 0, line.length);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, prefix);
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						[`@${directory}/说明.md`],
					);
				}
			}
		});

		test("completes quoted CJK attachments after prose without losing path segments or quotes", async () => {
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const separator of [" ", "\u3000", "，", "。"]) {
				const directory = `我的${separator}文档`;
				setupFolder(baseDir, {
					files: { [`${directory}/说明.md`]: "text", "文档/说明.md": "not the quoted path" },
				});
				const line = `查看：@"${directory}/说"后文`;
				const cursorCol = line.indexOf('"后文');
				const result = await getSuggestions(provider, [line], 0, cursorCol);
				assert.ok(result);
				assert.strictEqual(result.prefix, `@"${directory}/说`);
				assert.deepStrictEqual(
					result.items.map((item) => item.value),
					[`@"${directory}/说明.md"`],
				);
				const applied = provider.applyCompletion([line], 0, cursorCol, result.items[0]!, result.prefix);
				assert.strictEqual(applied.lines[0], `查看：@"${directory}/说明.md" 后文`);
				assert.strictEqual(applied.cursorCol, `查看：@"${directory}/说明.md" `.length);
			}
		});

		test("does not interpret email addresses or @ after ASCII or CJK letters as attachment prefixes", async () => {
			setupFolder(baseDir, { files: { "README.md": "readme", "example.com": "text" } });
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["user", "查看", "あ", "カ", "한", "ㄅ", "𠮷", "か\u3099", "禰\u{e0100}", "々", "Ａ"]) {
				for (const name of ["REA", "example.com"]) {
					const line = `${before}@${name}`;
					assert.strictEqual(await getSuggestions(provider, [line], 0, line.length), null, line);
				}
			}
		});

		test("matches file with extension in query", async () => {
			setupFolder(baseDir, {
				files: {
					"file.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@file.txt";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@file.txt"));
		});

		// #10972
		test("matches regex metacharacters in queries literally", async () => {
			setupFolder(baseDir, {
				files: {
					"pages/[id].tsx": "x",
					"pages/index.tsx": "x",
					"pages/(group).ts": "x",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const [line, expected] of [
				["@pages/[", "@pages/[id].tsx"],
				["@pages/(", "@pages/(group).ts"],
				["@[id", "@pages/[id].tsx"],
			] as const) {
				const result = await getSuggestions(provider, [line], 0, line.length);
				assert.deepStrictEqual(
					result?.items.map((item) => item.value),
					[expected],
					line,
				);
			}
		});

		// #12719
		test("matches leading-hyphen queries literally without treating them as fd flags", async () => {
			setupFolder(baseDir, {
				dirs: [".git"],
				files: {
					".gitignore": "ignored-u.txt\nignored--no-ignore.txt\n",
					"ignored-u.txt": "ignored",
					"ignored--no-ignore.txt": "ignored",
					"user-test.ts": "x",
					"src/-config.ts": "x",
					"-top.ts": "x",
					"flag-u.ts": "x",
					"flag--no-ignore.ts": "x",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const [line, expected] of [
				["@-test", "@user-test.ts"],
				["@src/-config", "@src/-config.ts"],
				["@-top", "@-top.ts"],
				["@-u", "@flag-u.ts"],
				["@--no-ignore", "@flag--no-ignore.ts"],
			] as const) {
				const result = await getSuggestions(provider, [line], 0, line.length);
				assert.deepStrictEqual(
					result?.items.map((item) => item.value),
					[expected],
					line,
				);
			}
		});

		test("filters are case insensitive", async () => {
			setupFolder(baseDir, {
				dirs: ["src"],
				files: {
					"README.md": "readme",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@re";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value).sort();
			assert.deepStrictEqual(values, ["@README.md"]);
		});

		test("ranks directories before files", async () => {
			setupFolder(baseDir, {
				dirs: ["src"],
				files: {
					"src.txt": "text",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@src";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const firstValue = result?.items[0]?.value;
			const hasSrcFile = result?.items?.some((item) => item.value === "@src.txt");
			assert.strictEqual(firstValue, "@src/");
			assert.ok(hasSrcFile);
		});

		test("returns nested file paths", async () => {
			setupFolder(baseDir, {
				files: {
					"src/index.ts": "export {};\n",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@index";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@src/index.ts"));
		});

		test("matches deeply nested paths", async () => {
			setupFolder(baseDir, {
				files: {
					"packages/tui/src/autocomplete.ts": "export {};",
					"packages/ai/src/autocomplete.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@tui/src/auto";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@packages/tui/src/autocomplete.ts"));
			assert.ok(!values?.includes("@packages/ai/src/autocomplete.ts"));
		});

		test("matches directory in middle of path with --full-path", async () => {
			setupFolder(baseDir, {
				files: {
					"src/components/Button.tsx": "export {};",
					"src/utils/helpers.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@components/";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@src/components/Button.tsx"));
			assert.ok(!values?.includes("@src/utils/helpers.ts"));
		});

		test("scopes fuzzy search to relative directories and searches recursively", async () => {
			setupFolder(outsideDir, {
				files: {
					"nested/alpha.ts": "export {};",
					"nested/deeper/also-alpha.ts": "export {};",
					"nested/deeper/zzz.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@../outside/a";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@../outside/nested/alpha.ts"));
			assert.ok(values?.includes("@../outside/nested/deeper/also-alpha.ts"));
			assert.ok(!values?.includes("@../outside/nested/deeper/zzz.ts"));
		});

		test("ranks shallower same-score @ matches before deeper matches", async () => {
			setupFolder(baseDir, {
				dirs: ["scope/aaa/venv/lib/python3.12/site-packages/pkg/core/profile", "scope/projects"],
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@scope/pro";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.strictEqual(values[0], "@scope/projects/");
			assert.ok(values.includes("@scope/aaa/venv/lib/python3.12/site-packages/pkg/core/profile/"));
		});

		test("includes scoped direct children when recursive @ matches are flooded", async () => {
			const floodedDirs = Array.from(
				{ length: 250 },
				(_, index) =>
					`scope/a${String(index + 1).padStart(3, "0")}/venv/lib/python3.12/site-packages/pkg/core/profile`,
			);
			setupFolder(baseDir, {
				dirs: ["scope/projects", ...floodedDirs],
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@scope/pro";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.strictEqual(values[0], "@scope/projects/");
			assert.ok(
				values.some((value) => value.includes("/profile/")),
				"Should keep deep fuzzy matches after direct children",
			);
		});

		test("quotes paths containing whitespace or CJK punctuation for @ suggestions", async () => {
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const separator of [" ", "\u3000", "，", "。"]) {
				const directory = `my${separator}folder`;
				setupFolder(baseDir, { files: { [`${directory}/test.txt`]: "content" } });
				const line = "@my";
				const result = await getSuggestions(provider, [line], 0, line.length);
				assert.ok(result);
				const item = result.items.find((entry) => entry.value === `@"${directory}/"`);
				assert.ok(item, directory);
				const applied = provider.applyCompletion([line], 0, line.length, item, result.prefix);
				const continued = await getSuggestions(provider, applied.lines, 0, applied.cursorCol);
				assert.strictEqual(continued?.prefix, `@"${directory}/`);
				assert.ok(continued?.items.some((entry) => entry.value === `@"${directory}/test.txt"`));
			}
		});

		test("includes hidden paths but excludes .git", async () => {
			setupFolder(baseDir, {
				dirs: [".nycode", ".github", ".git"],
				files: {
					".nycode/config.json": "{}",
					".github/workflows/ci.yml": "name: ci",
					".git/config": "[core]",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@.nycode/"));
			assert.ok(values.includes("@.github/"));
			assert.ok(!values.some((value) => value === "@.git" || value.startsWith("@.git/")));
		});

		test("follows symlinked directories for fuzzy @ search", async () => {
			setupFolder(baseDir, {
				files: {
					"dir/some_file.txt": "real",
				},
			});
			setupFolder(outsideDir, {
				files: {
					"some_file.txt": "symlinked",
				},
			});
			symlinkSync("../outside", join(baseDir, "symlinked_dir"));

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@some";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@dir/some_file.txt"));
			assert.ok(values.includes("@symlinked_dir/some_file.txt"));
		});

		test("returns symlinked directories when matching their name", async () => {
			setupFolder(outsideDir, {
				files: {
					"nested/file.txt": "symlinked",
				},
			});
			symlinkSync("../outside", join(baseDir, "symlinked_dir"));

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@symlinked";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@symlinked_dir/"));
		});

		test("returns symlinked files without requiring type l", async () => {
			setupFolder(baseDir, {
				files: {
					"original.txt": "content",
				},
			});
			const linkPath = join(baseDir, "link.txt");
			symlinkSync("original.txt", linkPath);

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@link";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@link.txt"));
		});

		test("returns the same @ suggestions when the cwd path contains the query", async () => {
			const normalBaseDir = join(rootDir, "cwd-normal");
			const queryInPathBaseDir = join(rootDir, "cwd-plan-repro");
			mkdirSync(normalBaseDir, { recursive: true });
			mkdirSync(queryInPathBaseDir, { recursive: true });

			const structure = {
				dirs: ["packages/coding-agent/examples/extensions/plan-mode"],
				files: {
					"packages/coding-agent/examples/extensions/plan-mode/README.md": "readme",
					"packages/tui/docs/plan.md": "plan",
				},
			};
			setupFolder(normalBaseDir, structure);
			setupFolder(queryInPathBaseDir, structure);

			const query = "@plan";
			const normalProvider = new CombinedAutocompleteProvider([], normalBaseDir, requireFdPath());
			const queryInPathProvider = new CombinedAutocompleteProvider([], queryInPathBaseDir, requireFdPath());

			const normalResult = await getSuggestions(normalProvider, [query], 0, query.length);
			const queryInPathResult = await getSuggestions(queryInPathProvider, [query], 0, query.length);

			const normalize = (result: Awaited<ReturnType<typeof getSuggestions>>) =>
				(result?.items ?? []).map((item) => `${item.label} :: ${item.description ?? ""}`).sort();

			assert.deepStrictEqual(normalize(queryInPathResult), normalize(normalResult));
			assert.ok(
				normalize(normalResult).includes("plan-mode/ :: packages/coding-agent/examples/extensions/plan-mode"),
			);
			assert.ok(normalize(normalResult).includes("plan.md :: packages/tui/docs/plan.md"));
		});

		test("continues autocomplete inside quoted @ paths", async () => {
			setupFolder(baseDir, {
				files: {
					"my folder/test.txt": "content",
					"my folder/other.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = '@"my folder/"';
			const result = await getSuggestions(provider, [line], 0, line.length - 1);

			assert.notEqual(result, null, "Should return suggestions for quoted folder path");
			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes('@"my folder/test.txt"'));
			assert.ok(values?.includes('@"my folder/other.txt"'));
		});

		test("applies quoted @ completion without duplicating closing quote", async () => {
			setupFolder(baseDir, {
				files: {
					"my folder/test.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = '@"my folder/te"';
			const cursorCol = line.length - 1;
			const result = await getSuggestions(provider, [line], 0, cursorCol);

			assert.notEqual(result, null, "Should return suggestions for quoted @ path");
			const item = result?.items.find((entry) => entry.value === '@"my folder/test.txt"');
			assert.ok(item, "Should find test.txt suggestion");

			const applied = provider.applyCompletion([line], 0, cursorCol, item!, result!.prefix);
			assert.strictEqual(applied.lines[0], '@"my folder/test.txt" ');
		});
	});

	describe("fd @ file invocation arguments", { skip: process.platform === "win32" }, () => {
		let rootDir = "";
		let baseDir = "";
		let stubFdPath = "";
		let argvLogPath = "";

		beforeEach(() => {
			rootDir = mkdtempSync(join(tmpdir(), "nycode-autocomplete-fd-args-"));
			baseDir = join(rootDir, "repo");
			mkdirSync(baseDir, { recursive: true });
			argvLogPath = join(rootDir, "argv.jsonl");
			const scriptPath = join(rootDir, "fake-fd.mjs");
			writeFileSync(
				scriptPath,
				`import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(argvLogPath)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`,
			);
			stubFdPath = join(rootDir, "fake-fd");
			writeFileSync(
				stubFdPath,
				`#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`,
			);
			chmodSync(stubFdPath, 0o755);
		});

		afterEach(() => {
			rmSync(rootDir, { recursive: true, force: true });
		});

		const readInvocations = (): string[][] =>
			readFileSync(argvLogPath, "utf-8")
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as string[]);

		// #12719
		test("passes -- before the fd query pattern so leading hyphens are not parsed as flags", async () => {
			setupFolder(baseDir, {
				files: {
					"src/-config.ts": "x",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, stubFdPath);
			for (const [line, expectedPattern] of [
				["@-test", "-test"],
				["@src/-config", "-config"],
				["@-u", "-u"],
				["@--no-ignore", "--no-ignore"],
			] as const) {
				writeFileSync(argvLogPath, "");
				await getSuggestions(provider, [line], 0, line.length);
				const invocations = readInvocations();
				assert.ok(invocations.length > 0, `expected fd to be invoked for ${line}`);
				for (const args of invocations) {
					assert.deepStrictEqual(args.slice(-2), ["--", expectedPattern], `${line}: ${JSON.stringify(args)}`);
				}
			}
		});

		test("omits -- when the @ query is empty", async () => {
			const provider = new CombinedAutocompleteProvider([], baseDir, stubFdPath);
			writeFileSync(argvLogPath, "");
			await getSuggestions(provider, ["@"], 0, 1);
			const invocations = readInvocations();
			assert.ok(invocations.length > 0, "expected fd to be invoked for empty @ query");
			for (const args of invocations) {
				assert.ok(!args.includes("--"), `did not expect -- for empty query: ${JSON.stringify(args)}`);
			}
		});
	});
});
