// `/goal --max-idle-turns N`: a goal turn that only looked around (read, search, list, lookups) or only talked made no
// progress; N such turns in a row pause the goal instead of spending more turns going in circles.

/** Tools that only inspect: calling them is not progress toward the goal. */
const INSPECTION = /^(?:read|grep|find|ls|lsp_\w+|tool_search|web_fetch|web_search|todo|question|memory)$/;

/** Whether the run's messages called any tool that changes or verifies something (edit, write, bash, subagent...). */
export function turnMadeProgress(messages: readonly { role?: string; content?: unknown }[]): boolean {
	for (const message of messages) {
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (
				typeof block === "object" &&
				block !== null &&
				"type" in block &&
				block.type === "toolCall" &&
				"name" in block &&
				typeof block.name === "string" &&
				!INSPECTION.test(block.name)
			) {
				return true;
			}
		}
	}
	return false;
}
