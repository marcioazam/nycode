import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, createWriteStream, type WriteStream } from "node:fs";
import {
	access,
	appendFile,
	type FileHandle,
	lstat,
	mkdir,
	mkdtemp,
	opendir,
	open as openFile,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { constants as osConstants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Context } from "@nycode/chord/context";
import { StreamDecoder } from "./decode.ts";
import {
	type BinaryReader,
	type DirReader,
	type ExecutionEnv,
	ExecutionError,
	err,
	type FileChange,
	FileError,
	type FileInfo,
	type FileWatcher,
	ok,
	type Result,
	type ShellExecOptions,
	type ShellExecResult,
	type ShellOutputInfo,
	type TextLineReader,
	toError,
	type WatchTarget,
} from "./index.ts";
import {
	abortResult,
	fileInfoFromStats,
	isNodeError,
	NodeBinaryReader,
	NodeDirReader,
	NodeTextLineReader,
	resolvePath,
	symlinkRefused,
	toFileError,
} from "./node-files.ts";
import {
	getShellConfig,
	getShellEnv,
	killProcessTree,
	SHELL_COMMAND_ENV_VAR,
	waitForChildProcess,
} from "./node-shell.ts";
import { NodeFileWatcher, type NodeWatchOptions } from "./node-watch.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;
const SPILL_HIGH_WATER_MARK = 1024 * 1024;

type SpillChunk = string | Uint8Array;

function resolveTimeoutMs(timeout: number | undefined): Result<number | undefined, ExecutionError> {
	if (timeout === undefined) return ok(undefined);
	if (!Number.isFinite(timeout) || timeout <= 0) {
		return err(new ExecutionError("timeout", "Invalid timeout: must be a finite number of seconds"));
	}

	const timeoutMs = timeout * 1000;
	if (timeoutMs > MAX_TIMEOUT_MS) {
		return err(new ExecutionError("timeout", `Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`));
	}
	return ok(timeoutMs);
}

export class NodeExecutionEnv implements ExecutionEnv {
	/** Every local environment sees the same files. */
	readonly id: string = "node:local";
	cwd: string;
	private shellPath: string | undefined;
	private shellEnv: NodeJS.ProcessEnv | undefined;
	private watchOptions: NodeWatchOptions;
	private activeChildPids = new Set<number>();

	constructor(options: { cwd: string; shellPath?: string; shellEnv?: NodeJS.ProcessEnv; watch?: NodeWatchOptions }) {
		this.cwd = options.cwd;
		this.shellPath = options.shellPath;
		this.shellEnv = options.shellEnv;
		this.watchOptions = options.watch ?? {};
	}

	async watch(
		targets: readonly WatchTarget[],
		onChange: (change: FileChange) => void,
		context: Context,
	): Promise<Result<FileWatcher, FileError>> {
		const aborted = abortResult<FileWatcher>(context.abortSignal);
		if (aborted) return aborted;
		try {
			const watcher = await NodeFileWatcher.open(
				targets,
				(path) => resolvePath(this.cwd, path),
				onChange,
				this.watchOptions,
			);
			const afterOpenAbort = abortResult<FileWatcher>(context.abortSignal);
			if (afterOpenAbort) {
				await watcher.stop(context);
				return afterOpenAbort;
			}
			return ok(watcher);
		} catch (error) {
			return err(toFileError(error));
		}
	}

	async absolutePath(path: string, _context: Context): Promise<Result<string, FileError>> {
		return ok(resolvePath(this.cwd, path));
	}

	async joinPath(parts: string[], _context: Context): Promise<Result<string, FileError>> {
		return ok(join(...parts));
	}

	async exec(
		command: string | readonly string[],
		options: ShellExecOptions | undefined,
		context: Context,
	): Promise<Result<ShellExecResult, ExecutionError>> {
		const signal = context.abortSignal;
		if (signal?.aborted) return err(new ExecutionError("aborted", "aborted"));
		const timeoutMsResult = resolveTimeoutMs(options?.timeout);
		if (!timeoutMsResult.ok) return err(timeoutMsResult.error);
		const timeoutMs = timeoutMsResult.value;

		const cwd = options?.cwd ? resolvePath(this.cwd, options.cwd) : this.cwd;
		// A string runs through the shell; an argv array runs its program directly, without shell parsing.
		let program: string;
		let args: readonly string[];
		let stdinCommand: string | undefined;
		let envCommand: string | undefined;
		if (typeof command === "string") {
			const shellConfig = await getShellConfig(this.shellPath);
			if (!shellConfig.ok) return shellConfig;
			const transport = shellConfig.value.commandTransport ?? "argv";
			program = shellConfig.value.shell;
			args = transport === "argv" ? [...shellConfig.value.args, command] : shellConfig.value.args;
			stdinCommand = transport === "stdin" ? command : undefined;
			envCommand = transport === "env" ? command : undefined;
		} else {
			const [first, ...rest] = command;
			if (first === undefined) return err(new ExecutionError("spawn_error", "Empty argv: no program to run"));
			program = first;
			args = rest;
		}
		try {
			await access(cwd, constants.F_OK);
		} catch (error) {
			const cause = toError(error);
			return err(
				new ExecutionError(
					"spawn_error",
					`Working directory does not exist: ${cwd}\nCannot execute bash commands.`,
					cause,
				),
			);
		}

		return await new Promise((resolvePromise) => {
			let settled = false;
			let timedOut = false;
			let callbackError: ExecutionError | undefined;
			let spillError: ExecutionError | undefined;
			let child: ReturnType<typeof spawn> | undefined;
			let timeoutId: ReturnType<typeof setTimeout> | undefined;
			const spillPrefix: SpillChunk[] = [];
			let spillPath: string | undefined;
			const spillQueue: SpillChunk[] = [];
			let spillStart: Promise<void> | undefined;
			let spillStream: WriteStream | undefined;
			let spillBackpressured = false;

			const onAbort = () => {
				if (child?.pid) killProcessTree(child.pid);
			};
			const failCallback = (error: unknown) => {
				if (callbackError !== undefined) return;
				const cause = toError(error);
				callbackError = new ExecutionError("callback_error", cause.message, cause);
				onAbort();
			};
			// One decoder per stream, so a character split across chunks of one stream survives interleaving.
			const stdoutDecoder = new StreamDecoder();
			const stderrDecoder = new StreamDecoder();
			// No output reaches the caller after exec() settled, for example from a descendant holding stdio open.
			const emit = (text: string, stream: ShellOutputInfo["stream"]): void => {
				if (settled || text === "" || options?.onOutput === undefined || callbackError !== undefined) return;
				try {
					options.onOutput(text, context, { stream });
				} catch (error) {
					failCallback(error);
				}
			};
			// Output seen before the spill starts: counted against the thresholds and kept for the spill's prefix.
			let seenBytes = 0;
			let seenNewlines = 0;

			const settle = (result: Result<ShellExecResult, ExecutionError>) => {
				if (settled) return;
				settled = true;
				if (timeoutId) clearTimeout(timeoutId);
				if (signal) signal.removeEventListener("abort", onAbort);
				if (child?.pid) this.activeChildPids.delete(child.pid);
				resolvePromise(result);
			};
			const pauseOutput = () => {
				child?.stdout?.pause();
				child?.stderr?.pause();
			};
			const resumeOutput = () => {
				if (callbackError || spillError || timedOut || signal?.aborted || spillBackpressured) return;
				child?.stdout?.resume();
				child?.stderr?.resume();
			};
			const failSpill = (error: unknown) => {
				if (spillError !== undefined) return;
				const cause = toError(error);
				spillError = new ExecutionError(
					"unknown",
					`Failed to preserve complete shell output: ${cause.message}`,
					cause,
				);
				spillBackpressured = false;
				onAbort();
			};
			const writeSpill = (chunk: SpillChunk): void => {
				if (spillStream === undefined || chunk.length === 0) return;
				if (spillStream.write(chunk) || spillBackpressured) return;
				spillBackpressured = true;
				pauseOutput();
				spillStream.once("drain", () => {
					spillBackpressured = false;
					resumeOutput();
				});
			};
			const startSpill = (chunk: SpillChunk): void => {
				if (spillStream !== undefined) {
					writeSpill(chunk);
					return;
				}
				spillQueue.push(chunk);
				if (spillStart !== undefined) return;
				pauseOutput();
				spillStart = (async () => {
					const created = await this.createTempFile({ prefix: "nycode-output-", suffix: ".log" }, context);
					if (!created.ok) throw created.error;
					spillPath = created.value;
					spillStream = createWriteStream(spillPath, { flags: "a", highWaterMark: SPILL_HIGH_WATER_MARK });
					spillStream.on("error", failSpill);
					for (const queued of spillQueue) writeSpill(queued);
					spillQueue.length = 0;
				})()
					.catch(failSpill)
					.finally(resumeOutput);
			};
			const finishSpill = async (): Promise<void> => {
				await spillStart;
				const stream = spillStream;
				if (stream === undefined || spillError !== undefined || stream.destroyed) return;
				await new Promise<void>((resolveFinish) => {
					stream.once("error", () => resolveFinish());
					stream.once("finish", resolveFinish);
					stream.end();
				});
			};

			try {
				child = spawn(program, args, {
					cwd,
					detached: process.platform !== "win32",
					env: getShellEnv(
						this.shellEnv,
						envCommand === undefined ? options?.env : { ...options?.env, [SHELL_COMMAND_ENV_VAR]: envCommand },
						options?.inheritEnv,
					),
					stdio: [stdinCommand === undefined ? "ignore" : "pipe", "pipe", "pipe"],
					windowsHide: true,
				});
				if (child.pid) this.activeChildPids.add(child.pid);
				if (stdinCommand !== undefined) {
					child.stdin?.on("error", () => {});
					child.stdin?.end(stdinCommand);
				}
			} catch (error) {
				const cause = toError(error);
				settle(err(new ExecutionError("spawn_error", cause.message, cause)));
				return;
			}

			timeoutId =
				timeoutMs === undefined
					? undefined
					: setTimeout(() => {
							timedOut = true;
							onAbort();
						}, timeoutMs);

			if (signal) {
				if (signal.aborted) onAbort();
				else signal.addEventListener("abort", onAbort, { once: true });
			}

			const feed = (source: ShellOutputInfo["stream"], decoder: StreamDecoder) => (chunk: Uint8Array) => {
				emit(decoder.decode(chunk), source);
				const spill = options?.spill;
				if (spill === undefined || chunk.length === 0) return;
				if (spillStart !== undefined) {
					startSpill(chunk);
					return;
				}
				seenBytes += chunk.length;
				for (let index = chunk.indexOf(0x0a); index !== -1; index = chunk.indexOf(0x0a, index + 1)) seenNewlines++;
				const lines = seenNewlines + (chunk[chunk.length - 1] === 0x0a ? 0 : 1);
				if (seenBytes <= spill.afterBytes && lines <= spill.afterLines) {
					spillPrefix.push(chunk);
					return;
				}
				for (const prefix of spillPrefix) startSpill(prefix);
				spillPrefix.length = 0;
				startSpill(chunk);
			};
			child.stdout?.on("data", feed("stdout", stdoutDecoder));
			child.stderr?.on("data", feed("stderr", stderrDecoder));

			void waitForChildProcess(
				child,
				() =>
					spillError === undefined &&
					spillStart !== undefined &&
					(spillStream === undefined || spillBackpressured),
			).then(
				async ({ code, signal: exitSignal }) => {
					await finishSpill();
					emit(stdoutDecoder.decode(), "stdout");
					emit(stderrDecoder.decode(), "stderr");
					if (callbackError) {
						settle(err(callbackError));
						return;
					}
					const interrupted = timedOut
						? new ExecutionError("timeout", `timeout:${options?.timeout}`)
						: signal?.aborted
							? new ExecutionError("aborted", "aborted")
							: undefined;
					if (interrupted !== undefined) {
						if (spillPath !== undefined) interrupted.spillPath = spillPath;
						settle(err(interrupted));
						return;
					}
					if (spillError) {
						settle(err(spillError));
						return;
					}
					// A process killed by a signal (e.g. OOM killer) has no exit code; map it
					// to the conventional 128 + signal number so callers do not mistake it
					// for a successful exit.
					const exitCode = code ?? (exitSignal ? 128 + (osConstants.signals[exitSignal] ?? 0) : 1);
					settle(ok({ exitCode, ...(spillPath === undefined ? {} : { spillPath }) }));
				},
				(error: Error) => settle(err(new ExecutionError("spawn_error", error.message, error))),
			);
		});
	}

	async openTextLineReader(path: string, context: Context): Promise<Result<TextLineReader, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const aborted = abortResult<TextLineReader>(context.abortSignal, resolved);
		if (aborted) return aborted;
		try {
			const file = await openFile(resolved, "r");
			const afterOpenAbort = abortResult<TextLineReader>(context.abortSignal, resolved);
			if (afterOpenAbort) {
				await file.close().catch(() => undefined);
				return afterOpenAbort;
			}
			return ok(new NodeTextLineReader(file, resolved));
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<string>(signal, resolved);
		if (aborted) return aborted;
		try {
			return ok(await readFile(resolved, { encoding: "utf8", signal }));
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async readTextLines(
		path: string,
		options: { maxLines?: number } | undefined,
		context: Context,
	): Promise<Result<string[], FileError>> {
		if (options?.maxLines !== undefined && options.maxLines <= 0) return ok([]);
		const opened = await this.openTextLineReader(path, context);
		if (!opened.ok) return opened;
		const lines: string[] = [];
		try {
			while (options?.maxLines === undefined || lines.length < options.maxLines) {
				const line = await opened.value.readLine(context);
				if (!line.ok) return line;
				if (line.value === undefined) break;
				lines.push(line.value.text);
			}
			return ok(lines);
		} finally {
			await opened.value.close(context);
		}
	}

	async readBinaryFile(path: string, context: Context): Promise<Result<Uint8Array, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<Uint8Array>(signal, resolved);
		if (aborted) return aborted;
		try {
			return ok(await readFile(resolved, { signal }));
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async openBinaryReader(
		path: string,
		options: { noFollow?: boolean } | undefined,
		context: Context,
	): Promise<Result<BinaryReader, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const aborted = abortResult<BinaryReader>(context.abortSignal, resolved);
		if (aborted) return aborted;
		const noFollow = options?.noFollow === true;
		let file: FileHandle | undefined;
		try {
			let flags = constants.O_RDONLY;
			if (process.platform === "win32") {
				// Windows has no O_NOFOLLOW; check the final component before opening (not race-free).
				if (noFollow && (await lstat(resolved)).isSymbolicLink()) return err(symlinkRefused(resolved));
			} else {
				// Nonblocking, so opening a FIFO does not wait for a writer.
				flags |= constants.O_NONBLOCK;
				if (noFollow) flags |= constants.O_NOFOLLOW;
			}
			file = await openFile(resolved, flags);
			const stats = await file.stat();
			if (!stats.isFile()) {
				await file.close().catch(() => undefined);
				return err(
					stats.isDirectory()
						? new FileError("is_directory", "EISDIR: illegal operation on a directory, read", resolved)
						: new FileError("invalid", "Not a regular file", resolved),
				);
			}
			const afterOpenAbort = abortResult<BinaryReader>(context.abortSignal, resolved);
			if (afterOpenAbort) {
				await file.close().catch(() => undefined);
				return afterOpenAbort;
			}
			return ok(new NodeBinaryReader(file, resolved));
		} catch (error) {
			await file?.close().catch(() => undefined);
			// O_NOFOLLOW reports a final-component symlink as ELOOP (EMLINK on some BSDs).
			if (noFollow && isNodeError(error) && (error.code === "ELOOP" || error.code === "EMLINK")) {
				return err(symlinkRefused(resolved, toError(error)));
			}
			return err(toFileError(error, resolved));
		}
	}

	async writeFile(path: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<void>(signal, resolved);
		if (aborted) return aborted;
		try {
			await mkdir(resolve(resolved, ".."), { recursive: true });
			const afterMkdirAbort = abortResult<void>(signal, resolved);
			if (afterMkdirAbort) return afterMkdirAbort;
			await writeFile(resolved, content, { signal });
			return ok(undefined);
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async appendFile(path: string, content: string | Uint8Array, context: Context): Promise<Result<void, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<void>(signal, resolved);
		if (aborted) return aborted;
		try {
			await mkdir(resolve(resolved, ".."), { recursive: true });
			const afterMkdirAbort = abortResult<void>(signal, resolved);
			if (afterMkdirAbort) return afterMkdirAbort;
			await appendFile(resolved, content);
			const afterAppendAbort = abortResult<void>(signal, resolved);
			return afterAppendAbort ?? ok(undefined);
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async truncateFile(path: string, size: number, context: Context): Promise<Result<void, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<void>(signal, resolved);
		if (aborted) return aborted;
		if (!Number.isSafeInteger(size) || size < 0) {
			return err(new FileError("invalid", "File size must be a non-negative safe integer", resolved));
		}
		let file: Awaited<ReturnType<typeof openFile>> | undefined;
		try {
			file = await openFile(resolved, "r+");
			await file.truncate(size);
			const afterTruncateAbort = abortResult<void>(signal, resolved);
			return afterTruncateAbort ?? ok(undefined);
		} catch (error) {
			return err(toFileError(error, resolved));
		} finally {
			await file?.close().catch(() => undefined);
		}
	}

	async flushFile(path: string, context: Context): Promise<Result<void, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<void>(signal, resolved);
		if (aborted) return aborted;
		let file: Awaited<ReturnType<typeof openFile>> | undefined;
		try {
			file = await openFile(resolved, "r+");
			// POSIX refuses to open a directory for writing; Windows opens it, so check explicitly.
			if ((await file.stat()).isDirectory()) return err(new FileError("is_directory", "Is a directory", resolved));
			await file.sync();
			const afterSyncAbort = abortResult<void>(signal, resolved);
			return afterSyncAbort ?? ok(undefined);
		} catch (error) {
			return err(toFileError(error, resolved));
		} finally {
			await file?.close().catch(() => undefined);
		}
	}

	async flushDir(path: string, context: Context): Promise<Result<void, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<void>(signal, resolved);
		if (aborted) return aborted;
		let directory: Awaited<ReturnType<typeof openFile>> | undefined;
		try {
			if (process.platform === "win32") {
				// Windows flushes a handle only with write access, and opens a file that way too: check the kind first.
				if (!(await stat(resolved)).isDirectory()) {
					return err(new FileError("not_directory", "Not a directory", resolved));
				}
				directory = await openFile(resolved, "r+");
				// Again on the handle: the path may have changed since.
				if (!(await directory.stat()).isDirectory()) {
					return err(new FileError("not_directory", "Not a directory", resolved));
				}
			} else {
				// POSIX opens a directory read-only only. O_DIRECTORY refuses anything else at the open itself: without it
				// a FIFO would block the open until a writer came.
				directory = await openFile(resolved, constants.O_RDONLY | constants.O_DIRECTORY);
			}
			await directory.sync();
			const afterSyncAbort = abortResult<void>(signal, resolved);
			return afterSyncAbort ?? ok(undefined);
		} catch (error) {
			return err(toFileError(error, resolved));
		} finally {
			await directory?.close().catch(() => undefined);
		}
	}

	async renameFile(sourcePath: string, destinationPath: string, context: Context): Promise<Result<void, FileError>> {
		const source = resolvePath(this.cwd, sourcePath);
		const destination = resolvePath(this.cwd, destinationPath);
		const aborted = abortResult<void>(context.abortSignal, destination);
		if (aborted) return aborted;
		try {
			await rename(source, destination);
			return ok(undefined);
		} catch (error) {
			return err(toFileError(error, source));
		}
	}

	async fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const aborted = abortResult<FileInfo>(context.abortSignal, resolved);
		if (aborted) return aborted;
		try {
			return fileInfoFromStats(resolved, await lstat(resolved));
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async listDir(path: string, context: Context): Promise<Result<FileInfo[], FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const signal = context.abortSignal;
		const aborted = abortResult<FileInfo[]>(signal, resolved);
		if (aborted) return aborted;
		try {
			const entries = await readdir(resolved, { withFileTypes: true });
			const infos: FileInfo[] = [];
			for (const entry of entries) {
				const loopAbort = abortResult<FileInfo[]>(signal, resolved);
				if (loopAbort) return loopAbort;
				const entryPath = resolve(resolved, entry.name);
				try {
					const info = fileInfoFromStats(entryPath, await lstat(entryPath));
					if (info.ok) infos.push(info.value);
				} catch (error) {
					// Removed between enumeration and lstat: not part of the listing any more.
					if (isNodeError(error) && error.code === "ENOENT") continue;
					return err(toFileError(error, entryPath));
				}
			}
			return ok(infos);
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const aborted = abortResult<DirReader>(context.abortSignal, resolved);
		if (aborted) return aborted;
		try {
			const dir = await opendir(resolved);
			const afterOpenAbort = abortResult<DirReader>(context.abortSignal, resolved);
			if (afterOpenAbort) {
				await dir.close().catch(() => undefined);
				return afterOpenAbort;
			}
			return ok(new NodeDirReader(dir, resolved));
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const aborted = abortResult<string>(context.abortSignal, resolved);
		if (aborted) return aborted;
		try {
			return ok(await realpath(resolved));
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
		const result = await this.fileInfo(path, context);
		if (result.ok) return ok(true);
		if (result.error.code === "not_found") return ok(false);
		return err(result.error);
	}

	async createDir(
		path: string,
		options: { recursive?: boolean } | undefined,
		context: Context,
	): Promise<Result<void, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const aborted = abortResult<void>(context.abortSignal, resolved);
		if (aborted) return aborted;
		try {
			await mkdir(resolved, { recursive: options?.recursive ?? true });
			return ok(undefined);
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async remove(
		path: string,
		options: { recursive?: boolean; force?: boolean } | undefined,
		context: Context,
	): Promise<Result<void, FileError>> {
		const resolved = resolvePath(this.cwd, path);
		const aborted = abortResult<void>(context.abortSignal, resolved);
		if (aborted) return aborted;
		try {
			await rm(resolved, { recursive: options?.recursive ?? false, force: options?.force ?? false });
			return ok(undefined);
		} catch (error) {
			return err(toFileError(error, resolved));
		}
	}

	async createTempDir(prefix: string | undefined, context: Context): Promise<Result<string, FileError>> {
		const aborted = abortResult<string>(context.abortSignal);
		if (aborted) return aborted;
		try {
			prefix ??= "tmp-";
			return ok(await mkdtemp(join(tmpdir(), prefix)));
		} catch (error) {
			return err(toFileError(error));
		}
	}

	async createTempFile(
		options: { prefix?: string; suffix?: string } | undefined,
		context: Context,
	): Promise<Result<string, FileError>> {
		const dir = await this.createTempDir("tmp-", context);
		if (!dir.ok) return dir;
		const filePath = join(dir.value, `${options?.prefix ?? ""}${randomUUID()}${options?.suffix ?? ""}`);
		try {
			await writeFile(filePath, "");
			return ok(filePath);
		} catch (error) {
			return err(toFileError(error, filePath));
		}
	}

	async cleanup(_context: Context): Promise<void> {
		for (const pid of this.activeChildPids) killProcessTree(pid);
		this.activeChildPids.clear();
	}
}
export type { NodeWatchOptions } from "./node-watch.ts";
