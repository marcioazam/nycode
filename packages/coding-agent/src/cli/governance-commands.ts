/**
 * Passive CLI governance subcommands:
 * - `nycode doctor [--json]` — read-only health & config diagnostics (never prints secrets or opens sessions)
 * - `nycode purge [path] [--older-than <Nd|Nh|Nm>] [--all] [--dry-run] [--yes|-y]` — safe local data cleanup
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import chalk from "chalk";
import { APP_NAME, CONFIG_DIR_NAME } from "../config.ts";
import { getDefaultSessionDirPath } from "../core/session/session-manager.ts";
import { managedMcpPath, managedSettingsFile } from "../extensions/_shared/settings/managed-settings.ts";
import { doctorChecks, jsonCheck } from "../extensions/claude-compat/commands/skills/doctor.ts";
import { resolvePath } from "../fs/paths.ts";
import { questionTerminal } from "../terminal/terminal-question.ts";

export interface GovernanceCommandContext {
	cwd: string;
	agentDir: string;
	isTTY?: boolean;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
}

export interface DoctorCheckItem {
	name: string;
	ok: boolean;
	message: string;
	critical: boolean;
}

export interface DoctorReport {
	ok: boolean;
	checks: DoctorCheckItem[];
}

function commandCheck(name: string, bin: string, critical: boolean): DoctorCheckItem {
	const res = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "pipe"] });
	if (res.error || res.status !== 0) {
		return { name, ok: !critical, message: `${bin}: not found${critical ? "" : " (optional)"}`, critical };
	}
	const firstLine = (res.stdout || res.stderr || "").trim().split("\n")[0] ?? "available";
	return { name, ok: true, message: `${bin}: ${firstLine}`, critical };
}

function sessionsDirCheck(agentDir: string): DoctorCheckItem {
	const sessionsDir = path.join(agentDir, "sessions");
	if (!fs.existsSync(sessionsDir)) {
		return { name: "sessionsDir", ok: true, message: "sessions dir: not yet created (ok)", critical: true };
	}
	try {
		fs.accessSync(sessionsDir, fs.constants.R_OK | fs.constants.W_OK);
		const mode = (fs.statSync(sessionsDir).mode & 0o777).toString(8);
		return {
			name: "sessionsDir",
			ok: true,
			message: `sessions dir: readable/writable (mode ${mode})`,
			critical: true,
		};
	} catch (error) {
		return {
			name: "sessionsDir",
			ok: false,
			message: `sessions dir: not accessible (${error instanceof Error ? error.message : String(error)})`,
			critical: true,
		};
	}
}

export function collectDoctorReport(cwd: string, agentDir: string): DoctorReport {
	const baseNames = ["node", "agentDir", "settings", "keybindings", "mcp"];
	const checks: DoctorCheckItem[] = doctorChecks(agentDir, 1, 1)
		.slice(0, 5)
		.map((item, idx) => ({
			name: baseNames[idx] ?? `check-${idx}`,
			ok: item.ok,
			message: item.text,
			critical: idx !== 1,
		}));
	const extraJson: Array<[string, string, string, string?]> = [
		["managedSettings", "managed-settings.json", managedSettingsFile()],
		["managedMcp", "managed-mcp.json", managedMcpPath(), "mcpServers"],
		["projectSettings", `${CONFIG_DIR_NAME}/settings.json`, path.join(cwd, CONFIG_DIR_NAME, "settings.json")],
		["projectClaudeSettings", ".claude/settings.json", path.join(cwd, ".claude", "settings.json")],
		["auth", "auth.json", path.join(agentDir, "auth.json")],
	];
	for (const [name, label, file, countKey] of extraJson) {
		const res = jsonCheck(label, file, countKey);
		checks.push({ name, ok: res.ok, message: res.text, critical: true });
	}
	checks.push(sessionsDirCheck(agentDir), commandCheck("git", "git", false), commandCheck("rg", "rg", false));
	return { ok: checks.every((c) => !c.critical || c.ok), checks };
}

export function runDoctorCommand(args: string[], ctx: GovernanceCommandContext): number {
	const writeOut = ctx.stdout ?? ((line: string) => console.log(line));
	const writeErr = ctx.stderr ?? ((line: string) => console.error(line));
	let json = false;
	for (const arg of args) {
		if (arg === "--help" || arg === "-h") {
			writeOut(
				`Usage: ${APP_NAME} doctor [--json]\n\nRun passive read-only diagnostics on installation and config files.`,
			);
			return 0;
		}
		if (arg === "--json") json = true;
		else {
			writeErr(chalk.red(`Unknown option for doctor: ${arg}`));
			return 1;
		}
	}
	const report = collectDoctorReport(ctx.cwd, ctx.agentDir);
	if (json) {
		writeOut(JSON.stringify(report, null, 2));
	} else {
		const failures = report.checks.filter((c) => c.critical && !c.ok).length;
		writeOut(`Local diagnostics (read-only): ${failures === 0 ? "healthy" : `${failures} error(s)`}`);
		for (const check of report.checks) writeOut(`  ${check.ok ? "✓" : "✕"} ${check.message}`);
	}
	return report.ok ? 0 : 1;
}

export function parseDurationMs(raw: string): number | undefined {
	const [, amountText, unitText] = /^(\d+)([dhm])$/i.exec(raw.trim()) ?? [];
	if (amountText === undefined || unitText === undefined) return undefined;
	const amount = Number(amountText);
	if (!Number.isFinite(amount) || amount <= 0) return undefined;
	const unit = unitText.toLowerCase();
	return amount * (unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000);
}

function isStrictlyInside(candidate: string, rootReal: string): boolean {
	try {
		const rel = path.relative(rootReal, fs.realpathSync(candidate));
		return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
	} catch {
		return false;
	}
}

function measurePathBytes(target: string): number {
	try {
		const st = fs.lstatSync(target);
		if (!st.isDirectory()) return st.size;
		return fs.readdirSync(target).reduce((sum, entry) => sum + measurePathBytes(path.join(target, entry)), 0);
	} catch {
		return 0;
	}
}

interface PurgeItem {
	target: string;
	bytes: number;
	isDir: boolean;
}

function collectPurgeItems(agentDir: string, targetCwd: string, all: boolean, cutoffMs?: number): PurgeItem[] {
	if (!fs.existsSync(agentDir)) return [];
	const rootReal = fs.realpathSync(agentDir);
	const items: PurgeItem[] = [];
	const collectSessionDir = (dir: string): void => {
		if (!fs.existsSync(dir) || !isStrictlyInside(dir, rootReal)) return;
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (!entry.isFile() || !entry.name.endsWith(".jsonl") || !isStrictlyInside(full, rootReal)) continue;
			const st = fs.statSync(full);
			if (cutoffMs !== undefined && st.mtimeMs >= cutoffMs) continue;
			items.push({ target: full, bytes: st.size, isDir: false });
		}
	};
	const sessionsRoot = path.join(agentDir, "sessions");
	if (all && fs.existsSync(sessionsRoot) && isStrictlyInside(sessionsRoot, rootReal)) {
		for (const entry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
			if (entry.isDirectory()) collectSessionDir(path.join(sessionsRoot, entry.name));
		}
	} else if (!all) {
		collectSessionDir(getDefaultSessionDirPath(targetCwd, agentDir));
	}
	const checkpointsRoot = path.join(agentDir, "checkpoints");
	if (fs.existsSync(checkpointsRoot) && isStrictlyInside(checkpointsRoot, rootReal)) {
		const activeIds = new Set<string>();
		if (fs.existsSync(sessionsRoot)) {
			for (const dirEntry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
				if (!dirEntry.isDirectory()) continue;
				for (const f of fs.readdirSync(path.join(sessionsRoot, dirEntry.name))) {
					if (f.endsWith(".jsonl")) activeIds.add(f.slice(0, -6));
				}
			}
		}
		for (const entry of fs.readdirSync(checkpointsRoot, { withFileTypes: true })) {
			const full = path.join(checkpointsRoot, entry.name);
			if (!entry.isDirectory() || !isStrictlyInside(full, rootReal)) continue;
			if (!all && activeIds.has(entry.name)) continue;
			if (cutoffMs !== undefined && fs.statSync(full).mtimeMs >= cutoffMs) continue;
			items.push({ target: full, bytes: measurePathBytes(full), isDir: true });
		}
	}
	return items;
}

/** Ask on stderr whether to purge; Ctrl+C and EOF (Ctrl+D) answer no instead of leaving the prompt pending. */
async function confirmPurge(message: string): Promise<boolean> {
	try {
		const answer = await questionTerminal(message, { output: process.stderr, signal: new AbortController().signal });
		return ["y", "yes"].includes(answer.trim().toLowerCase());
	} catch {
		// questionTerminal rejects only when the prompt is aborted (Ctrl+C or EOF).
		return false;
	}
}

export async function runPurgeCommand(args: string[], ctx: GovernanceCommandContext): Promise<number> {
	const writeOut = ctx.stdout ?? ((line: string) => console.log(line));
	const writeErr = ctx.stderr ?? ((line: string) => console.error(line));
	let all = false;
	let dryRun = false;
	let yes = false;
	let olderThanMs: number | undefined;
	let targetPathArg: string | undefined;
	const pending = [...args];
	for (let arg = pending.shift(); arg !== undefined; arg = pending.shift()) {
		if (arg === "--help" || arg === "-h") {
			writeOut(`Usage: ${APP_NAME} purge [path] [--older-than <Nd|Nh|Nm>] [--all] [--dry-run] [--yes|-y]`);
			return 0;
		}
		if (arg === "--all") all = true;
		else if (arg === "--dry-run") dryRun = true;
		else if (arg === "--yes" || arg === "-y") yes = true;
		else if (arg === "--older-than") {
			const raw = pending.shift();
			const ms = raw ? parseDurationMs(raw) : undefined;
			if (ms === undefined) {
				writeErr(chalk.red(`Invalid --older-than value "${raw ?? ""}". Expected <N>d, <N>h, or <N>m`));
				return 1;
			}
			olderThanMs = ms;
		} else if (arg.startsWith("-")) {
			writeErr(chalk.red(`Unknown option for purge: ${arg}`));
			return 1;
		} else if (targetPathArg === undefined) {
			targetPathArg = arg;
		} else {
			writeErr(chalk.red(`Unexpected argument for purge: ${arg}`));
			return 1;
		}
	}
	if (all && targetPathArg !== undefined) {
		writeErr(chalk.red("Error: --all cannot be combined with a project path."));
		return 1;
	}
	if (!dryRun && !yes && !(ctx.isTTY ?? Boolean(process.stdin.isTTY))) {
		writeErr(chalk.red("Error: Refusing to purge in non-interactive mode without --yes (use --dry-run to preview)."));
		return 1;
	}
	const items = collectPurgeItems(
		ctx.agentDir,
		targetPathArg ? resolvePath(targetPathArg, ctx.cwd) : ctx.cwd,
		all,
		olderThanMs !== undefined ? Date.now() - olderThanMs : undefined,
	);
	const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
	if (items.length === 0) {
		writeOut(dryRun ? "Dry run: no matching local files to purge." : "Nothing to purge.");
		return 0;
	}
	if (dryRun) {
		writeOut(`Dry run: would remove ${items.length} item(s) (${totalBytes} bytes):`);
		for (const item of items) writeOut(`  ${item.target} (${item.bytes} bytes)`);
		return 0;
	}
	if (!yes && !(await confirmPurge(`Purge ${items.length} item(s) (${totalBytes} bytes)? [y/N] `))) {
		writeOut("Aborted.");
		return 0;
	}
	for (const item of items) fs.rmSync(item.target, { recursive: item.isDir, force: true });
	writeOut(`Purged ${items.length} item(s), reclaimed ${totalBytes} bytes.`);
	return 0;
}

export async function handleGovernanceCommand(args: string[], ctx: GovernanceCommandContext): Promise<boolean> {
	if (args[0] === "doctor") {
		process.exitCode = runDoctorCommand(args.slice(1), ctx);
		return true;
	}
	if (args[0] === "purge") {
		process.exitCode = await runPurgeCommand(args.slice(1), ctx);
		return true;
	}
	return false;
}
