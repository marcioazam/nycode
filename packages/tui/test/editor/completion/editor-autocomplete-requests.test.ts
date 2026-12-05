import assert from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { CombinedAutocompleteProvider } from "../../../src/autocomplete/autocomplete.ts";
import type { AutocompleteProvider } from "../../../src/autocomplete/autocomplete-types.ts";
import { Editor } from "../../../src/editor/editor.ts";
import { defaultEditorTheme } from "../../test-themes.ts";
import { applyCompletion, createTestTUI, flushAutocomplete } from "../support/editor-test-support.ts";

describe("Editor component", () => {
	describe("Autocomplete", () => {
		it("triggers and debounces symbol completion after CJK punctuation", async (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			for (const before of [
				"查看，",
				"\u3000",
				..."，．：；！？（）［］｛｝“”‘’…—。、「」『』《》【】",
				"(",
				"see (",
				"`",
				"[",
			]) {
				for (const trigger of ["@", "#", "$", "-"]) {
					const editor = new Editor(createTestTUI(), defaultEditorTheme);
					const requests: string[] = [];
					editor.setAutocompleteProvider({
						triggerCharacters: ["$", "-"],
						getSuggestions: async (lines, cursorLine, cursorCol) => {
							requests.push(lines[cursorLine]!.slice(0, cursorCol));
							return null;
						},
						applyCompletion,
					});
					editor.setText(before);
					editor.handleInput(trigger);
					t.mock.timers.tick(19);
					await flushAutocomplete();
					assert.deepStrictEqual(requests, []);
					t.mock.timers.tick(1);
					await flushAutocomplete();
					assert.deepStrictEqual(requests, [before + trigger]);

					editor.handleInput("r");
					editor.handleInput("e");
					t.mock.timers.tick(19);
					await flushAutocomplete();
					assert.strictEqual(requests.length, 1);
					t.mock.timers.tick(1);
					await flushAutocomplete();
					assert.deepStrictEqual(requests, [before + trigger, `${before}${trigger}re`]);
				}
			}
		});

		it("does not auto-trigger after CJK letters or for unprefixed paths", async (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let requests = 0;
			editor.setAutocompleteProvider({
				getSuggestions: async () => {
					requests++;
					return null;
				},
				applyCompletion,
			});
			for (const text of [
				"user@example.com",
				"张三@example.com",
				"查看@src",
				"あ@src",
				"カ@src",
				"한@src",
				"ㄅ@src",
				"𠮷@src",
				"か\u3099@src",
				"禰\u{e0100}@src",
				"々@src",
				"Ａ@src",
				"文档@备份",
				"prefix#123",
				"foo(@src",
				"问题#123",
				"查看，/path/",
				"查看，./文档/",
				"src/index.ts",
				"./文档/说明.md",
				"文档/说明.md",
				"查看src/index.ts",
			]) {
				editor.setText("");
				for (const char of text) editor.handleInput(char);
				t.mock.timers.tick(20);
				await flushAutocomplete();
				assert.strictEqual(requests, 0, text);
			}
		});

		it("requests path completion after CJK punctuation only on Tab", async (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			const requests: Array<{ text: string; force: boolean | undefined }> = [];
			editor.setAutocompleteProvider({
				getSuggestions: async (lines, cursorLine, cursorCol, options) => {
					requests.push({ text: lines[cursorLine]!.slice(0, cursorCol), force: options.force });
					return null;
				},
				applyCompletion,
			});
			const text = "查看，/path/";
			for (const char of text) editor.handleInput(char);
			t.mock.timers.tick(20);
			await flushAutocomplete();
			assert.deepStrictEqual(requests, []);
			editor.handleInput("\t");
			await flushAutocomplete();
			assert.deepStrictEqual(requests, [{ text, force: true }]);
		});

		it("completes Chinese path prefixes after whitespace or CJK punctuation with Tab", async (t) => {
			const baseDir = mkdtempSync(join(tmpdir(), "nycode-editor-autocomplete-"));
			t.after(() => rmSync(baseDir, { recursive: true, force: true }));
			mkdirSync(join(baseDir, "文档"));
			writeFileSync(join(baseDir, "文档", "说明.md"), "text");
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.setAutocompleteProvider(new CombinedAutocompleteProvider([], baseDir));
			for (const separator of [" ", "\t", "\u3000", "\u00a0", "，", "。"]) {
				editor.setText(`查看${separator}`);
				const before = editor.getText();
				editor.handleInput("文");
				editor.handleInput("\t");
				await flushAutocomplete();
				assert.strictEqual(editor.getText(), `${before}文档/`);
				editor.handleInput("说");
				editor.handleInput("\t");
				await flushAutocomplete();
				assert.strictEqual(editor.getText(), `${before}文档/说明.md`);
				assert.deepStrictEqual(editor.getCursor(), { line: 0, col: editor.getText().length });
			}
		});

		it("ends unquoted trigger and debounce contexts at whitespace or CJK punctuation", async (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			for (const separator of [" ", "\u3000", "，", "。"]) {
				for (const trigger of ["@", "#", "$"]) {
					const editor = new Editor(createTestTUI(), defaultEditorTheme);
					const requests: string[] = [];
					const prefix = `${trigger}src`;
					editor.setAutocompleteProvider({
						triggerCharacters: ["$"],
						getSuggestions: async (lines, cursorLine, cursorCol) => {
							const text = lines[cursorLine]!.slice(0, cursorCol);
							requests.push(text);
							return text === prefix ? { prefix, items: [{ value: `${prefix}/`, label: "src/" }] } : null;
						},
						applyCompletion,
					});
					editor.setText(`${trigger}sr`);
					editor.handleInput("c");
					t.mock.timers.tick(20);
					await flushAutocomplete();
					assert.strictEqual(editor.isShowingAutocomplete(), true);
					editor.handleInput(separator);
					await flushAutocomplete();
					assert.deepStrictEqual(requests, [prefix, prefix + separator]);
					assert.strictEqual(editor.isShowingAutocomplete(), false);
					editor.handleInput("文");
					t.mock.timers.tick(20);
					await flushAutocomplete();
					assert.deepStrictEqual(requests, [prefix, prefix + separator]);
				}
			}
		});

		it("re-triggers CJK path completion after accepting directories and deleting", async (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const provider = new CombinedAutocompleteProvider([], process.cwd());
			for (const directory of ["文档", "我的 文档", "资料，归档"]) {
				const quoted = directory !== "文档";
				const initial = quoted ? `@"${directory.slice(0, 2)}` : "@文";
				const directoryValue = quoted ? `@"${directory}/"` : `@${directory}/`;
				const fileValue = quoted ? `@"${directory}/说明.md"` : `@${directory}/说明.md`;
				const filePrefix = quoted ? `@"${directory}/说` : `@${directory}/说`;
				const editor = new Editor(createTestTUI(), defaultEditorTheme);
				editor.setAutocompleteProvider({
					getSuggestions: async (lines, cursorLine, cursorCol) => {
						const before = lines[cursorLine]!.slice(0, cursorCol);
						const prefix = before.slice(before.indexOf("@"));
						if (prefix === initial) {
							return { prefix, items: [{ value: directoryValue, label: `${directory}/` }] };
						}
						return prefix === filePrefix ? { prefix, items: [{ value: fileValue, label: "说明.md" }] } : null;
					},
					applyCompletion: (...args) => provider.applyCompletion(...args),
				});
				editor.setText(`查看：${initial}`);
				editor.handleInput("\t");
				await flushAutocomplete();
				assert.strictEqual(editor.getText(), `查看：${directoryValue}`);
				assert.strictEqual(editor.isShowingAutocomplete(), false);

				editor.handleInput("说");
				t.mock.timers.tick(20);
				await flushAutocomplete();
				assert.strictEqual(editor.isShowingAutocomplete(), true);

				for (const deletion of ["\x7f", "\x1b[3~"]) {
					editor.handleInput("错");
					t.mock.timers.tick(20);
					await flushAutocomplete();
					assert.strictEqual(editor.isShowingAutocomplete(), false);
					if (deletion === "\x1b[3~") editor.handleInput("\x1b[D");
					editor.handleInput(deletion);
					t.mock.timers.tick(20);
					await flushAutocomplete();
					assert.strictEqual(editor.isShowingAutocomplete(), true);
				}

				editor.handleInput("\t");
				assert.strictEqual(editor.getText(), `查看：${fileValue} `);
				assert.deepStrictEqual(editor.getCursor(), { line: 0, col: editor.getText().length });
			}
		});

		it("auto-applies single force-file suggestion without showing menu", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);

			const mockProvider: AutocompleteProvider = {
				getSuggestions: async (lines, _cursorLine, cursorCol, options) => {
					if (!options.force) {
						return null;
					}
					const text = lines[0] || "";
					const prefix = text.slice(0, cursorCol);
					if (prefix === "Work") {
						return {
							items: [{ value: "Workspace/", label: "Workspace/" }],
							prefix: "Work",
						};
					}
					return null;
				},
				applyCompletion,
			};

			editor.setAutocompleteProvider(mockProvider);

			// Type "Work"
			editor.handleInput("W");
			editor.handleInput("o");
			editor.handleInput("r");
			editor.handleInput("k");
			assert.strictEqual(editor.getText(), "Work");

			// Press Tab - should auto-apply without showing menu
			editor.handleInput("\t");
			await flushAutocomplete();
			assert.strictEqual(editor.getText(), "Workspace/");
			assert.strictEqual(editor.isShowingAutocomplete(), false);

			// Undo should restore to "Work"
			editor.handleInput("\x1b[45;5u"); // Ctrl+- (undo)
			assert.strictEqual(editor.getText(), "Work");
		});

		it("shows menu when force-file has multiple suggestions", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);

			const mockProvider: AutocompleteProvider = {
				getSuggestions: async (lines, _cursorLine, cursorCol, options) => {
					if (!options.force) {
						return null;
					}
					const text = lines[0] || "";
					const prefix = text.slice(0, cursorCol);
					if (prefix === "src") {
						return {
							items: [
								{ value: "src/", label: "src/" },
								{ value: "src.txt", label: "src.txt" },
							],
							prefix: "src",
						};
					}
					return null;
				},
				applyCompletion,
			};

			editor.setAutocompleteProvider(mockProvider);

			// Type "src"
			editor.handleInput("s");
			editor.handleInput("r");
			editor.handleInput("c");
			assert.strictEqual(editor.getText(), "src");

			// Press Tab - should show menu because there are multiple suggestions
			editor.handleInput("\t");
			await flushAutocomplete();
			assert.strictEqual(editor.getText(), "src");
			assert.strictEqual(editor.isShowingAutocomplete(), true);

			// Press Tab again to accept first suggestion
			editor.handleInput("\t");
			assert.strictEqual(editor.getText(), "src/");
			assert.strictEqual(editor.isShowingAutocomplete(), false);
		});

		it("keeps suggestions open when typing in force mode (Tab-triggered)", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);

			const allFiles = [
				{ value: "readme.md", label: "readme.md" },
				{ value: "package.json", label: "package.json" },
				{ value: "src/", label: "src/" },
				{ value: "dist/", label: "dist/" },
			];

			const mockProvider: AutocompleteProvider = {
				getSuggestions: async (lines, _cursorLine, cursorCol, options) => {
					const text = lines[0] || "";
					const prefix = text.slice(0, cursorCol);
					const shouldMatch = options.force || prefix.includes("/") || prefix.startsWith(".");
					if (!shouldMatch) {
						return null;
					}
					const filtered = allFiles.filter((f) => f.value.toLowerCase().startsWith(prefix.toLowerCase()));
					if (filtered.length > 0) {
						return { items: filtered, prefix };
					}
					return null;
				},
				applyCompletion,
			};

			editor.setAutocompleteProvider(mockProvider);

			// Press Tab on empty prompt - should show all files (force mode)
			editor.handleInput("\t");
			await flushAutocomplete();
			assert.strictEqual(editor.isShowingAutocomplete(), true);

			// Type "r" - should narrow to "readme.md" (force mode keeps suggestions open)
			editor.handleInput("r");
			await flushAutocomplete();
			assert.strictEqual(editor.getText(), "r");
			assert.strictEqual(editor.isShowingAutocomplete(), true);

			// Type "e" - should still show "readme.md"
			editor.handleInput("e");
			await flushAutocomplete();
			assert.strictEqual(editor.getText(), "re");
			assert.strictEqual(editor.isShowingAutocomplete(), true);

			// Accept with Tab
			editor.handleInput("\t");
			assert.strictEqual(editor.getText(), "readme.md");
			assert.strictEqual(editor.isShowingAutocomplete(), false);
		});

		it("debounces @ autocomplete while typing", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let suggestionCalls = 0;

			const mockProvider: AutocompleteProvider = {
				getSuggestions: async (lines, _cursorLine, cursorCol) => {
					suggestionCalls += 1;
					const text = (lines[0] || "").slice(0, cursorCol);
					return {
						items: [{ value: "@main.ts", label: "main.ts" }],
						prefix: text,
					};
				},
				applyCompletion,
			};

			editor.setAutocompleteProvider(mockProvider);

			editor.handleInput("@");
			editor.handleInput("m");
			editor.handleInput("a");
			editor.handleInput("i");

			assert.strictEqual(suggestionCalls, 0);
			assert.strictEqual(editor.isShowingAutocomplete(), false);

			await new Promise((resolve) => setTimeout(resolve, 50));
			await flushAutocomplete();

			assert.strictEqual(suggestionCalls, 1);
			assert.strictEqual(editor.isShowingAutocomplete(), true);
		});

		it("re-queries the autocomplete picker when the cursor moves back into the command name", async () => {
			// Regression for earendil-works/pi#5496: arrowing left out of a slash
			// command's argument region must re-query the picker, not leave the
			// stale argument list showing. Before the fix, moveCursor() never
			// called updateAutocomplete(), so `/cmd ` (argument menu) + Left kept
			// displaying the arguments against a `/cmd` prefix — and a Tab there
			// would concatenate the stale suggestion onto the partial command name.
			const editor = new Editor(createTestTUI(), defaultEditorTheme);

			const mockProvider: AutocompleteProvider = {
				getSuggestions: async (lines, _cursorLine, cursorCol) => {
					const before = (lines[0] || "").slice(0, cursorCol);
					if (!before.startsWith("/")) return null;
					// Past the command name (a space before the cursor): offer arguments.
					if (before.includes(" ")) {
						return {
							items: [
								{ value: "repo", label: "repo" },
								{ value: "message", label: "message" },
								{ value: "help", label: "help" },
							],
							prefix: before.slice(before.indexOf(" ") + 1),
						};
					}
					// Inside the command name: offer the command name only.
					return { items: [{ value: "cmd", label: "cmd" }], prefix: before };
				},
				applyCompletion,
			};

			editor.setAutocompleteProvider(mockProvider);

			// Type `/cmd ` so the picker ends up showing the argument list.
			for (const ch of "/cmd ") {
				editor.handleInput(ch);
				await flushAutocomplete();
			}
			assert.strictEqual(editor.getText(), "/cmd ");
			assert.strictEqual(editor.isShowingAutocomplete(), true);
			const atArg = editor
				.render(80)
				.map((l) => stripVTControlCharacters(l))
				.join("\n");
			assert.ok(atArg.includes("repo"), "argument menu should be visible at `/cmd `");

			// Arrow Left back into the command name (`/cmd`).
			editor.handleInput("\x1b[D");
			await flushAutocomplete();

			// The picker must have re-queried: the stale argument items are gone
			// (replaced by the command-name suggestion, or the picker closed).
			const afterMove = editor
				.render(80)
				.map((l) => stripVTControlCharacters(l))
				.join("\n");
			assert.ok(!afterMove.includes("repo"), "stale argument menu must not survive the cursor move");
			assert.ok(!afterMove.includes("message"), "stale argument menu must not survive the cursor move");
		});

		it("debounces # autocomplete while typing", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let suggestionCalls = 0;

			const mockProvider: AutocompleteProvider = {
				getSuggestions: async (lines, _cursorLine, cursorCol) => {
					suggestionCalls += 1;
					const text = (lines[0] || "").slice(0, cursorCol);
					return {
						items: [{ value: "#2983", label: "#2983" }],
						prefix: text,
					};
				},
				applyCompletion,
			};

			editor.setAutocompleteProvider(mockProvider);

			editor.handleInput("#");
			editor.handleInput("2");
			editor.handleInput("9");
			editor.handleInput("8");

			assert.strictEqual(suggestionCalls, 0);
			assert.strictEqual(editor.isShowingAutocomplete(), false);

			await new Promise((resolve) => setTimeout(resolve, 50));
			await flushAutocomplete();

			assert.strictEqual(suggestionCalls, 1);
			assert.strictEqual(editor.isShowingAutocomplete(), true);
		});

		it("debounces custom triggerCharacters autocomplete while typing", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let suggestionCalls = 0;

			editor.setAutocompleteProvider({
				triggerCharacters: ["$"],
				getSuggestions: async (lines, _cursorLine, cursorCol) => {
					suggestionCalls += 1;
					const prefix = (lines[0] || "").slice(0, cursorCol);
					return { items: [{ value: "$skill-name", label: "skill-name" }], prefix };
				},
				applyCompletion,
			});

			editor.handleInput("$");
			editor.handleInput("s");
			editor.handleInput("k");

			assert.strictEqual(suggestionCalls, 0);
			await new Promise((resolve) => setTimeout(resolve, 50));
			await flushAutocomplete();

			assert.strictEqual(suggestionCalls, 1);
			assert.strictEqual(editor.isShowingAutocomplete(), true);
		});

		it("resets custom triggerCharacters when provider changes", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let suggestionCalls = 0;

			editor.setAutocompleteProvider({
				triggerCharacters: ["$"],
				getSuggestions: async () => ({ items: [{ value: "$skill-name", label: "skill-name" }], prefix: "$" }),
				applyCompletion,
			});
			editor.setAutocompleteProvider({
				getSuggestions: async () => {
					suggestionCalls += 1;
					return { items: [{ value: "$skill-name", label: "skill-name" }], prefix: "$" };
				},
				applyCompletion,
			});

			editor.handleInput("$");
			editor.handleInput("s");
			await new Promise((resolve) => setTimeout(resolve, 50));
			await flushAutocomplete();

			assert.strictEqual(suggestionCalls, 0);
			assert.strictEqual(editor.isShowingAutocomplete(), false);
		});

		it("closes the menu when the provider rejects a newer request (U09A-011)", async (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			editor.setAutocompleteProvider({
				getSuggestions: async (lines, cursorLine, cursorCol) => {
					if (lines[cursorLine]!.slice(0, cursorCol) !== "@a") throw new Error("provider failed");
					return {
						prefix: "@a",
						items: [
							{ value: "@alpha", label: "alpha" },
							{ value: "@apple", label: "apple" },
						],
					};
				},
				applyCompletion,
			});
			editor.handleInput("@");
			editor.handleInput("a");
			t.mock.timers.tick(20);
			await flushAutocomplete();
			assert.strictEqual(editor.isShowingAutocomplete(), true);

			editor.handleInput("b");
			t.mock.timers.tick(20);
			await flushAutocomplete();

			assert.strictEqual(editor.isShowingAutocomplete(), false);
			// A stale menu would apply "@alpha" over the old prefix "@a" and leave "@@alpha".
			editor.handleInput("\t");
			assert.strictEqual(editor.getText(), "@ab");
		});

		it("aborts active @ autocomplete when typing continues", async () => {
			const editor = new Editor(createTestTUI(), defaultEditorTheme);
			let aborts = 0;

			const mockProvider: AutocompleteProvider = {
				getSuggestions: async (_lines, _cursorLine, _cursorCol, options) => {
					return await new Promise((resolve) => {
						const timeout = setTimeout(() => {
							resolve({ items: [{ value: "@main.ts", label: "main.ts" }], prefix: "@main" });
						}, 500);
						options.signal.addEventListener(
							"abort",
							() => {
								aborts += 1;
								clearTimeout(timeout);
								resolve(null);
							},
							{ once: true },
						);
					});
				},
				applyCompletion,
			};

			editor.setAutocompleteProvider(mockProvider);

			editor.handleInput("@");
			editor.handleInput("m");
			editor.handleInput("a");
			editor.handleInput("i");
			await new Promise((resolve) => setTimeout(resolve, 250));
			editor.handleInput("n");
			await new Promise((resolve) => setTimeout(resolve, 50));

			assert.strictEqual(aborts, 1);
		});
	});
});
