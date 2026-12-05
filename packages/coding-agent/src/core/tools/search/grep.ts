import { stat as fsStat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { spawn } from "child_process";
import path from "path";
import { type Static, Type } from "typebox";
import { writeOutputFile } from "../../../fs/output-files.ts";
import { ensureTool } from "../../../management-http/tools-manager.ts";
import { isThreadSpawnEagain } from "../../../process/child-process.ts";
import type { ExtensionContext, ExtensionToolContext, ToolDefinition } from "../../extensions/types.ts";
import { GREP_DENY_GLOBS, isReadDenied } from "../../permissions/guard/rules/read.ts";
import { resolveToCwd } from "../path-resolution.ts";
import { grepRenderers } from "../renderers/search/grep.ts";
import { resolveToolTimeoutMs } from "../timeouts.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "../tool-definition-wrapper.ts";
import {
	DEFAULT_MAX_BYTES,
	formatSize,
	GREP_MAX_LINE_LENGTH,
	type TruncationResult,
	truncateHead,
	truncateLine,
} from "../truncate.ts";
import {
	checkGrepPattern,
	decodeSearchCursor,
	encodeSearchCursor,
	formatGroupedGrep,
	type GrepRow,
	gitModifiedFiles,
	queryHash,
} from "./format.ts";

export type GrepOutputMode = "content" | "files_with_matches" | "count";

const grepSchema = Type.Object({
	pattern: Type.String({ description: "Search pattern (regex or literal string)" }),
	path: Type.Optional(Type.String({ description: "Directory or file to search (default: current directory)" })),
	glob: Type.Optional(
		Type.String({
			description:
				"Filter files by glob pattern relative to path, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth",
		}),
	),
	type: Type.Optional(Type.String({ description: "Filter files by ripgrep type, e.g. 'ts', 'py', 'rust'" })),
	outputMode: Type.Optional(
		Type.Union([Type.Literal("content"), Type.Literal("files_with_matches"), Type.Literal("count")], {
			description: "Output mode: 'content' (default), 'files_with_matches', or 'count'",
		}),
	),
	multiline: Type.Optional(
		Type.Boolean({ description: "Enable multiline matching where '.' matches newlines (default: false)" }),
	),
	ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive search (default: false)" })),
	literal: Type.Optional(
		Type.Boolean({ description: "Treat pattern as literal string instead of regex (default: false)" }),
	),
	context: Type.Optional(
		Type.Number({ description: "Number of lines to show before and after each match (default: 0)" }),
	),
	beforeContext: Type.Optional(Type.Number({ description: "Number of lines to show before each match" })),
	afterContext: Type.Optional(Type.Number({ description: "Number of lines to show after each match" })),
	offset: Type.Optional(
		Type.Number({ description: "Skip the first N matches/results before applying limit (0-based, default: 0)" }),
	),
	limit: Type.Optional(Type.Number({ description: "Maximum number of matches to return (default: 100)" })),
});

export const grepToolSystemPromptContribution = {
	snippet: "Search file contents for patterns (respects .gitignore)",
	guidelines: [],
} as const;

export type GrepToolInput = Static<typeof grepSchema>;

/** experimental.searchV2 adds exclude globs and a page cursor (eval-gated: off, the schema stays as above). */
const grepSchemaV2 = Type.Object({
	...grepSchema.properties,
	exclude: Type.Optional(Type.Array(Type.String(), { description: "Globs to leave out, e.g. ['dist/**', '*.snap']" })),
	cursor: Type.Optional(Type.String({ description: "next_cursor from a truncated result, for the next page" })),
});

// Fallback for a word with no exact hit: case-insensitive, any `-`/`_` between its letters, at most this many rows.
const FALLBACK_LIMIT = 20;
const FALLBACK_WORD = /^[A-Za-z0-9_-]{3,}$/;
const DEFAULT_LIMIT = 100;

export interface GrepToolDetails {
	truncation?: TruncationResult;
	matchLimitReached?: number;
	linesTruncated?: boolean;
	fullOutputPath?: string;
}

/**
 * Pluggable operations for the grep tool.
 * The search itself always runs the local ripgrep; to search a remote system, override the tool's execute().
 */
export interface GrepOperations {
	/** Check if path is a directory. Throws if path does not exist. */
	isDirectory: (absolutePath: string) => Promise<boolean> | boolean;
	/**
	 * @deprecated Ignored. Context lines come directly from ripgrep. Override the tool's execute() for remote search.
	 */
	readFile?: (absolutePath: string) => Promise<string> | string;
}

const defaultGrepOperations: GrepOperations = {
	isDirectory: async (p) => (await fsStat(p)).isDirectory(),
};

/** A ripgrep `--json` event; only the fields read here, all unchecked until narrowed. */
interface RgEvent {
	type?: unknown;
	data?: { path?: RgText; line_number?: unknown; lines?: RgText };
}
type RgText = { text?: string; bytes?: string };

/** Decode a ripgrep JSON text field (path or line). Non-UTF-8 data arrives base64-encoded in `bytes`. */
function decodeRgText(data: RgText | undefined): string {
	if (typeof data?.text === "string") return data.text;
	if (typeof data?.bytes === "string") return Buffer.from(data.bytes, "base64").toString("utf-8");
	return "";
}

/** Fail-closed secret check for paths searched or emitted by ripgrep. */
function isDeniedPath(absPath: string): boolean {
	try {
		return isReadDenied(absPath);
	} catch {
		return true;
	}
}

export interface GrepToolOptions {
	/** Custom operations for grep. Default: local filesystem plus ripgrep */
	operations?: GrepOperations;
	/** Search time limit; past it the matches found so far are returned. Default: TOOL_TIMEOUTS_MS.search. */
	timeoutMs?: number;
	/**
	 * experimental.searchV2: refuse everything-matching patterns, smart case, exclude globs, rows grouped by file with
	 * a git mark, a page cursor, and one case-insensitive fallback for a word with no exact hit.
	 */
	searchV2?: boolean;
}

export function createGrepToolDefinition(
	cwd: string,
	options?: GrepToolOptions,
): ToolDefinition<typeof grepSchemaV2, GrepToolDetails | undefined> {
	const customOps = options?.operations;
	const v2 = options?.searchV2 === true;
	const timeoutMs = resolveToolTimeoutMs("search", options?.timeoutMs);
	const timeoutNotice = `the search timed out after ${timeoutMs / 1000}s. Narrow the path, glob or pattern for complete results`;
	const definition: ToolDefinition<typeof grepSchemaV2, GrepToolDetails | undefined> = {
		name: "grep",
		label: "grep",
		description: `Search file contents for a pattern. Returns matching lines with file paths and line numbers. Respects .gitignore. Output is truncated to ${DEFAULT_LIMIT} matches or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Long lines are truncated to ${GREP_MAX_LINE_LENGTH} chars.`,
		promptSnippet: grepToolSystemPromptContribution.snippet,
		// without searchV2 the schema is grepSchemaV2 minus its two optional fields
		parameters: v2 ? grepSchemaV2 : (grepSchema as typeof grepSchemaV2),
		async execute(
			_toolCallId,
			params: Static<typeof grepSchemaV2>,
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			const {
				pattern,
				path: searchDir,
				glob,
				type,
				outputMode,
				multiline,
				ignoreCase,
				literal,
				context,
				beforeContext,
				afterContext,
				offset,
				limit,
				exclude,
				cursor,
			} = params;
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}
				let settled = false;
				const settle = (fn: () => void) => {
					if (!settled) {
						settled = true;
						fn();
					}
				};

				const query = {
					pattern,
					path: searchDir,
					glob,
					type,
					outputMode,
					multiline,
					ignoreCase,
					literal,
					context,
					beforeContext,
					afterContext,
					exclude,
				};
				const hash = v2 ? queryHash(query) : "";
				let cursorOffset = 0;
				if (v2) {
					const check = checkGrepPattern(pattern);
					if (check.kind === "rejected_wildcard") {
						resolve({ content: [{ type: "text", text: check.message }], details: undefined });
						return;
					}
					if (cursor) {
						const decoded = decodeSearchCursor(cursor, hash);
						if (decoded.kind === "invalid") {
							resolve({
								content: [
									{ type: "text", text: `Invalid cursor (${decoded.reason}): repeat the search without it.` },
								],
								details: undefined,
							});
							return;
						}
						cursorOffset = decoded.payload.offset;
					}
				}

				void (async () => {
					try {
						const rgPath = await ensureTool("rg");
						if (!rgPath) {
							settle(() => reject(new Error("ripgrep (rg) is not available and could not be downloaded")));
							return;
						}

						const searchPath = resolveToCwd(searchDir || ".", ctx?.cwd || cwd);
						const ops = customOps ?? defaultGrepOperations;
						let isDirectory: boolean;
						try {
							isDirectory = await ops.isDirectory(searchPath);
						} catch {
							settle(() => reject(new Error(`Path not found: ${searchPath}`)));
							return;
						}
						if (isDeniedPath(searchPath)) {
							settle(() =>
								resolve({ content: [{ type: "text", text: "No matches found" }], details: undefined }),
							);
							return;
						}

						const mode: GrepOutputMode = outputMode ?? "content";
						// Clamp so String() never yields exponent notation, which rg rejects.
						const clampInt = (n: number | undefined): number =>
							n && n > 0 ? Math.min(Math.floor(n), Number.MAX_SAFE_INTEGER) : 0;
						const contextValue = clampInt(context);
						const beforeValue = beforeContext !== undefined ? clampInt(beforeContext) : contextValue;
						const afterValue = afterContext !== undefined ? clampInt(afterContext) : contextValue;
						// A searchV2 cursor carries the offset of its page.
						const effectiveOffset = cursorOffset > 0 ? cursorOffset : clampInt(offset);
						const effectiveLimit = Math.max(1, Math.floor(limit ?? DEFAULT_LIMIT));
						const formatPath = (filePath: string): string => {
							if (isDirectory) {
								const relative = path.relative(searchPath, path.resolve(searchPath, filePath));
								if (relative && !relative.startsWith("..")) {
									return relative.replace(/\\/g, "/");
								}
							}
							return path.basename(filePath);
						};

						// --no-config: the tool contract (literal, glob, limit, ...) must not depend on
						// ambient user config like RIPGREP_CONFIG_PATH. Always exclude .git/ metadata.
						const args: string[] = ["--no-config", "--color=never", "--hidden", "--glob", "!.git/"];
						// searchV2 pages by offset, so every scan of one query must use the same total order;
						// rg's parallel order is not stable. Sorting costs its parallelism (measured in the W2 doc).
						if (v2) args.push("--sort=path");
						if (mode === "files_with_matches") {
							args.push("--files-with-matches");
						} else if (mode === "count") {
							args.push("--count");
						} else {
							args.push("--json", "--line-number");
						}
						if (multiline) args.push("-U", "--multiline-dotall");
						if (ignoreCase) args.push("--ignore-case");
						else if (v2 && ignoreCase === undefined) args.push("--smart-case");
						if (literal) args.push("--fixed-strings");
						if (type) args.push("--type", type);
						// rg never matches a leading "./" ("./src/*.ts" finds nothing), so drop it; "!" negates.
						if (glob) args.push("--glob", glob.replace(/^(!?)(?:\.\/)+/, "$1"));
						// Exclude universally denied secret filenames after any user glob so later rules override it.
						for (const denyGlob of GREP_DENY_GLOBS) args.push("--glob", denyGlob);
						if (v2)
							for (const ex of exclude ?? [])
								args.push("--glob", `!${ex.replace(/^!+/, "").replace(/^(?:\.\/)+/, "")}`);
						if (mode === "content") {
							// rg emits the surrounding lines as `context` events, so no matched file is ever read here (#9276).
							if (beforeValue > 0 && afterValue > 0 && beforeValue === afterValue) {
								args.push("--context", String(beforeValue));
							} else {
								if (beforeValue > 0) args.push("--before-context", String(beforeValue));
								if (afterValue > 0) args.push("--after-context", String(afterValue));
							}
						}
						// rg roots --glob at its own cwd, so a directory search runs inside searchPath (#11807).
						// It searches "." because rg canonicalizes its cwd: with an absolute path, a symlinked
						// searchPath (macOS /tmp) would no longer lie under the glob root.
						args.push("--", pattern, isDirectory ? "." : searchPath);

						// One deadline for both attempts: the EAGAIN retry only gets the time left.
						const deadline = Date.now() + timeoutMs;
						const runRg = (singleThreaded: boolean): void => {
							const child = spawn(rgPath, singleThreaded ? ["-j", "1", ...args] : args, {
								cwd: isDirectory ? searchPath : undefined,
								stdio: ["ignore", "pipe", "pipe"],
								windowsHide: true,
							});
							const rl = createInterface({ input: child.stdout });
							let stderr = "";
							let matchCount = 0;
							let seenMatches = 0;
							const rows: GrepRow[] = [];
							let matchLimitReached = false;
							let linesTruncated = false;
							let aborted = false;
							let killedDueToLimit = false;
							let timedOut = false;
							const outputLines: string[] = [];

							const cleanup = () => {
								clearTimeout(timer);
								rl.close();
								signal?.removeEventListener("abort", onAbort);
							};
							const stopChild = (dueToLimit = false) => {
								if (!child.killed) {
									killedDueToLimit = dueToLimit;
									child.kill();
								}
							};
							const onAbort = () => {
								aborted = true;
								stopChild();
							};
							signal?.addEventListener("abort", onAbort, { once: true });
							const timer = setTimeout(
								() => {
									// Already killed (match limit, abort): the stop was not caused by the timeout.
									if (child.killed) return;
									timedOut = true;
									stopChild();
								},
								Math.max(0, deadline - Date.now()),
							);
							child.stderr?.on("data", (chunk) => {
								stderr += chunk.toString();
							});

							// Size of the full output, including lines past the byte cap that are counted but not stored.
							let outputBytes = 0;
							let outputLineCount = 0;
							let lastFile: string | undefined;
							// Set at the last allowed match. rg still sends that match's trailing context, kept up to
							// trailingContextEnd, and the limit notice waits for proof of one more match.
							let limitHit = false;
							let trailingContextEnd = 0;
							let done = false;
							let pendingContext: Array<{ filePath: string; lineNumber: number; lineText: string }> = [];
							const finish = () => {
								done = true;
								stopChild(true);
							};
							const appendRawOutputLine = (line: string) => {
								// Spill bounded full lines up to 16 MiB so byte-truncated searches remain inspectable on disk.
								if (outputBytes - 1 <= 16 * 1024 * 1024) outputLines.push(line);
								outputBytes += Buffer.byteLength(line, "utf-8") + 1;
								outputLineCount++;
							};
							const deniedMatches = new Map<string, boolean>();
							const isDeniedMatch = (filePath: string): boolean => {
								const cached = deniedMatches.get(filePath);
								if (cached !== undefined) return cached;
								// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- resolves ripgrep's emitted path solely to evaluate the fail-closed isDeniedPath check; no file I/O occurs
								const denied = isDeniedPath(isDirectory ? path.resolve(searchPath, filePath) : searchPath);
								deniedMatches.set(filePath, denied);
								return denied;
							};
							const pushLine = (filePath: string, lineNumber: number, lineText: string, isMatch: boolean) => {
								lastFile = filePath;
								const relativePath = formatPath(filePath);
								// Strip only the line terminator: a lone CR inside a line is content, as in the read tool.
								const sanitized = lineText.replace(/\r?\n?$/, "");
								const parts = multiline ? sanitized.split(/\r?\n/) : [sanitized];
								for (const [i, part] of parts.entries()) {
									const { text: truncatedText, wasTruncated } = truncateLine(part);
									if (wasTruncated) linesTruncated = true;
									const num = lineNumber + i;
									const line = isMatch
										? `${relativePath}:${num}: ${truncatedText}`
										: `${relativePath}-${num}- ${truncatedText}`;
									// The same 16 MiB bound as the raw lines, so the grouped rows never outgrow them.
									if (v2 && outputBytes - 1 <= 16 * 1024 * 1024)
										rows.push({ file: relativePath, line: num, text: truncatedText, isMatch });
									appendRawOutputLine(line);
								}
							};

							rl.on("line", (line) => {
								if (done || !line.trim()) return;
								if (mode === "files_with_matches" || mode === "count") {
									const raw = line.replace(/\r$/, "");
									let matchFilePath: string;
									let formatted: string;
									if (mode === "files_with_matches") {
										matchFilePath = raw;
										formatted = formatPath(raw);
									} else {
										const colonIdx = raw.lastIndexOf(":");
										if (colonIdx > 0) {
											matchFilePath = raw.slice(0, colonIdx);
											formatted = `${formatPath(matchFilePath)}:${raw.slice(colonIdx + 1)}`;
										} else {
											matchFilePath = searchPath;
											formatted = `${formatPath(searchPath)}:${raw}`;
										}
									}
									if (isDeniedMatch(matchFilePath)) return;
									seenMatches++;
									if (seenMatches <= effectiveOffset) return;
									if (matchCount >= effectiveLimit) {
										matchLimitReached = true;
										finish();
										return;
									}
									matchCount++;
									appendRawOutputLine(formatted);
									return;
								}
								let event: RgEvent | null;
								try {
									event = JSON.parse(line);
								} catch {
									return;
								}
								// rg's output is a trust boundary: a line such as `null` parses but is no event.
								if (typeof event !== "object" || event === null) return;
								const isMatch = event.type === "match";
								if (!isMatch && event.type !== "context") return;
								const filePath = decodeRgText(event.data?.path);
								const lineNumber = event.data?.line_number;
								if (!filePath || typeof lineNumber !== "number") return;
								if (isDeniedMatch(filePath)) return;
								const lineText = decodeRgText(event.data?.lines);
								if (effectiveOffset > 0 && seenMatches < effectiveOffset) {
									if (!isMatch) {
										const firstPending = pendingContext[0];
										if (firstPending && firstPending.filePath !== filePath) pendingContext = [];
										pendingContext.push({ filePath, lineNumber, lineText });
										return;
									}
									seenMatches++;
									pendingContext = [];
									return;
								}
								if (!limitHit) {
									if (pendingContext.length > 0) {
										if (isMatch) {
											for (const ctxLine of pendingContext) {
												if (
													ctxLine.filePath === filePath &&
													ctxLine.lineNumber >= lineNumber - beforeValue
												) {
													pushLine(ctxLine.filePath, ctxLine.lineNumber, ctxLine.lineText, false);
												}
											}
										}
										pendingContext = [];
									}
									pushLine(filePath, lineNumber, lineText, isMatch);
									if (!isMatch) return;
									seenMatches++;
									matchCount++;
									if (matchCount >= effectiveLimit) {
										limitHit = true;
										const lineSpan = multiline
											? lineText.replace(/\r?\n?$/, "").split(/\r?\n/).length - 1
											: 0;
										trailingContextEnd = lineNumber + lineSpan + afterValue;
									}
									return;
								}
								const inWindow = filePath === lastFile && lineNumber <= trailingContextEnd;
								// A match inside the last match's trailing context is shown as context.
								if (inWindow) pushLine(filePath, lineNumber, lineText, false);
								// Only another match proves that the limit cut results off.
								if (isMatch) matchLimitReached = true;
								if (matchLimitReached && !(inWindow && lineNumber < trailingContextEnd)) finish();
							});

							child.on("error", (error) => {
								cleanup();
								settle(() => reject(new Error(`Failed to run ripgrep: ${error.message}`)));
							});
							// rg exits 2 on any error, even after printing valid matches (an unreadable file in an
							// otherwise searchable tree). With matches in hand the result stands, with a warning;
							// without them the error is all there is (an invalid regex never searched anything).
							let partialSearchWarning: string | undefined;
							child.on("close", async (code) => {
								cleanup();
								if (aborted) {
									settle(() => reject(new Error("Operation aborted")));
									return;
								}
								if (!killedDueToLimit && !timedOut && code !== 0 && code !== 1) {
									if (code === 2 && matchCount > 0) {
										const firstLine = stderr
											.split("\n")
											.map((line) => line.trim())
											.find((line) => line.length > 0);
										partialSearchWarning = firstLine
											? `Some paths could not be searched: ${firstLine}`
											: "Some paths could not be searched";
									} else {
										if (!singleThreaded && matchCount === 0 && isThreadSpawnEagain(stderr)) {
											if (Date.now() >= deadline) {
												const text = `No matches found before ${timeoutNotice}`;
												settle(() => resolve({ content: [{ type: "text", text }], details: undefined }));
												return;
											}
											runRg(true);
											return;
										}
										const errorMsg = stderr.trim() || `ripgrep exited with code ${code}`;
										settle(() => reject(new Error(errorMsg)));
										return;
									}
								}
								if (matchCount === 0) {
									const fallback =
										v2 &&
										!timedOut &&
										!literal &&
										ignoreCase === undefined &&
										effectiveOffset === 0 &&
										FALLBACK_WORD.test(pattern);
									if (fallback) {
										const flexible = pattern.replace(/[-_]/g, "").split("").join("[-_]?");
										// A cursor is bound to the first query's hash, so the retry must not carry it.
										const { cursor: _cursor, ...withoutCursor } = params;
										const retry = definition.execute(
											_toolCallId,
											{
												...withoutCursor,
												pattern: flexible,
												ignoreCase: true,
												literal: false,
												limit: FALLBACK_LIMIT,
											},
											signal,
											_onUpdate,
											// the retry reads only ctx.cwd, which every caller's context carries
											ctx as ExtensionToolContext,
										);
										settle(() =>
											resolve(
												retry.then((r) => {
													const text = r.content[0]?.type === "text" ? r.content[0].text : "";
													if (text === "No matches found") return r;
													const header = "[fallback: case-insensitive/fuzzy matches — 0 exact hits]";
													return {
														...r,
														content: [{ type: "text" as const, text: `${header}\n${text}` }],
													};
												}),
											),
										);
										return;
									}
									const text = timedOut ? `No matches found before ${timeoutNotice}` : "No matches found";
									settle(() => resolve({ content: [{ type: "text", text }], details: undefined }));
									return;
								}

								const modified =
									v2 && mode === "content"
										? gitModifiedFiles(isDirectory ? searchPath : path.dirname(searchPath))
										: undefined;
								const rawOutput = modified
									? formatGroupedGrep(
											rows,
											// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- `file` is a path rg itself emitted under searchPath; it is only looked up in a set of git-modified paths, never opened
											(file) => modified.has(isDirectory ? path.resolve(searchPath, file) : searchPath),
										)
									: outputLines.join("\n");
								// Apply byte truncation. There is no line limit here because the match limit already capped rows.
								const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
								truncation.totalLines = outputLineCount;
								truncation.totalBytes = outputBytes - 1;
								let output = truncation.content;
								const details: GrepToolDetails = {};
								// Build actionable notices for truncation and match limits.
								const notices: string[] = [];
								if (partialSearchWarning) notices.push(partialSearchWarning);
								if (timedOut) notices.push(`Partial results: ${timeoutNotice}`);
								if (matchLimitReached && v2) {
									const next = encodeSearchCursor({
										queryHash: hash,
										offset: effectiveOffset + effectiveLimit,
										limit: effectiveLimit,
									});
									notices.push(
										`${effectiveLimit} matches limit reached. Next page: cursor="${next}" (next_cursor), or refine pattern`,
									);
									details.matchLimitReached = effectiveLimit;
								} else if (matchLimitReached) {
									notices.push(
										`${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
									);
									details.matchLimitReached = effectiveLimit;
								}
								if (truncation.truncated) {
									const fullOutputPath = await writeOutputFile("nycode-grep", ".txt", rawOutput).catch(
										() => undefined,
									);
									notices.push(
										fullOutputPath
											? `${formatSize(DEFAULT_MAX_BYTES)} limit reached; narrow path, add a glob filter, or tighten pattern. Full output: ${fullOutputPath}`
											: `${formatSize(DEFAULT_MAX_BYTES)} limit reached; narrow path, add a glob filter, or tighten pattern`,
									);
									details.truncation = truncation;
									if (fullOutputPath) details.fullOutputPath = fullOutputPath;
								}
								if (linesTruncated) {
									notices.push(
										`Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`,
									);
									details.linesTruncated = true;
								}
								if (notices.length > 0) output += `\n\n[${notices.join(". ")}]`;
								settle(() =>
									resolve({
										content: [{ type: "text", text: output }],
										details: Object.keys(details).length > 0 ? details : undefined,
									}),
								);
							});
						};
						runRg(false);
					} catch (err) {
						settle(() => reject(err instanceof Error ? err : new Error(String(err))));
					}
				})();
			});
		},
		...grepRenderers,
	};
	return definition;
}

export function createGrepTool(cwd: string, options?: GrepToolOptions): TypeBoxAgentTool<typeof grepSchemaV2> {
	return wrapToolDefinition(createGrepToolDefinition(cwd, options));
}
