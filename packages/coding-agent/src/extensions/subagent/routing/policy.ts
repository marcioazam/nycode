/**
 * The saved subagent routing policy (local patch zzzzzzzzzzz-subagent-routing, docs/subagent-routing-2026-11-13.md):
 * which models, and for each which efforts, spawned subagents may use. Without a file there is no policy and
 * the harness behaves as before. An invalid file never breaks a spawn: one warning, routing off.
 * A trusted project's `.nycode/subagent-routing.json` replaces the global file whole (docs/harness/subagents-setup-projeto-2026-11-26.md).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR, getAgentDir } from "../../../config.ts";
import { sanitizeInline } from "../../../core/tools/renderers/format.ts";
import { errorMessage, isRecord } from "../../_shared/util/values.ts";

type Env = Record<string, string | undefined>;

/** Nycode's thinking levels in ascending order; the router's ladder is built on this order. */
export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface RoutingPolicy {
	version: 1;
	models: Record<string, Effort[]>;
}

const MAX_STRING = 120;
const MAX_POLICY_BYTES = 256 * 1024;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function errnoCode(error: unknown): string | undefined {
	return isRecord(error) && typeof error.code === "string" ? error.code : undefined;
}
export const isEffort = (value: unknown): value is Effort =>
	typeof value === "string" && (EFFORTS as readonly string[]).includes(value);
export const effortRank = (effort: string): number => (EFFORTS as readonly string[]).indexOf(effort);

/** The project's own policy file; it applies only when the caller passes the cwd of a trusted project. */
export const projectPolicyFile = (cwd: string): string => path.join(cwd, CONFIG_DIR_NAME, "subagent-routing.json");

/** The env override, else the trusted project's file when it exists, else the global one. */
export function policyFile(env: Env = process.env, trustedCwd?: string): string {
	const override = env.NYCODE_SUBAGENT_ROUTING_FILE;
	if (override) return override;
	if (trustedCwd && fs.existsSync(projectPolicyFile(trustedCwd))) return projectPolicyFile(trustedCwd);
	return path.join(env[ENV_AGENT_DIR] || getAgentDir(), "subagent-routing.json");
}

/** The policy in `raw`, or the reason it is invalid. Efforts come back de-duplicated in ladder order. */
export function parsePolicy(raw: unknown): RoutingPolicy | string {
	if (!isRecord(raw)) return "not a JSON object";
	const { version, models } = raw;
	if (version !== 1) return "version must be 1";
	if (!isRecord(models)) return "models must be an object";
	const out: Record<string, Effort[]> = {};
	for (const [key, efforts] of Object.entries(models)) {
		if (FORBIDDEN_KEYS.has(key)) return `model key ${key} is reserved`;
		if (key.length === 0 || key.length > MAX_STRING) return `model key must be 1-${MAX_STRING} characters`;
		if (!Array.isArray(efforts) || efforts.length === 0) return `model ${key} needs at least one effort`;
		if (!efforts.every((e) => isEffort(e) && e.length <= MAX_STRING)) return `model ${key} has an unknown effort`;
		out[key] = EFFORTS.filter((e) => efforts.includes(e));
	}
	if (Object.keys(out).length === 0) return "models is empty";
	return { version: 1, models: out };
}

const warned = new Set<string>();
const warnOnce = (message: string): void => {
	const safe = sanitizeInline(message);
	if (warned.has(safe)) return;
	warned.add(safe);
	console.error(safe);
};

/** Missing file = no policy. Unreadable or invalid = one warning, no policy. */
export function loadPolicy(file: string = policyFile()): RoutingPolicy | undefined {
	let text: string;
	let fd: number | undefined;
	try {
		const stat = fs.statSync(file);
		if (!stat.isFile()) {
			warnOnce(`nycode-subagent: routing policy ${file} unreadable, routing off: not a regular file`);
			return undefined;
		}
		if (stat.size > MAX_POLICY_BYTES) {
			warnOnce(`nycode-subagent: routing policy ${file} unreadable, routing off: exceeds ${MAX_POLICY_BYTES} bytes`);
			return undefined;
		}
		fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
		const fdStat = fs.fstatSync(fd);
		if (!fdStat.isFile() || fdStat.size > MAX_POLICY_BYTES) {
			warnOnce(`nycode-subagent: routing policy ${file} unreadable, routing off: unsupported file`);
			return undefined;
		}
		const buf = Buffer.allocUnsafe(MAX_POLICY_BYTES + 1);
		let total = 0;
		while (total <= MAX_POLICY_BYTES) {
			const n = fs.readSync(fd, buf, total, buf.length - total, null);
			if (n === 0) break;
			total += n;
		}
		if (total > MAX_POLICY_BYTES) {
			warnOnce(`nycode-subagent: routing policy ${file} unreadable, routing off: exceeds ${MAX_POLICY_BYTES} bytes`);
			return undefined;
		}
		text = buf.subarray(0, total).toString("utf-8");
	} catch (error) {
		if (errnoCode(error) !== "ENOENT")
			warnOnce(`nycode-subagent: routing policy ${file} unreadable, routing off: ${errorMessage(error)}`);
		return undefined;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		warnOnce(`nycode-subagent: routing policy ${file} is not valid JSON, routing off`);
		return undefined;
	}
	const parsed = parsePolicy(raw);
	if (typeof parsed === "string") {
		warnOnce(`nycode-subagent: routing policy ${file} invalid (${parsed}), routing off`);
		return undefined;
	}
	return parsed;
}

/** Atomic write (tmp + rename), mode 0600. */
export function savePolicy(policy: RoutingPolicy, file: string = policyFile()): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	try {
		fs.writeFileSync(tmp, `${JSON.stringify(policy, null, 2)}\n`, { mode: 0o600 });
		fs.chmodSync(tmp, 0o600);
		fs.renameSync(tmp, file);
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}

/** True when a file was removed, false when there was none (ENOENT); any other failure throws. */
export function removePolicy(file: string = policyFile()): boolean {
	try {
		fs.unlinkSync(file);
		return true;
	} catch (error) {
		if (errnoCode(error) === "ENOENT") return false;
		throw error;
	}
}

export function formatPolicy(policy: RoutingPolicy | undefined, file: string = policyFile()): string {
	if (!policy) return `Subagent routing: off (no policy at ${file}).`;
	const rows = Object.entries(policy.models).map(([model, efforts]) => `  ${model}: ${efforts.join(", ")}`);
	return [`Subagent routing: on (${file})`, ...rows].join("\n");
}
