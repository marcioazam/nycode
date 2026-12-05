import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionNotification } from "@agentclientprotocol/sdk/unstable";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boundedNdjsonStream } from "../../../src/extensions/antigravity-acp/acp/process/bounded-stream.ts";
import { mapSessionUpdate } from "../../../src/extensions/antigravity-acp/acp/protocol/events.ts";
import {
	readCachedOfficialRelease,
	writeCachedOfficialRelease,
} from "../../../src/extensions/antigravity-acp/acp/setup/runtime-cache.ts";
import {
	archiveNameMatchesVersion,
	compareRuntimeVersions,
} from "../../../src/extensions/antigravity-acp/acp/setup/runtime-manifest.ts";
import { configureDefaultAuth } from "../../../src/extensions/antigravity-acp/acp/setup/setup.ts";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe("antigravity-acp process, protocol, and setup hardening", () => {
	it("cancels the underlying reader when boundedNdjsonStream readable is cancelled or errors", async () => {
		let cancelCount = 0;
		const input = new ReadableStream<Uint8Array>({
			pull() {
				return new Promise(() => {});
			},
			cancel() {
				cancelCount += 1;
			},
		});
		const output = new WritableStream<Uint8Array>({ write() {} });
		const stream = boundedNdjsonStream(output, input);
		await stream.readable.cancel("done");
		expect(cancelCount).toBe(1);

		let errorCancelCount = 0;
		const oversizedInput = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("x".repeat(2048)));
			},
			cancel() {
				errorCancelCount += 1;
			},
		});
		const errors: Error[] = [];
		const stream2 = boundedNdjsonStream(new WritableStream<Uint8Array>({ write() {} }), oversizedInput, {
			maxFrameBytes: 1024,
			closeOnProtocolError: true,
			onProtocolError: (err) => errors.push(err),
		});
		const reader = stream2.readable.getReader();
		const res = await reader.read();
		expect(res.done).toBe(true);
		expect(errors).toHaveLength(1);
		expect(errorCancelCount).toBe(1);
	});

	it("strips ANSI escape sequences and C1 control characters in mapSessionUpdate", () => {
		const notification: SessionNotification = {
			sessionId: "s1",
			update: {
				sessionUpdate: "plan",
				entries: [
					{
						content: "Step \u001b[31mred\u001b[0m \u001b]0;title\u0007\u009b32mok",
						priority: "medium",
						status: "pending",
					},
				],
			},
		};
		const activities = mapSessionUpdate(notification);
		expect(activities).toHaveLength(1);
		const first = activities[0];
		expect(first?.type).toBe("plan");
		if (first?.type === "plan") {
			expect(first.text).toContain("Step red ok");
			expect(first.text).not.toContain("[31m");
			expect(first.text).not.toContain("title");
			expect(first.text).not.toContain("\u009b");
		}
	});

	it("rejects path traversal keys in readCachedOfficialRelease and writeCachedOfficialRelease", () => {
		expect(readCachedOfficialRelease("../escape")).toBeUndefined();
		expect(() =>
			writeCachedOfficialRelease("../escape", {
				version: "1.5.2",
				entry: {
					archive: "https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.5.2-linux-x86_64.zip",
					args: [],
				},
			}),
		).toThrow(/Invalid runtime cache platform key/i);
	});

	it("repairs non-object settings.json in configureDefaultAuth without spreading string characters", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-agy-auth-"));
		try {
			const settingsFile = path.join(dir, "settings.json");
			fs.writeFileSync(settingsFile, JSON.stringify("corrupted"));
			configureDefaultAuth(dir);
			const written = JSON.parse(fs.readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
			expect(written["0"]).toBeUndefined();
			expect(written.auth).toEqual({ type: process.env.GEMINI_API_KEY ? "gemini-api-key" : "oauth-personal" });
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("antigravity-acp property tests (runtime manifest & versions)", () => {
	const versionArb = fc
		.tuple(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }))
		.map(([a, b, c]) => `${a}.${b}.${c}`);

	it("compareRuntimeVersions defines a strict weak order (reflexive, antisymmetric, transitive)", () => {
		fc.assert(
			fc.property(versionArb, versionArb, versionArb, (a, b, c) => {
				expect(compareRuntimeVersions(a, a)).toBe(0);
				const ab = compareRuntimeVersions(a, b);
				const ba = compareRuntimeVersions(b, a);
				expect(ab).toBe(-ba === 0 ? 0 : -ba);
				const bc = compareRuntimeVersions(b, c);
				const ac = compareRuntimeVersions(a, c);
				if (ab <= 0 && bc <= 0) expect(ac).toBeLessThanOrEqual(0);
			}),
		);
	});

	it("archiveNameMatchesVersion matches exact versioned archive filenames and rejects substrings", () => {
		fc.assert(
			fc.property(versionArb, fc.constantFrom("linux-x86_64", "darwin-arm64", "windows-x86_64"), (ver, plat) => {
				expect(archiveNameMatchesVersion(`agy-acp-server-${ver}-${plat}.zip`, ver)).toBe(true);
				expect(archiveNameMatchesVersion(`agy-acp-server-${ver}0-${plat}.zip`, ver)).toBe(false);
			}),
		);
	});
});
