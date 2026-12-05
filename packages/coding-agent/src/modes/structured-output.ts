/**
 * Headless `--json-schema` structured output validation & bounded retry helpers.
 *
 * Uses `@nycode/ai`'s `validateToolArguments` (backed by `@nycode/schema`'s zero-eval
 * Draft 2020-12 / Draft-07 compiler) so no `eval`/`new Function` or extra dependencies
 * are required.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type JsonObject, type Tool, validateToolArguments } from "@nycode/ai";
import type { ToolDefinition } from "../core/extensions/types.ts";

export const DEFAULT_MAX_STRUCTURED_OUTPUT_RETRIES = 3;
export const MAX_STRUCTURED_OUTPUT_RETRIES_CAP = 10;
export const MAX_JSON_SCHEMA_BYTES = 256 * 1024;
export const STRUCTURED_OUTPUT_EXIT_CODE = 2;
export const STRUCTURED_OUTPUT_TOOL_NAME = "structured_output";

export type SchemaValidationResult =
	| { kind: "ok"; value: unknown }
	| { kind: "error"; errors: string[]; message: string };

/** Parse `--json-schema` input: inline JSON object or `@path` / existing JSON file path. */
export function parseJsonSchemaInput(raw: string, cwd = process.cwd()): Record<string, unknown> {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("--json-schema cannot be empty.");

	let jsonText = trimmed;
	if (trimmed.startsWith("@")) {
		const filePath = path.resolve(cwd, trimmed.slice(1));
		jsonText = readSchemaFile(filePath);
	} else if (!trimmed.startsWith("{")) {
		const filePath = path.resolve(cwd, trimmed);
		if (fs.existsSync(filePath)) {
			jsonText = readSchemaFile(filePath);
		}
	}

	if (Buffer.byteLength(jsonText, "utf-8") > MAX_JSON_SCHEMA_BYTES) {
		throw new Error(`--json-schema exceeds maximum allowed size of ${MAX_JSON_SCHEMA_BYTES} bytes.`);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		throw new Error(`Invalid JSON in --json-schema: ${msg}`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("--json-schema must be a JSON Schema object.");
	}
	return parsed as Record<string, unknown>;
}

function readSchemaFile(filePath: string): string {
	let stat: fs.Stats;
	try {
		stat = fs.statSync(filePath);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		throw new Error(`Cannot read --json-schema file "${filePath}": ${msg}`);
	}
	// A directory fails to read with a raw EISDIR; a device such as /dev/zero reports size 0 and never ends.
	if (!stat.isFile()) {
		throw new Error(`Cannot read --json-schema file "${filePath}": not a regular file`);
	}
	if (stat.size > MAX_JSON_SCHEMA_BYTES) {
		throw new Error(
			`--json-schema file "${filePath}" exceeds maximum allowed size of ${MAX_JSON_SCHEMA_BYTES} bytes.`,
		);
	}
	return fs.readFileSync(filePath, "utf-8");
}

/** Resolve retry ceiling from `MAX_STRUCTURED_OUTPUT_RETRIES` (default 3, clamped [1, 10]). */
export function resolveMaxStructuredOutputRetries(env: Record<string, string | undefined> = process.env): number {
	const raw = env.MAX_STRUCTURED_OUTPUT_RETRIES;
	if (raw === undefined || raw.trim() === "") return DEFAULT_MAX_STRUCTURED_OUTPUT_RETRIES;
	const parsed = Number(raw);
	if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_MAX_STRUCTURED_OUTPUT_RETRIES;
	return Math.min(MAX_STRUCTURED_OUTPUT_RETRIES_CAP, parsed);
}

function isObjectRootSchema(schema: Record<string, unknown>): boolean {
	if (schema.type === undefined) return true;
	if (schema.type === "object") return true;
	if (Array.isArray(schema.type) && schema.type.includes("object")) return true;
	return false;
}

function buildValidationTool(schema: Record<string, unknown>): { tool: Tool; wrapped: boolean } {
	if (isObjectRootSchema(schema)) {
		return {
			tool: {
				name: STRUCTURED_OUTPUT_TOOL_NAME,
				description: "Submit the final structured output matching the required JSON Schema.",
				parameters: schema as unknown as Tool["parameters"],
			},
			wrapped: false,
		};
	}
	return {
		tool: {
			name: STRUCTURED_OUTPUT_TOOL_NAME,
			description: "Submit the final structured output matching the required JSON Schema.",
			parameters: {
				type: "object",
				properties: { value: schema },
				required: ["value"],
				additionalProperties: false,
			} as unknown as Tool["parameters"],
		},
		wrapped: true,
	};
}

function parseValidationErrors(errorMessage: string): string[] {
	const lines = errorMessage
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.startsWith("- "))
		.map((line) => line.slice(2).trim());
	return lines.length > 0 ? lines : [errorMessage];
}

/** Preflight-check size, object shape, and schema compilation before spending any LLM turn. */
export function preflightJsonSchema(schema: Record<string, unknown>): void {
	if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
		throw new Error("--json-schema must be a JSON Schema object.");
	}
	const serialized = JSON.stringify(schema);
	if (Buffer.byteLength(serialized, "utf-8") > MAX_JSON_SCHEMA_BYTES) {
		throw new Error(`--json-schema exceeds maximum allowed size of ${MAX_JSON_SCHEMA_BYTES} bytes.`);
	}
	const { tool } = buildValidationTool(schema);
	try {
		validateToolArguments(tool, {
			type: "toolCall",
			id: "preflight",
			name: STRUCTURED_OUTPUT_TOOL_NAME,
			arguments: {},
		});
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		// Normal validation failures prove the schema compiled cleanly; any other error means bad schema.
		if (!msg.startsWith(`Validation failed for tool "${STRUCTURED_OUTPUT_TOOL_NAME}"`)) {
			throw new Error(`Invalid JSON Schema: ${msg}`);
		}
	}
}

/** Validate a candidate JSON value against a JSON Schema using `@nycode/ai`'s zero-eval validator. */
export function validateAgainstJsonSchema(schema: Record<string, unknown>, candidate: unknown): SchemaValidationResult {
	const { tool, wrapped } = buildValidationTool(schema);
	if (!wrapped && (!candidate || typeof candidate !== "object" || Array.isArray(candidate))) {
		return {
			kind: "error",
			errors: ["root: Expected a JSON object matching the required schema."],
			message: "Schema validation failed:\n- root: Expected a JSON object matching the required schema.",
		};
	}
	const argsRecord = wrapped ? { value: candidate } : (candidate as Record<string, unknown>);

	try {
		const validated = validateToolArguments(tool, {
			type: "toolCall",
			id: "validate",
			name: STRUCTURED_OUTPUT_TOOL_NAME,
			arguments: argsRecord as JsonObject,
		}) as Record<string, unknown>;
		return { kind: "ok", value: wrapped ? validated.value : validated };
	} catch (error) {
		const rawMsg = error instanceof Error ? error.message : String(error);
		const errors = parseValidationErrors(rawMsg);
		return {
			kind: "error",
			errors,
			message: `Schema validation failed:\n${errors.map((e) => `- ${e}`).join("\n")}`,
		};
	}
}

/** Extract a JSON candidate from raw assistant text (plain JSON, fenced block, or outermost object/array). */
export function extractJsonCandidate(
	text: string,
): { kind: "found"; value: unknown } | { kind: "missing"; reason: string } {
	const trimmed = text.trim();
	if (!trimmed) return { kind: "missing", reason: "Assistant response was empty." };

	try {
		return { kind: "found", value: JSON.parse(trimmed) };
	} catch {
		// fall through to fenced blocks and balanced braces
	}

	// `[^\S\n]*` (whitespace other than newline) keeps the run before `\n` unambiguous; `\s*\n` was polynomial.
	const fenceRe = /```(?:json)?[^\S\n]*\n([\s\S]*?)```/gi;
	let match = fenceRe.exec(trimmed);
	while (match !== null) {
		try {
			return { kind: "found", value: JSON.parse((match[1] ?? "").trim()) };
		} catch {
			match = fenceRe.exec(trimmed);
		}
	}

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		try {
			return { kind: "found", value: JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) };
		} catch {
			// continue
		}
	}

	const firstBracket = trimmed.indexOf("[");
	const lastBracket = trimmed.lastIndexOf("]");
	if (firstBracket !== -1 && lastBracket > firstBracket) {
		try {
			return { kind: "found", value: JSON.parse(trimmed.slice(firstBracket, lastBracket + 1)) };
		} catch {
			// continue
		}
	}

	return { kind: "missing", reason: "No valid JSON value found in assistant response." };
}

/** Extract a validated payload from the latest non-error `structured_output` tool call in messages, if any. */
export function findStructuredOutputToolPayload(
	schema: Record<string, unknown>,
	messages: ReadonlyArray<{
		role?: string;
		content?: unknown;
		toolName?: string;
		isError?: boolean;
		toolCallId?: string;
	}>,
): SchemaValidationResult | undefined {
	const acceptedCallIds = new Set<string>();
	for (const msg of messages) {
		if (msg.role === "toolResult" && msg.toolName === STRUCTURED_OUTPUT_TOOL_NAME && !msg.isError && msg.toolCallId) {
			acceptedCallIds.add(msg.toolCallId);
		}
	}
	for (const msg of messages.toReversed()) {
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const rawPart of msg.content.toReversed()) {
			const part = rawPart as { type?: string; id?: string; name?: string; arguments?: unknown } | null | undefined;
			if (part?.type !== "toolCall" || part.name !== STRUCTURED_OUTPUT_TOOL_NAME) continue;
			if (acceptedCallIds.size > 0 && part.id && !acceptedCallIds.has(part.id)) continue;
			const { wrapped } = buildValidationTool(schema);
			const candidate =
				wrapped && part.arguments && typeof part.arguments === "object" && "value" in (part.arguments as object)
					? (part.arguments as { value: unknown }).value
					: part.arguments;
			return validateAgainstJsonSchema(schema, candidate);
		}
	}
	return undefined;
}

/** Build a `ToolDefinition` named `structured_output` for `createAgentSession({ customTools })` spine wiring. */
export function createStructuredOutputToolDefinition(
	schema: Record<string, unknown>,
	onCaptured?: (value: unknown) => void,
): ToolDefinition {
	const { tool, wrapped } = buildValidationTool(schema);
	return {
		name: STRUCTURED_OUTPUT_TOOL_NAME,
		label: "Structured Output",
		description: tool.description,
		parameters: tool.parameters,
		async execute(_toolCallId, params) {
			const candidate =
				wrapped && params && typeof params === "object" && "value" in (params as object)
					? (params as { value: unknown }).value
					: params;
			const result = validateAgainstJsonSchema(schema, candidate);
			if (result.kind === "error") {
				throw new Error(result.message);
			}
			onCaptured?.(result.value);
			return {
				content: [{ type: "text" as const, text: "Structured output validated and accepted." }],
				details: { value: result.value },
			};
		},
	};
}

/** Build the schema requirement suffix appended to the initial headless prompt (when not verbatim). */
export function buildStructuredOutputInstruction(schema: Record<string, unknown>): string {
	return [
		"You must produce final output strictly conforming to the following JSON Schema.",
		`If the \`${STRUCTURED_OUTPUT_TOOL_NAME}\` tool is available, call it with your final JSON payload; otherwise respond with ONLY raw JSON matching the schema (no surrounding prose).`,
		"```json",
		JSON.stringify(schema),
		"```",
	].join("\n");
}

/** Build a concise corrective follow-up prompt after a schema validation failure. */
export function buildStructuredOutputRetryPrompt(errorMessage: string, attempt: number, maxRetries: number): string {
	return [
		`Your previous output did not satisfy the required JSON Schema (retry ${attempt}/${maxRetries}).`,
		errorMessage,
		`Please fix these errors and submit valid JSON matching the schema (via \`${STRUCTURED_OUTPUT_TOOL_NAME}\` if available, or as raw JSON).`,
	].join("\n\n");
}
