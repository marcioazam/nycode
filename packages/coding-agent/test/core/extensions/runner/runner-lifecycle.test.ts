import { describe, expect, it } from "vitest";
import { createEventBus } from "../../../../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../../../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../../src/core/extensions/runner.ts";
import type { ExtensionContextActions, ExtensionError } from "../../../../src/core/extensions/types.ts";
import {
	extensionActions,
	extensionContextActions,
	modelRegistry,
	sessionManager,
	tempDir,
} from "./runner-test-support.ts";

async function loadEmpty(path: string) {
	return loadExtensionFromFactory(() => {}, tempDir, createEventBus(), createExtensionRuntime(), path);
}

describe("ExtensionRunner lifecycle", () => {
	// U01-EXT-003
	it("reports an isolated worker that fails to terminate and still disposes the others", async () => {
		const failing = await loadEmpty("<failing>");
		failing.disposeWorker = async () => {
			throw new Error("terminate failed");
		};
		const healthy = await loadEmpty("<healthy>");
		let healthyDisposed = false;
		healthy.disposeWorker = async () => {
			healthyDisposed = true;
		};
		const runner = new ExtensionRunner(
			[failing, healthy],
			createExtensionRuntime(),
			tempDir,
			sessionManager,
			modelRegistry,
		);
		const errors: ExtensionError[] = [];
		runner.onError((error) => errors.push(error));

		await runner.disposeIsolatedExtensions();

		expect(healthyDisposed).toBe(true);
		expect(errors).toEqual([
			expect.objectContaining({ extensionPath: "<failing>", event: "dispose_worker", error: "terminate failed" }),
		]);
	});

	// U01-EXT-004
	it("gives a context created before bindCore the model and scoped models bound afterwards", () => {
		const runner = new ExtensionRunner([], createExtensionRuntime(), tempDir, sessionManager, modelRegistry);
		const ctx = runner.createContext();
		expect(ctx.model).toBeUndefined();

		const model = { id: "bound-model" } as unknown as ReturnType<ExtensionContextActions["getModel"]>;
		const scoped: ReturnType<ExtensionContextActions["getScopedModels"]> = [];
		runner.bindCore(extensionActions, {
			...extensionContextActions,
			getModel: () => model,
			getScopedModels: () => scoped,
		});

		expect(ctx.model).toBe(model);
		expect(ctx.scopedModels).toBe(scoped);
	});

	it("makes every context getter throw once the runner is invalidated", () => {
		const runner = new ExtensionRunner([], createExtensionRuntime(), tempDir, sessionManager, modelRegistry);
		const ctx = runner.createContext();
		runner.invalidate("stale for test");

		expect(() => ctx.cwd).toThrow("stale for test");
		expect(() => ctx.model).toThrow("stale for test");
		expect(() => runner.createCommandContext().reload()).toThrow("stale for test");
	});
});
