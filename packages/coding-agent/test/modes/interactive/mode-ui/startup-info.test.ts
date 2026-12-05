import { afterEach, describe, expect, it, vi } from "vitest";
import type * as PackageManagerModule from "../../../../src/core/resources/package-manager.ts";
import type { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { startupInfoMethods } from "../../../../src/modes/interactive/mode-ui/startup-info.ts";

const { checkForAvailableUpdates } = vi.hoisted(() => ({
	checkForAvailableUpdates: vi.fn(async () => [{ displayName: "npm:example" }]),
}));

vi.mock("../../../../src/core/resources/package-manager.ts", async (importOriginal) => ({
	...(await importOriginal<typeof PackageManagerModule>()),
	DefaultPackageManager: class {
		checkForAvailableUpdates = checkForAvailableUpdates;
	},
}));

// Only the two members checkForPackageUpdates reads; the rest of InteractiveMode is not needed.
const mode = { sessionManager: { getCwd: () => "/tmp" }, settingsManager: {} } as unknown as InteractiveMode;

describe("checkForPackageUpdates and NYCODE_OFFLINE", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		checkForAvailableUpdates.mockClear();
	});

	// NYCODE_OFFLINE is offline only for 1, true or yes (as --help documents); "0" and "false" leave the network on.
	it.each(["0", "false"])("still checks for updates when NYCODE_OFFLINE=%s", async (value) => {
		vi.stubEnv("NYCODE_OFFLINE", value);
		expect(await startupInfoMethods.checkForPackageUpdates.call(mode)).toEqual(["npm:example"]);
	});

	it("skips the check when NYCODE_OFFLINE=1", async () => {
		vi.stubEnv("NYCODE_OFFLINE", "1");
		expect(await startupInfoMethods.checkForPackageUpdates.call(mode)).toEqual([]);
		expect(checkForAvailableUpdates).not.toHaveBeenCalled();
	});
});

describe("getShortPath", () => {
	const { getShortPath, isPackageSource, formatDisplayPath } = startupInfoMethods;
	const shortPathMode = { isPackageSource, formatDisplayPath } as unknown as InteractiveMode;
	const sourceInfo = {
		path: "/pkgs/example/index.ts",
		source: "git:github.com/acme/example",
		scope: "user",
		origin: "package",
		baseDir: "/pkgs/example",
	} as const;

	it("shows the path relative to the package root", () => {
		expect(getShortPath.call(shortPathMode, "/pkgs/example/extensions/a.ts", sourceInfo)).toBe("extensions/a.ts");
	});

	// A directory whose name merely starts with two dots is inside the package, not outside it.
	it("keeps a path under a directory named like '..hidden' relative to the package root", () => {
		expect(getShortPath.call(shortPathMode, "/pkgs/example/..hidden/a.ts", sourceInfo)).toBe("..hidden/a.ts");
	});

	it("does not shorten a path outside the package root", () => {
		expect(getShortPath.call(shortPathMode, "/pkgs/other/a.ts", sourceInfo)).toBe("/pkgs/other/a.ts");
	});
});
