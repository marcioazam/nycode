/**
 * Post-compaction active context re-injection: restores up to 5 most recently
 * modified/read files from disk, active invoked skills, active todos, active plan, and the
 * condition of the active /goal under strict per-item and total token budgets.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { escapeXmlAttr } from "../../text/xml-escape.ts";
import type { SessionEntry } from "../session/session-manager.ts";
import { sliceHead } from "../tools/truncate.ts";

export const POST_COMPACT_CUSTOM_TYPE = "post-compact-context";

export const DEFAULT_POST_COMPACT_BUDGETS: Required<PostCompactBudgets> = {
	maxFiles: 5,
	maxTokensPerFile: 5_000,
	maxTotalFileTokens: 25_000,
	maxTokensPerSkill: 5_000,
	maxTotalSkillTokens: 15_000,
	maxPlanTokens: 5_000,
	maxGoalTokens: 1_000,
};

export interface PostCompactBudgets {
	maxFiles?: number;
	maxTokensPerFile?: number;
	maxTotalFileTokens?: number;
	maxTokensPerSkill?: number;
	maxTotalSkillTokens?: number;
	maxPlanTokens?: number;
	maxGoalTokens?: number;
}

export interface PostCompactSkillInput {
	name: string;
	content: string;
	invokedAt?: number;
}

export interface PostCompactTodoItem {
	id?: string;
	content: string;
	status: string;
}

export interface PostCompactAttachmentOptions {
	entriesBeforeCompact: readonly SessionEntry[];
	cwd: string;
	activeSkills?: readonly PostCompactSkillInput[];
	activeTodos?: readonly PostCompactTodoItem[];
	activePlan?: string;
	/** Condition of the active /goal (see `activeGoalCondition`); the goal's own messages may be summarized away. */
	activeGoal?: string;
	budgets?: PostCompactBudgets;
	isPathAllowed?: (absPath: string, relPath: string) => boolean;
}

export interface PostCompactAttachmentResult {
	content: string;
	restoredFiles: string[];
	referencedFiles: string[];
	restoredSkills: string[];
	totalTokens: number;
}

const SECRET_BASENAME_PATTERNS: readonly RegExp[] = [
	/^\.env(?:\..+)?$/i,
	/\.(?:pem|key)$/i,
	/^id_(?:rsa|dsa|ecdsa|ed25519)$/i,
	/^(?:credentials|auth)\.json$/i,
	/^\.(?:npmrc|netrc|pypirc)$/i,
];

function estimateTextTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

function isBinaryBuffer(buf: Buffer): boolean {
	for (let i = 0, len = Math.min(buf.length, 8192); i < len; i++) {
		if (buf[i] === 0) return true;
	}
	return false;
}

function extractFileCallPath(
	toolName: string,
	args: Record<string, unknown> | undefined,
): { kind: "modified" | "read"; filePath: string } | undefined {
	const raw =
		typeof args?.path === "string"
			? args.path
			: typeof args?.file_path === "string"
				? args.file_path
				: typeof args?.notebook_path === "string"
					? args.notebook_path
					: undefined;
	if (!raw?.trim()) return undefined;
	if (toolName === "edit" || toolName === "write" || toolName === "notebook_edit") {
		return { kind: "modified", filePath: raw };
	}
	return toolName === "read" ? { kind: "read", filePath: raw } : undefined;
}

/** Collect unique recently touched paths, modified first (most recent first), then read. */
export function collectRecentFilesFromEntries(
	entries: readonly SessionEntry[],
	maxFiles = DEFAULT_POST_COMPACT_BUDGETS.maxFiles,
): string[] {
	if (maxFiles <= 0) return [];
	const modifiedOrder: string[] = [];
	const readOrder: string[] = [];
	const record = (toolName: string, args: Record<string, unknown> | undefined): void => {
		const hit = extractFileCallPath(toolName, args);
		if (!hit) return;
		const list = hit.kind === "modified" ? modifiedOrder : readOrder;
		const idx = list.indexOf(hit.filePath);
		if (idx !== -1) list.splice(idx, 1);
		list.push(hit.filePath);
	};

	for (const entry of entries) {
		if (entry.type !== "message") continue;
		if (entry.message.role === "assistant") {
			for (const block of entry.message.content) {
				if (block.type === "toolCall") record(block.name, block.arguments as Record<string, unknown> | undefined);
			}
		} else if (entry.message.role === "toolResult" && entry.message.nestedCalls) {
			for (const nested of entry.message.nestedCalls.calls) {
				record(nested.name, nested.arguments as Record<string, unknown> | undefined);
			}
		}
	}

	const selected: string[] = [];
	const seen = new Set<string>();
	for (const list of [modifiedOrder, readOrder]) {
		for (const filePath of list.toReversed()) {
			if (selected.length >= maxFiles) break;
			if (!seen.has(filePath)) {
				seen.add(filePath);
				selected.push(filePath);
			}
		}
	}
	return selected;
}

/** Build a single post-compaction context attachment with recent files, skills, todos, plan, and goal. */
export function buildPostCompactionAttachment(options: PostCompactAttachmentOptions): PostCompactAttachmentResult {
	const budgets: Required<PostCompactBudgets> = { ...DEFAULT_POST_COMPACT_BUDGETS, ...options.budgets };
	const sections: string[] = [];
	const restoredFiles: string[] = [];
	const referencedFiles: string[] = [];
	const restoredSkills: string[] = [];

	const fileBlocks: string[] = [];
	let fileTokensUsed = 0;
	for (const rawPath of collectRecentFilesFromEntries(options.entriesBeforeCompact, Number.MAX_SAFE_INTEGER)) {
		if (restoredFiles.length + referencedFiles.length >= budgets.maxFiles) break;
		const absPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(options.cwd, rawPath);
		const relPath = path.relative(options.cwd, absPath) || rawPath;
		if (SECRET_BASENAME_PATTERNS.some((p) => p.test(path.basename(absPath)))) continue;
		if (options.isPathAllowed && !options.isPathAllowed(absPath, relPath)) continue;

		let stat: fs.Stats;
		try {
			stat = fs.statSync(absPath);
		} catch {
			continue;
		}
		if (!stat.isFile()) continue;

		if (stat.size > budgets.maxTokensPerFile * 4) {
			referencedFiles.push(rawPath);
			fileBlocks.push(`Referenced file: ${rawPath} (exceeds ${budgets.maxTokensPerFile} token inline limit)`);
			continue;
		}
		let buf: Buffer;
		try {
			buf = fs.readFileSync(absPath);
		} catch {
			continue;
		}
		if (isBinaryBuffer(buf)) continue;

		const text = buf.toString("utf8");
		const tokens = estimateTextTokens(text);
		if (tokens > budgets.maxTokensPerFile || fileTokensUsed + tokens > budgets.maxTotalFileTokens) {
			referencedFiles.push(rawPath);
			fileBlocks.push(`Referenced file: ${rawPath}`);
			continue;
		}
		fileTokensUsed += tokens;
		restoredFiles.push(rawPath);
		fileBlocks.push(`<file path="${escapeXmlAttr(rawPath)}">\n${text}\n</file>`);
	}
	if (fileBlocks.length > 0) sections.push(`<restored-files>\n${fileBlocks.join("\n\n")}\n</restored-files>`);

	if (options.activeSkills && options.activeSkills.length > 0) {
		const ordered = options.activeSkills
			.map((skill, index) => ({ skill, order: skill.invokedAt ?? index }))
			.sort((a, b) => b.order - a.order);
		const kept: Array<{ order: number; name: string; block: string }> = [];
		const seen = new Set<string>();
		let skillTokensUsed = 0;

		for (const item of ordered) {
			const name = item.skill.name.trim();
			if (!name || seen.has(name)) continue;
			seen.add(name);
			const maxChars = budgets.maxTokensPerSkill * 4;
			const body =
				item.skill.content.length > maxChars
					? `${sliceHead(item.skill.content, maxChars)}\n[... truncated to fit post-compaction skill budget]`
					: item.skill.content;
			const tokens = estimateTextTokens(body);
			if (skillTokensUsed + tokens > budgets.maxTotalSkillTokens) continue;
			skillTokensUsed += tokens;
			kept.push({ order: item.order, name, block: `<skill name="${escapeXmlAttr(name)}">\n${body}\n</skill>` });
		}
		if (kept.length > 0) {
			kept.sort((a, b) => a.order - b.order);
			for (const entry of kept) restoredSkills.push(entry.name);
			sections.push(`<active-skills>\n${kept.map((e) => e.block).join("\n\n")}\n</active-skills>`);
		}
	}

	if (options.activeTodos && options.activeTodos.length > 0) {
		sections.push(
			`<active-todos>\n${options.activeTodos.map((t) => `- [${t.status}] ${t.content}`).join("\n")}\n</active-todos>`,
		);
	}
	if (options.activePlan?.trim()) {
		const maxPlanChars = budgets.maxPlanTokens * 4;
		const planBody =
			options.activePlan.length > maxPlanChars
				? `${sliceHead(options.activePlan, maxPlanChars)}\n[... truncated]`
				: options.activePlan.trim();
		sections.push(`<active-plan>\n${planBody}\n</active-plan>`);
	}

	if (options.activeGoal?.trim()) {
		const maxGoalChars = budgets.maxGoalTokens * 4;
		const goalBody =
			options.activeGoal.length > maxGoalChars
				? `${sliceHead(options.activeGoal, maxGoalChars)}\n[... truncated]`
				: options.activeGoal.trim();
		sections.push(
			`<active-goal>\nThe /goal still being worked toward (judged after each turn):\n${goalBody}\n</active-goal>`,
		);
	}

	if (sections.length === 0) {
		return { content: "", restoredFiles: [], referencedFiles: [], restoredSkills: [], totalTokens: 0 };
	}
	const content = `<post-compact-context>\n${sections.join("\n\n")}\n</post-compact-context>`;
	return { content, restoredFiles, referencedFiles, restoredSkills, totalTokens: estimateTextTokens(content) };
}
