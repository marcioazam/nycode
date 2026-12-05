import { Text } from "@nycode/tui";
import { describe, expect, test } from "vitest";
import type {
	MarkdownTransformContext,
	MessageRenderer,
	MessageRenderOptions,
} from "../../../../../src/core/extensions/types.ts";
import type { CustomMessage } from "../../../../../src/core/session/messages.ts";
import { CustomMessageComponent } from "../../../../../src/modes/interactive/components/messages/custom-message.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";

describe("CustomMessageComponent", () => {
	test("provides output padding to custom renderers and updates it", () => {
		initTheme("dark");
		const optionsSeen: MessageRenderOptions[] = [];
		const renderer: MessageRenderer = (_message, options) => {
			optionsSeen.push(options);
			return new Text("custom", options.outputPad, 0);
		};
		const message: CustomMessage = {
			role: "custom",
			customType: "test",
			content: "custom",
			display: true,
			timestamp: Date.now(),
		};
		const component = new CustomMessageComponent(message, renderer, undefined, 1);

		expect(optionsSeen).toMatchObject([{ expanded: false, outputPad: 1 }]);
		expect(
			component
				.render(40)
				.map(stripAnsi)
				.some((line) => line.startsWith(" custom")),
		).toBe(true);

		component.setOutputPad(0);

		expect(optionsSeen.at(-1)).toMatchObject({ expanded: false, outputPad: 0 });
		expect(
			component
				.render(40)
				.map(stripAnsi)
				.some((line) => line.startsWith("custom")),
		).toBe(true);
	});

	test("runs Markdown transformers on default-rendered content", () => {
		initTheme("dark");
		const contexts: MarkdownTransformContext[] = [];
		const message: CustomMessage = {
			role: "custom",
			customType: "test",
			content: "original",
			display: true,
			timestamp: Date.now(),
		};
		const component = new CustomMessageComponent(
			message,
			undefined,
			undefined,
			1,
			[
				(markdown, context) => {
					contexts.push(context);
					return markdown.replace("original", "transformed");
				},
			],
			"entry-1",
			"2025-01-15T10:30:00.000Z",
		);

		const rendered = component.render(40).map(stripAnsi).join("\n");
		expect(rendered).toContain("transformed");
		expect(rendered).not.toContain("original");
		expect(contexts[0]).toMatchObject({
			messageType: "custom",
			isStreaming: false,
			messageId: "entry-1",
			timestamp: "2025-01-15T10:30:00.000Z",
		});
	});

	// Like CustomEntryComponent: a renderer that throws falls back to the default rendering and says why.
	test("shows the default rendering and the renderer's error when the renderer throws", () => {
		initTheme("dark");
		const renderer: MessageRenderer = () => {
			throw new Error("boom");
		};
		const message: CustomMessage = {
			role: "custom",
			customType: "status",
			content: "fallback text",
			display: true,
			timestamp: Date.now(),
		};
		const output = new CustomMessageComponent(message, renderer).render(80).map(stripAnsi).join("\n");
		expect(output).toContain("fallback text");
		expect(output).toContain("[status] renderer failed: boom");
	});
});
