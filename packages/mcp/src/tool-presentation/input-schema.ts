/** An MCP tool's input schema in the shape LLM tool APIs accept, bounded in byte size. */

export const DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES = 5_000;

const INLINE_REF_MAX_BYTES = 120;
const METADATA_KEYS: ReadonlySet<string> = new Set([
	"description",
	"title",
	"examples",
	"example",
	"$comment",
	"default",
]);
const COMPOSITION_KEYS = ["anyOf", "oneOf", "allOf"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaByteLength(schema: unknown): number {
	return Buffer.byteLength(JSON.stringify(schema), "utf8");
}

// Results are built with `Object.fromEntries`, which defines keys: a schema is parsed JSON, where `__proto__` is an
// ordinary own key, and assigning it would replace the result's prototype instead.

function mapSchemaRecord(
	record: Record<string, unknown>,
	transform: (subschema: unknown) => unknown,
): Record<string, unknown> {
	return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, transform(value)]));
}

/** Pass 1: strip human-oriented metadata (`description`, `title`, `examples`, `$comment`, `default`). */
function stripDescriptionsNode(node: unknown, isRoot = false): unknown {
	if (Array.isArray(node)) return node.map((entry) => stripDescriptionsNode(entry, false));
	if (!isRecord(node)) return node;
	const result: [string, unknown][] = [];
	for (const [key, value] of Object.entries(node)) {
		if (METADATA_KEYS.has(key)) continue;
		if (key === "properties" || key === "patternProperties" || key === "$defs" || key === "definitions") {
			result.push([
				key,
				isRecord(value) ? mapSchemaRecord(value, (sub) => stripDescriptionsNode(sub, false)) : value,
			]);
		} else if (isRoot && key === "required") {
			result.push([key, value]);
		} else {
			result.push([key, stripDescriptionsNode(value, false)]);
		}
	}
	return Object.fromEntries(result);
}

function resolveLocalRef(ref: string, root: Record<string, unknown>): Record<string, unknown> | undefined {
	if (!ref.startsWith("#/")) return undefined;
	let current: unknown = root;
	for (const rawSegment of ref.slice(2).split("/")) {
		if (!isRecord(current)) return undefined;
		const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
		// Trust boundary: a `$ref` comes from a remote MCP server, so a pointer into the prototype chain
		// (`__proto__`, `constructor`, `prototype`) must not resolve to an inherited object.
		if (segment === "__proto__" || segment === "constructor" || segment === "prototype") return undefined;
		if (!Object.hasOwn(current, segment)) return undefined;
		// nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop -- read-only lookup: the segment is an own property and prototype keys were rejected above
		current = current[segment];
	}
	return isRecord(current) ? current : undefined;
}

function containsRef(value: unknown, seen: Set<unknown> = new Set()): boolean {
	if (Array.isArray(value)) return value.some((item) => containsRef(item, seen));
	if (!isRecord(value)) return false;
	if (seen.has(value)) return true;
	seen.add(value);
	if (typeof value.$ref === "string") return true;
	return Object.values(value).some((child) => containsRef(child, seen));
}

function withoutDefinitions(record: Record<string, unknown>): Record<string, unknown> {
	const result: [string, unknown][] = [];
	for (const [key, value] of Object.entries(record)) {
		if (key === "$ref" || key === "$defs" || key === "definitions") continue;
		result.push([key, value]);
	}
	return Object.fromEntries(result);
}

/** Pass 2: inline tiny non-recursive local `$ref` targets and strip `$defs` / `definitions`. */
function dropDefinitionsNode(node: unknown, root: Record<string, unknown>, isRoot = false): unknown {
	if (Array.isArray(node)) return node.map((entry) => dropDefinitionsNode(entry, root, false));
	if (!isRecord(node)) return node;
	if (!isRoot && typeof node.$ref === "string") {
		const target = resolveLocalRef(node.$ref, root);
		if (target && !containsRef(target) && schemaByteLength(target) <= INLINE_REF_MAX_BYTES) {
			return withoutDefinitions(target);
		}
		return {};
	}
	const result: [string, unknown][] = [];
	for (const [key, value] of Object.entries(node)) {
		if (key === "$defs" || key === "definitions" || (!isRoot && key === "$ref")) continue;
		if (key === "properties" || key === "patternProperties") {
			result.push([
				key,
				isRecord(value) ? mapSchemaRecord(value, (sub) => dropDefinitionsNode(sub, root, false)) : value,
			]);
		} else if (isRoot && key === "required") {
			result.push([key, value]);
		} else {
			result.push([key, dropDefinitionsNode(value, root, false)]);
		}
	}
	return Object.fromEntries(result);
}

/** Pass 3: collapse nested object `properties` beyond depth 2 into `{ type: "object" }` and array `items` beyond depth 2 into `{}`. */
function collapseDeepNode(node: unknown, depth: number): unknown {
	if (Array.isArray(node)) return node.map((entry) => collapseDeepNode(entry, depth));
	if (!isRecord(node)) return node;

	if (depth >= 2) {
		const hasNestedObject =
			isRecord(node.properties) || isRecord(node.patternProperties) || isRecord(node.additionalProperties);
		if (hasNestedObject) return { type: "object" };
		if (node.items !== undefined || node.prefixItems !== undefined) {
			return node.type === "array" ? { type: "array", items: {} } : { items: {} };
		}
	}

	const result: [string, unknown][] = [];
	for (const [key, value] of Object.entries(node)) {
		if (key === "properties" || key === "patternProperties") {
			result.push([
				key,
				isRecord(value) ? mapSchemaRecord(value, (sub) => collapseDeepNode(sub, depth + 1)) : value,
			]);
		} else if (key === "items") {
			result.push([key, depth + 1 > 2 ? {} : collapseDeepNode(value, depth + 1)]);
		} else if (key === "prefixItems") {
			if (depth + 1 <= 2 && Array.isArray(value)) {
				result.push([key, value.map((item) => collapseDeepNode(item, depth + 1))]);
			}
		} else if (key === "additionalProperties") {
			result.push([key, isRecord(value) ? (depth >= 2 ? {} : collapseDeepNode(value, depth + 1)) : value]);
		} else if (COMPOSITION_KEYS.includes(key as (typeof COMPOSITION_KEYS)[number])) {
			result.push([key, Array.isArray(value) ? value.map((branch) => collapseDeepNode(branch, depth)) : value]);
		} else {
			result.push([key, value]);
		}
	}
	return Object.fromEntries(result);
}

function inferCompositionStub(branches: readonly unknown[]): Record<string, unknown> {
	for (const branch of branches) {
		if (!isRecord(branch)) continue;
		if (typeof branch.type === "string" && branch.type !== "null") {
			return { type: branch.type };
		}
	}
	return {};
}

/** Pass 4a: simplify `anyOf` / `oneOf` / `allOf` compositions. */
function pruneCompositionsNode(node: unknown, isRoot = false): unknown {
	if (Array.isArray(node)) return node.map((entry) => pruneCompositionsNode(entry, false));
	if (!isRecord(node)) return node;

	if (!isRoot) {
		for (const key of COMPOSITION_KEYS) {
			const branches = node[key];
			if (Array.isArray(branches)) {
				if (typeof node.type === "string") return { type: node.type };
				return inferCompositionStub(branches);
			}
		}
	}

	const result: [string, unknown][] = [];
	for (const [key, value] of Object.entries(node)) {
		if (
			isRoot &&
			(COMPOSITION_KEYS.includes(key as (typeof COMPOSITION_KEYS)[number]) ||
				key === "not" ||
				key === "if" ||
				key === "then" ||
				key === "else")
		) {
			continue;
		}
		if (key === "properties" || key === "patternProperties") {
			result.push([
				key,
				isRecord(value) ? mapSchemaRecord(value, (sub) => pruneCompositionsNode(sub, false)) : value,
			]);
		} else if (key === "items" || key === "additionalProperties") {
			result.push([key, isRecord(value) ? pruneCompositionsNode(value, false) : value]);
		} else {
			result.push([key, value]);
		}
	}
	return Object.fromEntries(result);
}

/** Pass 4b: stub largest top-level property schemas to `{ type }` (then `{}`) until `<= maxBytes`. */
function stubLargeProperties(root: Record<string, unknown>, maxBytes: number): Record<string, unknown> {
	const properties = isRecord(root.properties) ? { ...root.properties } : {};
	const current: Record<string, unknown> = {
		type: "object",
		properties,
		...(Array.isArray(root.required) ? { required: root.required } : {}),
		...(typeof root.additionalProperties === "boolean" ? { additionalProperties: root.additionalProperties } : {}),
	};
	if (schemaByteLength(current) <= maxBytes && current.additionalProperties !== undefined) {
		return current;
	}
	if (schemaByteLength(current) > maxBytes) delete current.additionalProperties;
	if (schemaByteLength(current) <= maxBytes) return current;

	const rankedKeys = Object.keys(properties).sort(
		(a, b) => schemaByteLength(properties[b]) - schemaByteLength(properties[a]) || a.localeCompare(b),
	);

	for (const key of rankedKeys) {
		const prop = properties[key];
		properties[key] = isRecord(prop) && typeof prop.type === "string" ? { type: prop.type } : {};
		if (schemaByteLength(current) <= maxBytes) return current;
	}

	for (const key of rankedKeys) {
		if (Object.keys(properties[key] as Record<string, unknown>).length === 0) continue;
		properties[key] = {};
		if (schemaByteLength(current) <= maxBytes) return current;
	}

	return current;
}

function ensureTopLevelShape(
	candidate: Record<string, unknown>,
	originalProperties: Record<string, unknown>,
	originalRequired: unknown[] | undefined,
): Record<string, unknown> {
	const candidateProps = isRecord(candidate.properties) ? candidate.properties : {};
	const properties = Object.fromEntries(
		Object.keys(originalProperties).map((key) => [
			key,
			Object.hasOwn(candidateProps, key) ? candidateProps[key] : {},
		]),
	);
	return {
		...candidate,
		type: "object",
		properties,
		...(originalRequired !== undefined ? { required: originalRequired } : {}),
	};
}

export const MAX_MCP_TOOL_NAME_LENGTH = 128;

export function isValidMcpToolNameLength(name: string): boolean {
	return name.length > 0 && name.length <= MAX_MCP_TOOL_NAME_LENGTH;
}

interface FlattenedObject {
	/** A map, so names such as `__proto__` and `constructor` are plain keys. */
	properties: Map<string, unknown>;
	required: string[];
	descriptions: string[];
	hasObjectBranch: boolean;
}

function flattenBranch(branch: Record<string, unknown>, depth: number): FlattenedObject {
	if (depth > 8) {
		return { properties: new Map(), required: [], descriptions: [], hasObjectBranch: false };
	}
	const properties = new Map<string, unknown>();
	const required = new Set<string>();
	const descriptions: string[] = [];
	let hasObjectBranch = false;

	if (typeof branch.description === "string" && branch.description.trim()) {
		descriptions.push(branch.description.trim());
	}

	if (isRecord(branch.properties)) {
		hasObjectBranch = true;
		for (const [k, v] of Object.entries(branch.properties)) properties.set(k, v);
	}
	if (Array.isArray(branch.required)) {
		for (const item of branch.required) {
			if (typeof item === "string" && item.length > 0) required.add(item);
		}
	}
	if (branch.type === "object") hasObjectBranch = true;

	if (Array.isArray(branch.allOf)) {
		for (const sub of branch.allOf) {
			if (!isRecord(sub)) continue;
			const flat = flattenBranch(sub, depth + 1);
			if (flat.hasObjectBranch) hasObjectBranch = true;
			for (const [k, v] of flat.properties) properties.set(k, v);
			for (const req of flat.required) required.add(req);
			descriptions.push(...flat.descriptions);
		}
	}

	for (const combinator of ["anyOf", "oneOf"] as const) {
		const list = branch[combinator];
		if (!Array.isArray(list)) continue;
		const branchRequiredSets: Set<string>[] = [];
		for (const sub of list) {
			if (!isRecord(sub)) continue;
			const flat = flattenBranch(sub, depth + 1);
			if (flat.hasObjectBranch) {
				hasObjectBranch = true;
				for (const [k, v] of flat.properties) {
					if (!properties.has(k)) properties.set(k, v);
				}
				branchRequiredSets.push(new Set(flat.required));
			}
			descriptions.push(...flat.descriptions);
		}
		if (branchRequiredSets.length > 0) {
			// Only fields required by EVERY object branch remain required after flattening.
			const first = branchRequiredSets[0]!;
			for (const key of first) {
				if (branchRequiredSets.every((set) => set.has(key))) {
					required.add(key);
				}
			}
		}
	}

	return {
		properties,
		required: [...required],
		descriptions,
		hasObjectBranch,
	};
}

/**
 * Flatten root `anyOf` / `oneOf` / `allOf` combinators into one object schema accepted by strict LLM APIs:
 * object `properties` are merged and `required` keys intersected (`anyOf`/`oneOf`) or unioned (`allOf`).
 * A non-object or irreconcilable root becomes a parameterless `{ type: "object", properties: {} }`.
 */
function flattenRootCombinators(schema: Record<string, unknown>): Record<string, unknown> {
	const hasRootCombinator = Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf) || Array.isArray(schema.allOf);
	const isExplicitNonObject = typeof schema.type === "string" && schema.type !== "object";

	if (isExplicitNonObject && !hasRootCombinator) {
		return {
			type: "object",
			properties: {},
			...(typeof schema.description === "string" ? { description: schema.description } : {}),
		};
	}

	if (!hasRootCombinator) {
		const properties = isRecord(schema.properties) ? schema.properties : {};
		return {
			...schema,
			type: "object",
			properties,
		};
	}

	const flat = flattenBranch(schema, 0);
	const {
		anyOf: _anyOf,
		oneOf: _oneOf,
		allOf: _allOf,
		properties: _props,
		required: _req,
		type: _type,
		...rest
	} = schema;

	if (!flat.hasObjectBranch && flat.properties.size === 0) {
		return {
			type: "object",
			properties: {},
			...(typeof schema.description === "string" ? { description: schema.description } : {}),
		};
	}

	const validRequired = flat.required.filter((key) => flat.properties.has(key));
	const uniqueDescs = [...new Set(flat.descriptions)];
	const description =
		typeof schema.description === "string" && schema.description.trim()
			? schema.description
			: uniqueDescs.length > 0
				? uniqueDescs.join(" | ")
				: undefined;

	return {
		...rest,
		type: "object",
		properties: Object.fromEntries(flat.properties),
		...(validRequired.length > 0 ? { required: validRequired } : {}),
		...(description !== undefined ? { description } : {}),
	};
}

/**
 * Project a JSON Schema into input mode (`io: "input"`): properties that declare an explicit
 * `"default"` are optional from the caller's perspective and are removed from `required` so tools
 * converted from Zod/TypeBox output schemas do not contradict their own defaults.
 */
export function projectInputJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
	const properties = isRecord(schema.properties) ? schema.properties : undefined;
	let nextProperties: Record<string, unknown> | undefined;
	if (properties) {
		nextProperties = Object.fromEntries(
			Object.entries(properties).map(([key, prop]) => [key, isRecord(prop) ? projectInputJsonSchema(prop) : prop]),
		);
	}

	let nextRequired = Array.isArray(schema.required) ? schema.required : undefined;
	if (nextRequired && properties) {
		nextRequired = nextRequired.filter((key) => {
			if (typeof key !== "string") return false;
			const prop = properties[key];
			return !(isRecord(prop) && "default" in prop);
		});
	}

	const nextItems = isRecord(schema.items) ? projectInputJsonSchema(schema.items) : schema.items;

	const result: Record<string, unknown> = {
		...schema,
		...(nextProperties ? { properties: nextProperties } : {}),
		...(nextItems !== undefined ? { items: nextItems } : {}),
	};
	if (nextRequired !== undefined) {
		if (nextRequired.length > 0) result.required = nextRequired;
		else delete result.required;
	}
	return result;
}

/**
 * Compacts a JSON Schema above `maxBytes` through up to 4 progressive passes while preserving
 * top-level `type: "object"`, top-level `properties` keys, and top-level `required`.
 */
export function compactMcpInputSchema(
	schema: Record<string, unknown>,
	maxBytes: number = DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES,
): Record<string, unknown> {
	const normalized: Record<string, unknown> = {
		...schema,
		type: schema.type ?? "object",
		...(schema.properties === undefined ? { properties: {} } : {}),
	};
	if (!Number.isFinite(maxBytes) || maxBytes <= 0 || schemaByteLength(normalized) <= maxBytes) {
		return normalized;
	}

	const originalProps = isRecord(normalized.properties) ? normalized.properties : {};
	const originalRequired = Array.isArray(normalized.required) ? normalized.required : undefined;

	// Pass 1: stripDescriptions
	let current = ensureTopLevelShape(
		stripDescriptionsNode(normalized, true) as Record<string, unknown>,
		originalProps,
		originalRequired,
	);
	if (schemaByteLength(current) <= maxBytes) return current;

	// Pass 2: dropDefinitions
	current = ensureTopLevelShape(
		dropDefinitionsNode(current, current, true) as Record<string, unknown>,
		originalProps,
		originalRequired,
	);
	if (schemaByteLength(current) <= maxBytes) return current;

	// Pass 3: collapseDeepObjects
	current = ensureTopLevelShape(
		collapseDeepNode(current, 0) as Record<string, unknown>,
		originalProps,
		originalRequired,
	);
	if (schemaByteLength(current) <= maxBytes) return current;

	// Pass 4: pruneCompositions (+ property stubbing fallback)
	current = ensureTopLevelShape(
		pruneCompositionsNode(current, true) as Record<string, unknown>,
		originalProps,
		originalRequired,
	);
	if (schemaByteLength(current) <= maxBytes) return current;

	return stubLargeProperties(current, maxBytes);
}

/**
 * The tool's input schema as a size-bounded object schema. Tool parameters must be objects, MCP servers
 * may omit `type`, and some providers reject object schemas without `properties`. Root combinators are
 * flattened first; schemas exceeding `maxBytes` (default 5000) are progressively compacted.
 */
export function normalizeMcpInputSchema(
	schema: Record<string, unknown>,
	options: { maxBytes?: number } = {},
): Record<string, unknown> {
	const projected = projectInputJsonSchema(flattenRootCombinators(schema));
	const normalized: Record<string, unknown> = {
		...projected,
		type: projected.type ?? "object",
		...(projected.properties === undefined ? { properties: {} } : {}),
	};
	return compactMcpInputSchema(normalized, options.maxBytes ?? DEFAULT_MAX_MCP_INPUT_SCHEMA_BYTES);
}
