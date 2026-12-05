import { describe, expect, it, vi } from "vitest";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { selectorMethods } from "../../../../src/modes/interactive/mode-actions/selectors.ts";

const fake = vi.hoisted(() => ({
	getEntry: (_cwd: string): null => null,
	setMany: (_updates: unknown[]): void => {},
	options: undefined as { onSelect(selection: { trusted: boolean; updates: unknown[] }): void } | undefined,
}));

vi.mock("../../../../src/core/trust/trust-manager.ts", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	ProjectTrustStore: class {
		getEntry(cwd: string) {
			return fake.getEntry(cwd);
		}
		setMany(updates: unknown[]) {
			fake.setMany(updates);
		}
	},
}));

vi.mock("../../../../src/modes/interactive/components/startup-dialogs/trust-selector.ts", () => ({
	TrustSelectorComponent: class {
		constructor(options: NonNullable<typeof fake.options>) {
			fake.options = options;
		}
	},
}));

function host() {
	const done = vi.fn();
	return {
		done,
		mode: {
			sessionManager: { getCwd: () => "/work/project" },
			runtimeHost: { services: { agentDir: "/agent" } },
			settingsManager: { isProjectTrusted: () => false },
			showSelector: vi.fn((create: (done: () => void) => unknown) => create(done)),
			showStatus: vi.fn(),
			showError: vi.fn(),
			ui: { requestRender: vi.fn() },
		},
	};
}

describe("showTrustSelector", () => {
	it("reports an unreadable trust store instead of throwing out of the command", () => {
		fake.getEntry = () => {
			throw new Error("Invalid trust store /agent/trust.json: expected an object");
		};
		const { mode } = host();

		// Red without the guard: the read error escapes showTrustSelector.
		expect(() => selectorMethods.showTrustSelector.call(mode as unknown as InteractiveMode)).not.toThrow();

		expect(mode.showError).toHaveBeenCalledWith(expect.stringContaining("Invalid trust store"));
		expect(mode.showSelector).not.toHaveBeenCalled();
		fake.getEntry = () => null;
	});

	it("reports a failed save instead of throwing out of the selector callback, and does not claim it was saved", () => {
		fake.setMany = () => {
			throw new Error("EACCES: permission denied");
		};
		const { mode, done } = host();
		selectorMethods.showTrustSelector.call(mode as unknown as InteractiveMode);

		// Red without the guard: the write error escapes onSelect and would reach the uncaught-exception handler.
		expect(() => fake.options?.onSelect({ trusted: true, updates: [] })).not.toThrow();

		expect(done).toHaveBeenCalled();
		expect(mode.showError).toHaveBeenCalledWith(expect.stringContaining("EACCES"));
		expect(mode.showStatus).not.toHaveBeenCalled();
		fake.setMany = () => {};
	});

	it("saves and confirms a decision", () => {
		const setMany = vi.fn();
		fake.setMany = setMany;
		const { mode } = host();
		selectorMethods.showTrustSelector.call(mode as unknown as InteractiveMode);

		fake.options?.onSelect({ trusted: true, updates: [{ path: "/work/project", decision: true }] });

		expect(setMany).toHaveBeenCalledWith([{ path: "/work/project", decision: true }]);
		expect(mode.showStatus).toHaveBeenCalledWith(expect.stringContaining("Saved trust decision: trusted"));
		fake.setMany = () => {};
	});
});
