import { afterEach, describe, expect, it, vi } from "vitest";
import { runHttpHook } from "../../../src/extensions/claude-hooks/runners.ts";

describe("runHttpHook response size cap (s02-001)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("cancels the body stream early when chunks exceed MAX_HOOK_OUTPUT instead of buffering the entire body", async () => {
		let chunksPulled = 0;
		let cancelled = false;
		const chunk = new Uint8Array(256 * 1024).fill(0x61); // 256 KiB of 'a'

		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				chunksPulled += 1;
				if (chunksPulled > 20) {
					controller.close();
					return;
				}
				controller.enqueue(chunk);
			},
			cancel() {
				cancelled = true;
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(stream, { status: 200, headers: { "content-type": "application/json" } })),
		);

		const result = await runHttpHook(
			{ type: "http", command: "https://hooks.example.test/check", url: "https://hooks.example.test/check" },
			{ hook_event_name: "PreToolUse" },
			5_000,
		);

		expect(result.code).toBe(1);
		expect(result.timedOut).toBe(false);
		expect(result.stdout).toBe("");
		expect(cancelled).toBe(true);
		// 1_000_000 bytes / 262_144 bytes per chunk = 3 chunks fit, 4th exceeds cap.
		// Stream may pre-pull 1 chunk into its internal queue, so well below all 20 chunks.
		expect(chunksPulled).toBeLessThanOrEqual(6);
	});

	it("rejects immediately when content-length declares a body larger than MAX_HOOK_OUTPUT", async () => {
		let chunksPulled = 0;
		let cancelled = false;

		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				chunksPulled += 1;
				if (chunksPulled > 20) {
					controller.close();
					return;
				}
				controller.enqueue(new Uint8Array(64));
			},
			cancel() {
				cancelled = true;
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(stream, {
						status: 200,
						headers: { "content-type": "application/json", "content-length": "5000000" },
					}),
			),
		);

		const result = await runHttpHook(
			{ type: "http", command: "https://hooks.example.test/check", url: "https://hooks.example.test/check" },
			{ hook_event_name: "PreToolUse" },
			5_000,
		);

		expect(result.code).toBe(1);
		expect(result.timedOut).toBe(false);
		expect(result.stdout).toBe("");
		expect(cancelled).toBe(true);
		expect(chunksPulled).toBeLessThanOrEqual(1);
	});

	it("still accepts valid JSON responses under the cap", async () => {
		const payload = JSON.stringify({ continue: true });
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(payload, { status: 200, headers: { "content-type": "application/json" } })),
		);

		const result = await runHttpHook(
			{ type: "http", command: "https://hooks.example.test/check", url: "https://hooks.example.test/check" },
			{ hook_event_name: "PreToolUse" },
			5_000,
		);

		expect(result).toEqual({ code: 0, stdout: payload, stderr: "", timedOut: false });
	});
});
