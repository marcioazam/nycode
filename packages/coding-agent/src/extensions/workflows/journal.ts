/**
 * Append-only JSONL replay journal for deterministic QuickJS-WASM workflows.
 * Stored at `<agentDir>/workflows/<workflowId>.jsonl` with `0o600` permissions.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { CodemodeOutcome } from "@nycode/codemode";

export type WorkflowJournalEntry =
	| {
			kind: "header";
			workflowId: string;
			fingerprint: string;
			startedAt: number;
			seed: number;
			scriptHash: string;
	  }
	| {
			kind: "call_result";
			seq: number;
			callId: number;
			phasePath: string;
			name: string;
			argsHash: string;
			now: number;
			outcome: CodemodeOutcome;
			costUsd: number;
	  }
	| {
			kind: "log";
			timestamp: number;
			message: string;
	  }
	| {
			kind: "status";
			timestamp: number;
			state: "running" | "paused_429" | "completed" | "failed" | "aborted";
			detail?: string;
	  };

export type WorkflowCallResultRecord = Extract<WorkflowJournalEntry, { kind: "call_result" }>;
export type WorkflowHeaderRecord = Extract<WorkflowJournalEntry, { kind: "header" }>;

function canonicalJsonInner(value: unknown, seen: Set<object>): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value) ?? "undefined";
	}
	if (seen.has(value)) {
		throw new TypeError("Cannot canonicalize circular structure");
	}
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			return `[${value.map((item) => canonicalJsonInner(item, seen)).join(",")}]`;
		}
		const obj = value as Record<string, unknown>;
		const keys = Object.keys(obj).sort();
		const parts = keys.map((key) => `${JSON.stringify(key)}:${canonicalJsonInner(obj[key], seen)}`);
		return `{${parts.join(",")}}`;
	} finally {
		seen.delete(value);
	}
}

/** Deterministic canonical JSON serialization for stable argument hashing. */
export function canonicalJson(value: unknown): string {
	return canonicalJsonInner(value, new Set());
}

export function sha256Hex(text: string): string {
	return crypto.createHash("sha256").update(text, "utf-8").digest("hex");
}

export function workflowJournalPath(agentDir: string, workflowId: string): string {
	const safeId = workflowId.replace(/[^A-Za-z0-9._-]+/g, "_");
	if (safeId.length === 0 || safeId === "." || safeId === "..") {
		throw new Error(`Invalid workflowId: "${workflowId}"`);
	}
	const baseDir = path.resolve(agentDir, "workflows");
	const candidate = path.resolve(baseDir, `${safeId}.jsonl`);
	if (path.dirname(candidate) !== baseDir) {
		throw new Error(`Invalid workflowId: "${workflowId}"`);
	}
	return candidate;
}

const VALID_JOURNAL_STATES = new Set(["running", "paused_429", "completed", "failed", "aborted"]);

function isValidJournalEntry(value: unknown): value is WorkflowJournalEntry {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const rec = value as Record<string, unknown>;
	switch (rec.kind) {
		case "header":
			return (
				typeof rec.workflowId === "string" &&
				typeof rec.fingerprint === "string" &&
				typeof rec.startedAt === "number" &&
				Number.isFinite(rec.startedAt) &&
				typeof rec.seed === "number" &&
				Number.isFinite(rec.seed) &&
				typeof rec.scriptHash === "string"
			);
		case "call_result":
			return (
				typeof rec.seq === "number" &&
				Number.isFinite(rec.seq) &&
				typeof rec.callId === "number" &&
				Number.isFinite(rec.callId) &&
				typeof rec.phasePath === "string" &&
				typeof rec.name === "string" &&
				typeof rec.argsHash === "string" &&
				typeof rec.now === "number" &&
				Number.isFinite(rec.now) &&
				typeof rec.costUsd === "number" &&
				Number.isFinite(rec.costUsd) &&
				rec.outcome !== null &&
				typeof rec.outcome === "object"
			);
		case "log":
			return typeof rec.timestamp === "number" && Number.isFinite(rec.timestamp) && typeof rec.message === "string";
		case "status":
			return (
				typeof rec.timestamp === "number" &&
				Number.isFinite(rec.timestamp) &&
				typeof rec.state === "string" &&
				VALID_JOURNAL_STATES.has(rec.state)
			);
		default:
			return false;
	}
}

function callKey(callId: number, name: string, argsHash: string): string {
	return `${callId}:${name}:${argsHash}`;
}

export class WorkflowJournal {
	readonly filePath: string;
	private headerRecord: WorkflowHeaderRecord | undefined;
	private readonly resultsByKey = new Map<string, WorkflowCallResultRecord>();
	private readonly logMessages: string[] = [];
	private lastState: "running" | "paused_429" | "completed" | "failed" | "aborted" | undefined;
	private maxSeq = 0;
	private recordedCostUsd = 0;
	private recordedAgentCalls = 0;

	constructor(filePath: string) {
		this.filePath = filePath;
	}

	static open(filePath: string): WorkflowJournal {
		const journal = new WorkflowJournal(filePath);
		journal.loadExisting();
		return journal;
	}

	private loadExisting(): void {
		if (!fs.existsSync(this.filePath)) return;
		const raw = fs.readFileSync(this.filePath, "utf-8");
		const hasTrailingNewline = raw.endsWith("\n");
		const lines = raw.split("\n");
		for (let i = 0; i < lines.length; i++) {
			const trimmed = (lines[i] ?? "").trim();
			if (trimmed.length === 0) continue;
			const isIncompleteTail = !hasTrailingNewline && i === lines.length - 1;
			let parsed: unknown;
			try {
				parsed = JSON.parse(trimmed);
			} catch (err) {
				if (isIncompleteTail) break;
				throw err;
			}
			if (!isValidJournalEntry(parsed)) {
				if (isIncompleteTail) break;
				throw new Error(`Invalid workflow journal entry at line ${i + 1}`);
			}
			this.ingest(parsed);
		}
	}

	private ingest(entry: WorkflowJournalEntry): void {
		switch (entry.kind) {
			case "header":
				this.headerRecord = entry;
				break;
			case "call_result":
				this.resultsByKey.set(callKey(entry.callId, entry.name, entry.argsHash), entry);
				if (entry.seq > this.maxSeq) this.maxSeq = entry.seq;
				this.recordedCostUsd += entry.costUsd;
				if (entry.name === "__wf_agent") this.recordedAgentCalls++;
				break;
			case "log":
				this.logMessages.push(entry.message);
				break;
			case "status":
				this.lastState = entry.state;
				break;
		}
	}

	get header(): WorkflowHeaderRecord | undefined {
		return this.headerRecord;
	}

	get highestSeq(): number {
		return this.maxSeq;
	}

	get totalRecordedCostUsd(): number {
		return this.recordedCostUsd;
	}

	get totalRecordedAgentCalls(): number {
		return this.recordedAgentCalls;
	}

	get logs(): readonly string[] {
		return this.logMessages;
	}

	get status(): "running" | "paused_429" | "completed" | "failed" | "aborted" | undefined {
		return this.lastState;
	}

	verifyHeader(fingerprint: string, scriptHash: string): void {
		if (!this.headerRecord) return;
		if (this.headerRecord.scriptHash !== scriptHash) {
			throw new Error(
				`Workflow journal scriptHash mismatch: journal=${this.headerRecord.scriptHash}, current=${scriptHash}`,
			);
		}
		if (this.headerRecord.fingerprint !== fingerprint) {
			throw new Error(
				`Workflow journal VM fingerprint mismatch: journal="${this.headerRecord.fingerprint}", current="${fingerprint}"`,
			);
		}
	}

	lookup(callId: number, name: string, argsHash: string): WorkflowCallResultRecord | undefined {
		return this.resultsByKey.get(callKey(callId, name, argsHash));
	}

	append(entry: WorkflowJournalEntry): void {
		const dir = path.dirname(this.filePath);
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		try {
			if (fs.lstatSync(this.filePath).isSymbolicLink()) {
				throw new Error(`Refusing to append workflow journal through symlink: ${this.filePath}`);
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, { encoding: "utf-8", mode: 0o600 });
		fs.chmodSync(this.filePath, 0o600);
		this.ingest(entry);
	}
}

export interface WorkflowSummary {
	workflowId: string;
	filePath: string;
	state: string;
	recordedAgentCalls: number;
	totalCostUsd: number;
}

export function listWorkflowJournals(agentDir: string): WorkflowSummary[] {
	const dir = path.join(agentDir, "workflows");
	if (!fs.existsSync(dir)) return [];
	const summaries: WorkflowSummary[] = [];
	for (const entry of fs.readdirSync(dir)) {
		if (!entry.endsWith(".jsonl")) continue;
		const full = path.join(dir, entry);
		try {
			const journal = WorkflowJournal.open(full);
			summaries.push({
				workflowId: journal.header?.workflowId ?? entry.slice(0, -".jsonl".length),
				filePath: full,
				state: journal.status ?? "unknown",
				recordedAgentCalls: journal.totalRecordedAgentCalls,
				totalCostUsd: journal.totalRecordedCostUsd,
			});
		} catch {
			// Skip unreadable journal files.
		}
	}
	return summaries.sort((a, b) => a.workflowId.localeCompare(b.workflowId));
}
