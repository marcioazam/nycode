import * as fs from "node:fs";
import { getSettingsPath } from "../../../config.ts";
import { isRecord } from "../../../extensions/_shared/util/values.ts";
import { writeFileAtomicSync } from "../../../fs/atomic-write.ts";
import {
	AUTO_MODE_DEFAULTS_TOKEN,
	DEFAULT_AUTO_MODE_ALLOW,
	DEFAULT_AUTO_MODE_HARD_DENY,
	DEFAULT_AUTO_MODE_SOFT_DENY,
	resolveAutoModePolicy,
} from "./policy.ts";

export interface AutoModeCliOptions {
	cwd?: string;
	projectApproved?: boolean;
	managedFile?: string;
	settingsFile?: string;
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
	env?: NodeJS.ProcessEnv;
}

export interface AutoModeCritiqueFinding {
	severity: "warning" | "info";
	message: string;
}

const BROAD_ALLOW_PATTERN = /^\*$|\ballow\s+(?:all|everything|any(?:thing)?)\b/i;

/** The user settings file as JSON: a missing file is empty, an unreadable or malformed one is reported, never read as empty. */
type RawSettings = { kind: "ok"; value: Record<string, unknown> } | { kind: "unreadable"; reason: string };

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function readRawUserSettings(settingsFile: string): RawSettings {
	let text: string;
	try {
		text = fs.readFileSync(settingsFile, "utf8");
	} catch (error) {
		// `code` comes from Node's system errors, a trust boundary.
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return { kind: "ok", value: {} };
		return { kind: "unreadable", reason: describeError(error) };
	}
	try {
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed)
			? { kind: "ok", value: parsed }
			: { kind: "unreadable", reason: "the top level is not a JSON object" };
	} catch (error) {
		return { kind: "unreadable", reason: describeError(error) };
	}
}

/** Static audit of user `autoMode` rules for common safety and coverage pitfalls. */
export function critiqueAutoModeConfig(opts: AutoModeCliOptions = {}): AutoModeCritiqueFinding[] {
	const findings: AutoModeCritiqueFinding[] = [];
	const settingsFile = opts.settingsFile ?? getSettingsPath();
	const raw = readRawUserSettings(settingsFile);
	const rawAuto = raw.kind === "ok" && isRecord(raw.value.autoMode) ? raw.value.autoMode : undefined;
	const effective = resolveAutoModePolicy(opts);

	if (effective.disabledByPolicy) {
		findings.push({
			severity: "warning",
			message: 'Managed settings set disableAutoMode="disable"; opt-in auto mode cannot be enabled.',
		});
	}
	if (raw.kind === "unreadable") {
		findings.push({
			severity: "warning",
			message: `User settings ${settingsFile} cannot be read (${raw.reason}); its autoMode block is not in effect.`,
		});
		return findings;
	}
	if (!rawAuto) {
		findings.push({
			severity: "info",
			message:
				"No custom autoMode block in user settings; built-in $defaults apply when --permission-mode auto is used.",
		});
		return findings;
	}
	const rawAllow = Array.isArray(rawAuto.allow) ? rawAuto.allow.filter((x): x is string => typeof x === "string") : [];
	for (const rule of rawAllow) {
		if (BROAD_ALLOW_PATTERN.test(rule.trim())) {
			findings.push({
				severity: "warning",
				message: `Overly broad autoMode.allow rule "${rule}" weakens semantic screening.`,
			});
		}
	}
	if (Array.isArray(rawAuto.soft_deny) && !rawAuto.soft_deny.includes(AUTO_MODE_DEFAULTS_TOKEN)) {
		findings.push({
			severity: "warning",
			message: `autoMode.soft_deny omits "${AUTO_MODE_DEFAULTS_TOKEN}"; built-in soft-deny safeguards are replaced.`,
		});
	}
	if (Array.isArray(rawAuto.hard_deny) && !rawAuto.hard_deny.includes(AUTO_MODE_DEFAULTS_TOKEN)) {
		findings.push({
			severity: "warning",
			message: `autoMode.hard_deny omits "${AUTO_MODE_DEFAULTS_TOKEN}"; include "$defaults" to retain containment guardrails.`,
		});
	}
	if (effective.environment.length === 0) {
		findings.push({
			severity: "info",
			message:
				"autoMode.environment is empty; add trusted internal hosts or repo conventions to reduce false blocks.",
		});
	}
	if (findings.length === 0) {
		findings.push({ severity: "info", message: "autoMode configuration looks well-scoped." });
	}
	return findings;
}

type ResetResult = { kind: "removed" } | { kind: "absent" } | { kind: "unreadable"; reason: string };

function resetAutoModeSettings(settingsFile: string): ResetResult {
	const raw = readRawUserSettings(settingsFile);
	if (raw.kind === "unreadable") return raw;
	if (!Object.hasOwn(raw.value, "autoMode")) return { kind: "absent" };
	delete raw.value.autoMode;
	writeFileAtomicSync(settingsFile, `${JSON.stringify(raw.value, null, 2)}\n`, 0o600);
	return { kind: "removed" };
}

const HELP_TEXT = [
	"Usage: nycode auto-mode <defaults|config|critique|reset> [--json]",
	"",
	"Subcommands:",
	"  defaults   Show built-in $defaults rules for opt-in auto mode",
	"  config     Show effective resolved autoMode configuration",
	"  critique   Audit autoMode rules for overly broad allows or missing $defaults",
	"  reset      Remove custom autoMode block from user settings.json",
].join("\n");

/** CLI dispatcher for `nycode auto-mode defaults|config|critique|reset`. */
export async function runAutoModeCommand(args: readonly string[], opts: AutoModeCliOptions = {}): Promise<number> {
	const out = opts.stdout ?? ((text: string) => process.stdout.write(`${text}\n`));
	const err = opts.stderr ?? ((text: string) => process.stderr.write(`${text}\n`));
	const sub = args[0]?.trim();
	const asJson = args.includes("--json");

	if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
		out(HELP_TEXT);
		return 0;
	}

	if (sub === "defaults") {
		const payload = {
			allow: [...DEFAULT_AUTO_MODE_ALLOW],
			soft_deny: [...DEFAULT_AUTO_MODE_SOFT_DENY],
			hard_deny: [...DEFAULT_AUTO_MODE_HARD_DENY],
		};
		out(JSON.stringify(payload, null, 2));
		return 0;
	}

	if (sub === "config") {
		const effective = resolveAutoModePolicy(opts);
		out(JSON.stringify(effective, null, 2));
		return 0;
	}

	if (sub === "critique") {
		const findings = critiqueAutoModeConfig(opts);
		if (asJson) {
			out(JSON.stringify({ findings }, null, 2));
		} else {
			for (const finding of findings) {
				out(`[${finding.severity}] ${finding.message}`);
			}
		}
		return 0;
	}

	if (sub === "reset") {
		const settingsFile = opts.settingsFile ?? getSettingsPath();
		const result = resetAutoModeSettings(settingsFile);
		if (result.kind === "unreadable") {
			err(`Cannot read ${settingsFile} (${result.reason}); left unchanged.`);
			return 1;
		}
		out(
			result.kind === "removed"
				? `Removed custom autoMode settings from ${settingsFile}.`
				: `No custom autoMode settings found in ${settingsFile}.`,
		);
		return 0;
	}

	err(`Unknown auto-mode subcommand "${sub}".\n${HELP_TEXT}`);
	return 1;
}
