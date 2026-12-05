import { describe, expect, test } from "vitest";
import { convertResponsesMessages } from "../../../src/api/openai/responses/convert-messages.ts";
import type { Message } from "../../../src/types/messages.ts";
import type { Model } from "../../../src/types/model-types.ts";
import { getSystemMessageText, renderSystemMessageUpdate } from "../../../src/utils/text/text.ts";
import { collapseSystemMessages, getCurrentSystemMessage, normalizeContext } from "../../../src/utils/transcript.ts";

const note = "The instructions from /p/AGENTS.md changed. Here's the diff:\n@@ -1,1 +1,1 @@\n-a\n+b";

function messages(withNote: boolean): Message[] {
	return [
		{ role: "system", content: "base", sections: { project_context: "<ctx>a</ctx>", cwd: "<cwd/>" }, timestamp: 1 },
		{ role: "user", content: "hi", timestamp: 2 },
		{
			role: "system",
			content: "",
			sections: { project_context: "<ctx>b</ctx>" },
			...(withNote ? { sectionUpdates: { project_context: note } } : {}),
			timestamp: 3,
		},
		{ role: "user", content: "again", timestamp: 4 },
	];
}

describe("SystemMessage.sectionUpdates", () => {
	test("replay rebuilds the same prompt with and without notes", () => {
		const plain = normalizeContext({ messages: messages(false) });
		const noted = normalizeContext({ messages: messages(true) });
		expect(getCurrentSystemMessage(noted.messages)).toEqual(getCurrentSystemMessage(plain.messages));
		expect(getCurrentSystemMessage(noted.messages)?.sections).toEqual({
			project_context: "<ctx>b</ctx>",
			cwd: "<cwd/>",
		});
		expect(collapseSystemMessages(noted).messages[0]).toEqual(collapseSystemMessages(plain).messages[0]);
	});

	test("the full text of a message ignores its notes", () => {
		const update = messages(true)[2];
		if (update?.role !== "system") throw new Error("expected system message");
		expect(getSystemMessageText(update)).toBe("<ctx>b</ctx>");
	});

	test("an update message sends the note instead of the section text", () => {
		const update = messages(true)[2];
		if (update?.role !== "system") throw new Error("expected system message");
		const text = renderSystemMessageUpdate(update);
		expect(text).toContain(note);
		expect(text).toContain('"project_context"');
		expect(text).not.toContain("<ctx>b</ctx>");
	});

	test("without a note the update keeps the section text", () => {
		const update = messages(false)[2];
		if (update?.role !== "system") throw new Error("expected system message");
		expect(renderSystemMessageUpdate(update)).toBe(
			'Updated system prompt section "project_context":\n\n<ctx>b</ctx>',
		);
	});

	test("a removal and a section without a note keep their usual text", () => {
		const text = renderSystemMessageUpdate({
			role: "system",
			content: "",
			sections: { a: null, b: "<b/>", c: "<c/>" },
			sectionUpdates: { c: "note c", a: "ignored" },
			timestamp: 1,
		});
		expect(text).toContain('Removed system prompt section "a".');
		expect(text).toContain('Updated system prompt section "b":\n\n<b/>');
		expect(text).toContain("note c");
		expect(text).not.toContain("<c/>");
		expect(text).not.toContain("ignored");
	});

	test("a note without a section of that name is never sent", () => {
		expect(
			renderSystemMessageUpdate({ role: "system", content: "", sectionUpdates: { x: "stray" }, timestamp: 1 }),
		).toBe("");
	});

	test("the Responses adapter sends the note mid-conversation and the full prompt on the leading message", () => {
		const model: Model<"openai-responses"> = {
			id: "gpt-5",
			name: "gpt-5",
			api: "openai-responses",
			provider: "openai",
			baseUrl: "https://api.openai.com/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1000,
			maxTokens: 100,
		};
		const input = convertResponsesMessages(
			model,
			normalizeContext({ messages: messages(true) }),
			new Set(["openai"]),
			{
				supportsMidConvoSystemMessages: true,
			},
		);
		const texts = input.flatMap((item) => ("role" in item && item.role === "system" ? [String(item.content)] : []));
		expect(texts).toHaveLength(2);
		expect(texts[0]).toBe("base\n\n<ctx>a</ctx>\n\n<cwd/>");
		expect(texts[1]).toContain(note);
		expect(texts[1]).not.toContain("<ctx>b</ctx>");
	});
});
