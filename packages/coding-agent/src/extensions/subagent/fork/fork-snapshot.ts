/**
 * Cache-preserving fork snapshot for subagent `fork: true` runs.
 *
 * Serializes the parent's current branch JSONL plus exact prompt/tool/model metadata
 * into an ephemeral 0o700 directory (0o600 files) so the forked child can reproduce the
 * parent's cached prefix byte-for-byte.
 *
 * Pitfall 1: when `subagent.execute(toolCallId, ...)` runs, the parent's latest
 * AssistantMessage (containing `toolCall` for `subagent` and possibly sibling parallel
 * `toolCall`s) is already in the branch without `toolResult` entries yet. Anthropic
 * rejects assistant `tool_use` blocks not immediately followed by user `tool_result`
 * blocks, so synthetic `toolResult` entries are appended for every unresolved trailing
 * `toolCall` before the child appends its `<fork_directive>` user turn.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ToolCall } from "@nycode/ai";
import type { SessionEntry, SessionHeader, SessionMessageEntry } from "../../../core/session/session-manager.ts";
import { isRecord } from "../../_shared/util/values.ts";

export const FORK_SNAPSHOT_ENV = "NYCODE_FORK_SNAPSHOT";
export const FORK_PREFIX_1H_ENV = "NYCODE_FORK_PREFIX_1H";

export interface ForkSnapshotManifest {
	version: 1;
	sessionFileSnapshotPath: string;
	systemPrompt: string;
	activeTools: string[];
	modelProvider: string;
	modelId: string;
	thinkingLevel: string;
	prefixCache1h: boolean;
}

export interface ForkSnapshotSource {
	cwd: string;
	model?: { provider: string; id: string } | undefined;
	thinkingLevel?: string | undefined;
	getSystemPrompt(): string;
	sessionManager: {
		getHeader(): SessionHeader | null;
		getBranch(): SessionEntry[];
	};
}

export interface WriteForkSnapshotOptions {
	activeTools?: string[] | undefined;
	thinkingLevel?: string | undefined;
	prefixCache1h?: boolean | undefined;
}

export interface WrittenForkSnapshot {
	dir: string;
	manifestPath: string;
	manifest: ForkSnapshotManifest;
}

/** Collect trailing unresolved tool calls from the latest assistant message on the branch. */
export function buildSyntheticToolResultEntries(
	branch: readonly SessionEntry[],
	callingToolCallId: string,
	nowMs = Date.now(),
): SessionMessageEntry[] {
	const resolvedIds = new Set<string>();
	let assistantEntry: SessionMessageEntry | undefined;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (!entry || entry.type !== "message") continue;
		if (entry.message.role === "toolResult") {
			resolvedIds.add(entry.message.toolCallId);
			continue;
		}
		if (entry.message.role === "assistant") {
			assistantEntry = entry;
			break;
		}
		// A trailing user or custom message means no dangling assistant tool_use at the tip.
		break;
	}
	if (!assistantEntry) return [];
	const content = assistantEntry.message.role === "assistant" ? assistantEntry.message.content : [];
	const unresolved = content.filter((part): part is ToolCall => part.type === "toolCall" && !resolvedIds.has(part.id));
	if (unresolved.length === 0) return [];

	const synthetic: SessionMessageEntry[] = [];
	let parentId: string | null = branch.at(-1)?.id ?? assistantEntry.id;
	for (const tc of unresolved) {
		const id = `fork-tr-${randomUUID().slice(0, 8)}`;
		const text = tc.id === callingToolCallId ? "[Forked subagent spawned]" : "[Sibling tool call pending in parent]";
		synthetic.push({
			type: "message",
			id,
			parentId,
			timestamp: new Date(nowMs).toISOString(),
			message: {
				role: "toolResult",
				toolCallId: tc.id,
				toolName: tc.name,
				content: [{ type: "text", text }],
				isError: false,
				timestamp: nowMs,
			},
		});
		parentId = id;
	}
	return synthetic;
}

/** Serialize the parent session branch and prompt/tool/model metadata into an ephemeral snapshot dir. */
export function writeForkSnapshot(
	ctx: ForkSnapshotSource,
	toolCallId: string,
	options: WriteForkSnapshotOptions = {},
): WrittenForkSnapshot {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-fork-snapshot-"));
	try {
		fs.chmodSync(dir, 0o700);
		const sessionFileSnapshotPath = path.join(dir, "session.jsonl");
		const manifestPath = path.join(dir, "manifest.json");

		const branch = ctx.sessionManager.getBranch();
		const header: SessionHeader = ctx.sessionManager.getHeader() ?? {
			type: "session",
			version: 3,
			id: randomUUID(),
			timestamp: new Date().toISOString(),
			cwd: ctx.cwd,
		};
		const synthetic = buildSyntheticToolResultEntries(branch, toolCallId);
		const lines = [
			JSON.stringify(header),
			...branch.map((entry) => JSON.stringify(entry)),
			...synthetic.map((entry) => JSON.stringify(entry)),
		];
		fs.writeFileSync(sessionFileSnapshotPath, `${lines.join("\n")}\n`, { encoding: "utf-8", mode: 0o600 });

		const manifest: ForkSnapshotManifest = {
			version: 1,
			sessionFileSnapshotPath,
			systemPrompt: ctx.getSystemPrompt(),
			activeTools: [...(options.activeTools ?? [])],
			modelProvider: ctx.model?.provider ?? "",
			modelId: ctx.model?.id ?? "",
			thinkingLevel: options.thinkingLevel ?? ctx.thinkingLevel ?? "off",
			prefixCache1h: options.prefixCache1h === true,
		};
		fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
		return { dir, manifestPath, manifest };
	} catch (error) {
		removeForkSnapshot({ dir });
		throw error;
	}
}

/** Parse and validate a fork snapshot manifest written by `writeForkSnapshot`. */
export function readForkSnapshot(manifestPath: string): ForkSnapshotManifest {
	const raw = fs.readFileSync(manifestPath, "utf-8");
	const parsed: unknown = JSON.parse(raw);
	if (
		!isRecord(parsed) ||
		parsed.version !== 1 ||
		typeof parsed.sessionFileSnapshotPath !== "string" ||
		parsed.sessionFileSnapshotPath.trim() === "" ||
		typeof parsed.systemPrompt !== "string" ||
		!Array.isArray(parsed.activeTools)
	) {
		throw new Error(`Invalid fork snapshot manifest: ${manifestPath}`);
	}
	const manifestDir = path.dirname(path.resolve(manifestPath));
	const resolvedSession = path.resolve(manifestDir, parsed.sessionFileSnapshotPath);
	const rel = path.relative(manifestDir, resolvedSession);
	if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(`Fork snapshot session path escapes snapshot directory: ${manifestPath}`);
	}
	try {
		if (fs.lstatSync(resolvedSession).isSymbolicLink()) {
			throw new Error(`Fork snapshot session path must not be a symlink: ${manifestPath}`);
		}
	} catch (error) {
		if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) {
			throw error;
		}
	}
	return {
		version: 1,
		sessionFileSnapshotPath: resolvedSession,
		systemPrompt: parsed.systemPrompt,
		activeTools: parsed.activeTools.filter((name): name is string => typeof name === "string"),
		modelProvider: typeof parsed.modelProvider === "string" ? parsed.modelProvider : "",
		modelId: typeof parsed.modelId === "string" ? parsed.modelId : "",
		thinkingLevel: typeof parsed.thinkingLevel === "string" ? parsed.thinkingLevel : "off",
		prefixCache1h: parsed.prefixCache1h === true,
	};
}

/** Remove an ephemeral fork snapshot directory best-effort. */
export function removeForkSnapshot(snapshot: { dir: string } | undefined): void {
	if (!snapshot) return;
	try {
		fs.rmSync(snapshot.dir, { recursive: true, force: true });
	} catch {
		// ignore cleanup errors
	}
}

/** Wrap a forked subagent's task in its directive tag so the child recognizes its scoped assignment. */
export function formatForkDirective(task: string): string {
	return `<fork_directive>\n${task}\n</fork_directive>`;
}
