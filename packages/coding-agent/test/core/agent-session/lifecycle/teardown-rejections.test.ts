// U01-AS-04: the sandbox runtime is disposed without awaiting (the session teardown is synchronous). A rejected
// dispose, such as a proxy that fails to close, must not become an unhandled rejection that ends the process.

import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxRuntime } from "../../../../src/core/sandbox/runtime.ts";
import { createHarness, type Harness } from "../../../suite/harness.ts";

const harnesses: Harness[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
	unhandled.push(reason);
};

afterEach(() => {
	process.off("unhandledRejection", onUnhandled);
	unhandled.length = 0;
	vi.restoreAllMocks();
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

async function settleMacrotask(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("sandbox runtime disposal that rejects", () => {
	it("does not leave an unhandled rejection when the session is disposed", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		vi.spyOn(SandboxRuntime.prototype, "dispose").mockRejectedValue(new Error("proxy close failed"));
		process.on("unhandledRejection", onUnhandled);

		harness.session.dispose();
		await settleMacrotask();

		expect(unhandled).toEqual([]);
	});

	it("does not leave an unhandled rejection when a reload replaces the runtime", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		vi.spyOn(SandboxRuntime.prototype, "dispose").mockRejectedValue(new Error("proxy close failed"));
		process.on("unhandledRejection", onUnhandled);

		await harness.session.reload();
		await settleMacrotask();

		expect(unhandled).toEqual([]);
	});
});
