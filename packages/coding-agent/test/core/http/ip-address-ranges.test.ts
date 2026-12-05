import type { LookupAddress } from "node:dns";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isLoopbackAddress, isPrivateAddress, pinnedLookup } from "../../../src/core/http/ip-address-ranges.ts";

// U01-SET-016: the SOCKS proxy builds an IPv6 target as eight uncompressed groups, and CONNECT passes the client's
// spelling through, so `0:0:0:0:0:0:0:1` and `0:0:0:0:0:ffff:a00:1` reached the classifier, which compared against
// the compressed forms only: with an IP allowlisted (or `*`), the proxy connected to loopback and private hosts.
describe("address classification in any spelling", () => {
	it.each([
		"127.0.0.1",
		"127.9.9.9",
		"::1",
		"[::1]",
		"0:0:0:0:0:0:0:1",
		"::ffff:127.0.0.1",
		"::ffff:7f00:1",
		"::127.0.0.1",
	])("%s is loopback", (ip) => {
		expect(isLoopbackAddress(ip)).toBe(true);
		expect(isPrivateAddress(ip)).toBe(true);
	});

	it.each([
		"10.0.0.1",
		"0:0:0:0:0:ffff:a00:1",
		"::ffff:192.168.0.1",
		"64:ff9b::10.0.0.1",
		"[fe80::1%eth0]",
		"FC00::1",
		"169.254.169.254",
		"100.64.0.1",
		"1..2.3",
		"256.1.1.1",
		"not-an-address",
	])("%s is private (or unparseable, which fails closed)", (ip) => {
		expect(isPrivateAddress(ip)).toBe(true);
	});

	it.each(["8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8", "0:0:0:0:0:ffff:808:808"])("%s is public", (ip) => {
		expect(isPrivateAddress(ip)).toBe(false);
		expect(isLoopbackAddress(ip)).toBe(false);
	});

	it("classifies an IPv4 the same in every IPv6 spelling that embeds it", () => {
		const octet = fc.integer({ min: 0, max: 255 });
		fc.assert(
			fc.property(octet, octet, octet, octet, (a, b, c, d) => {
				const v4 = `${a}.${b}.${c}.${d}`;
				const hex = (hi: number, lo: number) => ((hi << 8) | lo).toString(16);
				for (const spelling of [`::ffff:${v4}`, `0:0:0:0:0:ffff:${hex(a, b)}:${hex(c, d)}`, `[::FFFF:${v4}]`]) {
					expect(isPrivateAddress(spelling)).toBe(isPrivateAddress(v4));
					expect(isLoopbackAddress(spelling)).toBe(isLoopbackAddress(v4));
				}
			}),
		);
	});
});

describe("pinnedLookup", () => {
	const addresses: LookupAddress[] = [
		{ address: "93.184.216.34", family: 4 },
		{ address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
	];

	it("yields every pinned address for an all-lookup and the first one otherwise", () => {
		const lookup = pinnedLookup(addresses);
		const calls: unknown[][] = [];
		lookup("example.com", { all: true }, (...args) => calls.push(args));
		lookup("example.com", {}, (...args) => calls.push(args));

		expect(calls).toEqual([
			[null, addresses],
			[null, "93.184.216.34", 4],
		]);
	});

	it("fails instead of connecting when nothing is pinned", () => {
		const calls: unknown[][] = [];
		pinnedLookup([])("example.com", {}, (...args) => calls.push(args));

		expect(calls).toHaveLength(1);
		expect(calls[0]?.[0]).toBeInstanceOf(Error);
	});
});

describe("IPv6 edge cases and fail-closed classification (U01-RB-016)", () => {
	it.each([
		"not:an:ip",
		":::",
		"fe80::zzzz",
		"http://127.0.0.1",
		"8.8.8.8%eth0",
	])("fails closed on malformed string %s containing colons or zones", (invalid) => {
		expect(isPrivateAddress(invalid)).toBe(true);
		expect(isLoopbackAddress(invalid)).toBe(false);
	});

	it.each(["fe8::1", "fc::1", "ff::1"])("does not falsely classify short first group %s as private", (ip) => {
		expect(isPrivateAddress(ip)).toBe(false);
	});

	it.each([
		"::0.0.127.1",
		"64:ff9b::0.0.0.1",
		"::ffff:0:127.0.0.1",
		"64:ff9b:1::1",
		"2002:7f00:1::1",
		"100::1",
		"2001:db8::1",
	])("classifies embedded/special IPv6 %s as private", (ip) => {
		expect(isPrivateAddress(ip)).toBe(true);
	});

	it("property: arbitrary strings with colons that are not valid IP literals fail closed", () => {
		fc.assert(
			fc.property(
				fc.string().map((s) => `invalid:${s}:host`),
				(bad) => {
					expect(isPrivateAddress(bad)).toBe(true);
					expect(isLoopbackAddress(bad)).toBe(false);
				},
			),
			{ numRuns: 50 },
		);
	});
});
