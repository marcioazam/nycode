// Drives the git-checkpoint extension against a real work tree and a real shadow repo, with a stand-in for the
// extension host: shared by the /redo and bash-changes tests.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { vi } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import * as ckpt from "../../../src/extensions/git-checkpoint/checkpoints.ts";
import gitCheckpointExtension from "../../../src/extensions/git-checkpoint/index.ts";

export const GIT_ENV = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_TERMINAL_PROMPT: "0",
};

/** git in a test fixture, with a fixed identity. */
export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env: GIT_ENV, encoding: "utf8" });

export const modeLabel = (mode: string) => ckpt.RESTORE_CHOICES.find((c) => c.mode === mode)?.label ?? "";

export function makeRoot() {
	const root = mkdtempSync(join(tmpdir(), "checkpoint-session-test-"));
	mkdirSync(join(root, "agent"), { recursive: true });
	return { root, agentDir: join(root, "agent"), dispose: () => rmSync(root, { recursive: true, force: true }) };
}

export interface SessionOptions {
	root: string;
	agentDir: string;
	name: string;
	/** Leave the work tree outside any git repository. */
	noGit?: boolean;
	/** The cwd the session starts in, relative to the work tree. */
	subdir?: string;
	settings?: Record<string, unknown>;
}

export async function startSession(opts: SessionOptions) {
	vi.stubEnv(ENV_AGENT_DIR, opts.agentDir);
	const work = join(opts.root, opts.name);
	mkdirSync(work, { recursive: true });
	if (!opts.noGit) git(work, "init", "-q", "-b", "main");
	const cwd = opts.subdir ? join(work, opts.subdir) : work;
	mkdirSync(cwd, { recursive: true });

	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const getCommand = (name: string) => {
		const cmd = commands.get(name);
		if (!cmd) throw new Error(`command not registered: ${name}`);
		return cmd;
	};
	const appended: Array<{ type: string; data: unknown }> = [];
	const nycode = {
		on: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
		registerCommand: (name: string, cmd: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
			commands.set(name, cmd),
		appendEntry: (type: string, data: unknown) => appended.push({ type, data }),
		getSettings: () => opts.settings ?? {},
		exec: (cmd: string, args: string[], execOpts?: { cwd?: string; env?: NodeJS.ProcessEnv }) =>
			new Promise((resolve) => {
				const child = execFile(
					cmd,
					args,
					{
						...(execOpts?.cwd !== undefined ? { cwd: execOpts.cwd } : {}),
						env: { ...GIT_ENV, ...execOpts?.env },
						encoding: "utf8",
						maxBuffer: 1 << 26,
					},
					(err, stdout, stderr) => {
						const code = err && "code" in err && typeof err.code === "number" ? err.code : err ? 1 : 0;
						resolve({ code, stdout, stderr, killed: false, truncated: false });
					},
				);
				child.stdin?.end();
			}),
	};
	gitCheckpointExtension(nycode as unknown as ExtensionAPI);

	const entries: unknown[] = [];
	let branch: unknown[] = [];
	const notes: Array<[string, string]> = [];
	const prompts: string[] = [];
	const answers: Array<string | undefined> = [];
	const navigated: string[] = [];
	const state = { leaf: null as string | null };
	const ui = {
		select: async (title: string, options: string[]) => {
			prompts.push(title);
			return answers.shift() ?? options.at(-1);
		},
		notify: (message: string, level: string) => notes.push([message, level]),
		setEditorText: () => {},
	};
	const ctx = {
		cwd,
		hasUI: true,
		ui,
		hasPendingMessages: () => false,
		navigateTree: async (entryId: string) => {
			navigated.push(entryId);
			state.leaf = entryId;
			return { cancelled: false };
		},
		sessionManager: {
			getSessionFile: () => join(opts.root, `${opts.name}.jsonl`),
			getEntries: () => entries,
			getBranch: () => branch,
			getLeafId: () => state.leaf,
		},
	};
	const fire = (name: string, event: unknown = {}) => handlers.get(name)?.(event, ctx) as Promise<unknown>;

	const run = async (entryId: string, body?: () => Promise<void> | void) => {
		branch = [...branch, { type: "message", id: entryId, message: { role: "user", content: `prompt ${entryId}` } }];
		state.leaf = entryId;
		await fire("agent_start");
		await fire("before_agent_start");
		await fire("turn_start");
		await body?.();
		await fire("turn_end");
		const last = appended.at(-1);
		if (last) entries.push({ type: "custom", customType: ckpt.CUSTOM_TYPE, data: last.data });
	};

	let toolSeq = 0;
	/** The edit tool: baseline hook before the write, like the real tool_call order. */
	const edit = async (rel: string, content: string) => {
		const target = join(cwd, rel);
		await fire("tool_call", { toolName: "write", toolCallId: `w${++toolSeq}`, input: { path: target } });
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	};
	/** The apply_patch tool: baseline hook before the patch lands, `effect` stands for what it does to the files. */
	const applyPatch = async (patchText: string, effect: () => void) => {
		await fire("tool_call", { toolName: "apply_patch", toolCallId: `p${++toolSeq}`, input: { patchText } });
		effect();
	};
	/** A bash call: the hooks around `effect`, which stands for what the command does to the files. */
	const bash = async (effect: () => void) => {
		const toolCallId = `b${++toolSeq}`;
		await fire("tool_call", { toolName: "bash", toolCallId, input: { command: "x" } });
		effect();
		await fire("tool_result", { toolName: "bash", toolCallId, input: { command: "x" }, content: [] });
	};
	const rewind = async (indexFromNewest: number, mode: string) => {
		const outer = ui.select;
		ui.select = async (title: string, options: string[]) => {
			if (title === "Voltar para:") return options[indexFromNewest];
			if (title.startsWith("Voltar para “")) return modeLabel(mode);
			return outer(title, options);
		};
		try {
			await getCommand("rewind").handler("", ctx);
		} finally {
			ui.select = outer;
		}
	};
	const redo = () => getCommand("redo").handler("", ctx);

	await fire("session_start", { reason: "startup" });
	return {
		work: cwd,
		notes,
		prompts,
		answers,
		navigated,
		appended,
		state,
		ctx,
		fire,
		run,
		edit,
		applyPatch,
		bash,
		rewind,
		redo,
		write: (rel: string, content: string) => {
			mkdirSync(dirname(join(cwd, rel)), { recursive: true });
			writeFileSync(join(cwd, rel), content);
		},
		read: (rel: string) => readFileSync(join(cwd, rel), "utf8"),
		exists: (rel: string) => existsSync(join(cwd, rel)),
		remove: (rel: string) => rmSync(join(cwd, rel), { force: true }),
		/** Commit what is in the work tree to the real repository. */
		commitAll: () => {
			git(work, "add", "-A");
			git(work, "commit", "-q", "-m", "init");
		},
	};
}
