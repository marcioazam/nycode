/**
 * Address classification for the SSRF guards (web fetch, sandbox egress proxy) and a DNS lookup pinned to the
 * addresses a guard checked. One owner: the two guards must agree on what "private" means.
 */

import type { LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

type Ipv4Octets = readonly [number, number, number, number];
type Ipv6Words = readonly [number, number, number, number, number, number, number, number];

/** Lowercase, unbracketed IP string; strips `%zone` only on IPv6 literals. */
function normalizeIp(ip: string): string {
	const trimmed = ip.trim().toLowerCase();
	const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
	if (!unbracketed.includes(":")) return unbracketed;
	const zoneIndex = unbracketed.indexOf("%");
	return zoneIndex >= 0 ? unbracketed.slice(0, zoneIndex) : unbracketed;
}

/** The four octets of a dotted IPv4, or undefined when `addr` is not one. */
function ipv4Octets(addr: string): Ipv4Octets | undefined {
	const parts = addr.split(".");
	if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return undefined;
	const [a = -1, b = -1, c = -1, d = -1] = parts.map(Number);
	return [a, b, c, d].every((octet) => octet >= 0 && octet <= 255) ? [a, b, c, d] : undefined;
}

/** Canonicalizes a validated IPv6 address to its eight 16-bit groups via the WHATWG URL serializer. */
function ipv6Words(addr: string): Ipv6Words | undefined {
	let canonical: string;
	try {
		canonical = new URL(`http://[${addr}]`).hostname.slice(1, -1);
	} catch {
		return undefined;
	}
	const halves = canonical.split("::");
	if (halves.length > 2) return undefined;
	const left = halves[0] ? halves[0].split(":") : [];
	const right = halves[1] ? halves[1].split(":") : [];
	const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
	if (missing < 0 || left.length + missing + right.length !== 8) return undefined;
	const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
	const words = groups.map((group) => Number.parseInt(group, 16));
	if (words.length !== 8 || words.some((word) => !Number.isInteger(word) || word < 0 || word > 0xffff)) {
		return undefined;
	}
	const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] = words;
	return [w0, w1, w2, w3, w4, w5, w6, w7];
}

function wordsToIpv4(hi: number, lo: number): Ipv4Octets {
	return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

/** Extracts an embedded IPv4 address from IPv4-mapped, IPv4-translated, NAT64, deprecated IPv4-compatible, or 6to4 IPv6. */
function embeddedIpv4(words: Ipv6Words): Ipv4Octets | undefined {
	const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
	// ::ffff:0:0/96 (IPv4-mapped)
	if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) return wordsToIpv4(w6, w7);
	// ::ffff:0:0:0/96 (RFC 2765 IPv4-translated)
	if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) return wordsToIpv4(w6, w7);
	// 64:ff9b::/96 (RFC 6052 well-known NAT64 prefix)
	if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) return wordsToIpv4(w6, w7);
	// ::/96 (deprecated IPv4-compatible, excluding :: and ::1)
	if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && !(w6 === 0 && (w7 === 0 || w7 === 1))) {
		return wordsToIpv4(w6, w7);
	}
	// 2002::/16 (6to4 embeds IPv4 in words 1..2)
	if (w0 === 0x2002) return wordsToIpv4(w1, w2);
	return undefined;
}

function isPrivateIpv4(octets: Ipv4Octets): boolean {
	const [a, b, c] = octets;
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 192 && b === 0 && c === 0) return true; // protocol assignments 192.0.0/24
	if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18/15
	if (a >= 224) return true; // multicast 224/4, reserved 240/4, broadcast 255.255.255.255
	return a === 100 && b >= 64 && b <= 127; // CGNAT 100.64/10
}

/** True for 127.0.0.0/8 and ::1, in any spelling, including IPv4 embedded in IPv6. */
export function isLoopbackAddress(ip: string): boolean {
	const addr = normalizeIp(ip);
	const family = isIP(addr);
	if (family === 4) return ipv4Octets(addr)?.[0] === 127;
	if (family === 6) {
		const words = ipv6Words(addr);
		if (!words) return false;
		const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
		if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 1) return true;
		const v4 = embeddedIpv4(words);
		return v4 !== undefined && v4[0] === 127;
	}
	return false;
}

/** SSRF guard: true for loopback, RFC1918, link-local, CGNAT, and private IPv6 ranges. Fails closed on unparseable input. */
export function isPrivateAddress(ip: string): boolean {
	const addr = normalizeIp(ip);
	const family = isIP(addr);
	if (family === 4) {
		const octets = ipv4Octets(addr);
		return octets ? isPrivateIpv4(octets) : true;
	}
	if (family === 6) {
		const words = ipv6Words(addr);
		if (!words) return true;
		const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
		// :: (unspecified) and ::1 (loopback)
		if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) {
			return true;
		}
		const embedded = embeddedIpv4(words);
		if (embedded) return isPrivateIpv4(embedded);
		if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) return true; // RFC 8215 local-use NAT64 64:ff9b:1::/48
		if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true; // RFC 6666 discard 100::/64
		if (w0 === 0x2001 && w1 === 0x0db8) return true; // RFC 3849 documentation 2001:db8::/32
		if ((w0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
		if ((w0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10, deprecated but still routed
		if ((w0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
		return (w0 & 0xfe00) === 0xfc00; // unique local fc00::/7
	}
	return true;
}

/** A lookup that always yields `addresses`, so the socket cannot resolve the host again. */
export function pinnedLookup(addresses: LookupAddress[]): LookupFunction {
	return (_hostname, options, callback) => {
		if (options.all) {
			callback(null, addresses);
			return;
		}
		const [first] = addresses;
		if (first === undefined) {
			callback(new Error("No pinned address to connect to"), "");
			return;
		}
		callback(null, first.address, first.family);
	};
}
