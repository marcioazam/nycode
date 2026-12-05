/**
 * Log messages MCP servers send with `notifications/message`, appended to `mcp.log` in the agent
 * directory. Several Nycode processes may write to the same file, so every message is one synchronous
 * append. The file is rotated to `mcp.log.1` once it grows past `MAX_LOG_BYTES`. Text MCP writes to disk
 * (this log, spilled tool output) goes through `diskSafeText` first.
 */

import { appendFileSync, lstatSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { stripAnsi } from "../../text/ansi.ts";
import { redactSecretsText } from "../../text/redact-secrets.ts";
import { isRecord } from "../_shared/util/values.ts";

// C0 controls except tab and newline, DEL, and C1 controls (0x80-0x9F): they rewrite the terminal a log is read in.
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

/**
 * Text as MCP writes it to disk: terminal escapes and control characters removed first, so a token split by an
 * escape (`Bearer \x1b[0mtok`) is seen whole, then the server's own secrets (`redact`) and known credential shapes
 * redacted.
 */
export function diskSafeText(text: string, redact: (text: string) => string = (t) => t): string {
	return redactSecretsText(redact(stripAnsi(text).replace(CONTROL_RE, "")));
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_ENTRY_CHARS = 64 * 1024;

function isSymlink(filePath: string): boolean {
	try {
		return lstatSync(filePath).isSymbolicLink();
	} catch {
		return false;
	}
}

function formatData(data: unknown): string {
	if (typeof data === "string") return data;
	try {
		return JSON.stringify(data) ?? String(data);
	} catch {
		return String(data);
	}
}

/** Format one `notifications/message` from `server` as a log line; continuation lines are indented. */
export function formatMcpLogMessage(server: string, params: unknown, now: Date = new Date()): string {
	const message = isRecord(params) ? params : { data: params };
	const level = typeof message.level === "string" ? message.level : "info";
	const logger = typeof message.logger === "string" && message.logger ? ` ${message.logger}:` : "";
	const rawText = formatData(message.data);
	const bounded = rawText.length > MAX_ENTRY_CHARS ? `${rawText.slice(0, MAX_ENTRY_CHARS)}...(truncated)` : rawText;
	const text = bounded.replace(/\r?\n/g, "\n    ");
	return `${now.toISOString()} [${server}] ${level}${logger} ${text}\n`;
}

/** Appends server log messages to one file. Write errors are ignored: logging must not break tools. */
export class McpServerLog {
	readonly path: string;
	private size: number | undefined;

	constructor(path: string) {
		this.path = path;
	}

	/** Appends one message; `redact` removes the server's own secrets (its headers, env values, tokens). */
	write(server: string, params: unknown, redact?: (text: string) => string): void {
		const line = diskSafeText(formatMcpLogMessage(server, params), redact);
		try {
			if (isSymlink(this.path)) return;
			if (this.size === undefined) {
				mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
				this.size = this.currentSize();
			}
			if (this.size > MAX_LOG_BYTES) {
				// Another process may have rotated it already; check before renaming.
				const rotated = `${this.path}.1`;
				if (!isSymlink(rotated) && this.currentSize() > MAX_LOG_BYTES) renameSync(this.path, rotated);
				this.size = this.currentSize();
			}
			appendFileSync(this.path, line, { mode: 0o600 });
			this.size += Buffer.byteLength(line);
		} catch {
			// Ignore: the log is best effort.
		}
	}

	private currentSize(): number {
		try {
			return statSync(this.path).size;
		} catch {
			return 0;
		}
	}
}
