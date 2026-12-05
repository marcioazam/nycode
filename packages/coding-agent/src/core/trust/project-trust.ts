import { wrapTextWithAnsi } from "@nycode/tui";
import { APP_NAME, CONFIG_DIR_NAME } from "../../config.ts";
import { emitProjectTrustEvent } from "../extensions/runner.ts";
import type { LoadExtensionsResult, ProjectTrustContext } from "../extensions/types.ts";
import { SETTINGS_DEFAULTS } from "../settings/settings-defaults.ts";
import type { DefaultProjectTrust } from "../settings/settings-manager.ts";
import {
	describeTrustActivation,
	escapeControlChars,
	getProjectTrustOptions,
	hasTrustRequiringProjectResources,
	type ProjectTrustOption,
	type ProjectTrustStore,
	type TrustActivationEntry,
} from "./trust-manager.ts";

export type AppMode = "interactive" | "print" | "json" | "rpc" | "acp";

export interface ResolveProjectTrustedOptions {
	cwd: string;
	trustStore: ProjectTrustStore;
	// Every reader tests `=== undefined`, `??` or `?.`, so undefined and absent mean the same (ADR-0037).
	trustOverride?: boolean | undefined;
	defaultProjectTrust?: DefaultProjectTrust | undefined;
	extensionsResult?: LoadExtensionsResult | undefined;
	projectTrustContext: ProjectTrustContext;
	onExtensionError?: ((message: string) => void) | undefined;
}

const MAX_LISTED_PER_SECTION = 20;
/** Per-section budget (escaped, wrapped characters), so hostile entries in one section cannot push out the others. */
const MAX_SECTION_CHARS = 1000;
/** Item width: with the select title's 1-column padding the block fits a 48-column terminal (P-L1). */
const ITEM_WIDTH = 42;

const ACTIVATION_SECTIONS = [
	["mcp", "MCP servers"],
	["hook", "Hooks"],
	["skill", "Skills"],
	["context", "Context and configuration files"],
] as const;

/** One item as `  - text`, wrapped with a hanging indent so a continuation never reads as a section header. */
function formatItem(text: string): string {
	const [first = "", ...rest] = wrapTextWithAnsi(`- ${text}`, ITEM_WIDTH);
	return [`  ${first}`, ...rest.map((line) => `    ${line}`)].join("\n");
}

/** The disclosure block: each non-empty section capped at 20 items and MAX_SECTION_CHARS, then "... and N more". */
function formatActivation(entries: TrustActivationEntry[]): string {
	const lines: string[] = [];
	for (const [kind, title] of ACTIVATION_SECTIONS) {
		const texts = entries.filter((entry) => entry.kind === kind).map((entry) => entry.text);
		if (texts.length === 0) continue;
		lines.push(`${title}:`);
		let used = 0;
		let listed = 0;
		for (const text of texts.slice(0, MAX_LISTED_PER_SECTION)) {
			const item = formatItem(text);
			// The first item always shows, so a section is never just a header.
			if (listed > 0 && used + item.length > MAX_SECTION_CHARS) break;
			lines.push(item);
			used += item.length;
			listed++;
		}
		if (texts.length > listed) lines.push(`  ... and ${texts.length - listed} more`);
	}
	return lines.length === 0 ? "" : `\n\nTrusting would activate:\n${lines.join("\n")}`;
}

function formatProjectTrustPrompt(cwd: string, staleDigest: boolean): string {
	const changedNotice = staleDigest ? "\nProject configuration files changed since trust was last granted.\n" : "";
	return `Trust project folder?\n${escapeControlChars(cwd)}${changedNotice}${formatActivation(describeTrustActivation(cwd))}\n\nThis allows ${APP_NAME} to load ${CONFIG_DIR_NAME} settings and resources, install missing project packages, and execute project extensions.`;
}

async function selectProjectTrustOption(
	cwd: string,
	ctx: ProjectTrustContext,
	staleDigest: boolean,
): Promise<ProjectTrustOption | undefined> {
	const options = getProjectTrustOptions(cwd, { includeSessionOnly: true });
	const selected = await ctx.ui.select(
		formatProjectTrustPrompt(cwd, staleDigest),
		options.map((option) => option.label),
		{ blockedKind: "permission" },
	);
	return options.find((option) => option.label === selected);
}

function saveProjectTrustPromptResult(trustStore: ProjectTrustStore, result: ProjectTrustOption): void {
	if (result.updates.length > 0) {
		trustStore.setMany(result.updates);
	}
}

export async function resolveProjectTrusted(options: ResolveProjectTrustedOptions): Promise<boolean> {
	if (options.trustOverride !== undefined) {
		return options.trustOverride;
	}
	if (!hasTrustRequiringProjectResources(options.cwd)) {
		return options.trustStore.get(options.cwd) ?? true;
	}

	if (options.extensionsResult) {
		const { result, errors } = await emitProjectTrustEvent(
			options.extensionsResult,
			{ type: "project_trust", cwd: options.cwd },
			options.projectTrustContext,
		);
		for (const error of errors) {
			options.onExtensionError?.(`Extension "${error.extensionPath}" project_trust error: ${error.error}`);
		}
		if (result) {
			const trusted = result.trusted === "yes";
			if (result.remember === true) {
				options.trustStore.set(options.cwd, trusted);
			}
			return trusted;
		}
	}

	const decision = options.trustStore.get(options.cwd);
	if (decision !== null) {
		return decision;
	}

	switch (options.defaultProjectTrust ?? SETTINGS_DEFAULTS.defaultProjectTrust) {
		case "always":
			return true;
		case "never":
			return false;
		case "ask":
			break;
	}

	if (!options.projectTrustContext.hasUI) {
		return false;
	}

	const selected = await selectProjectTrustOption(
		options.cwd,
		options.projectTrustContext,
		options.trustStore.isDigestStale(options.cwd),
	);
	if (selected !== undefined) {
		saveProjectTrustPromptResult(options.trustStore, selected);
		return selected.trusted;
	}
	return false;
}
