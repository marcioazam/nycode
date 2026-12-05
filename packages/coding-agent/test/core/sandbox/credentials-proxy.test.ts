import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, X509Certificate } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSandboxConfig } from "../../../src/core/sandbox/config.ts";
import { PhantomCredentialStore } from "../../../src/core/sandbox/credentials.ts";
import { EgressProxy, type SandboxViolation } from "../../../src/core/sandbox/egress-proxy.ts";
import { probeLinuxBwrap } from "../../../src/core/sandbox/linux-bwrap.ts";
import { SandboxRuntime } from "../../../src/core/sandbox/runtime.ts";
import { createSelfSignedCa, EphemeralTlsCa, issueSignedLeafCert } from "../../../src/core/sandbox/tls-ca.ts";
import { createLocalBashOperations } from "../../../src/core/tools/shell/bash.ts";

const tempDirs: string[] = [];
const activeRuntimes: SandboxRuntime[] = [];
const activeProxies: EgressProxy[] = [];
const activeServers: Array<http.Server | https.Server> = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

interface CapturedRequest {
	method: string;
	url: string;
	headers: http.IncomingHttpHeaders;
	body: string;
}

function startHttpsUpstream(
	caCertLeaf: { certPem: string; keyPem: string },
	handler?: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<{ server: https.Server; port: number; captured: CapturedRequest[] }> {
	return new Promise((resolve, reject) => {
		const captured: CapturedRequest[] = [];
		const server = https.createServer({ cert: caCertLeaf.certPem, key: caCertLeaf.keyPem }, (req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf-8");
				captured.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
				if (handler) {
					handler(req, res, body);
					return;
				}
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, url: req.url, auth: req.headers.authorization ?? null }));
			});
		});
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			activeServers.push(server);
			const addr = server.address();
			resolve({ server, port: typeof addr === "object" && addr ? addr.port : 0, captured });
		});
	});
}

function startHttpUpstream(): Promise<{ server: http.Server; port: number; captured: CapturedRequest[] }> {
	return new Promise((resolve, reject) => {
		const captured: CapturedRequest[] = [];
		const server = http.createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf-8");
				captured.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
				res.writeHead(200, { "content-type": "text/plain" });
				res.end("HTTP_OK");
			});
		});
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			activeServers.push(server);
			const addr = server.address();
			resolve({ server, port: typeof addr === "object" && addr ? addr.port : 0, captured });
		});
	});
}

/** Make an HTTPS request through an HTTP CONNECT proxy, verifying server TLS with `caPem`. */
function httpsViaConnectProxy(params: {
	proxyPort: number;
	connectHost: string;
	connectPort: number;
	innerHostHeader?: string;
	method?: string;
	path: string;
	headers?: Record<string, string>;
	body?: string;
	caPem: string;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const connectReq = http.request({
			host: "127.0.0.1",
			port: params.proxyPort,
			method: "CONNECT",
			path: `${params.connectHost}:${params.connectPort}`,
		});
		connectReq.on("connect", (res, socket) => {
			if (res.statusCode !== 200) {
				socket.destroy();
				resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body: "" });
				return;
			}
			const tlsSock = tls.connect({
				socket,
				servername: params.connectHost,
				ca: params.caPem,
				rejectUnauthorized: true,
			});
			const req = https.request(
				{
					host: params.connectHost,
					port: params.connectPort,
					method: params.method ?? "GET",
					path: params.path,
					headers: {
						Host: params.innerHostHeader ?? `${params.connectHost}:${params.connectPort}`,
						...(params.headers ?? {}),
					},
					createConnection: () => tlsSock,
				},
				(innerRes) => {
					const chunks: Buffer[] = [];
					innerRes.on("data", (c: Buffer) => chunks.push(c));
					innerRes.on("end", () => {
						resolve({
							statusCode: innerRes.statusCode ?? 0,
							headers: innerRes.headers,
							body: Buffer.concat(chunks).toString("utf-8"),
						});
					});
				},
			);
			req.on("error", reject);
			if (params.body !== undefined) req.end(params.body);
			else req.end();
		});
		connectReq.on("error", reject);
		connectReq.end();
	});
}

/** Independent AWS SigV4 HMAC-SHA256 verification helper (used by upstream mock server). */
function verifyAwsSigV4Independent(params: {
	method: string;
	url: string;
	headers: http.IncomingHttpHeaders;
	body: string;
	expectedAccessKeyId: string;
	expectedSecretAccessKey: string;
}): boolean {
	const auth = params.headers.authorization;
	if (typeof auth !== "string") return false;
	const m =
		/^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]+)$/.exec(
			auth,
		);
	if (!m) return false;
	const [, accessKey, dateStamp, region, service, signedHeadersStr, receivedSig] = m;
	if (!accessKey || !dateStamp || !region || !service || !signedHeadersStr || !receivedSig) return false;
	if (accessKey !== params.expectedAccessKeyId) return false;

	const u = new URL(params.url, "https://placeholder.invalid");
	const queryPairs = [...u.searchParams.entries()]
		.map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)] as const)
		.sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
	const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join("&");

	const signedHeaders = signedHeadersStr.split(";");
	const canonicalHeaders = signedHeaders
		.map((h) => {
			const val = params.headers[h];
			const scalar = Array.isArray(val) ? val.join(",") : (val ?? "");
			return `${h}:${scalar.trim().replace(/\s+/g, " ")}\n`;
		})
		.join("");

	const payloadHash = createHash("sha256").update(params.body, "utf8").digest("hex");
	const canonicalRequest = [
		params.method.toUpperCase(),
		u.pathname,
		canonicalQuery,
		canonicalHeaders,
		signedHeadersStr,
		payloadHash,
	].join("\n");

	const amzDate = String(params.headers["x-amz-date"] ?? "");
	const scope = `${dateStamp}/${region}/${service}/aws4_request`;
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		createHash("sha256").update(canonicalRequest, "utf8").digest("hex"),
	].join("\n");

	const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d, "utf8").digest();
	const kSigning = hmac(
		hmac(hmac(hmac(`AWS4${params.expectedSecretAccessKey}`, dateStamp), region), service),
		"aws4_request",
	);
	const expectedSig = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
	return expectedSig === receivedSig;
}

/** Build a synthetic JWT dynamically at runtime (no static JWT literals in source). */
function buildDynamicJwt(payload: Record<string, unknown>, signingSecret: string): string {
	const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
	const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const sig = createHmac("sha256", signingSecret).update(`${header}.${body}`).digest("base64url");
	return `${header}.${body}.${sig}`;
}

afterEach(async () => {
	while (activeRuntimes.length > 0) {
		const rt = activeRuntimes.pop();
		if (rt) await rt.dispose();
	}
	while (activeProxies.length > 0) {
		const p = activeProxies.pop();
		if (p) await p.close();
	}
	while (activeServers.length > 0) {
		const srv = activeServers.pop();
		if (srv) await new Promise<void>((r) => srv.close(() => r()));
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("Phase 2: Ephemeral TLS CA, Zero-Secret Credential Masking, JWT maskClaims, and AWS SigV4", () => {
	it("generates pure-Node X.509v3 Root CA (0600, memory-only private key) and per-host SAN Leaf Certs", () => {
		const runDir = makeTempDir("nycode-ca-test-");
		const ca = EphemeralTlsCa.create(runDir);
		const certPath = ca.getCertPath();
		const stat = fs.statSync(certPath);
		expect(stat.mode & 0o777).toBe(0o600);

		const caPem = fs.readFileSync(certPath, "utf-8");
		expect(caPem).not.toContain("PRIVATE");
		const rootX509 = new X509Certificate(caPem);
		expect(rootX509.ca).toBe(true);

		const leafDns = ca.issueLeafCert("api.trusted.test");
		const leafDnsX509 = new X509Certificate(leafDns.certPem);
		expect(leafDnsX509.ca).toBe(false);
		expect(leafDnsX509.checkHost("api.trusted.test")).toBe("api.trusted.test");
		expect(leafDnsX509.verify(rootX509.publicKey)).toBe(true);

		const leafIp = ca.issueLeafCert("127.0.0.1");
		const leafIpX509 = new X509Certificate(leafIp.certPem);
		expect(leafIpX509.checkIP("127.0.0.1")).toBe("127.0.0.1");
		expect(leafIpX509.verify(rootX509.publicKey)).toBe(true);

		const envVars = ca.getCaEnvVars("/run/nycode-sbx/ca.pem");
		expect(envVars).toEqual({
			SSL_CERT_FILE: "/run/nycode-sbx/ca.pem",
			NODE_EXTRA_CA_CERTS: "/run/nycode-sbx/ca.pem",
			REQUESTS_CA_BUNDLE: "/run/nycode-sbx/ca.pem",
			CURL_CA_BUNDLE: "/run/nycode-sbx/ca.pem",
			GIT_SSL_CAINFO: "/run/nycode-sbx/ca.pem",
			AWS_CA_BUNDLE: "/run/nycode-sbx/ca.pem",
		});
	});

	it("masks plain tokens, extract regex, JWT maskClaims, and AWS SigV4 with real HTTPS loopback verification", async () => {
		const runDir = makeTempDir("nycode-phase2-run-");
		const secretFile = path.join(runDir, "api-key.txt");
		const realApiSecret = `real_tok_${randomBytes(12).toString("hex")}`;
		const realFileSecret = `file_tok_${randomBytes(12).toString("hex")}`;
		const realExtractSecret = `ext_tok_${randomBytes(12).toString("hex")}`;
		const realJwt = buildDynamicJwt(
			{
				iss: "auth.trusted.test",
				aud: "api.trusted.test",
				exp: Math.floor(Date.now() / 1000) + 3600,
				iat: Math.floor(Date.now() / 1000),
				email: "alice@secret.internal",
				scope: "admin:all",
			},
			randomBytes(16).toString("hex"),
		);
		const realAwsKeyId = ["AK", "IA", "REAL", randomBytes(6).toString("hex").toUpperCase()].join("").slice(0, 20);
		const realAwsSecret = `realSecretKey_${randomBytes(18).toString("base64url")}`;
		const realAwsToken = `realSessionTok_${randomBytes(16).toString("hex")}`;

		fs.writeFileSync(secretFile, `${realFileSecret}\n`, { mode: 0o600 });

		// Independent upstream CA & leaf certs for trusted and non-injected hosts
		const upstreamCa = createSelfSignedCa("Test Upstream Root CA");
		const trustedLeaf = issueSignedLeafCert(upstreamCa, "api.trusted.test");
		const otherLeaf = issueSignedLeafCert(upstreamCa, "other.allowed.test");
		const untrustedCa = createSelfSignedCa("Rogue Untrusted CA");
		const rogueLeaf = issueSignedLeafCert(untrustedCa, "api.trusted.test");

		const trustedUpstream = await startHttpsUpstream(trustedLeaf, (req, res, body) => {
			if (req.url === "/redirect") {
				res.writeHead(302, { Location: "https://other.allowed.test/leak" });
				res.end();
				return;
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					auth: req.headers.authorization ?? null,
					fileHeader: req.headers["x-file-secret"] ?? null,
					extractHeader: req.headers["x-extract-secret"] ?? null,
					stsToken: req.headers["x-amz-security-token"] ?? null,
					url: req.url,
					body,
				}),
			);
		});
		const otherUpstream = await startHttpsUpstream(otherLeaf);
		const rogueUpstream = await startHttpsUpstream(rogueLeaf);
		const plainHttpUpstream = await startHttpUpstream();

		const tlsCa = EphemeralTlsCa.create(runDir);
		const credStore = new PhantomCredentialStore(
			{
				allowPlaintextInject: false,
				envVars: [
					{ name: "API_TOKEN", mode: "mask", injectHosts: ["api.trusted.test"] },
					{ name: "DENIED_SECRET", mode: "deny" },
					{
						name: "EXTRACT_DSN",
						mode: "mask",
						injectHosts: ["api.trusted.test"],
						extract: "secret=([^&]+)",
						onExtractNoMatch: "deny",
					},
					{
						name: "NOMATCH_PASS",
						mode: "mask",
						injectHosts: ["api.trusted.test"],
						extract: "nevermatches=([^&]+)",
						onExtractNoMatch: "passthrough",
					},
					{
						name: "SESSION_JWT",
						mode: "mask",
						injectHosts: ["api.trusted.test"],
						decode: "jwt",
						maskClaims: ["email", "scope"],
					},
					{
						name: "AWS_ACCESS_KEY_ID",
						mode: "mask",
						injectHosts: ["api.trusted.test"],
						sigv4: { secretEnvVar: "AWS_SECRET_ACCESS_KEY", sessionTokenEnvVar: "AWS_SESSION_TOKEN" },
					},
				],
				files: [{ path: secretFile, mode: "mask", injectHosts: ["api.trusted.test"] }],
			},
			runDir,
		);

		const childEnv = credStore.prepareChildEnv({
			API_TOKEN: realApiSecret,
			DENIED_SECRET: "must-be-removed",
			EXTRACT_DSN: `user=bob&secret=${realExtractSecret}&mode=fast`,
			NOMATCH_PASS: "plain-non-secret-value",
			SESSION_JWT: realJwt,
			AWS_ACCESS_KEY_ID: realAwsKeyId,
			AWS_SECRET_ACCESS_KEY: realAwsSecret,
			AWS_SESSION_TOKEN: realAwsToken,
		});
		const maskedFiles = credStore.materializeMaskedFiles();
		expect(maskedFiles).toHaveLength(1);
		const firstMaskedFile = maskedFiles[0];
		if (!firstMaskedFile) throw new Error("expected masked file");
		const maskedFileContent = fs.readFileSync(firstMaskedFile.maskedPath, "utf-8").trim();

		// Child never sees any real secret
		expect(childEnv.API_TOKEN).toMatch(/^nycode_msk_[0-9a-f]{32}$/);
		expect(childEnv.API_TOKEN).not.toBe(realApiSecret);
		expect(childEnv.DENIED_SECRET).toBeUndefined();
		expect(childEnv.EXTRACT_DSN).toContain("user=bob&secret=nycode_msk_");
		expect(childEnv.EXTRACT_DSN).not.toContain(realExtractSecret);
		expect(childEnv.NOMATCH_PASS).toBe("plain-non-secret-value");
		expect(maskedFileContent).toMatch(/^nycode_msk_[0-9a-f]{32}$/);
		expect(maskedFileContent).not.toBe(realFileSecret);

		// Child JWT preserves structural exp/iss/aud while masking email/scope
		const phantomJwt = childEnv.SESSION_JWT;
		if (!phantomJwt) throw new Error("expected phantom JWT");
		expect(phantomJwt).not.toBe(realJwt);
		const jwtParts = phantomJwt.split(".");
		expect(jwtParts).toHaveLength(3);
		const jwtPayloadPart = jwtParts[1];
		if (!jwtPayloadPart) throw new Error("expected JWT payload segment");
		const decodedPayload = JSON.parse(Buffer.from(jwtPayloadPart, "base64url").toString("utf8")) as Record<
			string,
			unknown
		>;
		expect(decodedPayload.iss).toBe("auth.trusted.test");
		expect(decodedPayload.aud).toBe("api.trusted.test");
		expect(typeof decodedPayload.exp).toBe("number");
		expect(decodedPayload.email).not.toBe("alice@secret.internal");
		expect(decodedPayload.scope).not.toBe("admin:all");
		expect(String(decodedPayload.jti)).toMatch(/^nycode_msk_/);

		// Child AWS keys are phantom format, never real
		expect(childEnv.AWS_ACCESS_KEY_ID).toMatch(/^AKIANYCD[A-Z2-7]{12}$/);
		expect(childEnv.AWS_ACCESS_KEY_ID).not.toBe(realAwsKeyId);
		expect(childEnv.AWS_SECRET_ACCESS_KEY).not.toBe(realAwsSecret);
		expect(childEnv.AWS_SESSION_TOKEN).not.toBe(realAwsToken);

		const violations: SandboxViolation[] = [];
		const netCfg = defaultSandboxConfig().network;
		netCfg.strictAllowlist = true;
		netCfg.allowLocalBinding = true;
		netCfg.allowedDomains = ["api.trusted.test", "other.allowed.test", "ssrf.test"];
		netCfg.tlsTerminate = { enabled: true };

		const proxy = new EgressProxy({
			network: netCfg,
			credentials: credStore,
			tlsCa,
			allowPlaintextInject: false,
			transport: { kind: "tcp" },
			upstreamCaPem: upstreamCa.certPem,
			onViolation: (v) => violations.push(v),
			dnsLookup: async (host) => {
				if (host === "ssrf.test") return [{ address: "169.254.169.254", family: 4 }];
				return [{ address: "127.0.0.1", family: 4 }];
			},
		});
		activeProxies.push(proxy);
		const ep = await proxy.start();
		if (ep.kind !== "tcp") throw new Error("expected tcp endpoint");

		// 1. HTTPS to api.trusted.test (in injectHosts): plain + file + extract + query sentinels injected
		const extractedSentinel = /secret=(nycode_msk_[0-9a-f]{32})/.exec(childEnv.EXTRACT_DSN ?? "")?.[1];
		if (!extractedSentinel) throw new Error("expected extracted sentinel");
		const okResp = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "api.trusted.test",
			connectPort: trustedUpstream.port,
			path: `/v1/data?token=${childEnv.API_TOKEN}`,
			headers: {
				Authorization: `Bearer ${childEnv.API_TOKEN}`,
				"X-File-Secret": maskedFileContent,
				"X-Extract-Secret": extractedSentinel,
			},
			caPem: tlsCa.getCaCertPem(),
		});
		expect(okResp.statusCode).toBe(200);
		const okJson = JSON.parse(okResp.body) as Record<string, string>;
		expect(okJson.auth).toBe(`Bearer ${realApiSecret}`);
		expect(okJson.fileHeader).toBe(realFileSecret);
		expect(okJson.extractHeader).toBe(realExtractSecret);
		expect(okJson.url).toBe(`/v1/data?token=${realApiSecret}`);

		// 2. HTTPS to api.trusted.test with phantom JWT -> upstream receives exact original real JWT
		const jwtResp = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "api.trusted.test",
			connectPort: trustedUpstream.port,
			path: "/v1/me",
			headers: { Authorization: `Bearer ${phantomJwt}` },
			caPem: tlsCa.getCaCertPem(),
		});
		expect(jwtResp.statusCode).toBe(200);
		expect((JSON.parse(jwtResp.body) as { auth: string }).auth).toBe(`Bearer ${realJwt}`);

		// 3. HTTPS to api.trusted.test with phantom AWS SigV4 -> proxy re-signs with real AWS key/secret/session token
		const bodyPayload = JSON.stringify({ bucket: "docs", action: "put" });
		const amzDate = "20261129T200000Z";
		const dateStamp = "20261129";
		const payloadSha = createHash("sha256").update(bodyPayload, "utf8").digest("hex");
		const phantomAwsToken = childEnv.AWS_SESSION_TOKEN;
		if (!phantomAwsToken) throw new Error("expected phantom AWS session token");
		const sigv4Resp = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "api.trusted.test",
			connectPort: trustedUpstream.port,
			method: "POST",
			path: "/items?b=2&a=1",
			body: bodyPayload,
			headers: {
				"content-type": "application/json",
				"x-amz-date": amzDate,
				"x-amz-content-sha256": payloadSha,
				"x-amz-security-token": phantomAwsToken,
				Authorization: `AWS4-HMAC-SHA256 Credential=${childEnv.AWS_ACCESS_KEY_ID}/${dateStamp}/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=${"0".repeat(64)}`,
			},
			caPem: tlsCa.getCaCertPem(),
		});
		expect(sigv4Resp.statusCode).toBe(200);
		const lastAwsReq = trustedUpstream.captured.at(-1);
		if (!lastAwsReq) throw new Error("expected captured AWS request");
		expect(lastAwsReq.headers["x-amz-security-token"]).toBe(realAwsToken);
		expect(
			verifyAwsSigV4Independent({
				method: lastAwsReq.method,
				url: lastAwsReq.url,
				headers: lastAwsReq.headers,
				body: lastAwsReq.body,
				expectedAccessKeyId: realAwsKeyId,
				expectedSecretAccessKey: realAwsSecret,
			}),
		).toBe(true);

		// 4. HTTPS to other.allowed.test (NOT in injectHosts) -> blind TCP pass-through (verified with upstreamCa, NOT tlsCa!), never receives real secret
		const nonInjectResp = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "other.allowed.test",
			connectPort: otherUpstream.port,
			path: "/leak-attempt",
			headers: { Authorization: `Bearer ${childEnv.API_TOKEN}` },
			caPem: upstreamCa.certPem,
		});
		expect(nonInjectResp.statusCode).toBe(200);
		expect(otherUpstream.captured.at(-1)?.headers.authorization).toBe(`Bearer ${childEnv.API_TOKEN}`);
		expect(otherUpstream.captured.at(-1)?.headers.authorization).not.toContain(realApiSecret);

		// 5. Cross-host 302 redirect is returned raw (never auto-followed with injected headers)
		const redirResp = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "api.trusted.test",
			connectPort: trustedUpstream.port,
			path: "/redirect",
			headers: { Authorization: `Bearer ${childEnv.API_TOKEN}` },
			caPem: tlsCa.getCaCertPem(),
		});
		expect(redirResp.statusCode).toBe(302);
		expect(redirResp.headers.location).toBe("https://other.allowed.test/leak");
		expect(otherUpstream.captured.some((r) => r.url === "/leak")).toBe(false);

		// 6. Security invariant 2: inner Host header mismatch is blocked (403 host-mismatch)
		const mismatchResp = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "api.trusted.test",
			connectPort: trustedUpstream.port,
			innerHostHeader: "evil.other.test",
			path: "/smuggle",
			headers: { Authorization: `Bearer ${childEnv.API_TOKEN}` },
			caPem: tlsCa.getCaCertPem(),
		});
		expect(mismatchResp.statusCode).toBe(403);
		expect(mismatchResp.headers["x-nycode-sandbox"]).toBe("host-mismatch");
		expect(violations.some((v) => v.kind === "host-mismatch")).toBe(true);

		// 7. Security invariant 1: upstream TLS verification rejects untrusted upstream CA (502, secret never reaches rogue server)
		const rogueResp = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "api.trusted.test",
			connectPort: rogueUpstream.port,
			path: "/rogue",
			headers: { Authorization: `Bearer ${childEnv.API_TOKEN}` },
			caPem: tlsCa.getCaCertPem(),
		});
		expect(rogueResp.statusCode).toBe(502);
		expect(rogueUpstream.captured).toHaveLength(0);

		// 8. Security invariant 3: plaintext HTTP never injects real secrets when allowPlaintextInject=false
		const plaintextRes = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
			const req = http.request(
				{
					host: "127.0.0.1",
					port: ep.httpPort,
					method: "GET",
					path: `http://api.trusted.test:${plainHttpUpstream.port}/plain`,
					headers: {
						Host: `api.trusted.test:${plainHttpUpstream.port}`,
						Authorization: `Bearer ${childEnv.API_TOKEN}`,
					},
				},
				(res) => {
					const chunks: Buffer[] = [];
					res.on("data", (c: Buffer) => chunks.push(c));
					res.on("end", () =>
						resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
					);
				},
			);
			req.on("error", reject);
			req.end();
		});
		expect(plaintextRes.statusCode).toBe(403);
		expect(plainHttpUpstream.captured).toHaveLength(0);
		expect(violations.some((v) => v.kind === "plaintext-secret")).toBe(true);

		// 9. Anti-SSRF DNS pinning blocks metadata IP 169.254.169.254
		const ssrfRes = await httpsViaConnectProxy({
			proxyPort: ep.httpPort,
			connectHost: "ssrf.test",
			connectPort: 443,
			path: "/latest/meta-data",
			caPem: tlsCa.getCaCertPem(),
		});
		expect(ssrfRes.statusCode).toBe(403);
		expect(violations.some((v) => v.kind === "ssrf-blocked")).toBe(true);

		// 10. SOCKS5 blocks raw non-loopback IP and unlisted domains with 0x05 0x02
		const socksReply = await new Promise<Buffer>((resolve, reject) => {
			const sock = net.connect(ep.socksPort, "127.0.0.1", () => {
				sock.write(Buffer.from([0x05, 0x01, 0x00]));
			});
			let stage = 0;
			sock.on("data", (chunk) => {
				if (stage === 0) {
					stage = 1;
					// CONNECT to raw IP 93.184.216.34:443
					sock.write(Buffer.from([0x05, 0x01, 0x00, 0x01, 93, 184, 216, 34, 0x01, 0xbb]));
				} else {
					sock.destroy();
					resolve(chunk);
				}
			});
			sock.on("error", reject);
		});
		expect(socksReply[0]).toBe(0x05);
		expect(socksReply[1]).toBe(0x02);
	});

	const linuxIt = probeLinuxBwrap().kind === "available" ? it : it.skip;
	linuxIt(
		"end-to-end inside live bwrap: child reads only masked env/file while HTTPS request delivers real secret",
		async () => {
			const cwd = makeTempDir("nycode-e2e-p2-cwd-");
			const home = makeTempDir("nycode-e2e-p2-home-");
			const secretPath = path.join(cwd, "token.secret");
			const realEnvSecret = `e2e_env_${randomBytes(10).toString("hex")}`;
			const realFileSecret = `e2e_file_${randomBytes(10).toString("hex")}`;
			fs.writeFileSync(secretPath, `${realFileSecret}\n`, { mode: 0o600 });

			const upstreamCa = createSelfSignedCa("E2E Upstream Root CA");
			const leaf = issueSignedLeafCert(upstreamCa, "api.e2e.test");
			const upstream = await startHttpsUpstream(leaf);

			const runtime = new SandboxRuntime({
				cwd,
				home,
				upstreamCaPem: upstreamCa.certPem,
				dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
				layers: [
					{
						scope: "user",
						raw: {
							enabled: true,
							failIfUnavailable: true,
							network: {
								strictAllowlist: true,
								allowLocalBinding: true,
								allowedDomains: ["api.e2e.test"],
								tlsTerminate: { enabled: true },
							},
							credentials: {
								envVars: [{ name: "E2E_TOKEN", mode: "mask", injectHosts: ["api.e2e.test"] }],
								files: [{ path: secretPath, mode: "mask", injectHosts: ["api.e2e.test"] }],
							},
						},
					},
				],
			});
			activeRuntimes.push(runtime);

			const ops = runtime.wrapBashOperations(createLocalBashOperations());
			const childNodeScript = [
				`const fs = require("node:fs");`,
				`const http = require("node:http");`,
				`const https = require("node:https");`,
				`const tls = require("node:tls");`,
				`const envTok = process.env.E2E_TOKEN;`,
				`const fileTok = fs.readFileSync(${JSON.stringify(secretPath)}, "utf8").trim();`,
				`console.log("CHILD_ENV=" + envTok);`,
				`console.log("CHILD_FILE=" + fileTok);`,
				`const ca = fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS, "utf8");`,
				`const proxy = new URL(process.env.HTTPS_PROXY);`,
				`const conn = http.request({ host: proxy.hostname, port: Number(proxy.port), method: "CONNECT", path: "api.e2e.test:${upstream.port}" });`,
				`conn.on("connect", (res, sock) => {`,
				`  if (res.statusCode !== 200) process.exit(3);`,
				`  const t = tls.connect({ socket: sock, servername: "api.e2e.test", ca, rejectUnauthorized: true });`,
				`  const req = https.request({ host: "api.e2e.test", port: ${upstream.port}, path: "/ping", headers: { Host: "api.e2e.test:${upstream.port}", Authorization: "Bearer " + envTok, "X-File": fileTok }, createConnection: () => t }, (r) => {`,
				`    let b = ""; r.on("data", c => b += c); r.on("end", () => { console.log("UPSTREAM_STATUS=" + r.statusCode); process.exit(0); });`,
				`  });`,
				`  req.on("error", (e) => { console.error(e); process.exit(4); });`,
				`  req.end();`,
				`});`,
				`conn.on("error", (e) => { console.error(e); process.exit(5); });`,
				`conn.end();`,
			].join(" ");

			const chunks: Buffer[] = [];
			const res = await ops.exec(`${JSON.stringify(process.execPath)} -e ${JSON.stringify(childNodeScript)}`, cwd, {
				onData: (c) => chunks.push(c),
				env: { ...process.env, E2E_TOKEN: realEnvSecret },
				timeout: 15,
			});
			const out = Buffer.concat(chunks).toString("utf8");

			expect(res.exitCode).toBe(0);
			expect(out).toContain("CHILD_ENV=nycode_msk_");
			expect(out).toContain("CHILD_FILE=nycode_msk_");
			expect(out).not.toContain(realEnvSecret);
			expect(out).not.toContain(realFileSecret);
			expect(out).toContain("UPSTREAM_STATUS=200");

			expect(upstream.captured).toHaveLength(1);
			expect(upstream.captured[0]?.headers.authorization).toBe(`Bearer ${realEnvSecret}`);
			expect(upstream.captured[0]?.headers["x-file"]).toBe(realFileSecret);
		},
	);
});

const opensslAvailable = spawnSync("openssl", ["version"]).status === 0;

describe("EphemeralTlsCa lifetime and user-supplied CAs", () => {
	// U01-SET-020: the session CA and its leaves were valid for 24 hours and leaves were cached forever, so a session
	// running longer served expired certificates to every TLS-terminated host.
	it("keeps the session CA valid past a day and reissues a cached leaf at half its life", () => {
		const ca = EphemeralTlsCa.create(makeTempDir("tls-ca-life-"));
		const caValidFor = Date.parse(new X509Certificate(ca.getCaCertPem()).validTo) - Date.now();
		expect(caValidFor).toBeGreaterThan(30 * 24 * 60 * 60 * 1000);

		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
		try {
			const first = ca.getSecureContextForHost("api.test");
			expect(ca.getSecureContextForHost("api.test")).toBe(first);
			vi.setSystemTime(Date.now() + 13 * 60 * 60 * 1000);
			expect(ca.getSecureContextForHost("api.test")).not.toBe(first);
		} finally {
			vi.useRealTimers();
		}
	});

	// U01-SET-021: a leaf's AuthorityKeyIdentifier was computed by Nycode's own SKI method, not read from the user's CA,
	// so OpenSSL (which compares AKI with the issuer's SKI) refused the user's CA as the issuer.
	it.skipIf(!opensslAvailable)("issues leaves that a user-supplied CA verifies as their issuer", () => {
		const dir = makeTempDir("tls-ca-custom-");
		const caCertPath = path.join(dir, "ca.crt");
		const caKeyPath = path.join(dir, "ca.key");
		execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"ec",
				"-pkeyopt",
				"ec_paramgen_curve:prime256v1",
				"-nodes",
				"-keyout",
				caKeyPath,
				"-out",
				caCertPath,
				"-days",
				"1",
				"-subj",
				"/CN=Custom Test CA",
				"-addext",
				"basicConstraints=critical,CA:TRUE",
				"-addext",
				"keyUsage=critical,keyCertSign",
			],
			{ stdio: "ignore" },
		);
		const ca = EphemeralTlsCa.create(makeTempDir("tls-ca-run-"), { caCertPath, caKeyPath });

		const leaf = new X509Certificate(ca.issueLeafCert("api.test").certPem);
		const userCa = new X509Certificate(fs.readFileSync(caCertPath, "utf-8"));
		expect(leaf.checkIssued(userCa)).toBe(true);
		expect(leaf.verify(userCa.publicKey)).toBe(true);
	});
});
