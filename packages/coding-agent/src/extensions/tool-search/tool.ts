/**
 * Tool discovery: a BM25 ranker over tool metadata, shared by `searchTools()` in codemode scripts and
 * the optional `tool_search` tool.
 *
 * `tool_search` searches tools that are not declared to
 * the model (`codemode` and `deferred` exposure) and loads the matches, so they are declared for the
 * next model call. Loading goes through the active tool set, so it is recorded in the transcript
 * like any other tool change and survives `/tree`, resume, and fork on that branch.
 */

import { resolveSchemaRef } from "@nycode/codemode/declarations";
import { type Static, Type } from "typebox";
import type {
	ExtensionAPI,
	ToolDefinition,
	ToolExposure,
	ToolInfo,
	ToolNamespace,
} from "../../core/extensions/types.ts";

export const TOOL_SEARCH_TOOL_NAME = "tool_search";
export const DEFAULT_TOOL_SEARCH_LIMIT = 8;
export const MAX_TOOL_SEARCH_LIMIT = 30;

/** A tool as the ranker sees it: its name and the texts built by {@link createToolSearchDocument}. */
export interface ToolSearchDocument {
	name: string;
	/** Description, schema descriptions, and property names. */
	text: string;
	/** Name, description, and instructions of the tool's namespace. */
	namespaceText?: string;
}

export interface ToolSearchMatch {
	name: string;
	score: number;
}

/** Ranks tools for a query. BM25 today; a hybrid ranker with embeddings can replace it. */
export interface ToolRanker {
	rank(query: string, documents: readonly ToolSearchDocument[], limit: number): ToolSearchMatch[];
}

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const STOP_WORDS: ReadonlySet<string> = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"for",
	"from",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"that",
	"the",
	"this",
	"to",
	"with",
]);

/** Naive singular form, so `issues` matches `issue` and `searches` matches `search`. */
function stem(term: string): string {
	if (term.length > 4 && term.endsWith("ies")) return `${term.slice(0, -3)}y`;
	if (term.length > 4 && /(ches|shes|sses|xes|zes)$/.test(term)) return term.slice(0, -2);
	if (term.length > 3 && term.endsWith("s") && !term.endsWith("ss")) return term.slice(0, -1);
	return term;
}

/** Unicode word segmentation with identifier boundaries and English stop words/singular forms. */
export function tokenize(text: string): string[] {
	const normalized = text
		.normalize("NFC")
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ");
	// The segmenter costs about 15 times a split. Plain ASCII splits into the same words at spaces, so only other
	// text, such as Chinese written without spaces, goes through it.
	const words = /^[a-z0-9 ]*$/.test(normalized)
		? normalized.split(" ")
		: Array.from(wordSegmenter.segment(normalized), (segment) => (segment.isWordLike ? segment.segment : ""));
	return words
		.filter((word) => word.length > 0 && !STOP_WORDS.has(word))
		.map((word) => (/^[a-z0-9]+$/.test(word) ? stem(word) : word));
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Schema descriptions and property names, recursively, following local `$ref`s into `root`. `seen` holds the
 * subschemas already reached through a reference, so recursive and shared definitions are read once, and
 * definitions no property references are not read.
 */
function schemaText(schema: unknown, root: unknown, parts: string[], seen: Set<unknown>): void {
	if (!isObject(schema) || seen.has(schema)) return;
	seen.add(schema);
	if (typeof schema.$ref === "string") {
		const target = resolveSchemaRef(schema.$ref, root);
		if (isObject(target)) {
			schemaText(target, root, parts, seen);
		}
	}
	if (typeof schema.description === "string") parts.push(schema.description);
	if (isObject(schema.properties)) {
		for (const [name, property] of Object.entries(schema.properties)) {
			parts.push(name);
			schemaText(property, root, parts, seen);
		}
	}
	schemaText(schema.items, root, parts, seen);
	for (const key of ["anyOf", "oneOf", "allOf"]) {
		const variants = schema[key];
		if (Array.isArray(variants)) for (const variant of variants) schemaText(variant, root, parts, seen);
	}
}

/**
 * Search text of a tool: the description and the schema descriptions and property names, and
 * separately the namespace name, description, and instructions. The ranker reads the name from `name`.
 */
export function createToolSearchDocument(
	tool: Pick<ToolInfo, "name" | "description" | "parameters">,
	namespace?: ToolNamespace,
): ToolSearchDocument {
	const parts = [tool.description];
	schemaText(tool.parameters, tool.parameters, parts, new Set());
	const namespaceText = namespace
		? [namespace.name, namespace.description ?? "", namespace.instructions ?? ""].join(" ")
		: "";
	return { name: tool.name, text: parts.filter((part) => part.trim()).join(" "), namespaceText };
}

/** Lowercase with characters invalid in script identifiers as `_`, so `dev-radius` matches `dev_radius`. */
function normalizeName(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_$]/g, "_");
}

/**
 * Whether the whole query is the tool's name: its full name or a suffix after a `__` separator, so
 * `thread_read` and `app__thread_read` both name `mcp__app__thread_read`.
 */
function isExactNameQuery(query: string, name: string): boolean {
	const normalized = normalizeName(name);
	return normalized === query || normalized.endsWith(`__${query}`);
}

/** A document split into the fields the ranker weighs differently. */
export interface IndexedDocument {
	name: string;
	/** Terms of the name, for example `mcp`, `app`, `thread`, `read` for `mcp__app__thread_read`. */
	nameTerms: ReadonlySet<string>;
	/** Terms of the last `__` segment of the name, the part models say: `thread`, `read`. */
	localNameTerms: readonly string[];
	textCounts: ReadonlyMap<string, number>;
	textLength: number;
	namespaceTerms: ReadonlySet<string>;
}

/** Precomputed BM25 corpus statistics and tokenized documents for O(1) index reuse across queries. */
export interface PreparedBm25Index {
	readonly documents: readonly IndexedDocument[];
	readonly averageLength: number;
	readonly idf: ReadonlyMap<string, number>;
	readonly missingTermIdf: number;
}

interface DocumentSignature {
	readonly name: string;
	readonly text: string;
	readonly namespaceText: string;
}

function indexDocument(document: ToolSearchDocument): IndexedDocument {
	const textCounts = new Map<string, number>();
	for (const term of tokenize(document.text)) textCounts.set(term, (textCounts.get(term) ?? 0) + 1);
	const segments = document.name.split("__");
	return {
		name: document.name,
		nameTerms: new Set(tokenize(document.name)),
		localNameTerms: [...new Set(tokenize(segments[segments.length - 1] ?? ""))],
		textCounts,
		textLength: [...textCounts.values()].reduce((sum, count) => sum + count, 0),
		namespaceTerms: new Set(tokenize(document.namespaceText ?? "")),
	};
}

/** Tokenizes a document corpus once and precomputes document frequencies, IDF, and average length. */
export function prepareBm25Index(documents: readonly ToolSearchDocument[]): PreparedBm25Index {
	const indexed = documents.map(indexDocument);
	if (indexed.length === 0) {
		return { documents: indexed, averageLength: 1, idf: new Map(), missingTermIdf: 0 };
	}
	const averageLength = indexed.reduce((sum, document) => sum + document.textLength, 0) / indexed.length || 1;
	const frequencies = new Map<string, number>();
	for (const document of indexed) {
		const terms = new Set<string>(document.nameTerms);
		for (const term of document.textCounts.keys()) terms.add(term);
		for (const term of document.namespaceTerms) terms.add(term);
		for (const term of terms) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
	}
	const idf = new Map<string, number>();
	for (const [term, frequency] of frequencies) {
		idf.set(term, Math.log(1 + (indexed.length - frequency + 0.5) / (frequency + 0.5)));
	}
	const missingTermIdf = Math.log(1 + (indexed.length + 0.5) / 0.5);
	return { documents: indexed, averageLength, idf, missingTermIdf };
}

function documentsMatch(cached: readonly DocumentSignature[], documents: readonly ToolSearchDocument[]): boolean {
	if (cached.length !== documents.length) return false;
	for (let i = 0; i < documents.length; i++) {
		const sig = cached[i];
		const doc = documents[i];
		if (
			!sig ||
			!doc ||
			sig.name !== doc.name ||
			sig.text !== doc.text ||
			sig.namespaceText !== (doc.namespaceText ?? "")
		) {
			return false;
		}
	}
	return true;
}

/**
 * A query term in the name counts this many times its IDF. The text part of a term is at most
 * `k1 + 1` (2.2) times its IDF and about 1 for a single mention, so a name match beats any number of
 * mentions in the description.
 */
const NAME_WEIGHT = 3;

/**
 * A query term in the namespace name, description, or instructions counts this many times its IDF. They
 * are shared by every tool of the server, so they help find the server but not the tool in it.
 */
const NAMESPACE_WEIGHT = 0.5;

/**
 * Okapi BM25 over the description, with the name and the namespace as separate fields:
 * - a tool that matches more of the query's terms, in any field, ranks above one that matches
 *   fewer, whatever their scores: for `screenshot window`, a tool whose description has both words
 *   beats `window`, whose name has one;
 * - a query term in the name scores more than any number of mentions in the description;
 * - a tool whose whole local name is in the query (`app` in `peekaboo app` for
 *   `mcp__peekaboo__app`) gets a bonus worth one more match of every query term, so among tools
 *   matching as many terms it mostly wins over tools that only mention the words;
 * - a query that is exactly a tool's name ranks that tool first, before coverage.
 *
 * The description alone is length-normalized, so a long name or long namespace instructions do
 * not lower a tool's score. Ties keep document order.
 */
export class Bm25Ranker implements ToolRanker {
	private readonly k1: number;
	private readonly b: number;
	private cachedSignatures: DocumentSignature[] | undefined;
	private cachedIndex: PreparedBm25Index | undefined;
	private builds = 0;

	constructor(options: { k1?: number; b?: number } = {}) {
		this.k1 = options.k1 ?? 1.2;
		this.b = options.b ?? 0.75;
	}

	/** Number of times this ranker built a fresh BM25 index rather than reusing its memoized index. */
	get indexBuildCount(): number {
		return this.builds;
	}

	prepareIndex(documents: readonly ToolSearchDocument[]): PreparedBm25Index {
		if (this.cachedIndex && this.cachedSignatures && documentsMatch(this.cachedSignatures, documents)) {
			return this.cachedIndex;
		}
		this.builds++;
		const index = prepareBm25Index(documents);
		this.cachedSignatures = documents.map((doc) => ({
			name: doc.name,
			text: doc.text,
			namespaceText: doc.namespaceText ?? "",
		}));
		this.cachedIndex = index;
		return index;
	}

	rank(query: string, documents: readonly ToolSearchDocument[], limit: number): ToolSearchMatch[] {
		const queryTerms = new Set(tokenize(query));
		if (queryTerms.size === 0 || documents.length === 0 || limit <= 0) return [];
		return this.rankTerms(query, queryTerms, this.prepareIndex(documents), limit);
	}

	rankPrepared(query: string, index: PreparedBm25Index, limit: number): ToolSearchMatch[] {
		const queryTerms = new Set(tokenize(query));
		if (queryTerms.size === 0 || index.documents.length === 0 || limit <= 0) return [];
		return this.rankTerms(query, queryTerms, index, limit);
	}

	private rankTerms(
		query: string,
		queryTerms: ReadonlySet<string>,
		index: PreparedBm25Index,
		limit: number,
	): ToolSearchMatch[] {
		let fullNameBonus = 0;
		for (const term of queryTerms) fullNameBonus += index.idf.get(term) ?? index.missingTermIdf;
		const exactQuery = normalizeName(query);
		const matches: (ToolSearchMatch & { covered: number; exact: boolean })[] = [];
		for (const document of index.documents) {
			const norm = this.k1 * (1 - this.b + (this.b * document.textLength) / index.averageLength);
			let score = 0;
			let covered = 0;
			for (const term of queryTerms) {
				const count = document.textCounts.get(term) ?? 0;
				const tf = count > 0 && count + norm > 0 ? (count * (this.k1 + 1)) / (count + norm) : 0;
				const weight =
					(document.nameTerms.has(term) ? NAME_WEIGHT : 0) +
					(document.namespaceTerms.has(term) ? NAMESPACE_WEIGHT : 0) +
					tf;
				if (weight > 0) covered++;
				score += (index.idf.get(term) ?? index.missingTermIdf) * weight;
			}
			if (score === 0) continue;
			const local = document.localNameTerms;
			if (local.length > 0 && local.every((term) => queryTerms.has(term))) score += fullNameBonus;
			matches.push({ name: document.name, score, covered, exact: isExactNameQuery(exactQuery, document.name) });
		}
		return matches
			.sort((a, b) => Number(b.exact) - Number(a.exact) || b.covered - a.covered || b.score - a.score)
			.slice(0, limit)
			.map(({ name, score }) => ({ name, score }));
	}
}

export const toolSearchSchema = Type.Object({
	query: Type.String({ description: "Search query for deferred tools." }),
	limit: Type.Optional(
		Type.Number({ description: `Maximum number of tools to return. Defaults to ${DEFAULT_TOOL_SEARCH_LIMIT}.` }),
	),
});

export type ToolSearchInput = Static<typeof toolSearchSchema>;

export interface ToolSearchResultTool {
	name: string;
	description: string;
}

export interface ToolSearchToolDetails {
	/** Tools loaded by this call. */
	loaded: string[];
}

export interface ToolSearchToolOptions {
	/**
	 * The session's tools. `tool_search` searches the tools that are not declared to the model and
	 * activates the matches. Without it, the tool finds nothing. An `ExtensionAPI` fits.
	 */
	tools?: Pick<ExtensionAPI, "getAllTools" | "getActiveTools" | "setActiveTools">;
	/** Optional ranker instance to share or inspect BM25 index memoization. */
	ranker?: Bm25Ranker;
}

interface CachedCandidateDocument {
	description: string;
	parameters: unknown;
	namespaceName: string | undefined;
	namespaceDescription: string | undefined;
	namespaceInstructions: string | undefined;
	document: ToolSearchDocument;
}

/** Whether `tool_search` can load a tool with this exposure. */
function isSearchable(exposure: ToolExposure): boolean {
	return exposure === "codemode" || exposure === "deferred";
}

function getCandidateDocument(tool: ToolInfo, documentCache: Map<string, CachedCandidateDocument>): ToolSearchDocument {
	const cached = documentCache.get(tool.name);
	const namespace = tool.namespace;
	if (
		cached &&
		cached.description === tool.description &&
		cached.parameters === tool.parameters &&
		cached.namespaceName === namespace?.name &&
		cached.namespaceDescription === namespace?.description &&
		cached.namespaceInstructions === namespace?.instructions
	) {
		return cached.document;
	}
	const document = createToolSearchDocument(tool, namespace);
	documentCache.set(tool.name, {
		description: tool.description,
		parameters: tool.parameters,
		namespaceName: namespace?.name,
		namespaceDescription: namespace?.description,
		namespaceInstructions: namespace?.instructions,
		document,
	});
	return document;
}

/**
 * Rank the searchable tools that are not active yet and activate the matches, so the next model
 * call declares them. Activation is recorded in the transcript like any tool change.
 */
function searchAndLoad(
	tools: NonNullable<ToolSearchToolOptions["tools"]>,
	query: string,
	limit: number,
	ranker: Bm25Ranker,
	documentCache: Map<string, CachedCandidateDocument>,
): ToolSearchResultTool[] {
	const active = tools.getActiveTools();
	const activeSet = new Set(active);
	const allTools = tools.getAllTools();
	const candidates = allTools.filter((tool) => isSearchable(tool.exposure) && !activeSet.has(tool.name));
	if (documentCache.size > allTools.length * 2) {
		const known = new Set(allTools.map((tool) => tool.name));
		for (const name of documentCache.keys()) {
			if (!known.has(name)) documentCache.delete(name);
		}
	}
	const documents = candidates.map((tool) => getCandidateDocument(tool, documentCache));
	const matches = ranker.rank(query, documents, limit);
	if (matches.length > 0) tools.setActiveTools([...active, ...matches.map((match) => match.name)]);
	return matches.map((match) => ({
		name: match.name,
		description: candidates.find((tool) => tool.name === match.name)?.description ?? "",
	}));
}

/**
 * The `tool_search` description. It does not list the searchable tools or their namespaces, so it
 * stays the same while tools are registered, for example when MCP servers connect.
 */
export const TOOL_SEARCH_DESCRIPTION = `# Tool discovery\n\nSearches over deferred tool metadata with BM25 and exposes matching tools for the next model call.\n\nSome of the tools, such as tools of MCP servers, may not have been provided to you upfront, and you should use this tool (\`${TOOL_SEARCH_TOOL_NAME}\`) to search for the required tools. For MCP tool discovery, always use \`${TOOL_SEARCH_TOOL_NAME}\`.`;

export function createToolSearchToolDefinition(
	options: ToolSearchToolOptions = {},
): ToolDefinition<typeof toolSearchSchema, ToolSearchToolDetails> {
	const ranker = options.ranker ?? new Bm25Ranker();
	const documentCache = new Map<string, CachedCandidateDocument>();
	return {
		name: TOOL_SEARCH_TOOL_NAME,
		label: TOOL_SEARCH_TOOL_NAME,
		description: TOOL_SEARCH_DESCRIPTION,
		promptSnippet: "Search for tools that are not loaded yet and load the matches",
		parameters: toolSearchSchema,
		// Searching is not something scripts need; it changes what the model sees.
		exposure: "model-only",
		// A query can match any tool that is not declared yet.
		reachesTools: () => "all",
		async execute(_toolCallId, { query, limit }) {
			if (query.trim() === "") throw new Error("query must not be empty");
			const requested = limit ?? DEFAULT_TOOL_SEARCH_LIMIT;
			if (!Number.isInteger(requested) || requested <= 0) throw new Error("limit must be a positive integer");
			const clamped = requested > MAX_TOOL_SEARCH_LIMIT;
			const max = clamped ? MAX_TOOL_SEARCH_LIMIT : requested;
			const tools = options.tools ? searchAndLoad(options.tools, query, max, ranker, documentCache) : [];
			const clampNote = clamped
				? `\n(Note: limit ${requested} exceeded maximum ${MAX_TOOL_SEARCH_LIMIT} and was clamped to ${MAX_TOOL_SEARCH_LIMIT}.)`
				: "";
			const text =
				tools.length === 0
					? `No matching tools found.${clampNote}`
					: `Loaded ${tools.length} tool${tools.length === 1 ? "" : "s"}. They are available from your next call:\n${tools
							.map((tool) => `- ${tool.name}: ${tool.description.trim().split(/\r?\n/)[0] ?? ""}`)
							.join("\n")}${clampNote}`;
			return { content: [{ type: "text", text }], details: { loaded: tools.map((tool) => tool.name) } };
		},
	};
}
