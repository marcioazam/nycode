import type * as Fs from "node:fs";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	cleanupWindowsSelfUpdateQuarantine,
	quarantineWindowsNativeDependencies,
} from "../../src/self-update/windows-self-update.ts";

// Fault injection for the fs calls the quarantine makes; unset means the real call.
const faults = vi.hoisted(() => ({
	copyError: undefined as Error | undefined,
	renameFailsFromCall: Infinity,
	renames: 0,
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof Fs>();
	return {
		...actual,
		copyFileSync: (...args: Parameters<typeof actual.copyFileSync>) => {
			if (faults.copyError) throw faults.copyError;
			return actual.copyFileSync(...args);
		},
		renameSync: (...args: Parameters<typeof actual.renameSync>) => {
			faults.renames++;
			if (faults.renames >= faults.renameFailsFromCall) throw new Error("EBUSY: rename failed");
			return actual.renameSync(...args);
		},
	};
});

const QUARANTINE = ".nycode-native-quarantine";

describe("windows self-update native quarantine", () => {
	let root: string;
	let packageDir: string;
	let addon: string;

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-win-update-"));
		packageDir = path.join(root, "node_modules", "@nycode", "pkg");
		fs.mkdirSync(path.join(packageDir, "prebuilds"), { recursive: true });
		addon = path.join(packageDir, "prebuilds", "native.node");
		fs.writeFileSync(addon, "addon-bytes");
		faults.copyError = undefined;
		faults.renameFailsFromCall = Infinity;
		faults.renames = 0;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		fs.rmSync(root, { recursive: true, force: true });
	});

	function reportSharedObjects(sharedObjects: unknown): void {
		vi.spyOn(process.report, "getReport").mockReturnValue({ sharedObjects });
	}

	function quarantinedFiles(): string[] {
		const quarantineRoot = path.join(root, "node_modules", QUARANTINE);
		if (!fs.existsSync(quarantineRoot)) return [];
		return fs
			.readdirSync(quarantineRoot, { recursive: true, withFileTypes: true })
			.flatMap((entry) => (entry.isFile() ? [path.join(entry.parentPath, entry.name)] : []));
	}

	it("moves a loaded addon into quarantine and leaves a copy at its original path", () => {
		const outside = path.join(root, "outside.node");
		fs.writeFileSync(outside, "other");
		reportSharedObjects([addon, addon.toUpperCase(), outside, path.join(packageDir, "missing.node"), 42]);

		quarantineWindowsNativeDependencies(packageDir);

		expect(fs.readFileSync(addon, "utf-8")).toBe("addon-bytes");
		expect(fs.readFileSync(outside, "utf-8")).toBe("other");
		const quarantined = quarantinedFiles();
		expect(quarantined).toHaveLength(1);
		expect(quarantined[0]).toMatch(/prebuilds[\\/]native\.node$/);
		expect(fs.readFileSync(quarantined[0] ?? "", "utf-8")).toBe("addon-bytes");
	});

	it("does nothing when no addon is loaded or the report has no sharedObjects list", () => {
		reportSharedObjects([]);
		quarantineWindowsNativeDependencies(packageDir);
		reportSharedObjects("not-a-list");
		quarantineWindowsNativeDependencies(packageDir);

		expect(quarantinedFiles()).toEqual([]);
		expect(fs.readFileSync(addon, "utf-8")).toBe("addon-bytes");
	});

	it("does nothing when the package is not under a node_modules directory", () => {
		const loose = path.join(root, "loose-package");
		fs.mkdirSync(loose);
		const looseAddon = path.join(loose, "native.node");
		fs.writeFileSync(looseAddon, "loose");
		reportSharedObjects([looseAddon]);

		quarantineWindowsNativeDependencies(loose);

		expect(fs.readdirSync(loose)).toEqual(["native.node"]);
	});

	it("puts the addon back and rethrows the copy error when the copy from quarantine fails", () => {
		reportSharedObjects([addon]);
		faults.copyError = new Error("EBUSY: copy failed");

		expect(() => quarantineWindowsNativeDependencies(packageDir)).toThrow("EBUSY: copy failed");

		expect(fs.readFileSync(addon, "utf-8")).toBe("addon-bytes");
		expect(quarantinedFiles()).toEqual([]);
	});

	it("reports both errors when the copy fails and the file cannot be put back", () => {
		reportSharedObjects([addon]);
		faults.copyError = new Error("EBUSY: copy failed");
		faults.renameFailsFromCall = 2;

		const failure = (() => {
			try {
				quarantineWindowsNativeDependencies(packageDir);
			} catch (error) {
				return error;
			}
			return undefined;
		})();

		if (!(failure instanceof AggregateError)) throw new Error("expected an AggregateError");
		expect(failure.errors.map((error: Error) => error.message)).toEqual([
			"EBUSY: copy failed",
			"EBUSY: rename failed",
		]);
	});

	it("removes the quarantine directory on cleanup", () => {
		reportSharedObjects([addon]);
		quarantineWindowsNativeDependencies(packageDir);
		expect(quarantinedFiles()).toHaveLength(1);

		cleanupWindowsSelfUpdateQuarantine(packageDir);

		expect(fs.existsSync(path.join(root, "node_modules", QUARANTINE))).toBe(false);
	});
});
