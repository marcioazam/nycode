import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, TextContent, ToolCall, Usage, UserMessage } from "@nycode/ai";
import { afterAll } from "vitest";
import type { ExtensionUIContext } from "../../../../src/core/extensions/types.ts";
import type { SessionEntry, SessionMessageEntry } from "../../../../src/core/session/session-manager.ts";
import * as nativeManager from "../../../../src/core/settings/settings-manager.ts";
import { FileSettingsStorage } from "../../../../src/core/settings/storage/settings-storage.ts";
import type { Opener } from "../../../../src/extensions/claude-compat/commands/settings/store.ts";
import { createTestUiContext } from "../../../suite/harness.ts";

const createdTmpDirs: string[] = [];

afterAll(() => {
	for (const dir of createdTmpDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

export const tmp = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "cc-local-"));
	createdTmpDirs.push(dir);
	return dir;
};

export interface CommandTestCtx {
	cwd: string;
	hasUI: boolean;
	isIdle: () => boolean;
	abort: () => void;
	ui: ExtensionUIContext;
	sessionManager: {
		getBranch: () => SessionEntry[];
		getEntries: () => SessionEntry[];
		getLeafId: () => string | null;
	};
	modelRegistry: { getAvailable: () => { provider: string; id: string }[] };
	reload: () => Promise<void>;
	fork: (entryId: string, options?: { position?: "before" | "at" }) => Promise<{ cancelled: boolean }>;
}

/** ctx mínimo: notifica em `notes`; `confirm`/`select` respondem o que o teste definir. */
export function mkCtx(
	o: {
		idle?: boolean;
		hasUI?: boolean;
		confirm?: boolean;
		pick?: string;
		select?: (title: string, opts: string[]) => Promise<string | undefined>;
		branch?: SessionEntry[];
		entries?: SessionEntry[];
		themes?: string[];
		leaf?: string | null;
		cwd?: string;
		themeFails?: boolean;
	} = {},
) {
	const notes: { m: string; t?: "info" | "warning" | "error" | undefined }[] = [];
	const calls: string[] = [];
	const ui = createTestUiContext({
		notify: (m, t) => {
			notes.push({ m, t });
		},
		confirm: async () => {
			calls.push("confirm");
			return o.confirm ?? false;
		},
		select: async (title, opts) => {
			if (o.select) return o.select(title, opts);
			const prefix = o.pick;
			return prefix === undefined ? undefined : opts.find((x) => x.startsWith(prefix));
		},
		getAllThemes: () => (o.themes ?? ["dark", "light"]).map((name) => ({ name, path: undefined })),
		setTheme: (n) => {
			calls.push(`theme:${n}`);
			return o.themeFails ? { success: false, error: "sem cor" } : { success: true };
		},
		getToolsExpanded: () => false,
		setToolsExpanded: (v) => {
			calls.push(`expanded:${v}`);
		},
	});
	const ctx: CommandTestCtx = {
		cwd: o.cwd ?? "/tmp",
		hasUI: o.hasUI ?? true,
		isIdle: () => o.idle ?? true,
		abort: () => {
			calls.push("abort");
		},
		ui,
		sessionManager: {
			getBranch: () => o.branch ?? [],
			getEntries: () => o.entries ?? [],
			getLeafId: () => (o.leaf === undefined ? "leaf1" : o.leaf),
		},
		modelRegistry: { getAvailable: () => [{ provider: "p", id: "m" }] },
		reload: async () => {
			calls.push("reload");
		},
		fork: async (id, opts) => {
			calls.push(`fork:${id}:${JSON.stringify(opts)}`);
			return { cancelled: false };
		},
	};
	return {
		ctx,
		notes,
		calls,
		last: (): string => {
			const note = notes.at(-1);
			if (!note) throw new Error("expected at least one notification");
			return note.m;
		},
		lastNote: (): { m: string; t?: "info" | "warning" | "error" | undefined } => {
			const note = notes.at(-1);
			if (!note) throw new Error("expected at least one notification");
			return note;
		},
	};
}

const ZERO_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export interface MsgExtra {
	usage?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
		totalTokens?: number;
		cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number };
	};
}

export function msg(
	role: "user" | "assistant",
	content: string | (TextContent | ToolCall)[],
	extra: MsgExtra = {},
): SessionMessageEntry {
	if (role === "user") {
		const userMessage: UserMessage = {
			role: "user",
			content: typeof content === "string" ? content : content.filter((p): p is TextContent => p.type === "text"),
			timestamp: 0,
		};
		return {
			id: "m",
			parentId: null,
			timestamp: "1970-01-01T00:00:00.000Z",
			type: "message",
			message: userMessage,
		};
	}
	const usage: Usage = extra.usage
		? {
				input: extra.usage.input ?? 0,
				output: extra.usage.output ?? 0,
				cacheRead: extra.usage.cacheRead ?? 0,
				cacheWrite: extra.usage.cacheWrite ?? 0,
				totalTokens: extra.usage.totalTokens ?? (extra.usage.input ?? 0) + (extra.usage.output ?? 0),
				cost: {
					input: extra.usage.cost?.input ?? 0,
					output: extra.usage.cost?.output ?? 0,
					cacheRead: extra.usage.cost?.cacheRead ?? 0,
					cacheWrite: extra.usage.cost?.cacheWrite ?? 0,
					total: extra.usage.cost?.total ?? 0,
				},
			}
		: ZERO_USAGE;
	const assistantMessage: AssistantMessage = {
		role: "assistant",
		content: typeof content === "string" ? [{ type: "text", text: content }] : content,
		api: "anthropic-messages",
		provider: "anthropic",
		model: "test",
		usage,
		stopReason: "stop",
		timestamp: 0,
	};
	return {
		id: "m",
		parentId: null,
		timestamp: "1970-01-01T00:00:00.000Z",
		type: "message",
		message: assistantMessage,
	};
}

/** Opener sobre FileSettingsStorage nativo apontando para um diretório isolado. */
export async function fileOpener(dir: string): Promise<Opener> {
	return async (cwd) => {
		const storage = new FileSettingsStorage(cwd, dir);
		return { sm: nativeManager.SettingsManager.fromStorage(storage), storage };
	};
}

/** Storage que lê vazio e falha em toda escrita: a falha tem de aparecer, nunca virar sucesso. */
export async function failingOpener(initial?: string): Promise<Opener> {
	const storage = {
		withLock: (_s: string, fn: (c: string | undefined) => string | undefined) => {
			if (fn(initial) !== undefined) {
				throw new Error("disco cheio");
			}
		},
	};
	return async () => ({ sm: nativeManager.SettingsManager.fromStorage(storage), storage });
}
