// What fills the context window, by category: the system prompt split into its base, project instruction files and
// skills; declared tools by origin (built-in, MCP, extensions); messages split into user, assistant text, thinking and
// tool calls with their results; plus the reserve compaction keeps free. Estimates at 4 characters per token.
import type { AgentMessage } from "@nycode/agent-core";
import { estimateTokens } from "../compaction/estimation/message-tokens.ts";
import type { ToolInfo } from "../extensions/types.ts";
import { isMcpToolName } from "../mcp/mcp-servers.ts";

export type ContextCategoryId =
	| "system-base"
	| "project-docs"
	| "capabilities"
	| "tools-builtin"
	| "tools-mcp"
	| "tools-extension"
	| "messages-user"
	| "messages-assistant"
	| "thinking"
	| "tool-io"
	| "compaction-reserve";

/** One category's estimated size. */
export interface CategoryUsage {
	readonly id: ContextCategoryId;
	readonly label: string;
	readonly tokens: number;
}

/** The label each category is shown with, in display order. */
export const CATEGORY_LABELS: Readonly<Record<ContextCategoryId, string>> = {
	"system-base": "System",
	"project-docs": "Project docs",
	capabilities: "Skills",
	"tools-builtin": "Tools (built-in)",
	"tools-mcp": "Tools (MCP)",
	"tools-extension": "Tools (extensions)",
	"messages-user": "User messages",
	"messages-assistant": "Assistant",
	thinking: "Thinking",
	"tool-io": "Tool I/O",
	"compaction-reserve": "Compaction reserve",
};

const PROJECT_DOCS_RE = /<project_instructions\b[\s\S]*?<\/project_instructions>/g;
const SKILLS_RE = /<available_skills>[\s\S]*?<\/available_skills>/;
const toTokens = (chars: number): number => Math.ceil(chars / 4);

/** The categories of the current context, in display order. */
export function contextCategories(
	systemPrompt: string,
	tools: ReadonlyArray<Pick<ToolInfo, "name" | "description" | "parameters" | "sourceInfo">>,
	activeToolNames: readonly string[],
	messages: readonly AgentMessage[],
	reserveTokens: number,
): CategoryUsage[] {
	const tokens = new Map<ContextCategoryId, number>();
	const add = (id: ContextCategoryId, n: number) => tokens.set(id, (tokens.get(id) ?? 0) + n);

	const docsChars = [...systemPrompt.matchAll(PROJECT_DOCS_RE)].reduce((n, m) => n + m[0].length, 0);
	const skillsChars = SKILLS_RE.exec(systemPrompt)?.[0].length ?? 0;
	add("project-docs", toTokens(docsChars));
	add("capabilities", toTokens(skillsChars));
	add("system-base", toTokens(Math.max(0, systemPrompt.length - docsChars - skillsChars)));

	const active = new Set(activeToolNames);
	for (const tool of tools) {
		if (!active.has(tool.name)) continue;
		const chars = tool.name.length + (tool.description?.length ?? 0) + JSON.stringify(tool.parameters ?? {}).length;
		add(toolCategory(tool), toTokens(chars));
	}

	for (const message of messages) addMessage(message, add);
	add("compaction-reserve", reserveTokens);
	return (Object.keys(CATEGORY_LABELS) as ContextCategoryId[]).map((id) => ({
		id,
		label: CATEGORY_LABELS[id],
		tokens: tokens.get(id) ?? 0,
	}));
}

/** The tokens the context holds: every category but the compaction reserve, which is free space kept back. */
export function usedTokens(categories: readonly CategoryUsage[]): number {
	return categories.reduce((n, c) => (c.id === "compaction-reserve" ? n : n + c.tokens), 0);
}

function toolCategory(tool: Pick<ToolInfo, "name" | "sourceInfo">): ContextCategoryId {
	if (isMcpToolName(tool.name)) return "tools-mcp";
	return tool.sourceInfo.source === "builtin" ? "tools-builtin" : "tools-extension";
}

function addMessage(message: AgentMessage, add: (id: ContextCategoryId, n: number) => void): void {
	if (message.role === "system") return; // already counted as the system prompt and tool definitions
	if (message.role === "toolResult" || message.role === "bashExecution") {
		add("tool-io", estimateTokens(message));
		return;
	}
	if (message.role !== "assistant") {
		add("messages-user", estimateTokens(message));
		return;
	}
	for (const block of message.content) {
		if (block.type === "text") add("messages-assistant", toTokens(block.text.length));
		else if (block.type === "thinking") add("thinking", toTokens(block.thinking.length));
		else if (block.type === "toolCall")
			add("tool-io", toTokens(block.name.length + JSON.stringify(block.arguments ?? {}).length));
	}
}
