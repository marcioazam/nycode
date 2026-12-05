import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EnvCredentialRule } from "../../../../src/core/sandbox/config.ts";
import { computeAwsSigV4Authorization, PhantomCredentialStore } from "../../../../src/core/sandbox/credentials.ts";

const runDirs: string[] = [];

afterEach(() => {
	for (const dir of runDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function storeWith(envVars: EnvCredentialRule[]): PhantomCredentialStore {
	const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "credential-rewrite-"));
	runDirs.push(runDir);
	return new PhantomCredentialStore({ allowPlaintextInject: false, envVars, files: [] }, runDir);
}

const AWS_RULE: EnvCredentialRule = {
	name: "AWS_ACCESS_KEY_ID",
	mode: "mask",
	injectHosts: ["api.test"],
	sigv4: { secretEnvVar: "AWS_SECRET_ACCESS_KEY" },
};
const TOKEN_RULE: EnvCredentialRule = { name: "API_TOKEN", mode: "mask", injectHosts: ["api.test"] };
const AMZ_DATE = "20260101T000000Z";

function sigv4Request(accessKeyId: string, signedHeaders: string, headers: Record<string, string>, reqPath: string) {
	const allHeaders: Record<string, string> = {
		host: "api.test",
		"x-amz-date": AMZ_DATE,
		authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/20260101/us-east-1/execute-api/aws4_request, SignedHeaders=${signedHeaders}, Signature=00`,
		...headers,
	};
	return {
		host: "api.test",
		protocol: "https:" as const,
		method: "GET",
		path: reqPath,
		headers: allHeaders,
		body: Buffer.alloc(0),
		allowPlaintextInject: false,
	};
}

describe("PhantomCredentialStore outbound rewrite", () => {
	// U01-SET-024: sentinels were replaced after SigV4 re-signing, so the signature covered the sentinel while the
	// request carried the real value: AWS refused the request.
	it("signs the headers and query a sentinel replacement produced", () => {
		const store = storeWith([AWS_RULE, TOKEN_RULE]);
		const child = store.prepareChildEnv({
			AWS_ACCESS_KEY_ID: "AKIAREALKEY",
			AWS_SECRET_ACCESS_KEY: "real-secret",
			API_TOKEN: "tok",
		});
		const sentinel = child.API_TOKEN ?? "";
		const result = store.rewriteOutboundRequest(
			sigv4Request(
				child.AWS_ACCESS_KEY_ID ?? "",
				"host;x-amz-date;x-api-key",
				{ "x-api-key": sentinel },
				`/p?key=${sentinel}`,
			),
		);

		const expected = computeAwsSigV4Authorization({
			method: "GET",
			path: "/p?key=tok",
			headers: { host: "api.test", "x-amz-date": AMZ_DATE, "x-api-key": "tok" },
			signedHeaders: ["host", "x-amz-date", "x-api-key"],
			body: Buffer.alloc(0),
			accessKeyId: "AKIAREALKEY",
			secretAccessKey: "real-secret",
			amzDate: AMZ_DATE,
			dateStamp: "20260101",
			region: "us-east-1",
			service: "execute-api",
		});
		expect(result.path).toBe("/p?key=tok");
		expect(result.headers["x-api-key"]).toBe("tok");
		expect(result.headers.authorization).toBe(expected.authorization);
	});

	// U01-SET-025: the real secret went into the query unencoded, so a `&` or space in it split or broke the query.
	it("URL-encodes a secret it puts into the query", () => {
		const store = storeWith([TOKEN_RULE]);
		const sentinel = store.prepareChildEnv({ API_TOKEN: "a&b c" }).API_TOKEN ?? "";
		const result = store.rewriteOutboundRequest({
			host: "api.test",
			protocol: "https:",
			method: "GET",
			path: `/p?key=${sentinel}&other=1`,
			headers: {},
			body: Buffer.alloc(0),
			allowPlaintextInject: false,
		});

		expect(result.path).toBe("/p?key=a%26b%20c&other=1");
	});

	// U01-SET-031: without x-amz-date the request time became midnight of the credential date; SigV4 reads the Date
	// header then, so the re-signed request carried another timestamp than the one it was checked against.
	it("signs with the Date header's time when x-amz-date is absent", () => {
		const store = storeWith([AWS_RULE]);
		const accessKey = store.prepareChildEnv({
			AWS_ACCESS_KEY_ID: "AKIAREALKEY",
			AWS_SECRET_ACCESS_KEY: "s",
		}).AWS_ACCESS_KEY_ID;
		const request = sigv4Request(accessKey ?? "", "date;host", { date: "Thu, 01 Jan 2026 12:34:56 GMT" }, "/p");
		delete request.headers["x-amz-date"];
		const result = store.rewriteOutboundRequest(request);

		const expected = computeAwsSigV4Authorization({
			method: "GET",
			path: "/p",
			headers: { date: "Thu, 01 Jan 2026 12:34:56 GMT", host: "api.test" },
			signedHeaders: ["date", "host"],
			body: Buffer.alloc(0),
			accessKeyId: "AKIAREALKEY",
			secretAccessKey: "s",
			amzDate: "20260101T123456Z",
			dateStamp: "20260101",
			region: "us-east-1",
			service: "execute-api",
		});
		expect(result.headers.authorization).toBe(expected.authorization);
	});

	// U01-SET-026: a chunk-signed or trailer payload hash was overwritten with the SHA-256 of the aws-chunked body,
	// which breaks the upload (the SDK's default for S3 PutObject is STREAMING-UNSIGNED-PAYLOAD-TRAILER).
	it("keeps an unsigned streaming payload hash and refuses a chunk-signed one", () => {
		const store = storeWith([AWS_RULE]);
		const accessKey = store.prepareChildEnv({
			AWS_ACCESS_KEY_ID: "AKIAREALKEY",
			AWS_SECRET_ACCESS_KEY: "s",
		}).AWS_ACCESS_KEY_ID;
		const signed = "host;x-amz-content-sha256;x-amz-date";

		const trailer = store.rewriteOutboundRequest(
			sigv4Request(
				accessKey ?? "",
				signed,
				{ "x-amz-content-sha256": "STREAMING-UNSIGNED-PAYLOAD-TRAILER" },
				"/b/k",
			),
		);
		expect(trailer.blockedReason).toBeUndefined();
		expect(trailer.headers["x-amz-content-sha256"]).toBe("STREAMING-UNSIGNED-PAYLOAD-TRAILER");

		const chunked = store.rewriteOutboundRequest(
			sigv4Request(
				accessKey ?? "",
				signed,
				{ "x-amz-content-sha256": "STREAMING-AWS4-HMAC-SHA256-PAYLOAD" },
				"/b/k",
			),
		);
		expect(chunked.blockedReason).toContain("STREAMING-AWS4-HMAC-SHA256-PAYLOAD");
		expect(chunked.injected).toBe(false);
	});
});

describe("computeAwsSigV4Authorization canonical URI", () => {
	const base = {
		method: "POST",
		headers: { host: "lambda.us-east-1.amazonaws.com" },
		signedHeaders: ["host"],
		body: Buffer.alloc(0),
		accessKeyId: "AKIA",
		secretAccessKey: "s",
		amzDate: AMZ_DATE,
		dateStamp: "20260101",
		region: "us-east-1",
	};

	// U01-SET-027: every service had its path encoded once; SigV4 encodes it twice for all services but S3.
	it("encodes the sent path again for services other than S3", () => {
		const { canonicalRequest } = computeAwsSigV4Authorization({
			...base,
			path: "/2015-03-31/functions/arn%3Aaws%3Alambda%3Aus-east-1%3A1%3Afunction%3Af/invocations",
			service: "lambda",
		});
		expect(canonicalRequest.split("\n")[1]).toBe(
			"/2015-03-31/functions/arn%253Aaws%253Alambda%253Aus-east-1%253A1%253Afunction%253Af/invocations",
		);
	});

	// U01-SET-030: outside S3 the path was signed as sent; the SDKs sign it with dot and empty segments resolved.
	it("normalizes dot and empty segments outside S3", () => {
		const { canonicalRequest } = computeAwsSigV4Authorization({
			...base,
			path: "/a/./b/../c//d/",
			service: "lambda",
		});
		expect(canonicalRequest.split("\n")[1]).toBe("/a/c/d/");
	});

	it("encodes an S3 path once", () => {
		const { canonicalRequest } = computeAwsSigV4Authorization({ ...base, path: "/bucket/a%20b.txt", service: "s3" });
		expect(canonicalRequest.split("\n")[1]).toBe("/bucket/a%20b.txt");
	});
});

describe("PhantomCredentialStore child environment", () => {
	// U01-SET-028: the group's position was found by searching its text from the match start, which can hit the
	// match's literal prefix: the masked value then kept the real secret.
	it("masks the extract group where it matched, not the first equal text", () => {
		const store = storeWith([
			{ name: "DSN", mode: "mask", injectHosts: ["api.test"], extract: "token=(t)", onExtractNoMatch: "deny" },
		]);
		const masked = store.prepareChildEnv({ DSN: "token=t" }).DSN ?? "";

		expect(masked).toMatch(/^token=nycode_msk_[0-9a-f]{32}$/);
	});

	// U01-SET-029: with half of the AWS key pair missing, the other half (and the session token) reached the child
	// unmasked.
	it.each([
		["the access key is missing", { AWS_SECRET_ACCESS_KEY: "real-secret", AWS_SESSION_TOKEN: "real-token" }],
		["the secret key is missing", { AWS_ACCESS_KEY_ID: "AKIAREALKEY", AWS_SESSION_TOKEN: "real-token" }],
	])("drops every AWS value when %s", (_case, env) => {
		const child = storeWith([AWS_RULE]).prepareChildEnv(env);

		expect(child.AWS_ACCESS_KEY_ID).toBeUndefined();
		expect(child.AWS_SECRET_ACCESS_KEY).toBeUndefined();
		expect(child.AWS_SESSION_TOKEN).toBeUndefined();
	});
});
