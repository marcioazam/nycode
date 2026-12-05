// Append-only JSONL trail of the guard's asks and denies, to investigate a block or a false positive after the fact.
// One file per day, `<dir>/YYYY-MM-DD.jsonl`, mode 0600 in a 0700 directory; the subject (command or path) is cut to
// 1,024 characters and its secrets redacted before writing; files past the retention are pruned once per day.
import * as fs from "node:fs";
import { join } from "node:path";
import { redactSecretsText } from "../../../text/redact-secrets.ts";
import type { GuardRuleId } from "./lex/tokens.ts";

/** One audited decision. */
export interface GuardAuditRecord {
	readonly ts: string;
	readonly decision: "ask" | "deny";
	readonly tool: string;
	readonly ruleIds: readonly GuardRuleId[];
	readonly reason: string;
	readonly cwd: string;
	readonly subject: string;
}

/** Days a daily file is kept. */
export const GUARD_AUDIT_RETENTION_DAYS = 14;
const MAX_SUBJECT = 1024;
const DAY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const DAY_MS = 86_400_000;
// The day (per directory) whose pruning already ran in this process: pruning lists the directory, so once a day.
const prunedDay = new Map<string, string>();

/** The audit text of a subject: secrets redacted, then cut to the size limit. */
export function auditSubject(text: string): string {
	const clean = redactSecretsText(text);
	return clean.length > MAX_SUBJECT ? `${clean.slice(0, MAX_SUBJECT)}…` : clean;
}

/** Appends `record` to today's file in `dir` (created 0700, file 0600) and prunes files older than the retention. */
export function appendGuardAudit(record: GuardAuditRecord, dir: string, now = new Date()): void {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const day = now.toISOString().slice(0, 10);
	const file = join(dir, `${day}.jsonl`);
	fs.appendFileSync(file, `${JSON.stringify({ ...record, subject: auditSubject(record.subject) })}\n`, {
		mode: 0o600,
	});
	// appendFileSync applies the mode only when it creates the file; a file left by an older umask is tightened here
	fs.chmodSync(file, 0o600);
	if (prunedDay.get(dir) !== day) {
		pruneGuardAudit(dir, now);
		prunedDay.set(dir, day);
	}
}

/** Deletes the daily files of `dir` older than the retention; other files are left alone. */
export function pruneGuardAudit(dir: string, now = new Date(), retentionDays = GUARD_AUDIT_RETENTION_DAYS): void {
	const cutoff = Date.parse(now.toISOString().slice(0, 10)) - retentionDays * DAY_MS;
	for (const name of fs.readdirSync(dir)) {
		const day = DAY_FILE_RE.exec(name)?.[1];
		if (day !== undefined && Date.parse(day) < cutoff) fs.rmSync(join(dir, name), { force: true });
	}
}
