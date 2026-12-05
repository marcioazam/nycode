import type { Tool as OpenAITool } from "openai/resources/responses/responses.js";
import type { Tool } from "../../../types/tools-and-context.ts";
import type { TranscriptToolSupport } from "../../../utils/transcript.ts";
import {
	getJsonSchemaToolParameters,
	resolveGrammarConstrainedSampling,
	resolveJsonSchemaStrictSampling,
} from "../../constrained-sampling.ts";

export interface ConvertResponsesToolsOptions {
	strict?: boolean | null;
	supportsStrictMode?: boolean;
	supportsOpenAIGrammarTools?: boolean;
	toolSearchResult?: boolean;
}

// =============================================================================
// Message conversion
// =============================================================================

/**
 * How a Responses transport expresses tool changes.
 *
 * `additional_tools` items accumulate: a later item adds tools and replaces same-name
 * definitions from earlier items, but it cannot replace a top-level tool and cannot remove any
 * tool (verified with strict schemas on the OpenAI, Codex, and Copilot backends, October 2026).
 * Like Codex, every tool is therefore declared in `additional_tools` items, starting with one
 * at the head of the input, and removals are announced as text. Synthetic tool search can
 * only add tools. Without mid-conversation system messages there is nothing to anchor.
 */
export function getResponsesToolSupport(options: {
	supportsMidConvoSystemMessages?: boolean;
	supportsAdditionalTools?: boolean;
	supportsToolSearch?: boolean;
}): TranscriptToolSupport {
	if (options.supportsMidConvoSystemMessages && options.supportsAdditionalTools) return "changes";
	return options.supportsToolSearch ? "additions" : "none";
}

// =============================================================================
// Request Payload Formatting & Key Ordering
// =============================================================================

export function buildResponsesOutputSchemaFormat(outputSchema: Record<string, unknown>) {
	return {
		type: "json_schema" as const,
		name: "response",
		strict: true,
		schema: outputSchema,
	};
}

/**
 * Ensure serialized OpenAI/Codex Responses JSON places routing keys (`model`, `stream`,
 * `service_tier` when present) at the very front BEFORE `input` and `tools` so edge gateways
 * can route without buffering multi-megabyte conversation histories.
 */
export function orderResponsesRequestPayload<T extends object>(payload: T): T {
	const record = payload as Record<string, unknown>;
	const ordered: Record<string, unknown> = {};
	const leadingKeys = ["model", "stream", "service_tier"] as const;
	const deferredKeys = new Set(["input", "tools"]);

	for (const key of leadingKeys) {
		if (Object.hasOwn(record, key) && record[key] !== undefined) {
			ordered[key] = record[key];
		}
	}
	for (const [key, value] of Object.entries(record)) {
		if (value === undefined || leadingKeys.includes(key as (typeof leadingKeys)[number]) || deferredKeys.has(key)) {
			continue;
		}
		ordered[key] = value;
	}
	if (Object.hasOwn(record, "tools") && record.tools !== undefined) {
		ordered.tools = record.tools;
	}
	if (Object.hasOwn(record, "input") && record.input !== undefined) {
		ordered.input = record.input;
	}
	return ordered as T;
}

// =============================================================================
// Tool conversion
// =============================================================================

export function convertResponsesTools(tools: readonly Tool[], options?: ConvertResponsesToolsOptions): OpenAITool[] {
	const defaultStrict = options?.strict === undefined ? false : options.strict;
	const supportsStrictMode = options?.supportsStrictMode ?? true;
	const supportsOpenAIGrammarTools = options?.supportsOpenAIGrammarTools ?? false;

	return tools.map((tool) => {
		if (tool.customFormat) {
			return {
				type: "custom",
				name: tool.name,
				description: tool.description,
				format: {
					type: tool.customFormat.type,
					syntax: tool.customFormat.syntax,
					definition: tool.customFormat.definition,
				},
				...(options?.toolSearchResult ? { defer_loading: true } : {}),
			} satisfies OpenAITool;
		}

		const grammar = resolveGrammarConstrainedSampling(tool, supportsOpenAIGrammarTools);
		if (grammar) {
			return {
				type: "custom",
				name: tool.name,
				description: tool.description,
				format: {
					type: "grammar",
					syntax: grammar.format,
					definition: grammar.definition,
				},
				...(options?.toolSearchResult ? { defer_loading: true } : {}),
			} satisfies OpenAITool;
		}

		const constrainedStrict = resolveJsonSchemaStrictSampling(tool, supportsStrictMode);
		const strict = constrainedStrict ?? defaultStrict;
		const functionTool: Omit<Extract<OpenAITool, { type: "function" }>, "strict"> & {
			strict?: Extract<OpenAITool, { type: "function" }>["strict"];
		} = {
			type: "function",
			name: tool.name,
			description: tool.description,
			parameters: getJsonSchemaToolParameters(tool, strict === true) as Record<string, unknown>,
			...(options?.toolSearchResult ? { defer_loading: true } : {}),
		};
		if (supportsStrictMode) {
			functionTool.strict = strict;
		}
		return functionTool as OpenAITool;
	});
}
