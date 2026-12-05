import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_MAX_MB = 500;
const SENSITIVE_HEADER_KEYS = new Set(["authorization", "x-api-key", "api-key", "cookie", "proxy-authorization"]);

export interface BodyCaptureResponseMeta {
	readonly traceId?: string;
	readonly spanId?: string;
	readonly provider?: string;
	readonly model?: string;
	readonly usage?: unknown;
	readonly stopReason?: unknown;
}

export interface RawApiBodyCapture {
	readonly dir: string;
	readonly maxBytes: number;
	recordRequest(payload: unknown): string | undefined;
	recordResponse(reqId: string | undefined, response: unknown, meta: BodyCaptureResponseMeta): void;
	takeLastRequestId(): string | undefined;
}

export interface BodyCaptureOptions {
	readonly now?: () => number;
	readonly onWarn?: (msg: string) => void;
}

function measureDirBytes(dir: string): number {
	let total = 0;
	try {
		for (const entry of readdirSync(dir)) {
			try {
				const st = lstatSync(join(dir, entry));
				if (st.isFile()) total += st.size;
			} catch {
				// The entry vanished or is unreadable: it does not count toward the size.
			}
		}
	} catch {
		// No capture directory yet: the size is zero.
	}
	return total;
}

function sanitizeValue(
	value: unknown,
	includeThinking: boolean,
	depth = 0,
	seen: WeakSet<object> = new WeakSet(),
): unknown {
	if (depth > 40 || value === null || typeof value !== "object") return value;
	if (seen.has(value)) return "[circular]";
	seen.add(value);
	try {
		if (Array.isArray(value)) {
			return value.map((item) => sanitizeValue(item, includeThinking, depth + 1, seen));
		}
		const obj = value as Record<string, unknown>;
		if (!includeThinking && obj.type === "thinking") {
			const rawText = typeof obj.thinking === "string" ? obj.thinking : typeof obj.text === "string" ? obj.text : "";
			return { type: "thinking", redacted: true, chars: rawText.length };
		}
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(obj)) {
			if (SENSITIVE_HEADER_KEYS.has(k.toLowerCase())) continue;
			out[k] = sanitizeValue(v, includeThinking, depth + 1, seen);
		}
		return out;
	} finally {
		seen.delete(value);
	}
}

function parseMaxBytes(raw: string | undefined): number {
	if (!raw) return DEFAULT_MAX_MB * 1024 * 1024;
	const n = Number(raw.trim());
	if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_MB * 1024 * 1024;
	return Math.floor(n * 1024 * 1024);
}

/**
 * Opt-in capture of raw provider request/response payloads to disk.
 * Enabled strictly via `NYCODE_OTEL_RAW_API_BODIES=file:<dir>`.
 */
export function createRawApiBodyCapture(
	env: Record<string, string | undefined>,
	options: BodyCaptureOptions = {},
): RawApiBodyCapture | undefined {
	const spec = env.NYCODE_OTEL_RAW_API_BODIES?.trim();
	if (!spec) return undefined;
	const warn = options.onWarn;
	if (!spec.startsWith("file:")) {
		warn?.(`NYCODE_OTEL_RAW_API_BODIES requer o formato file:<dir> (recebido: ${spec.slice(0, 40)})`);
		return undefined;
	}
	const dir = spec.slice("file:".length).trim();
	if (!dir) {
		warn?.("NYCODE_OTEL_RAW_API_BODIES=file:<dir> sem diretório");
		return undefined;
	}
	try {
		try {
			const st = lstatSync(dir);
			if (st.isSymbolicLink() || !st.isDirectory()) {
				warn?.(`NYCODE_OTEL_RAW_API_BODIES recusa symlink ou caminho não-diretório (${dir})`);
				return undefined;
			}
		} catch (e) {
			if (!(e && typeof e === "object" && "code" in e && e.code === "ENOENT")) throw e;
		}
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		chmodSync(dir, 0o700);
	} catch (e) {
		warn?.(`Falha ao preparar diretório RAW_API_BODIES (${dir}): ${e instanceof Error ? e.message : String(e)}`);
		return undefined;
	}

	const now = options.now ?? Date.now;
	const maxBytes = parseMaxBytes(env.NYCODE_OTEL_RAW_API_BODIES_MAX_MB);
	const includeThinking = env.NYCODE_OTEL_RAW_API_BODIES_INCLUDE_THINKING === "1";
	let bytesWritten = measureDirBytes(dir);
	let ceilingWarned = false;
	let seq = 0;
	const pendingReqIds: string[] = [];
	const reqFiles = new Map<string, string>();

	const writeGuarded = (filePath: string, content: string, append = false): boolean => {
		const size = Buffer.byteLength(content, "utf8");
		if (bytesWritten + size > maxBytes) {
			if (!ceilingWarned) {
				ceilingWarned = true;
				warn?.(
					`NYCODE_OTEL_RAW_API_BODIES atingiu o teto de ${Math.round(maxBytes / (1024 * 1024))} MiB em ${dir}`,
				);
			}
			return false;
		}
		try {
			if (append) {
				try {
					if (lstatSync(filePath).isSymbolicLink()) {
						warn?.(`Recusado gravar RAW_API_BODIES em symlink: ${filePath}`);
						return false;
					}
				} catch (e) {
					if (!(e && typeof e === "object" && "code" in e && e.code === "ENOENT")) throw e;
				}
				appendFileSync(filePath, content, { mode: 0o600 });
			} else {
				writeFileSync(filePath, content, { flag: "wx", mode: 0o600 });
			}
			chmodSync(filePath, 0o600);
			bytesWritten += size;
			return true;
		} catch (e) {
			warn?.(`Falha ao gravar RAW_API_BODIES: ${e instanceof Error ? e.message : String(e)}`);
			return false;
		}
	};

	return {
		dir,
		maxBytes,
		recordRequest(payload: unknown): string | undefined {
			if (ceilingWarned) return undefined;
			seq += 1;
			const reqId = `${now()}-${seq}-${randomBytes(4).toString("hex")}`;
			const requestFile = `${reqId}.request.json`;
			const sanitized = sanitizeValue(payload, includeThinking);
			const json = JSON.stringify(sanitized) ?? "null";
			if (!writeGuarded(join(dir, requestFile), json, false)) return undefined;
			pendingReqIds.push(reqId);
			if (pendingReqIds.length > 64) {
				const dropped = pendingReqIds.shift();
				if (dropped) reqFiles.delete(dropped);
			}
			reqFiles.set(reqId, requestFile);
			return reqId;
		},
		takeLastRequestId(): string | undefined {
			return pendingReqIds.shift();
		},
		recordResponse(reqId: string | undefined, response: unknown, meta: BodyCaptureResponseMeta): void {
			if (ceilingWarned) return;
			const effectiveId = reqId ?? `${now()}-${++seq}-${randomBytes(4).toString("hex")}`;
			const requestFile = reqFiles.get(effectiveId);
			reqFiles.delete(effectiveId);
			const responseFile = `${effectiveId}.response.json`;
			const sanitized = sanitizeValue(response ?? null, includeThinking);
			if (!writeGuarded(join(dir, responseFile), JSON.stringify(sanitized) ?? "null", false)) return;
			const indexEntry = {
				ts: now(),
				reqId: effectiveId,
				traceId: meta.traceId,
				spanId: meta.spanId,
				provider: meta.provider,
				model: meta.model,
				requestFile: requestFile ?? null,
				responseFile,
				usage: meta.usage ?? null,
				stopReason: meta.stopReason ?? null,
			};
			writeGuarded(join(dir, "index.jsonl"), `${JSON.stringify(indexEntry)}\n`, true);
		},
	};
}
