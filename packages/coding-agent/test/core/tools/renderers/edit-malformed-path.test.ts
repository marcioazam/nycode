import { beforeAll, describe, expect, it } from "vitest";
import type { ToolRenderContext } from "../../../../src/core/extensions/types.ts";
import { type EditRenderState, editRenderers } from "../../../../src/core/tools/renderers/edit.ts";
import { theme } from "../../../../src/modes/interactive/theme/instance/theme-instance.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../src/text/ansi.ts";

function createRenderContext(
	args: { path: string; oldText: string; newText: string },
	state: EditRenderState,
	onInvalidate: () => void,
): ToolRenderContext<EditRenderState, typeof args> {
	return {
		args,
		toolCallId: "edit-call-1",
		invalidate: onInvalidate,
		lastComponent: state.callComponent,
		state,
		cwd: process.cwd(),
		executionStarted: false,
		argsComplete: true,
		isPartial: false,
		expanded: false,
		showImages: false,
		isError: false,
		durationMs: undefined,
		outputPad: 1,
		keyText: () => "",
		keyHint: (_key, description) => description,
	};
}

describe("edit renderer malformed file: preview paths", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it.each([
		["file://%", /Invalid URL/i],
		["file://host/tmp/x", /localhost|host/i],
	])("captures preview rejection for %s without emitting an unhandledRejection", async (malformedPath, expectedError) => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => {
			unhandled.push(reason);
		};
		process.on("unhandledRejection", onUnhandled);
		try {
			const args = { path: malformedPath, oldText: "a", newText: "b" };
			const state: EditRenderState = {};
			let invalidated = 0;
			const context = createRenderContext(args, state, () => {
				invalidated++;
			});

			editRenderers.renderCall?.(args, theme, context);
			await new Promise((resolve) => setTimeout(resolve, 20));

			expect(unhandled).toEqual([]);
			expect(invalidated).toBeGreaterThan(0);

			const rerendered = editRenderers.renderCall?.(args, theme, {
				...context,
				lastComponent: state.callComponent,
			});
			const text = stripAnsi((rerendered?.render(120) ?? []).join("\n"));
			expect(text).toMatch(expectedError);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});
});
