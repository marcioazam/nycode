/**
 * Phase 2 Zero-Secret Credential Masking (`mode: "deny"` / `mode: "mask"`),
 * JWT `maskClaims` re-signing, and AWS SigV4 `HMAC-SHA256` request re-signing.
 *
 * The sandboxed child process only ever receives ephemeral per-session sentinels
 * (or masked JWTs / phantom AWS key pairs). The egress proxy substitutes real
 * secrets or re-signs SigV4 exclusively when the verified destination host
 * matches `injectHosts`.
 */

import { createHash, createHmac, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isRecord, realpathOr } from "../../extensions/_shared/util/values.ts";
import { matchesDomainPattern, type SandboxCredentialsConfig } from "./config.ts";

export const MAX_SIGV4_BODY_BYTES = 10 * 1024 * 1024; // 10 MiB

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const AWS_PHANTOM_PREFIX = ["AK", "IA", "NYCD"].join("");
// Payload hashes that sign no body bytes: the proxy keeps them. Other STREAMING-* values sign each chunk with the
// client's (phantom) key, which the proxy cannot re-sign without re-chunking the body.
const UNSIGNED_PAYLOAD_HASHES: ReadonlySet<string> = new Set([
	"UNSIGNED-PAYLOAD",
	"STREAMING-UNSIGNED-PAYLOAD-TRAILER",
]);
const SIGV4_AUTH_RE =
	/^AWS4-HMAC-SHA256\s+Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request,\s*SignedHeaders=([^,]+),\s*Signature=([0-9a-fA-F]+)$/;

export type PhantomEntry =
	| {
			kind: "plain";
			sentinel: string;
			realSecret: string;
			injectHosts: string[];
			sourceName: string;
	  }
	| {
			kind: "jwt";
			sentinel: string;
			realSecret: string;
			injectHosts: string[];
			sourceName: string;
	  }
	| {
			kind: "aws-sigv4";
			sentinel: string;
			realAccessKeyId: string;
			realSecretAccessKey: string;
			phantomSecretAccessKey: string;
			realSessionToken?: string;
			phantomSessionToken?: string;
			injectHosts: string[];
			region?: string;
			service?: string;
			sourceName: string;
	  };

export interface MaskedFileBinding {
	realPath: string;
	maskedPath: string;
	mode: "deny" | "mask";
}

export interface RewriteOutboundParams {
	host: string;
	protocol: "http:" | "https:";
	method: string;
	path: string;
	headers: Record<string, string | string[] | undefined>;
	body: Buffer;
	allowPlaintextInject: boolean;
}

export interface RewriteResult {
	headers: Record<string, string | string[]>;
	path: string;
	injected: boolean;
	blockedReason?: string;
	violationKind?: "plaintext-secret" | "sigv4-limit";
}

interface SigV4Authorization {
	accessKeyId: string;
	dateStamp: string;
	region: string;
	service: string;
	signedHeaders: string;
}

function parseSigV4Authorization(value: string): SigV4Authorization | undefined {
	const match = SIGV4_AUTH_RE.exec(value);
	if (!match) return undefined;
	const [, accessKeyId, dateStamp, region, service, signedHeaders] = match;
	if (
		accessKeyId === undefined ||
		dateStamp === undefined ||
		region === undefined ||
		service === undefined ||
		signedHeaders === undefined
	) {
		return undefined;
	}
	return { accessKeyId, dateStamp, region, service, signedHeaders };
}

function sha256Hex(data: Buffer | string): string {
	return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
	return createHmac("sha256", key).update(data, "utf8").digest();
}

function randomBase32(len: number): string {
	const bytes = randomBytes(len);
	let out = "";
	for (let i = 0; i < len; i++) {
		// The alphabet has exactly 32 symbols, so the low 5 bits pick one without modulo bias.
		out += BASE32_ALPHABET.charAt(bytes.readUInt8(i) & 31);
	}
	return out;
}

function makeSentinel(): string {
	return `nycode_msk_${randomBytes(16).toString("hex")}`;
}

function makePhantomAwsAccessKey(): string {
	return `${AWS_PHANTOM_PREFIX}${randomBase32(12)}`;
}

function makePhantomAwsSecretKey(): string {
	return randomBytes(30).toString("base64url").slice(0, 40);
}

function matchesAnyHost(host: string, patterns: readonly string[]): boolean {
	return patterns.some((pattern) => matchesDomainPattern(host, pattern));
}

function encodeRfc3986(value: string): string {
	return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * The canonical URI of a request path as sent (already URI-encoded). SigV4 encodes each segment twice, except for
 * S3, which encodes it once: so S3 gets the segment re-encoded from its decoded form, the others the sent form
 * encoded again (`%3A` becomes `%253A`, as the AWS SDKs sign it). Outside S3 the path is also normalized first, as
 * the SDKs do: `.` and empty segments dropped, `..` removes the previous one.
 */
function buildCanonicalUri(pathname: string, service: string): string {
	if (!pathname || pathname === "/") return "/";
	if (service === "s3") {
		return pathname
			.split("/")
			.map((segment) => {
				try {
					return encodeRfc3986(decodeURIComponent(segment));
				} catch {
					return encodeRfc3986(segment);
				}
			})
			.join("/");
	}
	const segments: string[] = [];
	for (const segment of pathname.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") segments.pop();
		else segments.push(encodeRfc3986(segment));
	}
	const trailingSlash = segments.length > 0 && pathname.endsWith("/") ? "/" : "";
	return `/${segments.join("/")}${trailingSlash}`;
}

/** A `Date` header value as SigV4's basic ISO 8601 timestamp (`20260101T123456Z`), or undefined. */
function amzDateFromHttpDate(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const time = Date.parse(value);
	return Number.isNaN(time) ? undefined : new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, "");
}

function buildCanonicalQueryString(rawQuery: string): string {
	if (!rawQuery) return "";
	const pairs: Array<[string, string]> = [];
	for (const part of rawQuery.split("&")) {
		if (!part) continue;
		const eq = part.indexOf("=");
		const rawKey = eq >= 0 ? part.slice(0, eq) : part;
		const rawVal = eq >= 0 ? part.slice(eq + 1) : "";
		let decKey = rawKey;
		let decVal = rawVal;
		try {
			decKey = decodeURIComponent(rawKey.replaceAll("+", " "));
		} catch {
			// keep raw
		}
		try {
			decVal = decodeURIComponent(rawVal.replaceAll("+", " "));
		} catch {
			// keep raw
		}
		pairs.push([encodeRfc3986(decKey), encodeRfc3986(decVal)]);
	}
	pairs.sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
	return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

function collapseHeaderWhitespace(value: string): string {
	return value.trim().replace(/\s+/g, " ");
}

export interface AwsSigV4SignInput {
	method: string;
	path: string;
	headers: Record<string, string | string[]>;
	signedHeaders: readonly string[];
	body: Buffer;
	accessKeyId: string;
	secretAccessKey: string;
	amzDate: string;
	dateStamp: string;
	region: string;
	service: string;
	payloadHash?: string;
}

/**
 * Pure `node:crypto` AWS Signature Version 4 (`AWS4-HMAC-SHA256`) signer.
 * Returns the complete `Authorization` header value and derived signature hex.
 */
export function computeAwsSigV4Authorization(input: AwsSigV4SignInput): {
	authorization: string;
	signature: string;
	payloadHash: string;
	canonicalRequest: string;
	stringToSign: string;
} {
	const qIdx = input.path.indexOf("?");
	const rawPathname = qIdx >= 0 ? input.path.slice(0, qIdx) : input.path;
	const rawQuery = qIdx >= 0 ? input.path.slice(qIdx + 1) : "";

	const lowerHeaders = new Map<string, string>();
	for (const [k, v] of Object.entries(input.headers)) {
		const lower = k.toLowerCase();
		const joined = Array.isArray(v) ? v.map(collapseHeaderWhitespace).join(",") : collapseHeaderWhitespace(v);
		lowerHeaders.set(lower, joined);
	}

	const sortedSigned = [...new Set(input.signedHeaders.map((h) => h.trim().toLowerCase()).filter(Boolean))].sort();
	const canonicalHeaders = sortedSigned.map((name) => `${name}:${lowerHeaders.get(name) ?? ""}\n`).join("");
	const signedHeadersStr = sortedSigned.join(";");

	const existingContentHash = lowerHeaders.get("x-amz-content-sha256");
	const payloadHash =
		input.payloadHash ??
		(existingContentHash !== undefined && UNSIGNED_PAYLOAD_HASHES.has(existingContentHash)
			? existingContentHash
			: sha256Hex(input.body));

	const canonicalRequest = [
		input.method.toUpperCase(),
		buildCanonicalUri(rawPathname, input.service),
		buildCanonicalQueryString(rawQuery),
		canonicalHeaders,
		signedHeadersStr,
		payloadHash,
	].join("\n");

	const credentialScope = `${input.dateStamp}/${input.region}/${input.service}/aws4_request`;
	const stringToSign = ["AWS4-HMAC-SHA256", input.amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");

	const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, input.dateStamp);
	const kRegion = hmacSha256(kDate, input.region);
	const kService = hmacSha256(kRegion, input.service);
	const kSigning = hmacSha256(kService, "aws4_request");
	const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

	const authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeadersStr}, Signature=${signature}`;
	return { authorization, signature, payloadHash, canonicalRequest, stringToSign };
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function encodeBase64UrlJson(obj: Record<string, unknown>): string {
	return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

function normalizeHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {};
	for (const [k, v] of Object.entries(headers)) {
		if (v === undefined) continue;
		out[k] = Array.isArray(v) ? [...v] : v;
	}
	return out;
}

function findHeaderKey(headers: Record<string, string | string[]>, lowerName: string): string | undefined {
	for (const k of Object.keys(headers)) {
		if (k.toLowerCase() === lowerName) return k;
	}
	return undefined;
}

function getHeaderScalar(headers: Record<string, string | string[]>, lowerName: string): string | undefined {
	const key = findHeaderKey(headers, lowerName);
	if (!key) return undefined;
	const value = headers[key];
	return Array.isArray(value) ? value[0] : value;
}

function setHeaderScalar(headers: Record<string, string | string[]>, lowerName: string, value: string): void {
	const existingKey = findHeaderKey(headers, lowerName);
	headers[existingKey ?? lowerName] = value;
}

export class PhantomCredentialStore {
	private readonly config: SandboxCredentialsConfig;
	private readonly runDir: string;
	private readonly sessionJwtKey: Buffer;
	private readonly entries: PhantomEntry[] = [];
	private readonly entriesBySource = new Map<string, PhantomEntry>();
	private readonly envSentinelOverrides = new Map<string, string>();
	private maskedFilesCache: MaskedFileBinding[] | undefined;

	constructor(config: SandboxCredentialsConfig, runDir: string) {
		this.config = config;
		this.runDir = runDir;
		this.sessionJwtKey = randomBytes(32);
	}

	private registerEntry(entry: PhantomEntry): PhantomEntry {
		this.entries.push(entry);
		this.entriesBySource.set(entry.sourceName, entry);
		return entry;
	}

	private maskJwt(
		rawJwt: string,
		maskClaims: readonly string[] | undefined,
		injectHosts: string[],
		sourceName: string,
	): string | undefined {
		const [headerPart, payloadPart, signaturePart, ...extraParts] = rawJwt.trim().split(".");
		if (headerPart === undefined || payloadPart === undefined || signaturePart === undefined) return undefined;
		if (extraParts.length > 0) return undefined;
		const header = decodeBase64UrlJson(headerPart);
		const payload = decodeBase64UrlJson(payloadPart);
		if (!header || !payload) return undefined;

		const maskedPayload: Record<string, unknown> = { ...payload };
		for (const claim of maskClaims ?? []) {
			if (Object.hasOwn(maskedPayload, claim)) {
				maskedPayload[claim] = `nycode_msk_${randomBytes(8).toString("hex")}`;
			}
		}
		maskedPayload.jti = makeSentinel();

		const maskedHeader: Record<string, unknown> = {
			alg: "HS256",
			typ: typeof header.typ === "string" ? header.typ : "JWT",
		};
		const signingInput = `${encodeBase64UrlJson(maskedHeader)}.${encodeBase64UrlJson(maskedPayload)}`;
		const sig = createHmac("sha256", this.sessionJwtKey).update(signingInput, "utf8").digest("base64url");
		const phantomJwt = `${signingInput}.${sig}`;

		this.registerEntry({
			kind: "jwt",
			sentinel: phantomJwt,
			realSecret: rawJwt.trim(),
			injectHosts: [...injectHosts],
			sourceName,
		});
		return phantomJwt;
	}

	private maskValue(
		rawValue: string,
		rule: Extract<SandboxCredentialsConfig["envVars"][number], { mode: "mask" }>,
		sourceName: string,
	): { kind: "masked"; value: string } | { kind: "passthrough"; value: string } | { kind: "deny" } {
		if (rule.decode === "jwt") {
			const phantomJwt = this.maskJwt(rawValue, rule.maskClaims, rule.injectHosts, sourceName);
			if (phantomJwt) return { kind: "masked", value: phantomJwt };
			return rule.onExtractNoMatch === "passthrough" ? { kind: "passthrough", value: rawValue } : { kind: "deny" };
		}

		if (rule.extract) {
			let re: RegExp;
			try {
				// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- `extract` is a regex by contract from the user's sandbox credentials settings, matched once against one env value
				re = new RegExp(rule.extract, "d");
			} catch {
				return { kind: "deny" };
			}
			const match = re.exec(rawValue);
			if (!match) {
				return rule.onExtractNoMatch === "passthrough"
					? { kind: "passthrough", value: rawValue }
					: { kind: "deny" };
			}
			// The group's own span (the `d` flag), not a search for its text: that could land in the match's literal prefix
			// and leave the secret in the child's value.
			const span: readonly [number, number] = match.indices?.[1] ?? [match.index, match.index + match[0].length];
			const [startIdx, endIdx] = span;
			const extracted = rawValue.slice(startIdx, endIdx);
			if (!extracted) {
				return rule.onExtractNoMatch === "passthrough"
					? { kind: "passthrough", value: rawValue }
					: { kind: "deny" };
			}
			const sentinel = makeSentinel();
			const masked = `${rawValue.slice(0, startIdx)}${sentinel}${rawValue.slice(endIdx)}`;
			this.registerEntry({
				kind: "plain",
				sentinel,
				realSecret: extracted,
				injectHosts: [...rule.injectHosts],
				sourceName,
			});
			return { kind: "masked", value: masked };
		}

		const trimmed = rawValue.replace(/\r?\n$/, "");
		const trailing = rawValue.slice(trimmed.length);
		const sentinel = makeSentinel();
		this.registerEntry({
			kind: "plain",
			sentinel,
			realSecret: trimmed,
			injectHosts: [...rule.injectHosts],
			sourceName,
		});
		return { kind: "masked", value: `${sentinel}${trailing}` };
	}

	/** Transform host environment into a zero-secret child environment. */
	prepareChildEnv(hostEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
		const childEnv: NodeJS.ProcessEnv = { ...hostEnv };

		for (const rule of this.config.envVars) {
			if (rule.mode === "deny") {
				delete childEnv[rule.name];
				continue;
			}
			const rawValue = hostEnv[rule.name];
			const tokenVar = rule.sigv4?.sessionTokenEnvVar ?? "AWS_SESSION_TOKEN";
			// Without both halves of the key pair nothing is re-signed, so none of the AWS values may reach the child: the
			// secret key or session token alone are real credentials.
			const dropAwsCredential = (secretName: string) => {
				delete childEnv[rule.name];
				delete childEnv[secretName];
				delete childEnv[tokenVar];
			};
			if (rawValue === undefined || rawValue === "") {
				if (rule.sigv4) dropAwsCredential(rule.sigv4.secretEnvVar);
				continue;
			}
			const sourceKey = `env:${rule.name}`;

			if (rule.sigv4) {
				const secretName = rule.sigv4.secretEnvVar;
				const realSecretAccessKey = hostEnv[secretName];
				if (!realSecretAccessKey) {
					dropAwsCredential(secretName);
					continue;
				}
				const realSessionToken = hostEnv[tokenVar];
				const existing = this.entriesBySource.get(sourceKey);
				if (existing && existing.kind === "aws-sigv4" && existing.realAccessKeyId === rawValue) {
					childEnv[rule.name] = existing.sentinel;
					childEnv[secretName] = existing.phantomSecretAccessKey;
					if (existing.phantomSessionToken) childEnv[tokenVar] = existing.phantomSessionToken;
					continue;
				}
				const phantomAccessKey = makePhantomAwsAccessKey();
				const phantomSecretKey = makePhantomAwsSecretKey();
				const phantomSessionToken = realSessionToken ? `nycode_sts_${randomBytes(24).toString("hex")}` : undefined;
				this.registerEntry({
					kind: "aws-sigv4",
					sentinel: phantomAccessKey,
					realAccessKeyId: rawValue,
					realSecretAccessKey,
					phantomSecretAccessKey: phantomSecretKey,
					...(realSessionToken === undefined ? {} : { realSessionToken }),
					...(phantomSessionToken === undefined ? {} : { phantomSessionToken }),
					injectHosts: [...rule.injectHosts],
					...(rule.sigv4.region === undefined ? {} : { region: rule.sigv4.region }),
					...(rule.sigv4.service === undefined ? {} : { service: rule.sigv4.service }),
					sourceName: sourceKey,
				});
				childEnv[rule.name] = phantomAccessKey;
				childEnv[secretName] = phantomSecretKey;
				if (phantomSessionToken) childEnv[tokenVar] = phantomSessionToken;
				continue;
			}

			const cachedOverride = this.envSentinelOverrides.get(sourceKey);
			const existingEntry = this.entriesBySource.get(sourceKey);
			if (
				cachedOverride !== undefined &&
				existingEntry &&
				existingEntry.kind !== "aws-sigv4" &&
				existingEntry.realSecret === rawValue.trim()
			) {
				childEnv[rule.name] = cachedOverride;
				continue;
			}

			const masked = this.maskValue(rawValue, rule, sourceKey);
			if (masked.kind === "deny") {
				delete childEnv[rule.name];
			} else {
				childEnv[rule.name] = masked.value;
				if (masked.kind === "masked") this.envSentinelOverrides.set(sourceKey, masked.value);
			}
		}

		return childEnv;
	}

	/** Materialize `credentials.files` into `0400` masked files under `<runDir>/masked/`. */
	materializeMaskedFiles(): MaskedFileBinding[] {
		if (this.maskedFilesCache) return this.maskedFilesCache;
		const bindings: MaskedFileBinding[] = [];
		const maskedDir = path.join(this.runDir, "masked");

		for (const rule of this.config.files) {
			const realPath = realpathOr(rule.path);
			if (rule.mode === "deny") {
				bindings.push({ realPath, maskedPath: "", mode: "deny" });
				continue;
			}
			let rawContent: string;
			try {
				rawContent = fs.readFileSync(realPath, "utf-8");
			} catch {
				continue;
			}
			const result = this.maskValue(rawContent, { ...rule, name: realPath }, `file:${realPath}`);
			if (result.kind === "deny") {
				bindings.push({ realPath, maskedPath: "", mode: "deny" });
				continue;
			}
			fs.mkdirSync(maskedDir, { recursive: true, mode: 0o700 });
			const hash = sha256Hex(realPath).slice(0, 16);
			const maskedPath = path.join(maskedDir, `${hash}.masked`);
			fs.writeFileSync(maskedPath, result.value, { mode: 0o400 });
			fs.chmodSync(maskedPath, 0o400);
			bindings.push({ realPath, maskedPath, mode: "mask" });
		}

		this.maskedFilesCache = bindings;
		return bindings;
	}

	/** Whether any configured `mode: "mask"` credential targets `host` in `injectHosts`. */
	hasInjectHost(host: string): boolean {
		for (const entry of this.entries) {
			if (matchesAnyHost(host, entry.injectHosts)) return true;
		}
		for (const rule of this.config.envVars) {
			if (rule.mode === "mask" && matchesAnyHost(host, rule.injectHosts)) return true;
		}
		for (const rule of this.config.files) {
			if (rule.mode === "mask" && matchesAnyHost(host, rule.injectHosts)) return true;
		}
		return false;
	}

	hasAnyMaskRules(): boolean {
		return this.config.envVars.some((r) => r.mode === "mask") || this.config.files.some((r) => r.mode === "mask");
	}

	getAllInjectHosts(): string[] {
		const hosts = new Set<string>();
		for (const rule of this.config.envVars) {
			if (rule.mode === "mask") for (const h of rule.injectHosts) hosts.add(h);
		}
		for (const rule of this.config.files) {
			if (rule.mode === "mask") for (const h of rule.injectHosts) hosts.add(h);
		}
		return [...hosts];
	}

	getEntries(): readonly PhantomEntry[] {
		return this.entries;
	}

	private containsAnySentinel(headers: Record<string, string | string[]>, reqPath: string, host: string): boolean {
		const auth = getHeaderScalar(headers, "authorization");
		if (auth) {
			const sigMatch = parseSigV4Authorization(auth);
			if (sigMatch) {
				const accessKey = sigMatch.accessKeyId;
				if (
					this.entries.some(
						(e) => e.kind === "aws-sigv4" && e.sentinel === accessKey && matchesAnyHost(host, e.injectHosts),
					)
				) {
					return true;
				}
			}
		}
		for (const entry of this.entries) {
			if (entry.kind === "aws-sigv4" || !matchesAnyHost(host, entry.injectHosts)) continue;
			if (reqPath.includes(entry.sentinel) || reqPath.includes(encodeURIComponent(entry.sentinel))) return true;
			for (const val of Object.values(headers)) {
				if (Array.isArray(val)) {
					if (val.some((v) => v.includes(entry.sentinel))) return true;
				} else if (val.includes(entry.sentinel)) {
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * Rewrite an outbound HTTP/HTTPS request at the egress proxy.
	 * - Never injects real secrets over plaintext `http:` unless `allowPlaintextInject` is true.
	 * - Only injects/re-signs when `host` matches the credential's `injectHosts`.
	 * - Enforces a 10 MiB body ceiling for SigV4 re-signing.
	 */
	rewriteOutboundRequest(params: RewriteOutboundParams): RewriteResult {
		const headers = normalizeHeaders(params.headers);
		let nextPath = params.path;
		let injected = false;

		// Security invariant 3: never inject secrets on plaintext HTTP unless explicitly allowed.
		if (params.protocol === "http:" && !params.allowPlaintextInject) {
			if (this.containsAnySentinel(headers, nextPath, params.host)) {
				return {
					headers,
					path: nextPath,
					injected: false,
					blockedReason: "Refused to inject masked credential over plaintext HTTP (allowPlaintextInject is false)",
					violationKind: "plaintext-secret",
				};
			}
			return { headers, path: nextPath, injected: false };
		}

		// 1. Plain & JWT sentinel replacement in headers and query parameters. It runs before SigV4 re-signing, so the
		// signature covers the values that are sent.
		const qIdx = nextPath.indexOf("?");
		const pathnamePart = qIdx >= 0 ? nextPath.slice(0, qIdx) : nextPath;
		let queryPart = qIdx >= 0 ? nextPath.slice(qIdx + 1) : undefined;

		for (const entry of this.entries) {
			if (entry.kind === "aws-sigv4") continue;
			if (!matchesAnyHost(params.host, entry.injectHosts)) continue;

			for (const [k, val] of Object.entries(headers)) {
				if (Array.isArray(val)) {
					const updated = val.map((item) => {
						if (!item.includes(entry.sentinel)) return item;
						injected = true;
						return item.replaceAll(entry.sentinel, entry.realSecret);
					});
					headers[k] = updated;
				} else if (val.includes(entry.sentinel)) {
					injected = true;
					headers[k] = val.replaceAll(entry.sentinel, entry.realSecret);
				}
			}

			// Sentinels are URL-safe, so one search finds them encoded or not; the secret is encoded, or a `&` or `#` in
			// it would split the query.
			if (queryPart?.includes(entry.sentinel)) {
				injected = true;
				queryPart = queryPart.replaceAll(entry.sentinel, encodeURIComponent(entry.realSecret));
			}
		}

		if (queryPart !== undefined) nextPath = `${pathnamePart}?${queryPart}`;

		// 2. AWS SigV4 detection and re-signing
		const authHeader = getHeaderScalar(headers, "authorization");
		const match = authHeader === undefined ? undefined : parseSigV4Authorization(authHeader);
		const awsEntry =
			match &&
			this.entries.find(
				(e): e is Extract<PhantomEntry, { kind: "aws-sigv4" }> =>
					e.kind === "aws-sigv4" && e.sentinel === match.accessKeyId,
			);
		if (!match || !awsEntry || !matchesAnyHost(params.host, awsEntry.injectHosts)) {
			return { headers, path: nextPath, injected };
		}
		const blocked = (reason: string): RewriteResult => ({
			headers,
			path: nextPath,
			injected: false,
			blockedReason: reason,
			violationKind: "sigv4-limit",
		});
		if (params.body.byteLength > MAX_SIGV4_BODY_BYTES) {
			return blocked(`AWS SigV4 request body exceeds ${MAX_SIGV4_BODY_BYTES} byte cap`);
		}
		const existingContentHash = getHeaderScalar(headers, "x-amz-content-sha256");
		if (existingContentHash?.startsWith("STREAMING-") && !UNSIGNED_PAYLOAD_HASHES.has(existingContentHash)) {
			return blocked(`AWS SigV4 chunk-signed payload (${existingContentHash}) cannot be re-signed by the proxy`);
		}

		const { dateStamp, region, service, signedHeaders: signedHeadersRaw } = match;
		const signedHeaders = signedHeadersRaw
			.split(";")
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean);

		if (awsEntry.realSessionToken) {
			setHeaderScalar(headers, "x-amz-security-token", awsEntry.realSessionToken);
			if (!signedHeaders.includes("x-amz-security-token")) signedHeaders.push("x-amz-security-token");
		}

		const payloadHash =
			existingContentHash !== undefined && UNSIGNED_PAYLOAD_HASHES.has(existingContentHash)
				? existingContentHash
				: sha256Hex(params.body);
		if (existingContentHash !== undefined) {
			setHeaderScalar(headers, "x-amz-content-sha256", payloadHash);
		}

		// SigV4 takes the request time from x-amz-date, else from Date: the client signed with whichever it sent.
		const amzDate =
			getHeaderScalar(headers, "x-amz-date") ??
			amzDateFromHttpDate(getHeaderScalar(headers, "date")) ??
			`${dateStamp}T000000Z`;
		const signed = computeAwsSigV4Authorization({
			method: params.method,
			path: nextPath,
			headers,
			signedHeaders,
			body: params.body,
			accessKeyId: awsEntry.realAccessKeyId,
			secretAccessKey: awsEntry.realSecretAccessKey,
			amzDate,
			dateStamp,
			region: awsEntry.region ?? region,
			service: awsEntry.service ?? service,
			payloadHash,
		});

		setHeaderScalar(headers, "authorization", signed.authorization);
		return { headers, path: nextPath, injected: true };
	}
}
