/**
 * Process spawning, temp prompt files, UTF-8 stream decoding, JSONL event parsing,
 * and assistant usage accounting shared by single-agent runs and background fleet runs.
 */

import { type ChildProcessByStdio, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import type { Message, Usage } from "@nycode/ai";
import { APP_NAME } from "../../../../config.ts";
import { combineUsage } from "../../../../core/session/usage-totals.ts";
import { withFileMutationQueue } from "../../../../core/tools/file-mutation/file-mutation-queue.ts";
import { errorMessage, isRecord } from "../../../_shared/util/values.ts";
import type { SingleResult } from "../types.ts";

export type AssistantMessage = Extract<Message, { role: "assistant" }>;

/** Characters of one partial stdout line buffered before the rest of the line is
 * dropped: the stream is line-delimited JSON of the child's own capped output, so a
 * line past 1 MiB is a wedged child, and without the cap it would grow the parent's
 * memory for as long as the child withholds the newline. */
export const MAX_LINE_BUFFER_CHARS = 1024 * 1024;

/** Characters of child stderr kept per run. The cause opens the stream (shouldRespawn
 * matches against it whole), so the start is what is worth keeping; the cap only
 * bounds a child flooding stderr. */
export const STDERR_CAP_CHARS = 256 * 1024;

export async function writePromptToTempFile(
	agentName: string,
	prompt: string,
): Promise<{ dir: string; filePath: string }> {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nycode-subagent-"));
	try {
		await fs.promises.chmod(tmpDir, 0o700);
		const safeName = agentName.replace(/[^\w.-]+/g, "_");
		const filePath = path.join(tmpDir, `prompt-${safeName}.md`);
		await withFileMutationQueue(filePath, async () => {
			await fs.promises.writeFile(filePath, prompt, { encoding: "utf-8", mode: 0o600 });
		});
		return { dir: tmpDir, filePath };
	} catch (error) {
		await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
}

/** Exported as a test seam: the fallbacks only fire in packaged distributions
 * (bun single-file, compiled binary), which no CI run reaches naturally. */
export function getNycodeInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
	if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
		const resolver = path.join(path.dirname(currentScript), "experimental", "source-resolver.ts");
		const preload =
			currentScript.endsWith(".ts") && fs.existsSync(resolver) ? ["--import", pathToFileURL(resolver).href] : [];
		return { command: process.execPath, args: [...preload, currentScript, ...args] };
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) return { command: process.execPath, args };
	return { command: APP_NAME, args };
}

/** A decoder for one child stream. A pipe delivers whatever bytes are ready, so a read can
 * end inside a multi-byte character: decoded on its own, each half became U+FFFD. This one
 * holds the incomplete bytes until the rest arrive. One per stream, never shared. */
export function utf8Chunks(): (chunk: Buffer | string) => string {
	const decoder = new StringDecoder("utf8");
	return (chunk) => (typeof chunk === "string" ? chunk : decoder.write(chunk));
}

/** The Nycode child, or the error spawning it threw synchronously. Node normally
 * reports a spawn failure through the child's async 'error' event, but some
 * failures (confirmed on Linux: posix_spawn detects E2BIG immediately) throw at
 * the spawn() call site instead; catching it here, in one place with an explicit
 * return type, keeps the caller's non-null stdout/stderr narrowing that a bare
 * try/catch around an inline spawn() call loses.
 * Note: the `{ proc } | { error }` shape is a frozen cross-module contract with `fleet/background.ts`. */
export function spawnChild(
	command: string,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv },
	platform: NodeJS.Platform = process.platform,
): { proc: ChildProcessByStdio<null, Readable, Readable> } | { error: Error } {
	try {
		const proc = spawn(command, args, {
			...options,
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
			// Its own group, so an abort reaches grandchildren too: killing only the
			// direct child orphans a build or dev server the agent started. On Windows
			// `detached` means DETACHED_PROCESS: the child has no console, so every console
			// program it runs (each checkpoint git call) opens a visible window. There
			// taskkill /T ends the tree instead, and the child keeps the parent's console.
			detached: platform !== "win32",
			windowsHide: true,
		});
		// A third failure shape: at the descriptor limit (EMFILE, ENFILE) node returns a child
		// with no stdio and emits 'error' on the next tick. The callers wire stdout first, so
		// the deferred event would find no listener, and an unhandled 'error' exits Nycode.
		if (!proc.stdout) {
			proc.on("error", () => {});
			return { error: new Error("spawn returned no stdio: the file descriptor limit is likely exhausted (EMFILE)") };
		}
		return { proc };
	} catch (error) {
		return { error: error instanceof Error ? error : new Error(errorMessage(error)) };
	}
}

export interface ParsedEventLine {
	type?: string;
	message?: unknown;
	assistantMessageEvent?: { type?: string; delta?: string };
}

/** One line of the child's JSON event stream, or undefined for a blank line, a line
 * that is not JSON, or an event that carries no message. */
export function parseEventLine(line: string): ParsedEventLine | undefined {
	if (!line.trim()) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!isRecord(raw)) return undefined;
	const message = raw.message;
	const rawAme = raw.assistantMessageEvent;
	const assistantMessageEvent = isRecord(rawAme)
		? {
				...(typeof rawAme.type === "string" ? { type: rawAme.type } : {}),
				...(typeof rawAme.delta === "string" ? { delta: rawAme.delta } : {}),
			}
		: undefined;
	if (!message && !assistantMessageEvent) return undefined;
	return {
		...(typeof raw.type === "string" ? { type: raw.type } : {}),
		...(message !== undefined ? { message } : {}),
		...(assistantMessageEvent !== undefined ? { assistantMessageEvent } : {}),
	};
}

export function removeTmpPrompt(tmpPrompt: { dir: string; filePath: string } | undefined): void {
	if (!tmpPrompt) return;
	for (const op of [() => fs.unlinkSync(tmpPrompt.filePath), () => fs.rmdirSync(tmpPrompt.dir)]) {
		try {
			op();
		} catch {
			// Best-effort cleanup of temp prompt file/dir.
		}
	}
}

export function accumulateAssistantMessage(result: SingleResult, msg: AssistantMessage): void {
	result.usage.turns++;
	const usage = msg.usage;
	if (usage) {
		result.usage.input += usage.input || 0;
		result.usage.output += usage.output || 0;
		result.usage.cacheRead += usage.cacheRead || 0;
		result.usage.cacheWrite += usage.cacheWrite || 0;
		result.usage.cost += usage.cost?.total || 0;
		result.usage.contextTokens = usage.totalTokens || 0;
	}
	if (!result.model && msg.model) result.model = msg.model;
	if (msg.stopReason) result.stopReason = msg.stopReason;
	if (msg.errorMessage) result.errorMessage = msg.errorMessage;
}

export function reportSubagentUsage(
	onUsage: ((provider: string, model: string, usage: Usage, note?: string) => void) | undefined,
	result: SingleResult,
	agentName: string,
): void {
	if (!onUsage) return;
	const u = result.usage;
	const totalTokens = u.input + u.output + u.cacheRead + u.cacheWrite;
	if (!(u.cost > 0 || totalTokens > 0)) return;
	const assistants = result.messages.filter((m): m is AssistantMessage => m.role === "assistant");
	const lastAssistant = assistants.at(-1);
	const provider = lastAssistant?.provider ?? "subagent";
	const model = result.model ?? lastAssistant?.model ?? agentName;
	const usages = assistants.map((m) => m.usage).filter((usage): usage is Usage => usage !== undefined);
	const combined: Usage =
		usages.length > 0
			? usages.reduce((acc, next) => combineUsage(acc, next))
			: {
					input: u.input,
					output: u.output,
					cacheRead: u.cacheRead,
					cacheWrite: u.cacheWrite,
					totalTokens,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: u.cost },
				};
	try {
		onUsage(provider, model, combined, agentName);
	} catch {
		// Accounting must never fail the subagent run it measures.
	}
}
