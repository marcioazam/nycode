import { stat as fsStat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { spawn } from "child_process";
import { Minimatch } from "minimatch";
import path from "path";
import { type Static, Type } from "typebox";
import { writeOutputFile } from "../../../fs/output-files.ts";
import { ensureTool } from "../../../management-http/tools-manager.ts";
import { isThreadSpawnEagain } from "../../../process/child-process.ts";
import type { ExtensionContext, ToolDefinition } from "../../extensions/types.ts";
import { pathExists, resolveToCwd } from "../path-resolution.ts";
import { findRenderers } from "../renderers/search/find.ts";
import { resolveToolTimeoutMs } from "../timeouts.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "../tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead } from "../truncate.ts";
import { capWeakFindResults, decodeSearchCursor, encodeSearchCursor, queryHash } from "./format.ts";

/** Relativize a find result against the search root and normalize it to posix separators. */
export function relativizeFindResultPath(
	resultPath: string,
	searchPath: string,
	pathModule: path.PlatformPath = path,
): string {
	const hadTrailingSeparator =
		resultPath.endsWith(pathModule.sep) || (pathModule.sep === "\\" && resultPath.endsWith("/"));
	const relativePath = pathModule.isAbsolute(resultPath) ? pathModule.relative(searchPath, resultPath) : resultPath;
	const posixPath = relativePath.split(pathModule.sep).join("/");
	return hadTrailingSeparator && !posixPath.endsWith("/") ? `${posixPath}/` : posixPath;
}

const findSchema = Type.Object({
	pattern: Type.String({
		description:
			"Glob pattern relative to the search directory, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth",
	}),
	path: Type.Optional(Type.String({ description: "Directory to search in (default: current directory)" })),
	offset: Type.Optional(
		Type.Number({ description: "Skip the first N results before applying limit (0-based, default: 0)" }),
	),
	limit: Type.Optional(Type.Number({ description: "Maximum number of results (default: 1000)" })),
	sortByMtime: Type.Optional(
		Type.Boolean({ description: "Sort results by modification time descending (default: true)" }),
	),
});

export const findToolSystemPromptContribution = {
	snippet: "Find files by glob pattern (respects .gitignore)",
	guidelines: [],
} as const;

export type FindToolInput = Static<typeof findSchema>;

/** experimental.searchV2 adds exclude globs and a page cursor (eval-gated: off, the schema stays as above). */
const findSchemaV2 = Type.Object({
	...findSchema.properties,
	exclude: Type.Optional(Type.Array(Type.String(), { description: "Globs to leave out, e.g. ['dist', '*.snap']" })),
	cursor: Type.Optional(Type.String({ description: "next_cursor from a truncated result, for the next page" })),
});

const DEFAULT_LIMIT = 1000;
const MAX_STAT_CANDIDATES = 5000;
const STAT_BATCH_SIZE = 32;

async function sortCandidatesByMtime(searchPath: string, candidates: string[]): Promise<string[]> {
	const entries: Array<{ rel: string; mtimeMs: number }> = [];
	for (let i = 0; i < candidates.length; i += STAT_BATCH_SIZE) {
		const slice = candidates.slice(i, i + STAT_BATCH_SIZE);
		const stats = await Promise.all(
			slice.map(async (rel) => {
				try {
					// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- `rel` is a path the search itself emitted under searchPath; only its mtime is read for sorting
					const s = await fsStat(path.resolve(searchPath, rel));
					return { rel, mtimeMs: s.mtimeMs };
				} catch {
					return { rel, mtimeMs: 0 };
				}
			}),
		);
		entries.push(...stats);
	}
	entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
	return entries.map((e) => e.rel);
}

export interface FindToolDetails {
	truncation?: TruncationResult;
	resultLimitReached?: number;
	fullOutputPath?: string;
}

/**
 * Pluggable operations for the find tool.
 * Override these to delegate file search to remote systems (for example SSH).
 */
export interface FindOperations {
	/** Check if path exists */
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	/** Find files matching glob pattern. Returns relative or absolute paths. */
	glob: (pattern: string, cwd: string, options: { ignore: string[]; limit: number }) => Promise<string[]> | string[];
}

const defaultFindOperations: FindOperations = {
	exists: pathExists,
	// This is a placeholder. Actual fd execution happens in execute() when no custom glob is provided.
	glob: () => [],
};

export interface FindToolOptions {
	/** Custom operations for find. Default: local filesystem plus fd */
	operations?: FindOperations;
	/** fd time limit; past it the paths found so far are returned. Default: TOOL_TIMEOUTS_MS.search. */
	timeoutMs?: number;
	/** experimental.searchV2: exclude globs, a page cursor and weak results (generated or deep paths) cut to samples. */
	searchV2?: boolean;
}

/** The searchV2 result list: weak results capped, a notice for what was left out. */
function shownResults(results: string[], v2: boolean): { shown: string[]; notice?: string } {
	if (!v2) return { shown: results };
	const { shown, omitted } = capWeakFindResults(results);
	return omitted > 0
		? {
				shown,
				notice: `${omitted} more results in generated, vendored or deep paths left out; narrow the pattern or path`,
			}
		: { shown };
}

export function createFindToolDefinition(
	cwd: string,
	options?: FindToolOptions,
): ToolDefinition<typeof findSchemaV2, FindToolDetails | undefined> {
	const customOps = options?.operations;
	const v2 = options?.searchV2 === true;
	const timeoutMs = resolveToolTimeoutMs("search", options?.timeoutMs);
	const timeoutNotice = `the search timed out after ${timeoutMs / 1000}s. Narrow the path or pattern for complete results`;
	return {
		name: "find",
		label: "find",
		description: `Search for files by glob pattern. Returns matching file paths relative to the search directory. Respects .gitignore. Output is truncated to ${DEFAULT_LIMIT} results or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
		promptSnippet: findToolSystemPromptContribution.snippet,
		// without searchV2 the schema is findSchemaV2 minus its two optional fields
		parameters: v2 ? findSchemaV2 : (findSchema as typeof findSchemaV2),
		async execute(
			_toolCallId,
			{ pattern, path: searchDir, offset, limit, sortByMtime, exclude, cursor }: Static<typeof findSchemaV2>,
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}

				let settled = false;
				let stopChild: (() => void) | undefined;
				const settle = (fn: () => void) => {
					if (settled) return;
					settled = true;
					signal?.removeEventListener("abort", onAbort);
					stopChild = undefined;
					fn();
				};
				const onAbort = () => {
					stopChild?.();
					settle(() => reject(new Error("Operation aborted")));
				};
				signal?.addEventListener("abort", onAbort, { once: true });

				const hash = v2 ? queryHash({ pattern, path: searchDir, sortByMtime, exclude }) : "";
				let cursorOffset = 0;
				if (v2 && cursor) {
					const decoded = decodeSearchCursor(cursor, hash);
					if (decoded.kind === "invalid") {
						settle(() =>
							resolve({
								content: [
									{ type: "text", text: `Invalid cursor (${decoded.reason}): repeat the search without it.` },
								],
								details: undefined,
							}),
						);
						return;
					}
					cursorOffset = decoded.payload.offset;
				}

				void (async () => {
					try {
						const searchPath = resolveToCwd(searchDir || ".", ctx?.cwd || cwd);
						// fd treats --max-results 0 as unlimited, so a limit below 1 means 1.
						const effectiveLimit = Math.max(1, Math.floor(limit ?? DEFAULT_LIMIT));
						// A searchV2 cursor carries the offset of its page.
						const effectiveOffset =
							cursorOffset > 0
								? cursorOffset
								: offset && offset > 0
									? Math.min(Math.floor(offset), Number.MAX_SAFE_INTEGER)
									: 0;
						const nextPage = (): string =>
							`Next page: cursor="${encodeSearchCursor({ queryHash: hash, offset: effectiveOffset + effectiveLimit, limit: effectiveLimit })}" (next_cursor)`;
						const ops = customOps ?? defaultFindOperations;

						// If custom operations provide glob(), use that instead of fd.
						if (customOps?.glob) {
							if (!(await ops.exists(searchPath))) {
								settle(() => reject(new Error(`Path not found: ${searchPath}`)));
								return;
							}
							if (signal?.aborted) {
								settle(() => reject(new Error("Operation aborted")));
								return;
							}
							// One result past offset + limit tells "exactly N matches" apart from "more than N".
							const results = await ops.glob(pattern, searchPath, {
								ignore: ["**/node_modules/**", "**/.git/**", ...(v2 ? (exclude ?? []) : [])],
								limit: effectiveOffset + effectiveLimit + 1,
							});
							if (signal?.aborted) {
								settle(() => reject(new Error("Operation aborted")));
								return;
							}
							const sliced = results.slice(effectiveOffset, effectiveOffset + effectiveLimit);
							if (sliced.length === 0) {
								settle(() =>
									resolve({
										content: [{ type: "text", text: "No files found matching pattern" }],
										details: undefined,
									}),
								);
								return;
							}

							const resultLimitReached = results.length > effectiveOffset + effectiveLimit;
							// Relativize paths against the search root for stable output.
							const relativized = sliced.map((p) => relativizeFindResultPath(p, searchPath));
							const { shown, notice } = shownResults(relativized, v2);
							const rawOutput = shown.join("\n");
							const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
							let resultOutput = truncation.content;
							const details: FindToolDetails = {};
							const notices: string[] = notice ? [notice] : [];
							if (resultLimitReached) {
								notices.push(
									v2
										? `${effectiveLimit} results limit reached. ${nextPage()}`
										: `${effectiveLimit} results limit reached`,
								);
								details.resultLimitReached = effectiveLimit;
							}
							if (truncation.truncated) {
								const fullOutputPath = await writeOutputFile("nycode-find", ".txt", rawOutput).catch(
									() => undefined,
								);
								notices.push(
									fullOutputPath
										? `${formatSize(DEFAULT_MAX_BYTES)} limit reached; narrow path or tighten pattern. Full output: ${fullOutputPath}`
										: `${formatSize(DEFAULT_MAX_BYTES)} limit reached; narrow path or tighten pattern`,
								);
								details.truncation = truncation;
								if (fullOutputPath) details.fullOutputPath = fullOutputPath;
							}
							if (notices.length > 0) {
								resultOutput += `\n\n[${notices.join(". ")}]`;
							}
							settle(() =>
								resolve({
									content: [{ type: "text", text: resultOutput }],
									details: Object.keys(details).length > 0 ? details : undefined,
								}),
							);
							return;
						}

						// Default implementation uses fd.
						const fdPath = await ensureTool("fd");
						if (signal?.aborted) {
							settle(() => reject(new Error("Operation aborted")));
							return;
						}
						if (!fdPath) {
							settle(() => reject(new Error("fd is not available and could not be downloaded")));
							return;
						}

						const args: string[] = ["--color=never", "--hidden", "--exclude", ".git"];
						if (v2) for (const ex of exclude ?? []) args.push("--exclude", ex.replace(/^(?:\.\/)+/, ""));

						// fd normally ignores .gitignore outside git repos, so keep --no-require-git
						// there. Inside repos, use fd's default git-aware behavior so parent
						// .gitignore rules stop at nested repo boundaries:
						// https://github.com/earendil-works/pi/issues/5960
						let insideGitRepo = false;
						for (let current = searchPath; ; ) {
							if (await pathExists(path.join(current, ".git"))) {
								insideGitRepo = true;
								break;
							}
							const parent = path.dirname(current);
							if (parent === current) break;
							current = parent;
						}
						if (!insideGitRepo) args.push("--no-require-git");

						// fd --glob matches against the basename unless --full-path is set; in --full-path
						// mode it matches against the absolute candidate path.
						// On Windows `\` is a path separator, so native patterns like 'src\**\*.ts' are
						// normalized to '/' (#9262). On POSIX `\` stays a glob escape character.
						let effectivePattern = process.platform === "win32" ? pattern.replaceAll("\\", "/") : pattern;
						// fd's full paths never contain "/./", so "./src/*.ts" would find nothing; drop the "./".
						effectivePattern = effectivePattern.replace(/^(?:\.\/)+/, "");
						const isPathPattern = effectivePattern.includes("/");
						// fd's smart case: an all-lowercase pattern matches case-insensitively.
						const ignoreCase = effectivePattern === effectivePattern.toLowerCase();
						// A relative path pattern is anchored at the search path, like grep's glob (#12066):
						// 'src/*.ts' finds 'src/a.ts' but not 'pkg/src/b.ts'; '**/src/*.ts' finds both.
						// Absolute patterns are matched as given.
						const isRelativePathPattern = isPathPattern && !path.isAbsolute(effectivePattern);
						const windowsPathMatcher =
							process.platform === "win32" && isPathPattern
								? new Minimatch(effectivePattern.replace(/\/\*\*$/, "/**/*"), {
										dot: true,
										noext: true,
										nocase: ignoreCase,
									})
								: undefined;
						const useMtimeSort = sortByMtime !== false;
						const scanCap = useMtimeSort
							? Math.max(MAX_STAT_CANDIDATES, effectiveOffset + effectiveLimit + 1)
							: effectiveOffset + effectiveLimit + 1;
						if (windowsPathMatcher) {
							args.push("--", "", searchPath);
						} else {
							// Gather up to MAX_STAT_CANDIDATES before mtime sorting so recently modified files
							// later in the directory walk are not missed.
							args.push("--glob", "--max-results", String(scanCap));
							if (isPathPattern) args.push("--full-path");
							if (isRelativePathPattern) {
								const escapedRoot = searchPath.replace(/\/+$/, "").replace(/[\\*?[\]{}]/g, "\\$&");
								effectivePattern = `${escapedRoot}/${effectivePattern}`;
								if (ignoreCase) args.push("--ignore-case");
							}
							args.push("--", effectivePattern, searchPath);
						}

						// An abort during the .git lookup above already rejected the call, but there was no
						// child to stop yet. Do not start fd.
						if (signal?.aborted) return;
						// One deadline for both attempts: the EAGAIN retry only gets the time left.
						const deadline = Date.now() + timeoutMs;
						const runFd = (singleThreaded: boolean): void => {
							const child = spawn(fdPath, singleThreaded ? ["-j", "1", ...args] : args, {
								stdio: ["ignore", "pipe", "pipe"],
								windowsHide: true,
							});
							const rl = createInterface({ input: child.stdout });
							let stderr = "";
							const candidates: string[] = [];
							let hitScanCap = false;
							let timedOut = false;

							stopChild = () => {
								if (!child.killed) {
									child.kill();
								}
							};
							const timer = setTimeout(
								() => {
									// Already killed (scan cap): the stop was not caused by the timeout.
									if (child.killed) return;
									timedOut = true;
									stopChild?.();
								},
								Math.max(0, deadline - Date.now()),
							);
							const cleanup = () => {
								clearTimeout(timer);
								rl.close();
							};

							child.stderr?.on("data", (chunk) => {
								stderr += chunk.toString();
							});

							rl.on("line", (rawLine) => {
								const line = rawLine.replace(/\r$/, "");
								if (!line) return;
								const result = relativizeFindResultPath(line, searchPath);
								if (windowsPathMatcher && !windowsPathMatcher.match(isRelativePathPattern ? result : line))
									return;
								if (candidates.length >= scanCap) {
									hitScanCap = true;
									if (windowsPathMatcher) stopChild?.();
									return;
								}
								candidates.push(result);
							});

							child.on("error", (error) => {
								cleanup();
								settle(() => reject(new Error(`Failed to run fd: ${error.message}`)));
							});

							child.on("close", async (code) => {
								cleanup();
								void (async () => {
									try {
										if (signal?.aborted) {
											settle(() => reject(new Error("Operation aborted")));
											return;
										}
										if (code !== 0 && candidates.length === 0 && !timedOut) {
											if (!singleThreaded && isThreadSpawnEagain(stderr)) {
												if (Date.now() >= deadline) {
													const text = `No files found before ${timeoutNotice}`;
													settle(() => resolve({ content: [{ type: "text", text }], details: undefined }));
													return;
												}
												runFd(true);
												return;
											}
											const errorMsg = stderr.trim() || `fd exited with code ${code}`;
											settle(() => reject(new Error(errorMsg)));
											return;
										}
										if (candidates.length === 0) {
											const text = timedOut
												? `No files found before ${timeoutNotice}`
												: "No files found matching pattern";
											settle(() => resolve({ content: [{ type: "text", text }], details: undefined }));
											return;
										}

										const ordered = useMtimeSort
											? await sortCandidatesByMtime(searchPath, candidates)
											: candidates;
										if (signal?.aborted) {
											settle(() => reject(new Error("Operation aborted")));
											return;
										}
										const sliced = ordered.slice(effectiveOffset, effectiveOffset + effectiveLimit);
										if (sliced.length === 0) {
											settle(() =>
												resolve({
													content: [{ type: "text", text: "No files found matching pattern" }],
													details: undefined,
												}),
											);
											return;
										}
										const resultLimitReached =
											ordered.length > effectiveOffset + effectiveLimit || hitScanCap;

										const { shown, notice } = shownResults(sliced, v2);
										const storedResults: string[] = [];
										let outputBytes = 0;
										for (const result of shown) {
											// Spill bounded full lines up to 16 MiB so byte-truncated results remain inspectable on disk.
											if (outputBytes - 1 <= 16 * 1024 * 1024) storedResults.push(result);
											outputBytes += Buffer.byteLength(result, "utf-8") + 1;
										}

										const rawOutput = storedResults.join("\n");
										const truncation = {
											...truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER }),
											totalLines: shown.length,
											totalBytes: outputBytes - 1,
										};
										let resultOutput = truncation.content;
										const details: FindToolDetails = {};
										const notices: string[] = notice ? [notice] : [];
										if (timedOut) notices.push(`Partial results: ${timeoutNotice}`);
										if (resultLimitReached) {
											notices.push(
												v2
													? `${effectiveLimit} results limit reached. ${nextPage()}, or refine pattern`
													: `${effectiveLimit} results limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
											);
											details.resultLimitReached = effectiveLimit;
										}
										if (truncation.truncated) {
											const fullOutputPath = await writeOutputFile("nycode-find", ".txt", rawOutput).catch(
												() => undefined,
											);
											notices.push(
												fullOutputPath
													? `${formatSize(DEFAULT_MAX_BYTES)} limit reached; narrow path or tighten pattern. Full output: ${fullOutputPath}`
													: `${formatSize(DEFAULT_MAX_BYTES)} limit reached; narrow path or tighten pattern`,
											);
											details.truncation = truncation;
											if (fullOutputPath) details.fullOutputPath = fullOutputPath;
										}
										if (notices.length > 0) {
											resultOutput += `\n\n[${notices.join(". ")}]`;
										}
										settle(() =>
											resolve({
												content: [{ type: "text", text: resultOutput }],
												details: Object.keys(details).length > 0 ? details : undefined,
											}),
										);
									} catch (err) {
										settle(() => reject(err instanceof Error ? err : new Error(String(err))));
									}
								})();
							});
						};
						runFd(false);
					} catch (e) {
						if (signal?.aborted) {
							settle(() => reject(new Error("Operation aborted")));
							return;
						}
						const error = e instanceof Error ? e : new Error(String(e));
						settle(() => reject(error));
					}
				})();
			});
		},
		...findRenderers,
	};
}

export function createFindTool(cwd: string, options?: FindToolOptions): TypeBoxAgentTool<typeof findSchemaV2> {
	return wrapToolDefinition(createFindToolDefinition(cwd, options));
}
