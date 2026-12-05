import type { Tool } from "../types/tools-and-context.ts";
import { getProviderEnvValue } from "../utils/provider-env.ts";

interface JsonSchemaObject {
	[key: string]: unknown;
	type?: unknown;
	properties?: Record<string, JsonSchemaObject | undefined>;
	required?: unknown;
}

class UnsupportedStrictJsonSchemaError extends Error {}

/** Returns true when a provider's strict mode rejects this schema keyword with this value. */
export type UnsupportedStrictSchemaKeywordCheck = (key: string, value: unknown) => boolean;

export interface StrictJsonSchemaOptions {
	// Every reader treats undefined as absent (ADR-0037).
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck | undefined;
	/**
	 * When enabled (or when `NYCODE_STRICT_SCHEMA_FOLD=1`), fold non-structural constraint keywords
	 * (`minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `default`, unsupported `format`, etc.)
	 * deterministically into `description` and remove them from the strict schema clone so constrained
	 * sampling stays active (`strict: true`) instead of falling back to non-strict mode.
	 */
	foldUnsupportedKeywords?: boolean | undefined;
}

type StrictKeywordFormatter = (value: unknown) => string;

const FOLDED_KEYWORD_ENTRIES: ReadonlyArray<readonly [string, StrictKeywordFormatter]> = [
	["minimum", (v) => `minimum ${String(v)}`],
	["maximum", (v) => `maximum ${String(v)}`],
	["exclusiveMinimum", (v) => `exclusiveMinimum ${String(v)}`],
	["exclusiveMaximum", (v) => `exclusiveMaximum ${String(v)}`],
	["multipleOf", (v) => `multipleOf ${String(v)}`],
	["minLength", (v) => `minLength ${String(v)}`],
	["maxLength", (v) => `maxLength ${String(v)}`],
	["pattern", (v) => `must match /${String(v)}/`],
	["minItems", (v) => `minItems ${String(v)}`],
	["maxItems", (v) => `maxItems ${String(v)}`],
	["uniqueItems", (v) => `uniqueItems ${String(v)}`],
	["format", (v) => `format ${String(v)}`],
	["default", (v) => `default ${JSON.stringify(v)}`],
];

function normalizeStrictOptions(optionsOrCheck?: UnsupportedStrictSchemaKeywordCheck | StrictJsonSchemaOptions): {
	isUnsupportedKeyword: UnsupportedStrictSchemaKeywordCheck | undefined;
	foldUnsupportedKeywords: boolean;
} {
	if (typeof optionsOrCheck === "function") {
		return {
			isUnsupportedKeyword: optionsOrCheck,
			foldUnsupportedKeywords: getProviderEnvValue("NYCODE_STRICT_SCHEMA_FOLD") === "1",
		};
	}
	return {
		isUnsupportedKeyword: optionsOrCheck?.isUnsupportedKeyword,
		foldUnsupportedKeywords:
			optionsOrCheck?.foldUnsupportedKeywords ?? getProviderEnvValue("NYCODE_STRICT_SCHEMA_FOLD") === "1",
	};
}

function foldNodeConstraintKeywords(
	schema: JsonSchemaObject,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
): void {
	const notes: string[] = [];
	for (const [key, formatValue] of FOLDED_KEYWORD_ENTRIES) {
		const value = schema[key];
		if (value === undefined) continue;
		// Always fold `default` (strict schemas require all properties without defaults) and any keyword
		// rejected by `isUnsupportedKeyword` (or all FOLDED_KEYWORD_ENTRIES when no provider check is passed
		// for `default`/numeric/string bounds that strict grammars reject).
		const shouldFold =
			key === "default" || (isUnsupportedKeyword ? isUnsupportedKeyword(key, value) : key !== "format");
		if (!shouldFold) continue;
		notes.push(formatValue(value));
		delete schema[key];
	}
	if (notes.length === 0) return;
	const suffix = `(${notes.join(", ")})`;
	schema.description =
		typeof schema.description === "string" && schema.description.trim().length > 0
			? `${schema.description} ${suffix}`
			: suffix;
}

const UNSUPPORTED_STRICT_SCHEMA_KEYS = [
	"$ref",
	"$defs",
	"definitions",
	"allOf",
	"oneOf",
	"patternProperties",
	"dependentSchemas",
	"dependencies",
	"unevaluatedProperties",
	"propertyNames",
	"contains",
	"prefixItems",
	"not",
	"if",
	"then",
	"else",
] as const;

function isJsonSchemaObject(value: unknown): value is JsonSchemaObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStructuredSchema(schema: unknown): boolean {
	if (!isJsonSchemaObject(schema)) return false;
	const types = typeof schema.type === "string" ? [schema.type] : Array.isArray(schema.type) ? schema.type : [];
	return (
		types.includes("object") ||
		types.includes("array") ||
		schema.properties !== undefined ||
		schema.items !== undefined
	);
}

function schemaAllowsNull(schema: unknown): boolean {
	if (!isJsonSchemaObject(schema)) return false;
	if (schema.type === "null" || (Array.isArray(schema.type) && schema.type.includes("null"))) return true;
	if (schema.const === null || (Array.isArray(schema.enum) && schema.enum.includes(null))) return true;
	return Array.isArray(schema.anyOf) && schema.anyOf.some((variant) => schemaAllowsNull(variant));
}

function makeJsonSchemaNodeStrict(
	schema: unknown,
	isUnsupportedKeyword?: UnsupportedStrictSchemaKeywordCheck,
	foldUnsupportedKeywords = false,
): void {
	if (!isJsonSchemaObject(schema)) {
		throw new UnsupportedStrictJsonSchemaError("boolean schemas are unsupported");
	}
	for (const key of UNSUPPORTED_STRICT_SCHEMA_KEYS) {
		if (schema[key] !== undefined) {
			throw new UnsupportedStrictJsonSchemaError(`${key} schemas are unsupported`);
		}
	}
	if (foldUnsupportedKeywords) {
		foldNodeConstraintKeywords(schema, isUnsupportedKeyword);
	}
	if (isUnsupportedKeyword) {
		for (const [key, value] of Object.entries(schema)) {
			if (isUnsupportedKeyword(key, value)) {
				throw new UnsupportedStrictJsonSchemaError(`${key}: ${JSON.stringify(value)} is unsupported`);
			}
		}
	}

	// OpenAI strict mode rejects nodes without a type; a bare enum counts as typed, a bare const does not.
	if (schema.type === undefined && schema.anyOf === undefined && schema.enum === undefined) {
		throw new UnsupportedStrictJsonSchemaError("schemas without a type are unsupported");
	}

	if (schema.anyOf !== undefined) {
		if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) {
			throw new UnsupportedStrictJsonSchemaError("anyOf must contain at least one schema");
		}
		for (const variant of schema.anyOf) {
			if (isStructuredSchema(variant)) {
				throw new UnsupportedStrictJsonSchemaError("object and array unions are unsupported");
			}
			makeJsonSchemaNodeStrict(variant, isUnsupportedKeyword, foldUnsupportedKeywords);
		}
	}

	if (schema.items !== undefined) {
		if (Array.isArray(schema.items)) {
			throw new UnsupportedStrictJsonSchemaError("tuple schemas are unsupported");
		}
		makeJsonSchemaNodeStrict(schema.items, isUnsupportedKeyword, foldUnsupportedKeywords);
	}

	const isObjectSchema = schema.type === "object";
	if (schema.properties !== undefined && !isObjectSchema) {
		throw new UnsupportedStrictJsonSchemaError("properties require type object");
	}
	if (!isObjectSchema) return;
	if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
		throw new UnsupportedStrictJsonSchemaError("schema-valued or true additionalProperties is unsupported");
	}
	if (schema.properties !== undefined && !isJsonSchemaObject(schema.properties)) {
		throw new UnsupportedStrictJsonSchemaError("object properties must be a schema map");
	}
	if (
		schema.required !== undefined &&
		(!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== "string"))
	) {
		throw new UnsupportedStrictJsonSchemaError("object required must be a string array");
	}

	const properties = schema.properties ?? {};
	const propertyNames = Object.keys(properties);
	const required = new Set(Array.isArray(schema.required) ? schema.required : []);
	if ([...required].some((key) => !propertyNames.includes(key))) {
		throw new UnsupportedStrictJsonSchemaError("required contains an unknown property");
	}
	for (const [key, property] of Object.entries(properties)) {
		makeJsonSchemaNodeStrict(property, isUnsupportedKeyword, foldUnsupportedKeywords);
		if (!required.has(key) && !schemaAllowsNull(property)) {
			properties[key] = { anyOf: [property, { type: "null" }] };
		}
	}
	schema.required = propertyNames;
	schema.additionalProperties = false;
}

/** Convert a tool schema to the strict subset expected by provider constrained sampling. */
export function makeStrictJsonSchema(
	schema: Tool["parameters"],
	optionsOrCheck?: UnsupportedStrictSchemaKeywordCheck | StrictJsonSchemaOptions,
): Record<string, unknown> {
	const cloned: unknown = structuredClone(schema);
	if (!isJsonSchemaObject(cloned)) {
		throw new UnsupportedStrictJsonSchemaError("root schema must have type object");
	}
	const { isUnsupportedKeyword, foldUnsupportedKeywords } = normalizeStrictOptions(optionsOrCheck);
	makeJsonSchemaNodeStrict(cloned, isUnsupportedKeyword, foldUnsupportedKeywords);
	if (cloned.type !== "object") {
		throw new UnsupportedStrictJsonSchemaError("root schema must have type object");
	}
	return cloned;
}

/** Returns true for a tool that asks for strict JSON-schema sampling only when possible (`strict: "prefer"`). */
export function prefersJsonSchemaStrictSampling(tool: Tool): boolean {
	const config = tool.constrainedSampling;
	return !!config && config.type === "json_schema" && config.strict === "prefer";
}

export function getJsonSchemaToolParameters(
	tool: Tool,
	strict: boolean | undefined,
	optionsOrCheck?: UnsupportedStrictSchemaKeywordCheck | StrictJsonSchemaOptions,
): Tool["parameters"] {
	return (
		strict === true ? makeStrictJsonSchema(tool.parameters, optionsOrCheck) : tool.parameters
	) as Tool["parameters"];
}

export interface GrammarConstrainedSampling {
	format: "lark" | "regex";
	definition: string;
	inputProperty: string;
}

export interface GrammarToolInputJsonBuffer {
	input: string;
	started: boolean;
	closed: boolean;
}

export function getGrammarToolInput(
	toolName: string,
	arguments_: Record<string, unknown>,
	inputProperty: string,
): string {
	const input = arguments_[inputProperty];
	if (typeof input !== "string") {
		throw new Error(`Grammar tool call "${toolName}" requires argument "${inputProperty}" to be a string.`);
	}
	return input;
}

/**
 * Append `inputDelta` to a streaming grammar tool input and return the matching piece of its JSON arguments text, or
 * `undefined` for an empty delta. Costs time linear in the delta, never in the input so far.
 */
export function appendGrammarToolInputJsonDelta(
	buffer: GrammarToolInputJsonBuffer,
	inputProperty: string,
	inputDelta: string,
): string | undefined {
	if (buffer.closed) {
		throw new Error(`grammar tool input for property "${inputProperty}" changed after it was closed`);
	}
	if (inputDelta.length === 0) return undefined;
	buffer.input += inputDelta;
	return grammarToolInputJsonStart(buffer, inputProperty) + JSON.stringify(inputDelta).slice(1, -1);
}

/**
 * Close a streaming grammar tool input and return the rest of its JSON arguments text. `finalInput` is the complete
 * input when the provider sends one; it must continue the input streamed so far. Closing again with the same input
 * returns `undefined`.
 */
export function closeGrammarToolInputJson(
	buffer: GrammarToolInputJsonBuffer,
	inputProperty: string,
	finalInput: string | undefined,
): string | undefined {
	if (buffer.closed) {
		if (finalInput === undefined || finalInput === buffer.input) return undefined;
		throw new Error(`grammar tool input for property "${inputProperty}" changed after it was closed`);
	}
	if (finalInput !== undefined && !finalInput.startsWith(buffer.input)) {
		throw new Error(`grammar tool input for property "${inputProperty}" changed non-monotonically`);
	}
	const rest = finalInput === undefined ? "" : finalInput.slice(buffer.input.length);
	if (finalInput !== undefined) buffer.input = finalInput;
	buffer.closed = true;
	return `${grammarToolInputJsonStart(buffer, inputProperty)}${JSON.stringify(rest).slice(1, -1)}"}`;
}

/** The opening of the JSON arguments text, once. */
function grammarToolInputJsonStart(buffer: GrammarToolInputJsonBuffer, inputProperty: string): string {
	if (buffer.started) return "";
	buffer.started = true;
	return `{${JSON.stringify(inputProperty)}:"`;
}

function inferGrammarInputProperty(tool: Tool): string {
	const schema = tool.parameters as JsonSchemaObject;
	if (schema.type !== "object") {
		throw new Error("grammar constrained sampling requires an object parameter schema");
	}
	if (!Array.isArray(schema.required) || schema.required.length !== 1 || typeof schema.required[0] !== "string") {
		throw new Error("grammar constrained sampling requires exactly one required string property");
	}

	const inputProperty = schema.required[0];
	if (!schema.properties?.[inputProperty]) {
		throw new Error(`grammar constrained sampling requires a properties entry for ${inputProperty}`);
	}
	if (schema.properties[inputProperty]?.type !== "string") {
		throw new Error(`grammar constrained sampling property ${inputProperty} must have type string`);
	}
	return inputProperty;
}

/**
 * Decide whether a JSON-schema tool is sent in strict mode. `isUnsupportedKeyword` lets a provider
 * reject extra keywords its strict mode does not accept, so "prefer" tools fall back to non-strict.
 */
export function resolveJsonSchemaStrictSampling(
	tool: Tool,
	supportsStrictMode: boolean,
	optionsOrCheck?: UnsupportedStrictSchemaKeywordCheck | StrictJsonSchemaOptions,
): boolean | undefined {
	const config = tool.constrainedSampling;
	if (!config || config.type !== "json_schema") return undefined;

	if (supportsStrictMode) {
		try {
			makeStrictJsonSchema(tool.parameters, optionsOrCheck);
			return true;
		} catch (error) {
			if (!(error instanceof UnsupportedStrictJsonSchemaError)) throw error;
			if (config.strict !== "require") return undefined;
			throw new Error(`Tool "${tool.name}" requires JSON-schema constrained sampling, but ${error.message}.`);
		}
	}
	if (config.strict === "require") {
		throw new Error(
			`Tool "${tool.name}" requires JSON-schema constrained sampling, but strict tools are unsupported.`,
		);
	}
	return undefined;
}

/** Tool configs come from extensions and MCP servers, so a variant is checked at runtime, not trusted by type. */
function nonBlankGrammar(variant: unknown): string | undefined {
	return typeof variant === "string" && variant.trim().length > 0 ? variant : undefined;
}

export function resolveGrammarConstrainedSampling(
	tool: Tool,
	supportsOpenAIGrammarTools: boolean,
): GrammarConstrainedSampling | undefined {
	const config = tool.constrainedSampling;
	if (!config || config.type !== "grammar") {
		return undefined;
	}

	if (!supportsOpenAIGrammarTools) {
		return undefined;
	}

	const larkDefinition = nonBlankGrammar(config.variants.openai_lark);
	const regexDefinition = nonBlankGrammar(config.variants.openai_regex);
	const definition = larkDefinition ?? regexDefinition;
	if (definition === undefined) {
		throw new Error(
			`Tool "${tool.name}" cannot use grammar constrained sampling: no supported grammar variant was provided.`,
		);
	}

	try {
		return {
			format: larkDefinition === undefined ? "regex" : "lark",
			definition,
			inputProperty: inferGrammarInputProperty(tool),
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Tool "${tool.name}" cannot use grammar constrained sampling: ${message}.`);
	}
}

export function createGrammarToolInputProperties(
	tools: Tool[] | undefined,
	supportsOpenAIGrammarTools: boolean,
): ReadonlyMap<string, string> {
	const properties = new Map<string, string>();
	for (const tool of tools ?? []) {
		if (tool.customFormat) {
			const schema = tool.parameters as JsonSchemaObject | undefined;
			const inferredProperty =
				schema &&
				schema.type === "object" &&
				Array.isArray(schema.required) &&
				schema.required.length === 1 &&
				typeof schema.required[0] === "string" &&
				schema.properties?.[schema.required[0]]?.type === "string"
					? schema.required[0]
					: "input";
			properties.set(tool.name, inferredProperty);
			continue;
		}
		const grammar = resolveGrammarConstrainedSampling(tool, supportsOpenAIGrammarTools);
		if (grammar) {
			properties.set(tool.name, grammar.inputProperty);
		}
	}
	return properties;
}
