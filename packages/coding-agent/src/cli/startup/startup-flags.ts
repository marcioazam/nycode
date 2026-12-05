// The app mode and the startup flags that set process state (environment, permissions, stdout takeover).

import chalk from "chalk";
import { takeOverStdout } from "../../core/lifecycle/output-guard.ts";
import { setBypassDisabledByCli } from "../../core/permissions/bypass-state.ts";
import { setPermissionPromptsEnabled } from "../../core/permissions/gate.ts";
import type { AppMode } from "../../core/trust/project-trust.ts";
import {
	FORK_PREFIX_1H_ENV,
	FORK_SNAPSHOT_ENV,
	type ForkSnapshotManifest,
	readForkSnapshot,
} from "../../extensions/subagent/fork/fork-snapshot.ts";
import { resolvePath } from "../../fs/paths.ts";
import { parseJsonSchemaInput, preflightJsonSchema } from "../../modes/structured-output.ts";
import { type Args, loadOutputSchema, type Mode } from "../args/args.ts";
import { isBareMode } from "../args/bare-mode.ts";
import { readPromptFileOrExit } from "./session-selection.ts";

export function isTruthyEnvFlag(value: string | undefined): boolean {
	if (!value) return false;
	return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

export function resolveAppMode(parsed: Args, stdinIsTTY: boolean, stdoutIsTTY: boolean): AppMode {
	if (parsed.mode === "rpc" || parsed.mode === "acp") {
		return parsed.mode;
	}
	if (parsed.mode === "json") {
		return "json";
	}
	if (parsed.print || !stdinIsTTY || !stdoutIsTTY) {
		return "print";
	}
	return "interactive";
}

/** Load `--output-schema` before any session work; it is valid only in print and json modes. */
export function resolveOutputSchemaOrExit(parsed: Args, appMode: AppMode): Record<string, unknown> | undefined {
	if (parsed.outputSchema === undefined) return undefined;
	const loaded = loadOutputSchema(parsed.outputSchema, appMode);
	if (loaded.kind === "error") {
		console.error(chalk.red(`Error: ${loaded.message}`));
		process.exit(1);
	}
	return loaded.schema;
}

export function toPrintOutputMode(appMode: AppMode): Exclude<Mode, "rpc" | "acp"> {
	return appMode === "json" ? "json" : "text";
}

function isPlainRuntimeMetadataCommand(parsed: Args): boolean {
	return !parsed.print && parsed.mode === undefined && (parsed.help === true || parsed.listModels !== undefined);
}

/**
 * Applies the startup flags that set process state (environment, permission and bypass state, stdout takeover), and
 * reads the fork snapshot and JSON schema they name; exits on a bad one.
 */
export function applyStartupFlags(
	parsed: Args,
	appMode: AppMode,
	cwd: string,
): {
	bareMode: boolean;
	forkSnapshot: ForkSnapshotManifest | undefined;
	parsedJsonSchema: Record<string, unknown> | undefined;
} {
	const bareMode = parsed.bare === true || isBareMode();
	if (parsed.bare) {
		process.env.NYCODE_BARE = "1";
	}
	if (parsed.managedOnly) {
		process.env.NYCODE_INSTRUCTION_FILES = "managed-only";
		parsed.unknownFlags.set("managed-only", true);
	}
	if (parsed.forwardSubagentText) {
		process.env.NYCODE_FORWARD_SUBAGENT_TEXT = "1";
	}
	let forkSnapshot: ForkSnapshotManifest | undefined;
	if (parsed.forkFromSnapshot && !parsed.help && parsed.listModels === undefined) {
		try {
			forkSnapshot = readForkSnapshot(resolvePath(parsed.forkFromSnapshot, cwd));
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			console.error(chalk.red(`Error: ${message}`));
			process.exit(1);
		}
		process.env[FORK_SNAPSHOT_ENV] = "1";
		process.env[FORK_PREFIX_1H_ENV] = forkSnapshot.prefixCache1h ? "1" : "0";
	}
	let parsedJsonSchema: Record<string, unknown> | undefined;
	if (parsed.jsonSchemaRaw !== undefined && !parsed.help && parsed.listModels === undefined) {
		try {
			parsedJsonSchema = parseJsonSchemaInput(parsed.jsonSchemaRaw, cwd);
			preflightJsonSchema(parsedJsonSchema);
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			console.error(chalk.red(`Error: ${message}`));
			process.exit(1);
		}
	}
	if (parsed.promptFile !== undefined && !parsed.help && parsed.listModels === undefined) {
		const promptFileContent = readPromptFileOrExit(parsed.promptFile, cwd);
		parsed.messages.unshift(promptFileContent);
	}
	if (parsed.restricted) {
		setBypassDisabledByCli(true);
		parsed.bypassPermissions = false;
		parsed.projectTrustOverride = false;
	}
	if (parsed.safeMode) {
		parsed.bypassPermissions = false;
		parsed.projectTrustOverride = false;
	}
	if (parsed.permissionMode !== undefined) {
		if (parsed.permissionMode === "bypassPermissions") {
			parsed.bypassPermissions = true;
			process.env.NYCODE_PERMISSION_MODE = "bypassPermissions";
		} else if (parsed.permissionMode === "plan") {
			parsed.unknownFlags.set("plan", true);
			process.env.NYCODE_PERMISSION_MODE = "plan";
		} else {
			process.env.NYCODE_PERMISSION_MODE = parsed.permissionMode;
		}
	}
	if (parsed.permissionPrompts !== undefined) {
		setPermissionPromptsEnabled(parsed.permissionPrompts);
	} else if (parsed.safeMode && appMode !== "interactive") {
		setPermissionPromptsEnabled(false);
	} else {
		setPermissionPromptsEnabled(true);
	}
	const shouldTakeOverStdout = appMode !== "interactive" && !isPlainRuntimeMetadataCommand(parsed);
	if (shouldTakeOverStdout) {
		takeOverStdout();
	}
	return { bareMode, forkSnapshot, parsedJsonSchema };
}
