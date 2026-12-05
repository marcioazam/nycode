import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, test, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { getRewindFilesHandler } from "../../../src/extensions/_shared/seams/rewind-files.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import * as ckpt from "../../../src/extensions/git-checkpoint/checkpoints.ts";
import gitCheckpointExtension from "../../../src/extensions/git-checkpoint/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "rewind-safety-test-"));
const AGENT = join(tmp, "agent");
mkdirSync(AGENT, { recursive: true });
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });

const choice = (mode: string) =>
	ckpt.RESTORE_CHOICES.find((c) => c.mode === mode)?.label ?? assert.fail(`no restore choice ${mode}`);
const YES = ckpt.YES_RESTORE_CODE;

let seq = 0;

afterEach(() => {
	setManagedSettingsPath(undefined);
	vi.unstubAllEnvs();
});

afterAll(() => {
	setManagedSettingsPath(undefined);
	rmSync(tmp, { recursive: true, force: true });
});

interface SessionOpts {
	agentDir?: string;
	cwd?: string;
	session?: string;
	stored?: unknown[];
	initialBranch?: unknown[];
	settings?: Record<string, unknown>;
}

async function startSession(opts: SessionOpts = {}) {
	const id = ++seq;
	const agentDir = opts.agentDir ?? AGENT;
	vi.stubEnv(ENV_AGENT_DIR, agentDir);
	const work = opts.cwd ?? join(tmp, `work-${id}`);
	mkdirSync(work, { recursive: true });
	if (!existsSync(join(work, ".git"))) git(work, "init", "-q", "-b", "main");

	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const appended: Array<{ type: string; data: unknown }> = [];
	const nycode = {
		on: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
		registerCommand: (name: string, cmd: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
			commands.set(name, cmd),
		appendEntry: (type: string, data: unknown) => appended.push({ type, data }),
		getSettings: () => opts.settings ?? {},
		exec: (cmd: string, args: string[], execOpts?: { cwd?: string }) =>
			new Promise((resolve) => {
				const child = execFile(
					cmd,
					args,
					{
						...(execOpts?.cwd !== undefined ? { cwd: execOpts.cwd } : {}),
						env: GIT_ENV,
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
	const sessionFile = join(tmp, opts.session ?? `sess-${id}.jsonl`);
	const entries: unknown[] = (opts.stored ?? []).map((data) => ({
		type: "custom",
		customType: ckpt.CUSTOM_TYPE,
		data,
	}));
	let branch: unknown[] = opts.initialBranch ? [...opts.initialBranch] : [];
	const notes: Array<[string, string]> = [];
	const answers: Array<string | undefined> = [];

	const ui = {
		select: async (_title: string, _options: string[]) => answers.shift(),
		notify: (message: string, level: string) => notes.push([message, level]),
		setEditorText: () => {},
	};
	const ctx = {
		cwd: work,
		hasUI: true,
		ui,
		hasPendingMessages: () => false,
		navigateTree: async () => ({ cancelled: false }),
		sessionManager: {
			getSessionFile: () => sessionFile,
			getEntries: () => entries,
			getBranch: () => branch,
			getLeafId: () => (branch.at(-1) as { id: string } | undefined)?.id ?? null,
		},
	};

	const fire = (name: string, event: unknown = {}, customCtx: unknown = ctx) =>
		handlers.get(name)?.(event, customCtx) as Promise<unknown>;

	const user = (entryId: string, text = `prompt ${entryId}`) => {
		branch = [...branch, { type: "message", id: entryId, message: { role: "user", content: text } }];
	};

	const run = async (entryId: string, body?: () => Promise<void> | void, text?: string) => {
		user(entryId, text);
		await fire("agent_start");
		await fire("before_agent_start");
		await fire("turn_start");
		await body?.();
		await fire("turn_end");
		const last = appended.at(-1);
		if (last) entries.push({ type: "custom", customType: ckpt.CUSTOM_TYPE, data: last.data });
	};

	const edit = async (rel: string, content: string) => {
		const target = join(work, rel);
		await fire("tool_call", { toolName: "write", input: { path: target } });
		mkdirSync(join(target, ".."), { recursive: true });
		writeFileSync(target, content);
	};

	const doRewind = async (indexFromNewest: number, modeLabel: string) => {
		const originalSelect = ui.select;
		let step = 0;
		ui.select = async (_title: string, options: string[]) => {
			if (step++ === 0) return options[indexFromNewest];
			return modeLabel;
		};
		try {
			const rewindCmd = commands.get("rewind");
			if (!rewindCmd) throw new Error("rewind command not registered");
			await rewindCmd.handler("", ctx);
		} finally {
			ui.select = originalSelect;
		}
	};

	await fire("session_start", { reason: "startup" });
	return {
		work,
		agentDir,
		sessionFile,
		entries,
		appended,
		notes,
		answers,
		ctx,
		fire,
		user,
		run,
		edit,
		doRewind,
		read: (rel: string) => readFileSync(join(work, rel), "utf8"),
	};
}

test("Finding 04: symlink file and hard link (nlink > 1) are skipped on capture and restore", async () => {
	const s = await startSession();
	const outsideFile = join(tmp, "outside-secret.txt");
	writeFileSync(outsideFile, "outside-original");
	symlinkSync(outsideFile, join(s.work, "sym.txt"));

	const sharedBacking = join(tmp, "pnpm-store-file.txt");
	writeFileSync(sharedBacking, "store-v1");
	linkSync(sharedBacking, join(s.work, "hardlinked.txt"));

	writeFileSync(join(s.work, "regular.txt"), "reg-v1");

	await s.run("u1", async () => {
		await s.edit("sym.txt", "outside-modified");
		await s.edit("hardlinked.txt", "store-v2");
		await s.edit("regular.txt", "reg-v2");
	});
	assert.ok(s.notes.some(([m, l]) => m.includes("symlink") && l === "warning"));
	assert.ok(s.notes.some(([m, l]) => m.includes("hard link") && l === "warning"));

	await s.run("u2");
	await s.doRewind(1, choice("code"));
	assert.equal(s.read("regular.txt"), "reg-v1");
	assert.equal(readFileSync(outsideFile, "utf8"), "outside-modified");
	assert.equal(readFileSync(sharedBacking, "utf8"), "store-v2");
});

test("Finding 04: regular file replaced with hard link or symlink after capture is skipped during rewind", async () => {
	const s = await startSession();
	writeFileSync(join(s.work, "keep.txt"), "keep-v1");
	writeFileSync(join(s.work, "turned-link.txt"), "orig-v1");
	await s.run("u1", async () => {
		await s.edit("keep.txt", "keep-v2");
		await s.edit("turned-link.txt", "orig-v2");
	});
	await s.run("u2");

	// Replace turned-link.txt with a hard link to a shared store file before rewind.
	const storeFile = join(tmp, "shared-after.txt");
	writeFileSync(storeFile, "shared-content");
	rmSync(join(s.work, "turned-link.txt"));
	linkSync(storeFile, join(s.work, "turned-link.txt"));

	s.notes.length = 0;
	await s.doRewind(1, choice("code"));
	assert.equal(s.read("keep.txt"), "keep-v1");
	assert.equal(readFileSync(storeFile, "utf8"), "shared-content");
	assert.ok(s.notes.some(([m, l]) => m.includes("hard link") && m.includes("turned-link.txt") && l === "warning"));
});

test("Finding 06: rewind to empty pre-edit checkpoint restores files edited in later turns", async () => {
	const s = await startSession();
	writeFileSync(join(s.work, "a.txt"), "v1");
	// Turn 1 makes no edits -> empty snapshot (--allow-empty)
	await s.run("u1");
	// Turn 2 edits a.txt -> baseline commit records v1
	await s.run("u2", async () => {
		await s.edit("a.txt", "v2");
	});
	assert.equal(s.read("a.txt"), "v2");

	s.notes.length = 0;
	await s.doRewind(1, choice("code")); // u1 (empty snapshot, but has later baseline for a.txt)
	assert.equal(s.read("a.txt"), "v1");
	assert.ok(!s.notes.some(([m]) => m === "Este ponto não tem arquivos · o código não foi alterado"));
});

test("Finding 06: session_before_fork restores later baselines on both non-empty and empty checkpoints", async () => {
	// Case 1: non-empty u1 (a.txt edited), u2 edits b.txt
	const s1 = await startSession();
	writeFileSync(join(s1.work, "a.txt"), "a1");
	writeFileSync(join(s1.work, "b.txt"), "b1");
	await s1.run("u1", async () => {
		await s1.edit("a.txt", "a2");
	});
	await s1.run("u2", async () => {
		await s1.edit("b.txt", "b2");
	});
	s1.answers.push(YES);
	await s1.fire("session_before_fork", { entryId: "u1" });
	assert.equal(s1.read("a.txt"), "a1");
	assert.equal(s1.read("b.txt"), "b1");
	assert.deepEqual(s1.notes.at(-1), ["Código restaurado para este ponto", "info"]);

	// Case 2: empty u1, u2 edits a.txt
	const s2 = await startSession();
	writeFileSync(join(s2.work, "a.txt"), "orig");
	await s2.run("u1");
	await s2.run("u2", async () => {
		await s2.edit("a.txt", "dirty");
	});
	s2.answers.push(YES);
	await s2.fire("session_before_fork", { entryId: "u1" });
	assert.equal(s2.read("a.txt"), "orig");
	assert.deepEqual(s2.notes.at(-1), ["Código restaurado para este ponto", "info"]);
});

test("Finding 06: session_start with reason=fork captures baseline snapshot when latest user entry has none", async () => {
	const parent = await startSession({ session: "fork-parent.jsonl" });
	writeFileSync(join(parent.work, "f.txt"), "v1");
	await parent.run("u1", async () => {
		await parent.edit("f.txt", "v2");
	});

	const child = await startSession({
		session: "fork-child.jsonl",
		cwd: parent.work,
		stored: parent.entries.map((e) => (e as { data: unknown }).data),
		initialBranch: [{ type: "message", id: "u-forked", message: { role: "user", content: "forked turn" } }],
	});
	child.appended.length = 0;
	await child.fire("session_start", { reason: "fork", previousSessionFile: parent.sessionFile });
	assert.equal(child.appended.length, 1);
	const firstAppended = child.appended[0];
	if (!firstAppended) throw new Error("expected appended checkpoint");
	assert.equal((firstAppended.data as ckpt.Checkpoint).entryId, "u-forked");
});

test("Finding 06: fileCheckpointingEnabled honors user settings.json, managed-settings.json precedence, and default true", async () => {
	const isolatedAgent = mkdtempSync(join(tmp, "agent-disabled-"));
	writeFileSync(join(isolatedAgent, "settings.json"), JSON.stringify({ fileCheckpointingEnabled: false }));
	const sOff = await startSession({ agentDir: isolatedAgent, session: "disabled.jsonl" });
	writeFileSync(join(sOff.work, "a.txt"), "v1");
	await sOff.run("u1", async () => {
		await sOff.edit("a.txt", "v2");
	});
	assert.equal(sOff.appended.length, 0);
	assert.equal(existsSync(join(isolatedAgent, "checkpoints", "disabled.jsonl")), false);

	// Managed false overrides user true
	const userTrueAgent = mkdtempSync(join(tmp, "agent-user-true-"));
	writeFileSync(join(userTrueAgent, "settings.json"), JSON.stringify({ fileCheckpointingEnabled: true }));
	const managedFile = join(tmp, "managed-settings.json");
	writeFileSync(managedFile, JSON.stringify({ fileCheckpointingEnabled: false }));
	setManagedSettingsPath(managedFile);
	const sManagedOff = await startSession({ agentDir: userTrueAgent, session: "managed-off.jsonl" });
	await sManagedOff.run("u1");
	assert.equal(sManagedOff.appended.length, 0);
	assert.equal(existsSync(join(userTrueAgent, "checkpoints", "managed-off.jsonl")), false);

	// Default is true when unset
	setManagedSettingsPath(join(tmp, "nonexistent-managed.json"));
	const freshAgent = mkdtempSync(join(tmp, "agent-default-"));
	vi.stubEnv(ENV_AGENT_DIR, freshAgent);
	assert.equal(ckpt.isFileCheckpointingEnabled(sOff.work), true);
});

test("Finding 06: rewind_files seam supports dryRun, real restore including later baselines, and missing entry error", async () => {
	const s = await startSession();
	writeFileSync(join(s.work, "a.txt"), "line1\n");
	await s.run("u1"); // empty pre-edit snapshot
	await s.run("u2", async () => {
		await s.edit("a.txt", "line1\nline2\n");
	});

	const handler = getRewindFilesHandler();
	assert.ok(handler);

	const preview = await handler("u1", { dryRun: true });
	assert.equal(preview.canRewind, true);
	assert.equal(preview.restored, false);
	assert.deepEqual(preview.filesChanged, ["a.txt"]);
	assert.equal(s.read("a.txt"), "line1\nline2\n"); // dryRun did not touch disk

	const applied = await handler("u1");
	assert.equal(applied.canRewind, true);
	assert.equal(applied.restored, true);
	assert.equal(applied.restoredFiles, 1);
	assert.equal(s.read("a.txt"), "line1\n");

	const missing = await handler("nonexistent-entry");
	assert.equal(missing.canRewind, false);
	assert.match(missing.error ?? "", /No checkpoint found/);
});
