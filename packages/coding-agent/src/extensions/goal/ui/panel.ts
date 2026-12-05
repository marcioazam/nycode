/** UI helpers for the /goal status panel and transcript message renderer. */

import { Text, truncateToWidth, wrapTextWithAnsi } from "@nycode/tui";
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import { GOAL_MESSAGE } from "../../../core/goal/result.ts";
import type { Theme } from "../../../modes/interactive/theme/theme.ts";
import {
	type GoalMessageDetails,
	type GoalPanelState,
	type GoalStyle,
	goalMessageLines,
	goalPanelLines,
} from "../../_shared/goal/goal-ui.ts";

export function styleOf(theme: Theme): GoalStyle {
	return {
		accent: (s) => theme.fg("accent", s),
		success: (s) => theme.fg("success", s),
		error: (s) => theme.fg("error", s),
		warning: (s) => theme.fg("warning", s),
		dim: (s) => theme.fg("dim", s),
		bold: (s) => theme.bold(s),
	};
}

export async function showGoalPanel(ctx: ExtensionContext, state: GoalPanelState): Promise<void> {
	await ctx.ui.custom<void>((_tui, theme, keybindings, done) => ({
		render(width: number): string[] {
			const rule = theme.fg("borderMuted", "─".repeat(width));
			const body = goalPanelLines(state, styleOf(theme))
				.flatMap((line) => (line === "" ? [""] : wrapTextWithAnsi(line, Math.max(1, width - 2))))
				.map((line) => truncateToWidth(` ${line}`, width));
			return [rule, ...body, rule];
		},
		handleInput(data: string): void {
			if (keybindings.matches(data, "tui.select.cancel") || keybindings.matches(data, "tui.select.confirm")) done();
		},
		invalidate(): void {},
	}));
}

export function registerGoalMessageRenderer(nycode: ExtensionAPI): void {
	nycode.registerMessageRenderer<GoalMessageDetails>(GOAL_MESSAGE, (message, options, theme) => {
		const content =
			typeof message.content === "string"
				? message.content
				: message.content.map((c) => (c.type === "text" ? c.text : "")).join("");
		const lines = goalMessageLines(
			content,
			message.details,
			options.expanded,
			styleOf(theme),
			options.keyHint("app.tools.expand", "expandir"),
		);
		return new Text(lines.join("\n"), options.outputPad, 0);
	});
}
