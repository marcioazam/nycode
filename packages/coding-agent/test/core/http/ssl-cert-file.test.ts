import crypto from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterAll, describe, expect, it } from "vitest";
import {
	applySslCertFile,
	parseCaBundle,
	resolveMergedCaCertificates,
} from "../../../src/core/http/http-dispatcher.ts";

const fixtures = join(import.meta.dirname, "../../fixtures", "tls");
const plainPem = readFileSync(join(fixtures, "test-ca.pem"), "utf-8");
const trustedPem = readFileSync(join(fixtures, "test-ca-trusted.pem"), "utf-8");
const originalDefaults = tls.getCACertificates("default");

afterAll(() => {
	tls.setDefaultCACertificates(originalDefaults);
});

function fingerprint(pem: string): string {
	return new crypto.X509Certificate(pem).fingerprint256;
}

describe("parseCaBundle", () => {
	it("reads plain certificates and reduces TRUSTED CERTIFICATE blocks to the certificate", () => {
		const parsed = parseCaBundle(`${plainPem}\n${trustedPem}`);
		expect(parsed).toHaveLength(2);
		expect(fingerprint(parsed[0] ?? "")).toBe(fingerprint(plainPem));
		expect(fingerprint(parsed[1] ?? "")).toBe(fingerprint(plainPem));
	});

	it("skips keys, unknown blocks, malformed DER and unterminated blocks", () => {
		const bundle = [
			"-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
			"-----BEGIN TRUSTED CERTIFICATE-----\nAQID\n-----END TRUSTED CERTIFICATE-----",
			"-----BEGIN CERTIFICATE-----\nAAAA",
		].join("\n");
		expect(parseCaBundle(bundle)).toEqual([]);
	});

	it("stays linear on many unterminated blocks", () => {
		const hostile = "-----BEGIN CERTIFICATE-----\n".repeat(50_000);
		const start = performance.now();
		parseCaBundle(hostile);
		expect(performance.now() - start).toBeLessThan(1_000);
	});
});

describe("applySslCertFile", () => {
	it("adds SSL_CERT_FILE certificates to the default CA list once", () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-ssl-"));
		try {
			const file = join(dir, "bundle.pem");
			writeFileSync(file, trustedPem);
			expect(applySslCertFile({ SSL_CERT_FILE: file })).toBe(1);
			const defaults = tls.getCACertificates("default").map(fingerprint);
			expect(defaults).toContain(fingerprint(plainPem));
			expect(applySslCertFile({ SSL_CERT_FILE: file })).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("ignores an unset, unreadable or certificate-free file", () => {
		expect(applySslCertFile({})).toBe(0);
		expect(applySslCertFile({ SSL_CERT_FILE: "/nonexistent/bundle.pem" })).toBe(0);
		const dir = mkdtempSync(join(tmpdir(), "nycode-ssl-"));
		try {
			const file = join(dir, "empty.pem");
			writeFileSync(file, "not a bundle");
			expect(applySslCertFile({ SSL_CERT_FILE: file })).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	// U01-RB-018
	it("ignores empty CERTIFICATE blocks and merges TRUSTED CERTIFICATE blocks in resolveMergedCaCertificates", () => {
		expect(parseCaBundle("-----BEGIN CERTIFICATE-----\n\n-----END CERTIFICATE-----\n")).toEqual([]);
		const dir = mkdtempSync(join(tmpdir(), "nycode-extra-ca-"));
		try {
			const file = join(dir, "trusted.pem");
			writeFileSync(file, trustedPem);
			const merged = resolveMergedCaCertificates(file);
			expect(merged).toBeDefined();
			expect(merged?.map(fingerprint)).toContain(fingerprint(plainPem));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
