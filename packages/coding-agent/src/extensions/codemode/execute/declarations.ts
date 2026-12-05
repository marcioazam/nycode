/**
 * The codemode tool's identity and how scripts see the tools they call: the declarations the
 * sandbox executor exposes and the tool definition renders in the model-facing description.
 * Lives below both (`execute/` leaf) so the executor never imports the tool definition at runtime.
 */

import { join } from "node:path";
import type { AgentTool } from "@nycode/agent-core";
import type { CodemodeJsonSchema, CodemodeTool } from "@nycode/codemode";
import { getDocsPath } from "../../../config.ts";

export const CODEMODE_TOOL_NAME = "codemode";

/** The reference for scripts: globals, tool results, `store()`, the `models` API, and limits. */
export const CODEMODE_DOCS_PATH = join(getDocsPath(), "codemode.md");

/**
 * What a script sees of a tool: its description followed by its prompt guidelines, which the system
 * prompt only has for declared tools. Tools without an output schema resolve to their text output.
 */
export type CodemodeToolDescriptor = Pick<AgentTool, "name" | "description" | "parameters" | "outputSchema">;

const TEXT_OUTPUT_SCHEMA: CodemodeJsonSchema = { type: "string" };

export function toCodemodeDeclaration(
	tool: CodemodeToolDescriptor,
	guidelines: readonly string[] = [],
): Omit<CodemodeTool, "execute"> {
	const bullets = guidelines.flatMap((guideline) => (guideline.trim() ? [`- ${guideline.trim()}`] : []));
	return {
		name: tool.name,
		description: bullets.length > 0 ? `${tool.description.trim()}\n\n${bullets.join("\n")}` : tool.description,
		inputSchema: tool.parameters as CodemodeJsonSchema,
		outputSchema: (tool.outputSchema as CodemodeJsonSchema | undefined) ?? TEXT_OUTPUT_SCHEMA,
	};
}

/** Tools a script may call: every given tool except the codemode tool itself. */
export function getCodemodeCallableTools<T extends { name: string }>(tools: readonly T[]): T[] {
	return tools.filter((tool) => tool.name !== CODEMODE_TOOL_NAME);
}
