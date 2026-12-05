/**
 * Pure Node.js (`node:crypto`) RFC 5280 X.509v3 Root CA & per-host Leaf Certificate generator.
 *
 * Used by Phase 2 selective TLS termination (`tlsTerminate`) for hosts matching `injectHosts`.
 * - Session Root CA uses ECDSA P-256 (`prime256v1`); its private key stays in host memory only.
 * - Only the public CA cert (`ca.pem`, mode 0600) is written to `<runDir>/ca.pem` and exported
 *   to the sandboxed child via standard CA bundle environment variables.
 * - Dynamic per-host Leaf Certs include SAN (`dNSName` or `iPAddress`), `CA:FALSE`, and
 *   `EKU: serverAuth`, cached in memory up to 256 hosts and reissued before they expire.
 */

import { createHash, createPrivateKey, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import * as tls from "node:tls";

const MAX_LEAF_CACHE = 256;
const HOUR_MS = 60 * 60 * 1000;
// The CA lives as long as the session (its key never leaves this process), which may run for days.
const CA_VALIDITY_MS = 365 * 24 * HOUR_MS;
const LEAF_VALIDITY_MS = 24 * HOUR_MS;
// A cached leaf is reissued at half its life, so a long session never serves an expired one.
const LEAF_REISSUE_AFTER_MS = LEAF_VALIDITY_MS / 2;

// OIDs
const OID_ECDSA_WITH_SHA256 = "1.2.840.10045.4.3.2";
const OID_COMMON_NAME = "2.5.4.3";
const OID_ORG_NAME = "2.5.4.10";
const OID_SUBJECT_KEY_ID = "2.5.29.14";
const OID_KEY_USAGE = "2.5.29.15";
const OID_SUBJECT_ALT_NAME = "2.5.29.17";
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
const OID_AUTHORITY_KEY_ID = "2.5.29.35";
const OID_EXT_KEY_USAGE = "2.5.29.37";
const OID_EKU_SERVER_AUTH = "1.3.6.1.5.5.7.3.1";

function derLength(len: number): Buffer {
	if (len < 0x80) return Buffer.from([len]);
	const bytes: number[] = [];
	let remaining = len;
	while (remaining > 0) {
		bytes.unshift(remaining & 0xff);
		remaining >>>= 8;
	}
	return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
	return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
	return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
	return derTag(0x31, Buffer.concat(items));
}

function derBoolean(value: boolean): Buffer {
	return derTag(0x01, Buffer.from([value ? 0xff : 0x00]));
}

function derInteger(raw: Buffer | number): Buffer {
	let buf: Buffer;
	if (typeof raw === "number") {
		if (raw === 0) {
			buf = Buffer.from([0]);
		} else {
			const bytes: number[] = [];
			let n = raw;
			while (n > 0) {
				bytes.unshift(n & 0xff);
				n = Math.floor(n / 256);
			}
			buf = Buffer.from(bytes);
		}
	} else {
		let start = 0;
		while (start < raw.length - 1 && raw[start] === 0) start++;
		buf = raw.subarray(start);
	}
	if (buf.length > 0 && (buf.readUInt8(0) & 0x80) !== 0) {
		buf = Buffer.concat([Buffer.from([0x00]), buf]);
	}
	return derTag(0x02, buf);
}

function derBitString(bytes: Buffer, unusedBits = 0): Buffer {
	return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function derOctetString(bytes: Buffer): Buffer {
	return derTag(0x04, bytes);
}

function derUtf8String(text: string): Buffer {
	return derTag(0x0c, Buffer.from(text, "utf8"));
}

function derOid(dotted: string): Buffer {
	const [first = 0, second = 0, ...rest] = dotted.split(".").map((s) => Number.parseInt(s, 10));
	const out: number[] = [first * 40 + second];
	for (let val of rest) {
		if (val < 128) {
			out.push(val);
		} else {
			const encoded: number[] = [val & 0x7f];
			val >>>= 7;
			while (val > 0) {
				encoded.unshift((val & 0x7f) | 0x80);
				val >>>= 7;
			}
			out.push(...encoded);
		}
	}
	return derTag(0x06, Buffer.from(out));
}

function derUtcTime(date: Date): Buffer {
	const pad = (n: number) => String(n).padStart(2, "0");
	const yy = pad(date.getUTCFullYear() % 100);
	const mm = pad(date.getUTCMonth() + 1);
	const dd = pad(date.getUTCDate());
	const hh = pad(date.getUTCHours());
	const mi = pad(date.getUTCMinutes());
	const ss = pad(date.getUTCSeconds());
	return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

function derCtxExplicit(tagNum: number, content: Buffer): Buffer {
	return derTag(0xa0 | tagNum, content);
}

function derCtxImplicit(tagNum: number, content: Buffer): Buffer {
	return derTag(0x80 | tagNum, content);
}

function derName(cn: string, org: string): Buffer {
	const rdnOrg = derSet(derSeq(derOid(OID_ORG_NAME), derUtf8String(org)));
	const rdnCn = derSet(derSeq(derOid(OID_COMMON_NAME), derUtf8String(cn)));
	return derSeq(rdnOrg, rdnCn);
}

function derExtension(oid: string, critical: boolean, valueDer: Buffer): Buffer {
	const items: Buffer[] = [derOid(oid)];
	if (critical) items.push(derBoolean(true));
	items.push(derOctetString(valueDer));
	return derSeq(...items);
}

function toPem(der: Buffer, label: string): string {
	const b64 = der.toString("base64");
	const lines: string[] = [];
	for (let i = 0; i < b64.length; i += 64) {
		lines.push(b64.slice(i, i + 64));
	}
	const begin = ["-----", "BEGIN ", label, "-----"].join("");
	const end = ["-----", "END ", label, "-----"].join("");
	return `${begin}\n${lines.join("\n")}\n${end}\n`;
}

function randomSerial(): Buffer {
	const buf = randomBytes(16);
	buf.writeUInt8((buf.readUInt8(0) & 0x7f) | 0x01, 0); // strictly positive, non-zero MSB
	return buf;
}

function parseIpv6Bytes(ip: string): Buffer {
	const [clean = ""] = ip.replace(/^\[|\]$/g, "").split("%");
	const [leftText = "", rightText = ""] = clean.split("::");
	const left = leftText.split(":").filter(Boolean);
	const right = rightText.split(":").filter(Boolean);
	const missing = 8 - left.length - right.length;
	const groups = [...left, ...Array<string>(Math.max(0, missing)).fill("0"), ...right];
	const buf = Buffer.alloc(16);
	for (let i = 0; i < 8; i++) {
		buf.writeUInt16BE(Number.parseInt(groups[i] ?? "0", 16), i * 2);
	}
	return buf;
}

function buildSanExtension(host: string): Buffer {
	const clean = host.replace(/^\[|\]$/g, "");
	const ipKind = net.isIP(clean);
	let entry: Buffer;
	if (ipKind === 4) {
		entry = derCtxImplicit(7, Buffer.from(clean.split(".").map((n) => Number.parseInt(n, 10))));
	} else if (ipKind === 6) {
		entry = derCtxImplicit(7, parseIpv6Bytes(clean));
	} else {
		entry = derCtxImplicit(2, Buffer.from(clean, "ascii"));
	}
	return derExtension(OID_SUBJECT_ALT_NAME, false, derSeq(entry));
}

function keyIdentifierFromSpki(spkiDer: Buffer): Buffer {
	return createHash("sha256").update(spkiDer).digest().subarray(0, 20);
}

function signCertificate(tbsDer: Buffer, issuerKey: KeyObject): Buffer {
	const sigAlg = derSeq(derOid(OID_ECDSA_WITH_SHA256));
	const signature = sign("sha256", tbsDer, issuerKey);
	return derSeq(tbsDer, sigAlg, derBitString(signature));
}

export interface CaIdentity {
	certPem: string;
	certDer: Buffer;
	privateKey: KeyObject;
	subjectDer: Buffer;
	subjectKeyId: Buffer;
}

/** Generate a fresh in-memory ECDSA P-256 self-signed Root CA (RFC 5280 X.509v3). */
export function createSelfSignedCa(commonName = "Nycode Sandbox Ephemeral CA"): CaIdentity {
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const spkiDer = publicKey.export({ type: "spki", format: "der" });
	const subjectDer = derName(commonName, "Nycode Sandbox");
	const ski = keyIdentifierFromSpki(spkiDer);

	const now = Date.now();
	const notBefore = new Date(now - 5 * 60 * 1000);
	const notAfter = new Date(now + CA_VALIDITY_MS);
	const sigAlg = derSeq(derOid(OID_ECDSA_WITH_SHA256));

	const extensions = derSeq(
		derExtension(OID_BASIC_CONSTRAINTS, true, derSeq(derBoolean(true), derInteger(0))),
		// keyCertSign (bit 5 = 0x04) | cRLSign (bit 6 = 0x02) -> 0x06, 1 unused bit
		derExtension(OID_KEY_USAGE, true, derBitString(Buffer.from([0x06]), 1)),
		derExtension(OID_SUBJECT_KEY_ID, false, derOctetString(ski)),
	);

	const tbsDer = derSeq(
		derCtxExplicit(0, derInteger(2)), // v3
		derInteger(randomSerial()),
		sigAlg,
		subjectDer,
		derSeq(derUtcTime(notBefore), derUtcTime(notAfter)),
		subjectDer,
		spkiDer,
		derCtxExplicit(3, extensions),
	);

	const certDer = signCertificate(tbsDer, privateKey);
	return {
		certPem: toPem(certDer, "CERTIFICATE"),
		certDer,
		privateKey,
		subjectDer,
		subjectKeyId: ski,
	};
}

/** Issue an ECDSA P-256 Leaf Certificate signed by `ca` with SAN (`dNSName` or `iPAddress`). */
export function issueSignedLeafCert(ca: CaIdentity, host: string): { certPem: string; keyPem: string } {
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const spkiDer = publicKey.export({ type: "spki", format: "der" });
	const ski = keyIdentifierFromSpki(spkiDer);
	const cleanHost = host.replace(/^\[|\]$/g, "");
	const subjectDer = derName(cleanHost, "Nycode Sandbox");

	const now = Date.now();
	const notBefore = new Date(now - 5 * 60 * 1000);
	const notAfter = new Date(now + LEAF_VALIDITY_MS);
	const sigAlg = derSeq(derOid(OID_ECDSA_WITH_SHA256));

	const extensions = derSeq(
		derExtension(OID_BASIC_CONSTRAINTS, true, derSeq()),
		// digitalSignature (bit 0 = 0x80), 7 unused bits
		derExtension(OID_KEY_USAGE, true, derBitString(Buffer.from([0x80]), 7)),
		derExtension(OID_EXT_KEY_USAGE, false, derSeq(derOid(OID_EKU_SERVER_AUTH))),
		buildSanExtension(cleanHost),
		derExtension(OID_SUBJECT_KEY_ID, false, derOctetString(ski)),
		derExtension(OID_AUTHORITY_KEY_ID, false, derSeq(derCtxImplicit(0, ca.subjectKeyId))),
	);

	const tbsDer = derSeq(
		derCtxExplicit(0, derInteger(2)), // v3
		derInteger(randomSerial()),
		sigAlg,
		ca.subjectDer,
		derSeq(derUtcTime(notBefore), derUtcTime(notAfter)),
		subjectDer,
		spkiDer,
		derCtxExplicit(3, extensions),
	);

	const certDer = signCertificate(tbsDer, ca.privateKey);
	const keyDer = privateKey.export({ type: "pkcs8", format: "der" });
	return {
		certPem: toPem(certDer, "CERTIFICATE"),
		keyPem: toPem(keyDer, "PRIVATE KEY"),
	};
}

/**
 * One DER element's bounds: used to read the Subject and key identifier of a user-supplied CA (`caCertPath` +
 * `caKeyPath`) without an external parser. A truncated certificate throws a RangeError from `readUInt8`.
 */
function readDerElement(buf: Buffer, offset: number): { start: number; contentStart: number; end: number } {
	let pos = offset + 1;
	const firstLen = buf.readUInt8(pos++);
	let length = firstLen;
	if ((firstLen & 0x80) !== 0) {
		const numBytes = firstLen & 0x7f;
		length = 0;
		for (let i = 0; i < numBytes; i++) length = length * 256 + buf.readUInt8(pos++);
	}
	if (pos + length > buf.length) throw new RangeError("Truncated DER element in CA certificate");
	return { start: offset, contentStart: pos, end: pos + length };
}

/**
 * The keyIdentifier of the certificate's SubjectKeyIdentifier extension, searched from `pos` (after the SPKI) to
 * `tbsEnd`. Leaves must carry the CA's own identifier as their AuthorityKeyIdentifier: OpenSSL rejects an issuer
 * whose SKI differs from the leaf's AKI, and a CA made elsewhere computes it its own way (usually SHA-1).
 */
function findSubjectKeyId(certDer: Buffer, pos: number, tbsEnd: number): Buffer | undefined {
	const skiOid = derOid(OID_SUBJECT_KEY_ID);
	for (let at = pos; at < tbsEnd; at = readDerElement(certDer, at).end) {
		if (certDer.readUInt8(at) !== 0xa3) continue; // [3] extensions; [1] and [2] unique IDs are skipped
		const extensions = readDerElement(certDer, readDerElement(certDer, at).contentStart);
		for (let ext = extensions.contentStart; ext < extensions.end; ext = readDerElement(certDer, ext).end) {
			const oid = readDerElement(certDer, readDerElement(certDer, ext).contentStart);
			if (!certDer.subarray(oid.start, oid.end).equals(skiOid)) continue;
			let field = readDerElement(certDer, oid.end);
			if (certDer.readUInt8(field.start) === 0x01) field = readDerElement(certDer, field.end); // critical flag
			const keyId = readDerElement(certDer, field.contentStart); // extnValue holds an OCTET STRING
			return certDer.subarray(keyId.contentStart, keyId.end);
		}
	}
	return undefined;
}

function extractSubjectAndSkiFromPem(certPem: string): { certDer: Buffer; subjectDer: Buffer; ski: Buffer } {
	const b64 = certPem
		.split(/\r?\n/)
		.filter((line) => !line.startsWith("-----") && line.trim().length > 0)
		.join("");
	const certDer = Buffer.from(b64, "base64");
	const outer = readDerElement(certDer, 0);
	const tbs = readDerElement(certDer, outer.contentStart);
	let pos = tbs.contentStart;
	// Optional [0] version
	if (certDer[pos] === 0xa0) pos = readDerElement(certDer, pos).end;
	pos = readDerElement(certDer, pos).end; // serialNumber
	pos = readDerElement(certDer, pos).end; // signature
	pos = readDerElement(certDer, pos).end; // issuer
	pos = readDerElement(certDer, pos).end; // validity
	const subject = readDerElement(certDer, pos);
	const spki = readDerElement(certDer, subject.end);
	return {
		certDer,
		subjectDer: certDer.subarray(subject.start, subject.end),
		ski:
			findSubjectKeyId(certDer, spki.end, tbs.end) ?? keyIdentifierFromSpki(certDer.subarray(spki.start, spki.end)),
	};
}

export class EphemeralTlsCa {
	private readonly ca: CaIdentity;
	private readonly certPath: string;
	private readonly leafCache = new Map<string, { context: tls.SecureContext; issuedAt: number }>();

	private constructor(ca: CaIdentity, certPath: string) {
		this.ca = ca;
		this.certPath = certPath;
	}

	static create(
		runDir: string,
		options?: { caCertPath?: string | undefined; caKeyPath?: string | undefined },
	): EphemeralTlsCa {
		const certPath = path.join(runDir, "ca.pem");
		if (options?.caCertPath && options?.caKeyPath) {
			const certPem = fs.readFileSync(options.caCertPath, "utf-8");
			const keyPem = fs.readFileSync(options.caKeyPath, "utf-8");
			const privateKey = createPrivateKey(keyPem);
			const { certDer, subjectDer, ski } = extractSubjectAndSkiFromPem(certPem);
			fs.writeFileSync(certPath, certPem, { mode: 0o600 });
			fs.chmodSync(certPath, 0o600);
			return new EphemeralTlsCa({ certPem, certDer, privateKey, subjectDer, subjectKeyId: ski }, certPath);
		}
		const ca = createSelfSignedCa();
		fs.writeFileSync(certPath, ca.certPem, { mode: 0o600 });
		fs.chmodSync(certPath, 0o600);
		return new EphemeralTlsCa(ca, certPath);
	}

	getCertPath(): string {
		return this.certPath;
	}

	getCaCertPem(): string {
		return this.ca.certPem;
	}

	/** Standard CA bundle environment variables pointing to the session CA certificate. */
	getCaEnvVars(mountedCertPath: string = this.certPath): Record<string, string> {
		return {
			SSL_CERT_FILE: mountedCertPath,
			NODE_EXTRA_CA_CERTS: mountedCertPath,
			REQUESTS_CA_BUNDLE: mountedCertPath,
			CURL_CA_BUNDLE: mountedCertPath,
			GIT_SSL_CAINFO: mountedCertPath,
			AWS_CA_BUNDLE: mountedCertPath,
		};
	}

	issueLeafCert(host: string): { certPem: string; keyPem: string } {
		return issueSignedLeafCert(this.ca, host);
	}

	getSecureContextForHost(host: string): tls.SecureContext {
		const key = host
			.trim()
			.toLowerCase()
			.replace(/^\[|\]$/g, "");
		const cached = this.leafCache.get(key);
		if (cached && Date.now() - cached.issuedAt < LEAF_REISSUE_AFTER_MS) return cached.context;
		this.leafCache.delete(key);
		if (this.leafCache.size >= MAX_LEAF_CACHE) {
			const oldest = this.leafCache.keys().next().value;
			if (oldest !== undefined) this.leafCache.delete(oldest);
		}
		const issuedAt = Date.now();
		const { certPem, keyPem } = this.issueLeafCert(key);
		const context = tls.createSecureContext({
			cert: `${certPem}${this.ca.certPem}`,
			key: keyPem,
		});
		this.leafCache.set(key, { context, issuedAt });
		return context;
	}
}
