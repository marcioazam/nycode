import type * as FsPromises from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { withOrderedFileMutationQueues } from "../../../../src/core/tools/file-mutation/file-mutation-queue.ts";

// realpath of a path ending in "slow" settles later than any other, as a loaded thread pool can make it.
vi.mock("node:fs/promises", async (importOriginal) => {
	const original = await importOriginal<typeof FsPromises>();
	return {
		...original,
		realpath: async (path: string) => {
			if (path.endsWith("slow")) await new Promise((resolve) => setTimeout(resolve, 50));
			return path;
		},
	};
});

describe("withOrderedFileMutationQueues call order", () => {
	it("takes the queues in call order even when the first caller's paths resolve last", async () => {
		const dir = "/nycode-order-test";
		const order: string[] = [];
		const first = withOrderedFileMutationQueues([join(dir, "slow"), join(dir, "a")], async () => {
			order.push("first");
		});
		const second = withOrderedFileMutationQueues([join(dir, "a")], async () => {
			order.push("second");
		});
		await Promise.all([first, second]);
		expect(order).toEqual(["first", "second"]);
	});
});
