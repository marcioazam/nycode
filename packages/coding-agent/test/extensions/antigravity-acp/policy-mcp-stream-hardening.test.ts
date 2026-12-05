import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HeadlessOAuthRelay } from "../../../src/extensions/antigravity-acp/acp/policy/headless-oauth.ts";
import { quotaExhaustion } from "../../../src/extensions/antigravity-acp/acp/policy/quota.ts";
import { parseUsageQuota } from "../../../src/extensions/antigravity-acp/acp/policy/usage-quota.ts";
import { redact } from "../../../src/extensions/antigravity-acp/acp/protocol/errors.ts";
import { canonicalJson } from "../../../src/extensions/antigravity-acp/acp/setup/runtime-manifest.ts";
import { completeAntigravityArguments } from "../../../src/extensions/antigravity-acp/command-completions.ts";
import { loadConfig, savePermissionMode } from "../../../src/extensions/antigravity-acp/config.ts";
import { projectToolSchema } from "../../../src/extensions/antigravity-acp/mcp/schema.ts";
import { neutralizeSlashCommands } from "../../../src/extensions/antigravity-acp/stream/context.ts";
import { isJsonObject } from "../../../src/extensions/antigravity-acp/stream/json.ts";

describe("antigravity-acp policy, MCP, stream, and config hardening", () => {
	it("does not throw RangeError on out-of-range reset timestamps in quotaExhaustion and parseUsageQuota", () => {
		const overflowRelative =
			"Usage Limit Reached\n\nYou have reached your current quota for this period. " +
			"Your limit will reset in 999999999999999999999 days.";
		expect(quotaExhaustion(overflowRelative, 1_700_000_000_000)).toEqual({});
		expect(quotaExhaustion(overflowRelative, Number.NaN)).toEqual({});

		const invalidCalendar =
			"Usage Limit Reached\n\nYou have reached your current quota for this period. " +
			"Your limit will reset on Feb 99, 9999 99:99 UTC.";
		expect(quotaExhaustion(invalidCalendar, 1_700_000_000_000)).toEqual({});

		const usageReply =
			"### Quota Limits\n" +
			"- **Gemini Models**\n" +
			"  - **Weekly Limit:** 50% remaining (resets Jan 1, 9999, 00:00 UTC)\n" +
			"  - **Five Hour Limit:** 25% remaining (resets Feb 99, 9999, 99:99 UTC)\n";
		const parsed = parseUsageQuota(usageReply, 1_700_000_000_000);
		expect(parsed.groups).toHaveLength(1);
		expect(parsed.groups[0]?.buckets).toHaveLength(2);
		expect(parsed.groups[0]?.buckets[0]?.resetTime).toBe("9999-01-01T00:00:00.000Z");
		expect(parsed.groups[0]?.buckets[1]?.resetTime).toBeUndefined();
	});

	it("writes OAuth capture file atomically and wraps malformed redirect/callback URLs", async () => {
		if (process.platform === "win32") return;
		const relay = new HeadlessOAuthRelay({});
		try {
			const browserPath = relay.env.BROWSER;
			const capturePath = relay.env.NYCODE_ANTIGRAVITY_ACP_OAUTH_CAPTURE_FILE;
			expect(browserPath).toBeDefined();
			expect(capturePath).toBeDefined();
			if (browserPath) {
				const script = fs.readFileSync(browserPath, "utf8");
				expect(script).toContain("mv -f");
			}
			if (capturePath) {
				fs.writeFileSync(
					capturePath,
					"https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=not%20a%20url&state=abc123",
				);
				await expect(relay.waitForAuthorization()).rejects.toThrow(/invalid OAuth redirect URL/i);
			}
			await expect(
				relay.forwardCallback("http://[::1", {
					url: "https://accounts.google.com/o/oauth2/v2/auth",
					redirectUrl: new URL("http://127.0.0.1:4321/callback"),
					state: "abc123",
				}),
			).rejects.toThrow(/invalid Google OAuth callback URL/i);
		} finally {
			relay.dispose();
		}
	});

	it("returns a tagged union from projectToolSchema", () => {
		const ok = projectToolSchema({ type: "object", properties: { a: { type: "string" } } });
		expect(ok.kind).toBe("ok");
		const omitted = projectToolSchema({ type: "string" });
		expect(omitted).toEqual({ kind: "omitted", reason: "not_object" });
	});

	it("persists config atomically without leaving temporary files behind", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-agy-cfg-"));
		try {
			const file = path.join(dir, "config.json");
			savePermissionMode("auto_edit", file);
			expect(loadConfig(file).permissions).toBe("auto_edit");
			expect(fs.readdirSync(dir)).toEqual(["config.json"]);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("antigravity-acp property tests (policy, MCP, stream)", () => {
	it("projectToolSchema never throws and always returns a valid tagged Projection", () => {
		fc.assert(
			fc.property(fc.jsonValue(), (value) => {
				const result = projectToolSchema(value);
				if (result.kind === "ok") {
					expect(result.schema.type).toBe("object");
					expect(Buffer.byteLength(JSON.stringify(result.schema), "utf8")).toBeLessThanOrEqual(64 * 1024);
				} else {
					expect(result.kind).toBe("omitted");
					expect(typeof result.reason).toBe("string");
				}
			}),
		);
	});

	it("neutralizeSlashCommands neutralizes standalone /plan, /usage, and /logout commands", () => {
		fc.assert(
			fc.property(
				fc.constantFrom("plan", "usage", "logout", "PLAN", "Usage", "LOGOUT"),
				fc.string({ maxLength: 30 }),
				fc.string({ maxLength: 30 }),
				(cmd, before, after) => {
					const input = `${before} /${cmd} ${after}`;
					const out = neutralizeSlashCommands(input);
					expect(out).toContain(`\u200B/${cmd}`);
				},
			),
		);
	});

	it("canonicalJson is deterministic across object key permutations", () => {
		fc.assert(
			fc.property(
				fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.jsonValue(), { maxKeys: 8 }),
				(obj) => {
					expect(isJsonObject(obj)).toBe(true);
					const keys = Object.keys(obj);
					const reversed: Record<string, unknown> = {};
					for (const key of [...keys].reverse()) reversed[key] = obj[key];
					expect(canonicalJson(obj)).toBe(canonicalJson(reversed));
				},
			),
		);
	});

	it("quotaExhaustion never throws on arbitrary text and timestamp inputs", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 200 }), fc.double({ noNaN: false }), (text, now) => {
				const result = quotaExhaustion(text, now);
				if (result?.resetAt !== undefined) {
					expect(Number.isNaN(Date.parse(result.resetAt))).toBe(false);
				}
			}),
		);
	});

	it("completeAntigravityArguments never throws and returns non-empty matches or null", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 40 }), (prefix) => {
				const items = completeAntigravityArguments(prefix);
				if (items !== null) {
					expect(items.length).toBeGreaterThan(0);
					for (const item of items) {
						expect(item.value.length).toBeGreaterThan(0);
					}
				}
			}),
		);
	});

	it("redact strips Authorization bearer tokens and AIza API keys from arbitrary strings", () => {
		fc.assert(
			fc.property(
				fc.stringMatching(/^[A-Za-z0-9_-]{16,40}$/),
				fc.string({ maxLength: 20 }).map((s) => s.replace(/\s+/g, " ")),
				(secret, prefix) => {
					const bearerOut = redact(`${prefix} Authorization: Bearer ${secret} tail`);
					expect(bearerOut).not.toContain(secret);
					const keyOut = redact(`${prefix} AIza${secret} tail`);
					expect(keyOut).not.toContain(`AIza${secret}`);
					expect(bearerOut.length).toBeLessThanOrEqual(4_096);
				},
			),
		);
	});
});
