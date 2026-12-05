import { stripBom } from "../../../text/bom.ts";
import type { Settings } from "../settings-schema.ts";
import { isMergeableObject } from "./settings-merge.ts";

/**
 * Parse a settings file. Anything but a JSON object is an error (reported by the caller), never settings: an array or a
 * string at the top level used to pass, or throw a TypeError from the migration's `in` checks.
 */
export function parseSettingsText(text: string): Settings {
	const parsed: unknown = JSON.parse(stripBom(text));
	if (!isMergeableObject(parsed)) {
		const found = parsed === null ? "null" : Array.isArray(parsed) ? "an array" : `a ${typeof parsed}`;
		throw new Error(`Settings file must contain a JSON object, found ${found}`);
	}
	return migrateSettings(parsed);
}

/** Migrate old settings format to new format (in place). */
function migrateSettings(settings: Record<string, unknown>): Settings {
	// Migrate queueMode -> steeringMode
	if ("queueMode" in settings && !("steeringMode" in settings)) {
		settings.steeringMode = settings.queueMode;
		delete settings.queueMode;
	}

	// Migrate legacy websockets boolean -> transport enum
	if (!("transport" in settings) && typeof settings.websockets === "boolean") {
		settings.transport = settings.websockets ? "websocket" : "sse";
		delete settings.websockets;
	}

	// Migrate showCacheMissNotices -> notices.*; keys already set in notices win
	if (typeof settings.showCacheMissNotices === "boolean") {
		const shown = settings.showCacheMissNotices;
		const notices = isMergeableObject(settings.notices) ? settings.notices : {};
		settings.notices = {
			cacheMisses: shown,
			cacheWarming: shown,
			compactionCosts: shown,
			reasoningDrops: shown,
			...notices,
		};
	}
	delete settings.showCacheMissNotices;

	// Migrate old skills object format to new array format
	if (isMergeableObject(settings.skills)) {
		const skillsSettings = settings.skills;
		if (skillsSettings.enableSkillCommands !== undefined && settings.enableSkillCommands === undefined) {
			settings.enableSkillCommands = skillsSettings.enableSkillCommands;
		}
		if (Array.isArray(skillsSettings.customDirectories) && skillsSettings.customDirectories.length > 0) {
			settings.skills = skillsSettings.customDirectories;
		} else {
			delete settings.skills;
		}
	}

	// Migrate retry.maxDelayMs -> retry.provider.maxRetryDelayMs
	if (isMergeableObject(settings.retry)) {
		const retrySettings = settings.retry;
		const providerSettings = isMergeableObject(retrySettings.provider) ? retrySettings.provider : undefined;
		if (
			typeof retrySettings.maxDelayMs === "number" &&
			(providerSettings?.maxRetryDelayMs === undefined || providerSettings?.maxRetryDelayMs === null)
		) {
			retrySettings.provider = {
				...(providerSettings ?? {}),
				maxRetryDelayMs: retrySettings.maxDelayMs,
			};
		}
		delete retrySettings.maxDelayMs;
	}

	// A settings file is not validated against the schema: readers check each value they use.
	return settings as Settings;
}
