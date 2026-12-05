import { type ChildProcess, spawn } from "node:child_process";
import { createReadStream, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExecOptions, type ExecProcess, type ExecResult, VM } from "@earendil-works/gondolin";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import gondolinExtension from "../../../../examples/extensions/gondolin/index.ts";
import type {
	ExtensionAPI,
	ExtensionToolContext,
	ToolDefinition,
	UserBashEvent,
	UserBashEventResult,
} from "../../../../src/core/extensions/types.ts";
import { backgroundShell } from "../../../../src/extensions/_shared/seams/background-shell.ts";

type OutputChunk = { stream: "stdout" | "stderr"; data: Buffer; text: string };
type RecordedExecCall = { command: string | string[]; options: ExecOptions | undefined };

// Minimal valid 1x1 PNG for testing ctx.model forwarding in the wrapped read tool.
const TINY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

function mapGuestPathToHost(workspaceDir: string, guestPath: string): string {
	if (guestPath === "/workspace") return workspaceDir;
	if (guestPath.startsWith("/workspace/")) {
		return join(workspaceDir, guestPath.slice("/workspace/".length));
	}
	return guestPath;
}

function createFakeExecProcess(
	command: string | string[],
	options: ExecOptions | undefined,
	workspaceDir: string,
	spawnedChildren: Set<ChildProcess>,
): ExecProcess {
	const argv = Array.isArray(command) ? command : ["/bin/sh", "-lc", command];
	const cwd = options?.cwd ? mapGuestPathToHost(workspaceDir, options.cwd) : workspaceDir;
	// Mirror a real isolated Gondolin guest: start from a clean guest environment,
	// overlaying ONLY what the caller explicitly passed in options.env.
	const envRecord: NodeJS.ProcessEnv = {
		PATH: process.env.PATH ?? "/usr/bin:/bin",
		HOME: workspaceDir,
	};
	if (options?.env && !Array.isArray(options.env)) {
		Object.assign(envRecord, options.env);
	}

	const child = spawn(argv[0]!, argv.slice(1), {
		cwd,
		env: envRecord,
		stdio: ["ignore", "pipe", "pipe"],
	});
	spawnedChildren.add(child);
	child.once("exit", () => {
		spawnedChildren.delete(child);
	});

	const stdoutChunks: Buffer[] = [];
	const stderrChunks: Buffer[] = [];
	const queue: OutputChunk[] = [];
	let done = false;
	let abortError: Error | undefined;
	let notify: (() => void) | undefined;

	const wake = () => {
		const cb = notify;
		notify = undefined;
		cb?.();
	};

	const onChunk = (stream: "stdout" | "stderr", data: Buffer) => {
		if (stream === "stdout") stdoutChunks.push(data);
		else stderrChunks.push(data);
		queue.push({ stream, data, text: data.toString("utf8") });
		wake();
	};

	child.stdout?.on("data", (data: Buffer) => onChunk("stdout", data));
	child.stderr?.on("data", (data: Buffer) => onChunk("stderr", data));

	let resolveResult!: (value: ExecResult) => void;
	let rejectResult!: (reason: Error) => void;
	const resultPromise = new Promise<ExecResult>((resolve, reject) => {
		resolveResult = resolve;
		rejectResult = reject;
	});
	resultPromise.catch(() => {});

	const finish = (exitCode: number) => {
		if (done) return;
		done = true;
		wake();
		const stdoutBuffer = Buffer.concat(stdoutChunks);
		const stderrBuffer = Buffer.concat(stderrChunks);
		resolveResult({
			id: 1,
			exitCode,
			stdout: stdoutBuffer.toString("utf8"),
			stderr: stderrBuffer.toString("utf8"),
			stdoutBuffer,
			stderrBuffer,
			ok: exitCode === 0,
			json: () => JSON.parse(stdoutBuffer.toString("utf8")),
			lines: () => stdoutBuffer.toString("utf8").split("\n"),
			toString: () => stdoutBuffer.toString("utf8"),
		} as unknown as ExecResult);
	};

	child.once("close", (code, signal) => {
		finish(code ?? (signal ? 128 : 1));
	});
	child.once("error", (err) => {
		if (done) return;
		done = true;
		abortError = err;
		wake();
		rejectResult(err);
	});

	if (options?.signal) {
		const onAbort = () => {
			if (done) return;
			done = true;
			abortError = new Error("exec aborted");
			wake();
			rejectResult(abortError);
		};
		if (options.signal.aborted) onAbort();
		else options.signal.addEventListener("abort", onAbort, { once: true });
	}

	async function* output(): AsyncGenerator<OutputChunk> {
		while (true) {
			if (queue.length > 0) {
				yield queue.shift()!;
				continue;
			}
			if (abortError) throw abortError;
			if (done) return;
			await new Promise<void>((resolve) => {
				notify = resolve;
			});
		}
	}

	return Object.assign(resultPromise, { output }) as unknown as ExecProcess;
}

function getTextResult(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content
		.filter((item): item is { type: "text"; text: string } => item.type === "text" && typeof item.text === "string")
		.map((item) => item.text)
		.join("\n");
}

describe("examples/extensions/gondolin Wave M7-A hardening", () => {
	let workspaceDir: string;
	const spawnedChildren = new Set<ChildProcess>();
	const tools = new Map<string, ToolDefinition>();
	const recordedExecCalls: RecordedExecCall[] = [];
	let userBashHandler: ((event: UserBashEvent, ctx: ExtensionToolContext) => Promise<UserBashEventResult>) | undefined;

	const readFileSpy = vi.fn();
	const readFileStreamSpy = vi.fn();

	const makeCtx = (overrides?: Partial<ExtensionToolContext>): ExtensionToolContext =>
		({
			hasUI: true,
			cwd: workspaceDir,
			ui: {
				setStatus() {},
				notify() {},
				theme: { fg: (_color: string, text: string) => text },
			},
			...overrides,
		}) as unknown as ExtensionToolContext;

	beforeAll(() => {
		workspaceDir = mkdtempSync(join(tmpdir(), "nycode-gondolin-m7a-"));

		readFileSpy.mockImplementation(async (guestPath: string, options?: { encoding?: BufferEncoding }) => {
			const hostPath = mapGuestPathToHost(workspaceDir, guestPath);
			if (options?.encoding) return fs.readFile(hostPath, options.encoding);
			return fs.readFile(hostPath);
		});

		readFileStreamSpy.mockImplementation(async (guestPath: string) => {
			const hostPath = mapGuestPathToHost(workspaceDir, guestPath);
			return createReadStream(hostPath);
		});

		const fakeVm = {
			id: "fake-gondolin-m7a-vm",
			fs: {
				access: async (guestPath: string) => fs.access(mapGuestPathToHost(workspaceDir, guestPath)),
				stat: async (guestPath: string) => fs.stat(mapGuestPathToHost(workspaceDir, guestPath)),
				listDir: async (guestPath: string) => fs.readdir(mapGuestPathToHost(workspaceDir, guestPath)),
				readFile: readFileSpy,
				readFileStream: readFileStreamSpy,
				writeFile: async (guestPath: string, data: string | Buffer) =>
					fs.writeFile(mapGuestPathToHost(workspaceDir, guestPath), data),
				mkdir: async (guestPath: string, options?: { recursive?: boolean }) => {
					await fs.mkdir(mapGuestPathToHost(workspaceDir, guestPath), options);
				},
			},
			exec: (command: string | string[], options?: ExecOptions) => {
				recordedExecCalls.push({ command, options });
				return createFakeExecProcess(command, options, workspaceDir, spawnedChildren);
			},
			close: async () => {},
		} as unknown as VM;

		vi.spyOn(VM, "create").mockResolvedValue(fakeVm);
		const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(workspaceDir);

		const api = {
			on(event: string, handler: (...args: unknown[]) => unknown) {
				if (event === "user_bash") {
					userBashHandler = handler as typeof userBashHandler;
				}
			},
			registerCommand() {},
			registerTool(def: ToolDefinition) {
				tools.set(def.name, def);
			},
		} as unknown as ExtensionAPI;

		gondolinExtension(api);
		cwdSpy.mockRestore();
	});

	afterEach(() => {
		for (const child of spawnedChildren) {
			try {
				child.kill("SIGKILL");
			} catch {
				// Already exited.
			}
		}
		spawnedChildren.clear();
		recordedExecCalls.length = 0;
		readFileSpy.mockClear();
		readFileStreamSpy.mockClear();
	});

	afterAll(() => {
		vi.restoreAllMocks();
		rmSync(workspaceDir, { recursive: true, force: true });
	});

	describe("S02G2R2-002: find and grep respect .gitignore and .ignore", () => {
		it("excludes gitignored files, directories, and glob patterns while honoring negation", async () => {
			const caseDir = join(workspaceDir, "gitignore-basic");
			mkdirSync(join(caseDir, "dist"), { recursive: true });
			mkdirSync(join(caseDir, "src"), { recursive: true });
			writeFileSync(
				join(caseDir, ".gitignore"),
				["# comment", "ignored.txt", "dist/", "*.secret", "!important.secret"].join("\n"),
			);
			writeFileSync(join(caseDir, "ignored.txt"), "needle_ignored\n");
			writeFileSync(join(caseDir, "dist", "bundle.js"), "needle_dist\n");
			writeFileSync(join(caseDir, "local.secret"), "needle_secret\n");
			writeFileSync(join(caseDir, "important.secret"), "needle_important\n");
			writeFileSync(join(caseDir, "src", "visible.ts"), "needle_visible\n");

			const findTool = tools.get("find")!;
			const grepTool = tools.get("grep")!;
			const ctx = makeCtx();

			const findIgnored = await findTool.execute(
				"f-ignored",
				{ path: "gitignore-basic", pattern: "ignored.txt" },
				undefined,
				undefined,
				ctx,
			);
			expect(getTextResult(findIgnored)).toBe("No files found matching pattern");

			const findAll = await findTool.execute(
				"f-all",
				{ path: "gitignore-basic", pattern: "*" },
				undefined,
				undefined,
				ctx,
			);
			const foundPaths = getTextResult(findAll).split("\n");
			expect(foundPaths).toContain("src/visible.ts");
			expect(foundPaths).toContain("important.secret");
			expect(foundPaths).not.toContain("ignored.txt");
			expect(foundPaths).not.toContain("dist/bundle.js");
			expect(foundPaths).not.toContain("local.secret");

			const grepIgnored = await grepTool.execute(
				"g-ignored",
				{ path: "gitignore-basic", pattern: "needle_ignored" },
				undefined,
				undefined,
				ctx,
			);
			expect(getTextResult(grepIgnored)).toBe("No matches found");

			const grepDist = await grepTool.execute(
				"g-dist",
				{ path: "gitignore-basic", pattern: "needle_dist" },
				undefined,
				undefined,
				ctx,
			);
			expect(getTextResult(grepDist)).toBe("No matches found");

			const grepImportant = await grepTool.execute(
				"g-important",
				{ path: "gitignore-basic", pattern: "needle_important" },
				undefined,
				undefined,
				ctx,
			);
			expect(getTextResult(grepImportant)).toContain("important.secret:1: needle_important");
		});

		it("applies ancestor .gitignore rules and nested .ignore rules when searching a subdirectory", async () => {
			const caseDir = join(workspaceDir, "gitignore-nested");
			mkdirSync(join(caseDir, "sub"), { recursive: true });
			writeFileSync(join(caseDir, ".gitignore"), "*.log\n");
			writeFileSync(join(caseDir, "sub", ".ignore"), "hidden-by-dotignore.txt\n");
			writeFileSync(join(caseDir, "sub", "debug.log"), "sub_log_token\n");
			writeFileSync(join(caseDir, "sub", "hidden-by-dotignore.txt"), "sub_dotignore_token\n");
			writeFileSync(join(caseDir, "sub", "keep.txt"), "sub_keep_token\n");

			const findTool = tools.get("find")!;
			const grepTool = tools.get("grep")!;
			const ctx = makeCtx();

			const findSub = await findTool.execute(
				"f-sub",
				{ path: "gitignore-nested/sub", pattern: "*" },
				undefined,
				undefined,
				ctx,
			);
			const foundPaths = getTextResult(findSub).split("\n");
			expect(foundPaths).toContain("keep.txt");
			expect(foundPaths).not.toContain("debug.log");
			expect(foundPaths).not.toContain("hidden-by-dotignore.txt");

			const grepSubLog = await grepTool.execute(
				"g-sub-log",
				{ path: "gitignore-nested/sub", pattern: "sub_log_token" },
				undefined,
				undefined,
				ctx,
			);
			expect(getTextResult(grepSubLog)).toBe("No matches found");

			const grepSubIgnore = await grepTool.execute(
				"g-sub-ignore",
				{ path: "gitignore-nested/sub", pattern: "sub_dotignore_token" },
				undefined,
				undefined,
				ctx,
			);
			expect(getTextResult(grepSubIgnore)).toBe("No matches found");
		});
	});

	describe("S02G2R2-003: grep streams files instead of reading them whole into memory", () => {
		it("streams candidate files via readFileStream and handles large sparse files without calling readFile", async () => {
			const caseDir = join(workspaceDir, "grep-stream");
			mkdirSync(caseDir, { recursive: true });
			const sparsePath = join(caseDir, "huge-sparse.bin");
			writeFileSync(sparsePath, "");
			truncateSync(sparsePath, 64 * 1024 * 1024);

			const textPath = join(caseDir, "sample.txt");
			writeFileSync(
				textPath,
				[
					"line one",
					"before context",
					"target match alpha",
					"after context",
					"trailing line",
					"target match beta",
				].join("\n"),
			);

			const grepTool = tools.get("grep")!;
			const ctx = makeCtx();

			const result = await grepTool.execute(
				"g-stream",
				{ path: "grep-stream", pattern: "target match", context: 1, limit: 1 },
				undefined,
				undefined,
				ctx,
			);

			const text = getTextResult(result);
			expect(text).toContain("sample.txt-2- before context");
			expect(text).toContain("sample.txt:3: target match alpha");
			expect(text).toContain("sample.txt-4- after context");
			expect(text).not.toContain("target match beta");

			expect(readFileStreamSpy).toHaveBeenCalled();
			const readFileTargets = readFileSpy.mock.calls.map((call) => String(call[0]));
			expect(readFileTargets.some((p) => p.endsWith("huge-sparse.bin"))).toBe(false);
			expect(readFileTargets.some((p) => p.endsWith("sample.txt"))).toBe(false);
		});
	});

	describe("S02G2R2-007: tool context forwarding and accurate run_in_background contract", () => {
		it("does not advertise unsupported run_in_background in bash schema and never escapes to host backgroundShell", async () => {
			const bashTool = tools.get("bash")!;
			const schemaProps = (bashTool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
			expect(schemaProps).not.toHaveProperty("run_in_background");
			expect(bashTool.description).toMatch(/background/i);

			const hostBackgroundSpy = vi.fn(() => ({ id: "host-bg-1", logPath: "/tmp/host-bg.log" }));
			const previousStarter = backgroundShell.get();
			backgroundShell.set(hostBackgroundSpy);
			try {
				await expect(
					bashTool.execute(
						"b-bg",
						{ command: "echo should-not-run-on-host", run_in_background: true } as unknown as { command: string },
						undefined,
						undefined,
						makeCtx({ hasUI: true }),
					),
				).rejects.toThrow(/gondolin/i);
				expect(hostBackgroundSpy).not.toHaveBeenCalled();
			} finally {
				backgroundShell.set(previousStarter);
			}
		});

		it("forwards ExtensionContext to wrapped tools such as read", async () => {
			const imgDir = join(workspaceDir, "ctx-forward");
			mkdirSync(imgDir, { recursive: true });
			writeFileSync(join(imgDir, "dot.png"), Buffer.from(TINY_PNG_BASE64, "base64"));

			const readTool = tools.get("read")!;
			const ctx = makeCtx({
				model: {
					id: "text-only-model",
					input: ["text"],
				} as ExtensionToolContext["model"],
			});

			const result = await readTool.execute("r-img", { path: "ctx-forward/dot.png" }, undefined, undefined, ctx);
			expect(result.details).toEqual({ imageUnsupportedByModel: "text-only-model" });
		});
	});

	describe("S02G2R2-010: walker does not follow symlinked directories or amplify cycles", () => {
		it("returns real files once and ignores symlinked directories and self-referential symlink cycles", async () => {
			const caseDir = join(workspaceDir, "symlink-test");
			mkdirSync(join(caseDir, "real-dir"), { recursive: true });
			writeFileSync(join(caseDir, "real-dir", "x.txt"), "unique_symlink_token\n");
			// a-link sorts alphabetically before real-dir so inode-only dedup would emit the symlink path instead.
			symlinkSync("real-dir", join(caseDir, "a-link"));
			symlinkSync("real-dir", join(caseDir, "z-link"));
			symlinkSync(".", join(caseDir, "cycle-a"));
			symlinkSync(".", join(caseDir, "cycle-b"));

			const findTool = tools.get("find")!;
			const grepTool = tools.get("grep")!;
			const ctx = makeCtx();

			const start = performance.now();
			const findResult = await findTool.execute(
				"f-sym",
				{ path: "symlink-test", pattern: "x.txt" },
				undefined,
				undefined,
				ctx,
			);
			const elapsedMs = performance.now() - start;

			expect(getTextResult(findResult)).toBe("real-dir/x.txt");
			expect(elapsedMs).toBeLessThan(3000);

			const grepResult = await grepTool.execute(
				"g-sym",
				{ path: "symlink-test", pattern: "unique_symlink_token" },
				undefined,
				undefined,
				ctx,
			);
			expect(getTextResult(grepResult)).toBe("real-dir/x.txt:1: unique_symlink_token");
		});

		it("cancels find when AbortSignal is aborted", async () => {
			const findTool = tools.get("find")!;
			const controller = new AbortController();
			controller.abort();
			await expect(
				findTool.execute(
					"f-abort",
					{ path: "symlink-test", pattern: "*" },
					controller.signal,
					undefined,
					makeCtx(),
				),
			).rejects.toThrow(/aborted/i);
		});
	});

	describe("S02G2R2-F3: sandboxed VM commands do not inherit host secret environment variables", () => {
		it("strips host secrets like ANTHROPIC_API_KEY while forwarding safe allowlisted and opted-in env vars", async () => {
			const savedAnthropic = process.env.ANTHROPIC_API_KEY;
			const savedAws = process.env.AWS_SECRET_ACCESS_KEY;
			const savedLang = process.env.LANG;
			const savedCustom = process.env.GONDOLIN_TEST_ALLOWED;
			const savedForward = process.env.GONDOLIN_FORWARD_ENV;

			process.env.ANTHROPIC_API_KEY = "sk-ant-host-secret-value";
			process.env.AWS_SECRET_ACCESS_KEY = "aws-host-secret-value";
			process.env.LANG = "C.UTF-8";
			process.env.GONDOLIN_TEST_ALLOWED = "opted-in-value";
			process.env.GONDOLIN_FORWARD_ENV = "GONDOLIN_TEST_ALLOWED";

			try {
				const bashTool = tools.get("bash")!;
				const result = await bashTool.execute(
					"b-env",
					{
						command: `printf "ant=%s|aws=%s|lang=%s|custom=%s" "\${ANTHROPIC_API_KEY:-unset}" "\${AWS_SECRET_ACCESS_KEY:-unset}" "\${LANG:-unset}" "\${GONDOLIN_TEST_ALLOWED:-unset}"`,
					},
					undefined,
					undefined,
					makeCtx(),
				);

				expect(getTextResult(result)).toBe("ant=unset|aws=unset|lang=C.UTF-8|custom=opted-in-value");

				const lastExec = recordedExecCalls[recordedExecCalls.length - 1];
				const forwardedEnv = lastExec?.options?.env;
				expect(forwardedEnv).toBeDefined();
				if (forwardedEnv && !Array.isArray(forwardedEnv)) {
					expect(forwardedEnv).not.toHaveProperty("ANTHROPIC_API_KEY");
					expect(forwardedEnv).not.toHaveProperty("AWS_SECRET_ACCESS_KEY");
					expect(forwardedEnv.LANG).toBe("C.UTF-8");
					expect(forwardedEnv.GONDOLIN_TEST_ALLOWED).toBe("opted-in-value");
				}

				expect(userBashHandler).toBeDefined();
				const userBashResult = await userBashHandler!(
					{ type: "user_bash", command: "env", cwd: workspaceDir, excludeFromContext: false },
					makeCtx(),
				);
				let userOut = "";
				await userBashResult.operations!.exec(`printf "%s" "\${ANTHROPIC_API_KEY:-unset}"`, workspaceDir, {
					onData: (chunk) => {
						userOut += chunk.toString("utf8");
					},
					env: process.env,
				});
				expect(userOut).toBe("unset");
			} finally {
				if (savedAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
				else process.env.ANTHROPIC_API_KEY = savedAnthropic;
				if (savedAws === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
				else process.env.AWS_SECRET_ACCESS_KEY = savedAws;
				if (savedLang === undefined) delete process.env.LANG;
				else process.env.LANG = savedLang;
				if (savedCustom === undefined) delete process.env.GONDOLIN_TEST_ALLOWED;
				else process.env.GONDOLIN_TEST_ALLOWED = savedCustom;
				if (savedForward === undefined) delete process.env.GONDOLIN_FORWARD_ENV;
				else process.env.GONDOLIN_FORWARD_ENV = savedForward;
			}
		});
	});

	describe("S02G2R2-004: trailing newline is not treated as an extra empty line in grep", () => {
		it("does not match ^$ on a trailing newline and reports only real empty lines", async () => {
			const caseDir = join(workspaceDir, "trailing-nl");
			mkdirSync(caseDir, { recursive: true });
			writeFileSync(join(caseDir, "single-lf.txt"), "abc\n");
			writeFileSync(join(caseDir, "single-crlf.txt"), "abc\r\n");
			writeFileSync(join(caseDir, "real-empty.txt"), "abc\n\n");
			writeFileSync(join(caseDir, "only-nl.txt"), "\n");

			const grepTool = tools.get("grep")!;
			const ctx = makeCtx();
			const run = (id: string, p: string) =>
				grepTool.execute(id, { path: p, pattern: "^$" }, undefined, undefined, ctx);

			expect(getTextResult(await run("g-lf", "trailing-nl/single-lf.txt"))).toBe("No matches found");
			expect(getTextResult(await run("g-crlf", "trailing-nl/single-crlf.txt"))).toBe("No matches found");
			expect(getTextResult(await run("g-real-empty", "trailing-nl/real-empty.txt"))).toBe("real-empty.txt:2: ");
			expect(getTextResult(await run("g-only-nl", "trailing-nl/only-nl.txt"))).toBe("only-nl.txt:1: ");
		});
	});

	describe("S02G2R2-005: fractional grep context and limit values are floored", () => {
		it("floors context=0.5 to 0 and context=1.9 to 1 with integer line numbers", async () => {
			const caseDir = join(workspaceDir, "fractional-ctx");
			mkdirSync(caseDir, { recursive: true });
			writeFileSync(
				join(caseDir, "sample.txt"),
				`${["line 1", "line 2", "target line", "line 4", "line 5", "line 6"].join("\n")}\n`,
			);

			const grepTool = tools.get("grep")!;
			const ctx = makeCtx();
			const run = (id: string, context: number) =>
				grepTool.execute(
					id,
					{ path: "fractional-ctx/sample.txt", pattern: "target line", context },
					undefined,
					undefined,
					ctx,
				);

			expect(getTextResult(await run("g-ctx-half", 0.5))).toBe("sample.txt:3: target line");
			const fracOut = getTextResult(await run("g-ctx-19", 1.9));
			expect(fracOut).toBe(getTextResult(await run("g-ctx-1", 1)));
			expect(fracOut).toBe(["sample.txt-2- line 2", "sample.txt:3: target line", "sample.txt-4- line 4"].join("\n"));
		});
	});

	describe("S02G2R2-006: exact grep match limit does not report truncation and preserves trailing context", () => {
		it("omits limit notice when match count exactly equals limit and preserves trailing context", async () => {
			const caseDir = join(workspaceDir, "limit-exact");
			mkdirSync(caseDir, { recursive: true });
			writeFileSync(join(caseDir, "one.txt"), `${["match one", "after 1", "after 2"].join("\n")}\n`);

			const grepTool = tools.get("grep")!;
			const res = await grepTool.execute(
				"g-lim-exact",
				{ path: "limit-exact", pattern: "match", limit: 1, context: 2 },
				undefined,
				undefined,
				makeCtx(),
			);
			expect(getTextResult(res)).toBe(
				["one.txt:1: match one", "one.txt-2- after 1", "one.txt-3- after 2"].join("\n"),
			);
			expect(res.details).toBeUndefined();
		});

		it("emits trailing context and reports limit notice only when another match exists", async () => {
			const caseDir = join(workspaceDir, "limit-exceeded");
			mkdirSync(caseDir, { recursive: true });
			writeFileSync(join(caseDir, "a.txt"), `${["match one", "after 1", "after 2"].join("\n")}\n`);
			writeFileSync(join(caseDir, "b.txt"), "match two\n");

			const grepTool = tools.get("grep")!;
			const res = await grepTool.execute(
				"g-lim-more",
				{ path: "limit-exceeded", pattern: "match", limit: 1, context: 2 },
				undefined,
				undefined,
				makeCtx(),
			);
			const text = getTextResult(res);
			expect(text).toContain("a.txt:1: match one\na.txt-2- after 1\na.txt-3- after 2");
			expect(text).toContain("[1 matches limit reached]");
			expect(text).not.toContain("b.txt");
			expect(res.details).toEqual({ matchLimitReached: 1 });
		});

		it("keeps trailing context when a second match falls inside the trailing window", async () => {
			const caseDir = join(workspaceDir, "limit-adjacent");
			mkdirSync(caseDir, { recursive: true });
			writeFileSync(join(caseDir, "adj.txt"), `${["match one", "match two", "after 2"].join("\n")}\n`);

			const grepTool = tools.get("grep")!;
			const res = await grepTool.execute(
				"g-lim-adj",
				{ path: "limit-adjacent/adj.txt", pattern: "match", limit: 1, context: 2 },
				undefined,
				undefined,
				makeCtx(),
			);
			expect(getTextResult(res)).toBe(
				[
					"adj.txt:1: match one",
					"adj.txt-2- match two",
					"adj.txt-3- after 2",
					"",
					"[1 matches limit reached]",
				].join("\n"),
			);
			expect(res.details).toEqual({ matchLimitReached: 1 });
		});
	});

	describe("S02G2R2-008: find returns consistent relative paths for absolute host, relative, and guest paths", () => {
		it("relativizes matches consistently when searching via absolute host path", async () => {
			const caseDir = join(workspaceDir, "find-ns", "sub");
			mkdirSync(caseDir, { recursive: true });
			writeFileSync(join(caseDir, "a.ts"), "export const a = 1;\n");

			const findTool = tools.get("find")!;
			const ctx = makeCtx();
			const run = (id: string, p: string) =>
				findTool.execute(id, { path: p, pattern: "a.ts" }, undefined, undefined, ctx);

			expect(getTextResult(await run("f-host-abs", caseDir))).toBe("a.ts");
			expect(getTextResult(await run("f-rel", "find-ns/sub"))).toBe("a.ts");
			expect(getTextResult(await run("f-guest-abs", "/workspace/find-ns/sub"))).toBe("a.ts");
		});
	});

	describe("S02G2R2-009: toGuestPath preserves trailing whitespace in valid POSIX filenames", () => {
		it("reads, edits, and writes filenames with trailing spaces without touching sibling names", async () => {
			const caseDir = join(workspaceDir, "trailing-space");
			mkdirSync(caseDir, { recursive: true });
			writeFileSync(join(caseDir, "foo"), "plain-foo\n");
			writeFileSync(join(caseDir, "foo "), "space-foo\n");

			const readTool = tools.get("read")!;
			const editTool = tools.get("edit")!;
			const writeTool = tools.get("write")!;
			const ctx = makeCtx();

			const readRes = await readTool.execute("r-space", { path: "trailing-space/foo " }, undefined, undefined, ctx);
			expect(getTextResult(readRes)).toContain("space-foo");
			expect(getTextResult(readRes)).not.toContain("plain-foo");

			await editTool.execute(
				"e-space",
				{ path: "trailing-space/foo ", edits: [{ oldText: "space-foo", newText: "edited-space-foo" }] },
				undefined,
				undefined,
				ctx,
			);
			expect(await fs.readFile(join(caseDir, "foo"), "utf8")).toBe("plain-foo\n");
			expect(await fs.readFile(join(caseDir, "foo "), "utf8")).toBe("edited-space-foo\n");

			await writeTool.execute(
				"w-space",
				{ path: "trailing-space/bar ", content: "new-bar-space\n" },
				undefined,
				undefined,
				ctx,
			);
			expect(await fs.readFile(join(caseDir, "bar "), "utf8")).toBe("new-bar-space\n");
			await expect(fs.access(join(caseDir, "bar"))).rejects.toThrow();
		});
	});
});
