// Achado 07 (A-07): question arguments fixed before the schema check (JSON-string lists, stray carriage returns),
// option previews beside or under the options, free text in multi-select, and the collapsed one-line dialog.
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionContext } from "../../../src/core/extensions/types.ts";
import { normalizeLineTerminators, prepareQuestionArguments } from "../../../src/core/question/normalize.ts";
import { type SelectState, selectKey } from "../../../src/extensions/_shared/ui/question-nav.ts";
import { parseAskUserQuestionTimeout } from "../../../src/extensions/question/ask.ts";
import { askViaDialogs, askViaOverlay } from "../../../src/extensions/question/overlay.ts";
import {
	type DisplayOption,
	matchMultiSelectIndices,
	readSelectedIndices,
	shortHeader,
} from "../../../src/extensions/question/types.ts";
import { buildQuestionLines, previewLayout } from "../../../src/extensions/question/view.ts";
import { type Factory, fakeCtx, fakeEditor, fakeKb, other, stripTags, tagTheme } from "./question-fixtures.ts";

describe("prepareQuestionArguments", () => {
	it("decodes JSON-string lists and normalizes line terminators everywhere", () => {
		const raw = {
			question: "Which\r\none?\r",
			options: JSON.stringify([{ label: "a\rb", description: "x\r\ny" }, { label: "c" }]),
			questions: JSON.stringify([{ question: "q\r", options: '[{"label":"z"},{"label":"w"}]' }]),
		};
		expect(prepareQuestionArguments(raw)).toEqual({
			question: "Which\none?",
			options: [{ label: "ab", description: "x\ny" }, { label: "c" }],
			questions: [{ question: "q", options: [{ label: "z" }, { label: "w" }] }],
		});
	});

	it("leaves values it cannot repair for the schema to reject", () => {
		expect(prepareQuestionArguments(null)).toBeNull();
		expect(prepareQuestionArguments(["x"])).toEqual(["x"]);
		expect(prepareQuestionArguments({ options: "not json" })).toEqual({ options: ["not json"] });
		expect(prepareQuestionArguments({ options: '{"label":"a"}' })).toEqual({ options: ['{"label":"a"}'] });
		expect(prepareQuestionArguments({ options: 3 })).toEqual({ options: [3] });
		expect(normalizeLineTerminators("a\r\nb\rc")).toBe("a\nbc");
	});
});

describe("option previews", () => {
	const options: DisplayOption[] = [
		{ label: "tabs", preview: "```ts\nconst a = 1;\n```" },
		{ label: "spaces", preview: "two\nlines\nmore" },
	];
	const lines = (width: number, optionIndex = 0) =>
		stripTags(
			buildQuestionLines({
				width,
				question: "Indent?",
				options,
				optionIndex,
				editMode: false,
				multiSelect: false,
				checked: [false, false],
				editor: fakeEditor,
				theme: tagTheme,
			}),
		);

	it("places the focused preview beside the options from 100 columns and under them below that", () => {
		expect(previewLayout(120, options)).toBe("side-by-side");
		expect(previewLayout(80, options)).toBe("stacked");
		expect(previewLayout(120, [{ label: "x" }])).toBeUndefined();
		const wide = lines(120);
		expect(wide).toMatch(/1 {2}tabs.* │ ```ts/);
		expect(lines(80)).toContain("─── preview");
		expect(lines(120, 1)).toContain(" │ lines");
	});

	it("keeps the panel as tall as the tallest preview, so moving does not resize the dialog", () => {
		expect(lines(80, 0).split("\n")).toHaveLength(lines(80, 1).split("\n").length);
	});
});

describe("multi-select free text", () => {
	const options: DisplayOption[] = [{ label: "a" }, { label: "b" }, other, { label: "Chat", isChat: true }];
	const state = (): SelectState => ({
		index: 0,
		checked: [false, false, false, false],
		expanded: false,
		mode: "select",
		exit: 0,
	});

	it("opens the editor from the free-text row and never checks it", () => {
		const st = state();
		st.index = 2;
		expect(selectKey(" ", st, options, true)).toBeUndefined();
		expect(selectKey("\r", st, options, true)).toEqual({ kind: "edit", edit: "free" });
		expect(selectKey("o", state(), options, true)).toEqual({ kind: "edit", edit: "free" });
		const all = state();
		selectKey("a", all, options, true);
		expect(all.checked).toEqual([true, true, false, false]);
		selectKey("i", all, options, true);
		expect(all.checked).toEqual([false, false, false, false]);
		st.index = 2;
		expect(selectKey("n", st, options, true)).toBeUndefined();
	});

	it("answers with the checked options plus the typed text", async () => {
		let component: ReturnType<Factory> | undefined;
		const ctx = fakeCtx(
			(f: Factory) =>
				new Promise((resolve) => {
					component = f({ requestRender() {}, terminal: { rows: 24, columns: 80 } }, tagTheme, fakeKb, resolve);
				}),
		);
		const answer = askViaOverlay(
			{ question: "Which?", options: options.slice(0, 2), multiSelect: true },
			ctx,
			options.slice(0, 3),
			true,
		);
		for (const key of [" ", "o", "x", "y", "z", "\r"]) component?.handleInput(key);
		const value = await answer;
		expect(value).toEqual({ answer: "a, xyz", wasCustom: true });
		expect(readSelectedIndices(value)).toEqual([0]);
	});
});

describe("collapsed dialog", () => {
	it("collapses to one line with alt+q, keeps the draft, ignores other keys and expands again", async () => {
		let component: ReturnType<Factory> | undefined;
		const ctx = fakeCtx(
			(f: Factory) =>
				new Promise((resolve) => {
					component = f({ requestRender() {}, terminal: { rows: 24, columns: 80 } }, tagTheme, fakeKb, resolve);
				}),
		);
		const answer = askViaOverlay(
			{ question: "Which one?", options: [{ label: "a" }, { label: "b" }] },
			ctx,
			[{ label: "a" }, { label: "b" }, other],
			false,
		);
		component?.handleInput("o");
		component?.handleInput("h");
		component?.handleInput("\u001bq");
		const collapsed = stripTags(component?.render(80) ?? []);
		expect(collapsed.split("\n")).toHaveLength(2);
		expect(collapsed).toContain("Which one? · alt+q expande");
		component?.handleInput("\r");
		component?.handleInput("\u001bq");
		component?.handleInput("i");
		component?.handleInput("\r");
		expect(await answer).toEqual({ answer: "hi", wasCustom: true });
	});
});

describe("question hardening regressions", () => {
	it("rejects zero and overflowing values in parseAskUserQuestionTimeout", () => {
		expect(parseAskUserQuestionTimeout("0s")).toBeUndefined();
		expect(parseAskUserQuestionTimeout("0m")).toBeUndefined();
		expect(parseAskUserQuestionTimeout("999999999999999999999s")).toBeUndefined();
		expect(parseAskUserQuestionTimeout("60s")).toBe(60_000);
		expect(parseAskUserQuestionTimeout("5m")).toBe(300_000);
	});

	it("matches multi-select indices with empty leading label and avoids exponential backtracking", () => {
		expect([...matchMultiSelectIndices(["", "beta"], ", beta")]).toEqual([0, 1]);
		const repeated = Array.from({ length: 30 }, () => "a");
		const nonMatching = `${"a, ".repeat(29)}b`;
		const start = Date.now();
		const result = matchMultiSelectIndices(repeated, nonMatching);
		expect(Date.now() - start).toBeLessThan(200);
		expect(result.size).toBe(30);
	});

	it("cancels askViaOverlay on abort signal and keeps finish idempotent", async () => {
		const alreadyAborted = new AbortController();
		alreadyAborted.abort();
		const customNeverCalled = vi.fn();
		const ctxAborted = fakeCtx(customNeverCalled);
		const immediate = await askViaOverlay(
			{ question: "Q?", options: [{ label: "a" }, { label: "b" }] },
			ctxAborted,
			[{ label: "a" }, { label: "b" }],
			false,
			undefined,
			undefined,
			undefined,
			alreadyAborted.signal,
		);
		expect(immediate).toBeNull();
		expect(customNeverCalled).not.toHaveBeenCalled();

		const controller = new AbortController();
		let component: ReturnType<Factory> | undefined;
		const doneSpy = vi.fn();
		const renderSpy = vi.fn();
		const ctx = fakeCtx(
			(f: Factory) =>
				new Promise((resolve) => {
					component = f(
						{ requestRender: renderSpy, terminal: { rows: 24, columns: 80 } },
						tagTheme,
						fakeKb,
						(value) => {
							doneSpy(value);
							resolve(value);
						},
					);
				}),
		);
		const pending = askViaOverlay(
			{ question: "Q?", options: [{ label: "a" }, { label: "b" }] },
			ctx,
			[{ label: "a" }, { label: "b" }],
			false,
			undefined,
			undefined,
			undefined,
			controller.signal,
		);
		controller.abort();
		expect(await pending).toBeNull();
		const rendersAfterClose = renderSpy.mock.calls.length;
		component?.handleInput("\r");
		expect(doneSpy).toHaveBeenCalledTimes(1);
		expect(renderSpy.mock.calls.length).toBe(rendersAfterClose);
	});

	it("clamps out-of-range batch.initial.index and cancels askViaDialogs on abort", async () => {
		let component: ReturnType<Factory> | undefined;
		const ctx = fakeCtx(
			(f: Factory) =>
				new Promise((resolve) => {
					component = f({ requestRender() {}, terminal: { rows: 24, columns: 80 } }, tagTheme, fakeKb, resolve);
				}),
		);
		const pending = askViaOverlay(
			{ question: "Q?", options: [{ label: "a" }, { label: "b" }] },
			ctx,
			[{ label: "a" }, { label: "b" }],
			false,
			undefined,
			undefined,
			{
				tabs: [{ label: "Q", status: "done" }],
				current: 0,
				answered: 1,
				initial: { answer: "ghost", wasCustom: false, index: 99 },
			},
		);
		component?.handleInput("n");
		component?.handleInput("x");
		component?.handleInput("\r");
		expect(await pending).toEqual({ answer: "a", wasCustom: false, index: 1, note: "x" });

		const abort = new AbortController();
		const dialogCtx = {
			hasUI: true,
			mode: "rpc",
			ui: {
				select: () => new Promise<string | undefined>(() => {}),
				input: () => new Promise<string | undefined>(() => {}),
			},
		} as unknown as ExtensionContext;
		const dialogPromise = askViaDialogs(
			{ question: "Q?", options: [{ label: "a" }] },
			dialogCtx,
			[{ label: "a" }],
			false,
			abort.signal,
		);
		abort.abort();
		expect(await dialogPromise).toBeNull();
	});

	it("does not throw RangeError in buildQuestionLines for zero or negative widths", () => {
		for (const width of [0, -5]) {
			expect(() =>
				buildQuestionLines({
					width,
					question: "Q?",
					options: [{ label: "a", description: "desc", preview: "prev" }],
					optionIndex: 0,
					editMode: true,
					multiSelect: false,
					checked: [false],
					editor: fakeEditor,
					theme: tagTheme,
				}),
			).not.toThrow();
			expect(() =>
				buildQuestionLines({
					width,
					question: "Q?",
					options: [],
					optionIndex: 0,
					editMode: false,
					multiSelect: false,
					checked: [],
					editor: fakeEditor,
					theme: tagTheme,
					collapsed: { key: "alt+q" },
				}),
			).not.toThrow();
		}
	});
});

describe("question property tests", () => {
	it("matchMultiSelectIndices round-trips arbitrary non-empty subsets of labels", () => {
		fc.assert(
			fc.property(
				fc.array(fc.string({ minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 10 }),
				fc.array(fc.boolean(), { minLength: 1, maxLength: 10 }),
				(labels, picks) => {
					const chosen = labels.flatMap((_, i) => (picks[i] ? [i] : []));
					if (chosen.length === 0) return;
					const raw = chosen.map((i) => labels[i]).join(", ");
					const matched = [...matchMultiSelectIndices(labels, raw)].sort((a, b) => a - b);
					expect(matched.every((i) => i >= 0 && i < labels.length)).toBe(true);
					expect(matched.map((i) => labels[i]).join(", ")).toBe(raw);
				},
			),
		);
	});

	it("parseAskUserQuestionTimeout returns undefined or a bounded positive integer", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 30 }), (input) => {
				const parsed = parseAskUserQuestionTimeout(input);
				if (parsed !== undefined) {
					expect(Number.isInteger(parsed)).toBe(true);
					expect(parsed).toBeGreaterThan(0);
					expect(parsed).toBeLessThanOrEqual(2_147_483_647);
				}
			}),
		);
	});

	it("shortHeader caps length at 12 and preserves prefix", () => {
		fc.assert(
			fc.property(fc.option(fc.string({ maxLength: 40 }), { nil: undefined }), (header) => {
				const result = shortHeader(header);
				if (header === undefined) {
					expect(result).toBeUndefined();
				} else {
					expect(result).toBeDefined();
					expect(result?.length ?? 0).toBeLessThanOrEqual(12);
					expect(header.startsWith(result ?? "")).toBe(true);
				}
			}),
		);
	});
});
