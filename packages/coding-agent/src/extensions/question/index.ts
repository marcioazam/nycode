/**
 * Question Tool - a question with options, single- or multi-select.
 * Full custom UI: options list + inline editor for "Type something..." (single-select
 * only), or space-toggled checkboxes when `multiSelect` is set. An optional `header`
 * labels the question. Escape cancels from anywhere (the exit menu once a batch has answers), as does Enter on a blank
 * answer field; a "Chat about this" row ends the call with Claude Code's clarify text.
 * Several questions per call are a batch: tabs, back/forward, a final review (_shared/ui/question-nav.ts).
 * On the TUI each question is also offered to a remote responder over nycode.events
 * (REMOTE_QUESTION_CHANNEL); the first answer, local or remote, wins.
 */

import { Text } from "@nycode/tui";
import type { Static } from "typebox";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { isBypassOn } from "../../core/permissions/bypass-state.ts";
import { prepareQuestionArguments } from "../../core/question/normalize.ts";
import { askReview, runBatch } from "../_shared/ui/question-nav.ts";
import { askOne } from "./ask.ts";
import { type QuestionDetails, QuestionParams, type QuestionSpec, questionList, shortHeader } from "./types.ts";
import { blocks, questionGlyph } from "./view.ts";

const BYPASS_TEXT =
	"Bypass is on: the user is not asked. Decide yourself (the recommended option, else the safest one), state the choice in your reply and continue.";

export default function questionExtension(nycode: ExtensionAPI) {
	nycode.registerTool({
		name: "question",
		label: "Question",
		description:
			'Ask the user a question and let them pick from options. Use when you need user input to proceed. Pass question and options, for example {"question": "Which one?", "options": [{"label": "alpha"}, {"label": "beta"}]}. To ask 2-4 questions at once, pass questions instead, with the same fields per entry.',
		parameters: QuestionParams,
		// Wire input: lists sent as JSON strings and stray carriage returns are fixed before the schema check.
		prepareArguments: (args) => prepareQuestionArguments(args) as Static<typeof QuestionParams>,
		// The host shows a custom dialog in one editor slot, so two questions running in
		// parallel leave the first unanswerable and the run unable to finish.
		executionMode: "sequential",

		async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
			const specs = questionList(rawParams as Partial<QuestionSpec> & { questions?: QuestionSpec[] });
			if (specs.length === 0) {
				return {
					content: [{ type: "text", text: "Error: No question provided" }],
					details: { question: "", options: [], answer: null } as QuestionDetails,
				};
			}
			// Bypass: nobody is asked; every question is delegated back to the model.
			if (isBypassOn()) {
				const list: QuestionDetails[] = specs.map((s) => ({
					question: s.question,
					options: s.options.map((o) => o.label),
					answer: "",
					delegated: true,
					...(s.header ? { header: shortHeader(s.header) } : {}),
				}));
				const first = list[0];
				return {
					content: [{ type: "text", text: BYPASS_TEXT }],
					details: (list.length === 1 && first ? first : { ...first, questions: list }) as QuestionDetails,
				};
			}
			const firstSpec = specs[0];
			if (specs.length === 1 && firstSpec) {
				const { content, details } = await askOne(firstSpec, ctx, nycode.events, signal);
				return { content, details };
			}

			// Several questions: tabs with back/forward, a final review; every way out (skip, Esc, discard) is told to the model.
			const batch = await runBatch(specs, {
				ask: async (i, b) => {
					const spec = specs[i];
					if (!spec) throw new Error(`Invalid question index: ${i}`);
					const r = await askOne(spec, ctx, nycode.events, signal, b);
					const firstContent = r.content[0];
					return {
						text: firstContent ? firstContent.text : "",
						raw: r.raw,
						details: r.details as unknown as Record<string, unknown>,
					};
				},
				review: (rows, tabs) => askReview(ctx, rows, tabs, questionGlyph()),
				blank: (i) => {
					const spec = specs[i];
					return {
						question: spec?.question ?? "",
						options: spec ? spec.options.map((o) => o.label) : [],
						answer: null,
						pending: true,
						...(spec?.header ? { header: shortHeader(spec.header) } : {}),
						...(spec?.multiSelect ? { multiSelect: true } : {}),
					};
				},
				aborted: () => signal?.aborted === true,
			});
			const firstDetail = batch.details[0];
			return {
				content: [{ type: "text", text: batch.text }],
				details: { ...(firstDetail ?? {}), questions: batch.details } as unknown as QuestionDetails,
			};
		},

		// The overlay already shows the question while it waits, so the call draws nothing (drawing it too
		// duplicated the question on screen); the block enters the chat once, with the answer, from the result.
		renderCall() {
			return new Text("", 0, 0);
		},
		renderResult(result, options, theme, context) {
			const details = result.details as (QuestionDetails & { questions?: QuestionDetails[] }) | undefined;
			if (!details) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "", 0, 0);
			}
			const list = details.questions && details.questions.length > 0 ? details.questions : [details];
			return blocks(
				list.map((d) => ({
					question: d.question,
					header: d.header,
					labels: d.options,
					multiSelect: d.multiSelect,
					answer: d.answer,
					wasCustom: d.wasCustom,
					timedOut: d.timedOut,
					skipped: d.skipped,
					delegated: d.delegated,
					note: d.note,
					pending: d.pending,
					chat: d.chat,
					selectedIndices: d.selectedIndices,
				})),
				theme,
				options?.expanded === true,
				(context as { keyText?: (id: string) => string } | undefined)?.keyText?.("app.tools.expand") || "ctrl+o",
			);
		},
	});
}
