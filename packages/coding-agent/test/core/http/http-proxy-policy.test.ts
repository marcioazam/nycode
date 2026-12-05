import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isLoopbackHost, redactProxyUrl } from "../../../src/core/http/http-proxy-policy.ts";

describe("http-proxy-policy hardening (U01-RB-017)", () => {
	it.each([
		"localhost",
		"localhost.",
		"api.localhost.",
		"0::1",
		"[0::1]",
		"[0:0:0:0:0:ffff:127.0.0.1]",
		"[::1%eth0]",
		"::127.0.0.1",
	])("recognizes %s as loopback", (host) => {
		expect(isLoopbackHost(host)).toBe(true);
	});

	it("redacts password-only proxy credentials as well as user:pass", () => {
		expect(redactProxyUrl("http://:secret@proxy.local:8080")).toBe("http://[redacted]@proxy.local:8080");
		expect(redactProxyUrl("https://user:p/a@ss@proxy.local:8080")).toBe("https://[redacted]@proxy.local:8080");
	});

	it("property: redactProxyUrl removes credentials and is idempotent", () => {
		const secretArb = fc.stringMatching(/^[A-Za-z0-9]{6,20}$/);
		fc.assert(
			fc.property(secretArb, secretArb, (user, pass) => {
				for (const raw of [`http://${user}:${pass}@proxy.local:8080`, `http://:${pass}@proxy.local:8080`]) {
					const once = redactProxyUrl(raw);
					expect(once).not.toContain(pass);
					expect(redactProxyUrl(once)).toBe(once);
				}
			}),
			{ numRuns: 50 },
		);
	});
});
