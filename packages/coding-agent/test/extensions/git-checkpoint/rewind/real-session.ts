// Real work tree + real shadow repo harness shared by the git-checkpoint rewind tests; exec runs the real git.

import assert from "node:assert/strict";
import { type ExecFileException, execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { ENV_AGENT_DIR } from "../../../../src/config.ts";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import * as ckpt from "../../../../src/extensions/git-checkpoint/checkpoints.ts";
import gitCheckpointExtension from "../../../../src/extensions/git-checkpoint/index.ts";

// The shadow repo goes to a throwaway directory, never to the real agent dir.
export const tmp = mkdtempSync(join(tmpdir(), "rewind-tree-test-"));
export const AGENT = join(tmp, "agent");
process.env[ENV_AGENT_DIR] = AGENT;
mkdirSync(AGENT);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

export const choice = (mode: string) =>
	ckpt.RESTORE_CHOICES.find((c: { mode: string }) => c.mode === mode)?.label ??
	assert.fail(`no restore choice ${mode}`);
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
let seq = 0;

type Fail = (args: string[]) => { code: number; stderr?: string; killed?: boolean } | undefined;
interface Opts {
	gitRepo?: boolean;
	session?: string | null;
	fail?: Fail;
	cwd?: string;
	stored?: object[];
	settings?: Record<string, unknown>;
	hasUI?: boolean;
}

type EventHandler = (event: unknown, ctx: RealContext) => unknown;

interface RealCommand {
	handler: (args: string, ctx: RealContext) => Promise<void> | void;
	description?: string;
}

class CommandMap extends Map<string, RealCommand> {
	override get(name: string): RealCommand {
		const cmd = super.get(name);
		if (!cmd) throw new Error(`command not registered: ${name}`);
		return cmd;
	}
}

interface RealUI {
	select: (title: string, options: string[]) => Promise<string | undefined>;
	notify: (m: string, l: string) => void;
	setEditorText: (t: string) => void;
}

interface RealContext {
	cwd: string;
	hasUI: boolean;
	ui: RealUI;
	hasPendingMessages: () => boolean;
	navigateTree?: (id: string, opts?: unknown) => Promise<{ cancelled: boolean; editorText?: string }>;
	sessionManager: {
		getSessionFile: () => string | undefined;
		getEntries: () => object[];
		getBranch: () => object[];
		getLeafId: () => string | null;
	};
}

/** One extension instance over a real work tree; exec runs the real git (stdin closed, no hang). */
export async function real(opts: Opts = {}) {
	const id = ++seq;
	const work = opts.cwd ?? join(tmp, `work-${id}`);
	mkdirSync(work, { recursive: true });
	if (opts.gitRepo !== false && !existsSync(join(work, ".git"))) git(work, "init", "-q", "-b", "main");
	const handlers = new Map<string, EventHandler>();
	const commands = new CommandMap();
	const appended: Array<{ type: string; data: ckpt.Checkpoint }> = [];
	const execs: string[][] = [];
	const nycode = {
		on: (n: string, h: EventHandler) => handlers.set(n, h),
		registerCommand: (n: string, c: RealCommand) => commands.set(n, c),
		appendEntry: (type: string, data: ckpt.Checkpoint) => appended.push({ type, data }),
		getSettings: () => opts.settings ?? {},
		exec: (cmd: string, args: string[], o?: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
			execs.push(args);
			const injected = opts.fail?.(args);
			if (injected)
				return Promise.resolve({
					code: injected.code,
					stdout: "",
					stderr: injected.stderr ?? "injected failure",
					killed: injected.killed ?? false,
					truncated: false,
				});
			return new Promise((resolve) => {
				const child = execFile(
					cmd,
					args,
					{
						...(o?.cwd !== undefined ? { cwd: o.cwd } : {}),
						env: { ...GIT_ENV, ...o?.env },
						encoding: "utf8",
						maxBuffer: 1 << 26,
					},
					(err: ExecFileException | null, stdout: string, stderr: string) =>
						resolve({
							code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
							stdout,
							stderr,
							killed: false,
							truncated: false,
						}),
				);
				child.stdin?.end();
			});
		},
	};
	gitCheckpointExtension(nycode as unknown as ExtensionAPI);
	const sessionFile = opts.session === null ? undefined : join(tmp, opts.session ?? `sess-${id}.jsonl`);
	const entries: object[] = (opts.stored ?? []).map((d) =>
		"type" in d ? d : { type: "custom", customType: "git-checkpoint", data: d },
	);
	let branch: object[] = [];
	const notes: Array<[string, string]> = [];
	const answers: (string | undefined)[] = [];
	const selects: Array<{ title: string; options: string[] }> = [];
	const edits: string[] = [];
	const ui: RealUI = {
		select: async (title: string, options: string[]) => {
			selects.push({ title, options });
			return answers.shift();
		},
		notify: (m: string, l: string) => notes.push([m, l]),
		setEditorText: (t: string) => edits.push(t),
	};
	const ctx: RealContext = {
		cwd: work,
		hasUI: opts.hasUI ?? true,
		ui,
		hasPendingMessages: () => false,
		sessionManager: {
			getSessionFile: () => sessionFile,
			getEntries: () => entries,
			getBranch: () => branch,
			getLeafId: () => null,
		},
	};
	const fire = (name: string, event: unknown = {}, c: RealContext = ctx) => {
		const handler = handlers.get(name);
		if (!handler) throw new Error(`handler not registered: ${name}`);
		return handler(event, c);
	};
	const user = (entryId: string, text = `prompt ${entryId}`) => {
		branch = [...branch, { type: "message", id: entryId, message: { role: "user", content: text } }];
	};
	/** A prompted run: user message, turn_start (snapshot), optional edits, turn_end persists the checkpoint. */
	const run = async (entryId: string, edit?: () => Promise<void> | void, text?: string) => {
		user(entryId, text);
		await fire("agent_start");
		await fire("before_agent_start");
		await fire("turn_start");
		await edit?.();
		await fire("turn_end");
		const last = appended.at(-1);
		if (last) entries.push({ type: "custom", customType: "git-checkpoint", data: last.data });
	};
	const edit = async (name: string, content: string) => {
		const file = join(work, name);
		await fire("tool_call", { toolName: "write", input: { path: file } });
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, content);
	};
	const rewind = (mode: string | undefined, index = 0) => {
		answers.push(index === 0 ? "FIRST" : `NTH${index}`, mode);
	};
	/** Picks the n-th (0 = newest) checkpoint in /rewind. */
	const doRewind = async (
		n: number,
		mode: string | undefined,
		nav?: (id: string, o?: unknown) => Promise<{ cancelled: boolean; editorText?: string }>,
	) => {
		const original = ui.select;
		let first = true;
		ui.select = async (title: string, options: string[]) => {
			selects.push({ title, options });
			if (first) {
				first = false;
				return options[n];
			}
			return mode;
		};
		ctx.navigateTree = nav ?? (async () => ({ cancelled: false }));
		try {
			await commands.get("rewind").handler("", ctx);
		} finally {
			ui.select = original;
		}
	};
	await fire("session_start", { reason: "startup" });
	return {
		work,
		fire,
		run,
		edit,
		user,
		doRewind,
		rewind,
		notes,
		answers,
		selects,
		edits,
		appended,
		execs,
		ctx,
		entries,
		commands,
		handlers,
		sessionFile,
		read: (n: string) => readFileSync(join(work, n), "utf8"),
	};
}
