#!/usr/bin/env node

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HEADER_BYTES = 64 * 1024;

function pathComparisonKey(resolvedPath: string, platform: NodeJS.Platform = process.platform): string {
	return platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

/** Legacy SessionManager folder name (`--<slug>--`), retained for pre-hash session directories. */
export function encodeLegacySessionDir(resolvedCwd: string): string {
	const slug = resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-");
	return `--${slug}--`;
}

/** Canonical SessionManager folder name (`--<slug>-<sha256_12>--`), matching cwd-switch/finders.ts. */
export function encodeSessionDir(resolvedCwd: string, platform: NodeJS.Platform = process.platform): string {
	const slug = resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-");
	const hash = createHash("sha256").update(pathComparisonKey(resolvedCwd, platform)).digest("hex").slice(0, 12);
	return `--${slug}-${hash}--`;
}

function readSessionHeaderCwd(filepath: string): string | undefined {
	let fd: number | undefined;
	try {
		fd = fs.openSync(filepath, "r");
		const buf = Buffer.alloc(HEADER_BYTES);
		let n = 0;
		while (n < HEADER_BYTES) {
			const r = fs.readSync(fd, buf, n, HEADER_BYTES - n, n);
			if (r === 0) break;
			n += r;
			if (buf.subarray(0, n).includes(10)) break;
		}
		const nl = buf.subarray(0, n).indexOf(10);
		if (nl < 0 && n === HEADER_BYTES) return undefined;
		const parsed = JSON.parse(buf.subarray(0, nl < 0 ? n : nl).toString("utf8")) as {
			type?: unknown;
			cwd?: unknown;
		};
		if (parsed.type === "session" && typeof parsed.cwd === "string" && parsed.cwd !== "") {
			return path.resolve(parsed.cwd);
		}
		return undefined;
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

export function findMatchingSessionFiles(
	sessionsBase: string,
	resolvedDir: string,
): { files: string[]; hasAnyDir: boolean; expectedDir: string } {
	const hashedDir = path.join(sessionsBase, encodeSessionDir(resolvedDir));
	const legacyDir = path.join(sessionsBase, encodeLegacySessionDir(resolvedDir));
	const hasAnyDir = fs.existsSync(hashedDir) || fs.existsSync(legacyDir);
	if (!fs.existsSync(sessionsBase)) {
		return { files: [], hasAnyDir: false, expectedDir: hashedDir };
	}

	const wantKey = pathComparisonKey(resolvedDir);
	const files: string[] = [];
	for (const entry of fs.readdirSync(sessionsBase, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const dirPath = path.join(sessionsBase, entry.name);
		const isHomeDir = dirPath === hashedDir || dirPath === legacyDir;
		for (const file of fs.readdirSync(dirPath)) {
			if (!file.endsWith(".jsonl")) continue;
			const filepath = path.join(dirPath, file);
			const headerCwd = readSessionHeaderCwd(filepath);
			if (headerCwd !== undefined) {
				if (pathComparisonKey(headerCwd) === wantKey) {
					files.push(filepath);
				}
			} else if (isHomeDir) {
				files.push(filepath);
			}
		}
	}

	return { files, hasAnyDir, expectedDir: hashedDir };
}

interface DayCost {
	total: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	requests: number;
}

interface Stats {
	[day: string]: {
		[provider: string]: DayCost;
	};
}

interface UsageCost {
	total?: number;
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}

interface MessageEntryShape {
	type: "message";
	timestamp?: string;
	message?: {
		role?: string;
		provider?: string;
		timestamp?: number;
		usage?: {
			cost?: UsageCost;
		};
	};
}

interface UsageEntryShape {
	type: "usage";
	timestamp?: string;
	provider?: string;
	usage?: {
		cost?: UsageCost;
	};
}

type CostEntry = MessageEntryShape | UsageEntryShape;

function extractCostRecord(
	raw: unknown,
): { provider: string; cost: UsageCost; timestamp: string | number } | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const entry = raw as Partial<CostEntry> & { type?: unknown };
	if (entry.type === "message") {
		const msg = (entry as MessageEntryShape).message;
		if (msg?.role !== "assistant" || !msg.usage?.cost) return undefined;
		const timestamp = entry.timestamp ?? msg.timestamp;
		if (timestamp === undefined) return undefined;
		return {
			provider: msg.provider || "unknown",
			cost: msg.usage.cost,
			timestamp,
		};
	}
	if (entry.type === "usage") {
		const usageEntry = entry as UsageEntryShape;
		if (!usageEntry.usage?.cost || usageEntry.timestamp === undefined) return undefined;
		return {
			provider: usageEntry.provider || "unknown",
			cost: usageEntry.usage.cost,
			timestamp: usageEntry.timestamp,
		};
	}
	return undefined;
}

function main(): void {
	const args = process.argv.slice(2);
	let directory: string | undefined;
	let days: number | undefined;

	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--dir" || args[i] === "-d") {
			directory = args[++i];
		} else if (args[i] === "--days" || args[i] === "-n") {
			days = parseInt(args[++i], 10);
		} else if (args[i] === "--help" || args[i] === "-h") {
			console.log(`Usage: cost.ts -d <path> -n <days>
  -d, --dir <path>   Directory path (required)
  -n, --days <num>   Number of days to track (required)
  -h, --help         Show this help`);
			process.exit(0);
		}
	}

	if (!directory || !days) {
		console.error("Error: both --dir and --days are required");
		console.error("Run with --help for usage");
		process.exit(1);
	}

	const resolvedDir = path.resolve(directory);
	const homeDir = process.env.HOME || os.homedir();
	const sessionsBase = path.join(homeDir, ".nycode", "agent", "sessions");
	const { files, hasAnyDir, expectedDir } = findMatchingSessionFiles(sessionsBase, resolvedDir);

	if (files.length === 0 && !hasAnyDir) {
		console.error(`Sessions directory not found: ${expectedDir}`);
		process.exit(1);
	}

	// Get cutoff date
	const cutoff = new Date();
	cutoff.setDate(cutoff.getDate() - days);
	cutoff.setHours(0, 0, 0, 0);

	const stats: Stats = {};

	// Process session files
	for (const filepath of files) {
		const content = fs.readFileSync(filepath, "utf8");
		const lines = content.trim().split("\n");

		for (const line of lines) {
			if (!line) continue;

			try {
				const record = extractCostRecord(JSON.parse(line));
				if (!record) continue;

				const entryDate = new Date(record.timestamp);
				if (!Number.isFinite(entryDate.getTime()) || entryDate < cutoff) continue;

				const day = entryDate.toISOString().split("T")[0];
				const { provider, cost } = record;

				if (!stats[day]) stats[day] = {};
				if (!stats[day][provider]) {
					stats[day][provider] = {
						total: 0,
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						requests: 0,
					};
				}

				stats[day][provider].total += cost.total || 0;
				stats[day][provider].input += cost.input || 0;
				stats[day][provider].output += cost.output || 0;
				stats[day][provider].cacheRead += cost.cacheRead || 0;
				stats[day][provider].cacheWrite += cost.cacheWrite || 0;
				stats[day][provider].requests += 1;
			} catch {
				// Skip malformed lines
			}
		}
	}

	// Sort days and output
	const sortedDays = Object.keys(stats).sort();

	if (sortedDays.length === 0) {
		console.log(`No sessions found in the last ${days} days for: ${directory}`);
		process.exit(0);
	}

	console.log(`\nCost breakdown for: ${directory}`);
	console.log(`Period: last ${days} days (since ${cutoff.toISOString().split("T")[0]})`);
	console.log("=".repeat(80));

	let grandTotal = 0;
	const providerTotals: { [p: string]: DayCost } = {};

	for (const day of sortedDays) {
		console.log(`\n${day}`);
		console.log("-".repeat(40));

		let dayTotal = 0;
		const providers = Object.keys(stats[day]).sort();

		for (const provider of providers) {
			const s = stats[day][provider];
			dayTotal += s.total;

			if (!providerTotals[provider]) {
				providerTotals[provider] = { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 };
			}
			providerTotals[provider].total += s.total;
			providerTotals[provider].input += s.input;
			providerTotals[provider].output += s.output;
			providerTotals[provider].cacheRead += s.cacheRead;
			providerTotals[provider].cacheWrite += s.cacheWrite;
			providerTotals[provider].requests += s.requests;

			console.log(
				`  ${provider.padEnd(15)} $${s.total.toFixed(4).padStart(8)}  (${s.requests} reqs, in: $${s.input.toFixed(4)}, out: $${s.output.toFixed(4)}, cache: $${(s.cacheRead + s.cacheWrite).toFixed(4)})`,
			);
		}

		console.log(`  ${"Day total:".padEnd(15)} $${dayTotal.toFixed(4).padStart(8)}`);
		grandTotal += dayTotal;
	}

	console.log(`\n${"=".repeat(80)}`);
	console.log("TOTALS BY PROVIDER");
	console.log("-".repeat(40));

	for (const provider of Object.keys(providerTotals).sort()) {
		const t = providerTotals[provider];
		console.log(
			`  ${provider.padEnd(15)} $${t.total.toFixed(4).padStart(8)}  (${t.requests} reqs, in: $${t.input.toFixed(4)}, out: $${t.output.toFixed(4)}, cache: $${(t.cacheRead + t.cacheWrite).toFixed(4)})`,
		);
	}

	console.log("-".repeat(40));
	console.log(`  ${"GRAND TOTAL:".padEnd(15)} $${grandTotal.toFixed(4).padStart(8)}`);
	console.log();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main();
}
