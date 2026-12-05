// K15: an npm package install/update is backed up first and rolled back when npm fails or the result is unusable.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { npmOps } from "../../../../src/core/resources/package-manager/npm-operations.ts";
import { DefaultPackageManager } from "../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";
import { allowNetwork } from "../../../vitest-environment/allow-network.ts";

let tempDir: string;
let agentDir: string;
let npmRoot: string;
let pkgDir: string;
let packageManager: DefaultPackageManager;

const PREVIOUS_PACKAGE_JSON = JSON.stringify({
	name: "nycode-extensions",
	private: true,
	dependencies: { example: "1.0.0" },
});
const PREVIOUS_LOCK = '{"lockfileVersion":3,"packages":{"node_modules/example":{"version":"1.0.0"}}}';
const PREVIOUS_MANIFEST = JSON.stringify({
	name: "example",
	version: "1.0.0",
	nycode: { extensions: ["extensions/index.ts"] },
});

function write(file: string, content: string): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

/** What the fake npm leaves behind for `example@2`: the package, its lock and project file. */
function fakeInstall(manifest: object, files: Record<string, string>): void {
	rmSync(pkgDir, { recursive: true, force: true });
	write(join(pkgDir, "package.json"), JSON.stringify(manifest));
	for (const [name, content] of Object.entries(files)) write(join(pkgDir, name), content);
	write(join(npmRoot, "package.json"), '{"changed":true}');
	write(join(npmRoot, "package-lock.json"), '{"changed":true}');
}

/** Snapshot of the previous install, to compare byte for byte after a rollback. */
function state(): Record<string, string> {
	return {
		project: readFileSync(join(npmRoot, "package.json"), "utf-8"),
		lock: readFileSync(join(npmRoot, "package-lock.json"), "utf-8"),
		manifest: readFileSync(join(pkgDir, "package.json"), "utf-8"),
		entry: readFileSync(join(pkgDir, "extensions", "index.ts"), "utf-8"),
		old: readFileSync(join(pkgDir, "old-only.txt"), "utf-8"),
	};
}

const backups = (): string[] => readdirSync(agentDir).filter((name) => name.includes("backup"));

beforeEach(() => {
	allowNetwork();
	tempDir = mkdtempSync(join(tmpdir(), "pm-npm-rollback-"));
	agentDir = join(tempDir, "agent");
	npmRoot = join(agentDir, "npm");
	pkgDir = join(npmRoot, "node_modules", "example");
	write(join(npmRoot, "package.json"), PREVIOUS_PACKAGE_JSON);
	write(join(npmRoot, "package-lock.json"), PREVIOUS_LOCK);
	write(join(pkgDir, "package.json"), PREVIOUS_MANIFEST);
	write(join(pkgDir, "extensions", "index.ts"), "export default () => 1;");
	write(join(pkgDir, "old-only.txt"), "old");
	packageManager = new DefaultPackageManager({ cwd: tempDir, agentDir, settingsManager: SettingsManager.inMemory() });
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(tempDir, { recursive: true, force: true });
});

describe("npm install rollback (K15)", () => {
	it("restores the previous package, project file and lock when npm fails", async () => {
		const before = state();
		vi.spyOn(npmOps, "runNpmCommand").mockImplementation(async () => {
			fakeInstall({ name: "example", version: "2.0.0" }, {});
			throw new Error("npm install example failed with code 1");
		});

		await expect(packageManager.install("npm:example@2.0.0")).rejects.toThrow(
			"npm install example failed with code 1",
		);

		expect(state()).toEqual(before);
		expect(backups()).toEqual([]);
	});

	it("refuses an install whose declared extension entry is missing and restores the previous one", async () => {
		const before = state();
		vi.spyOn(npmOps, "runNpmCommand").mockImplementation(async () => {
			fakeInstall({ name: "example", version: "2.0.0", nycode: { extensions: ["extensions/index.ts"] } }, {});
		});

		await expect(packageManager.install("npm:example@2.0.0")).rejects.toThrow(
			/extensions entry "extensions\/index\.ts"/,
		);

		expect(state()).toEqual(before);
		expect(backups()).toEqual([]);
	});

	it("refuses an install whose package.json names another package", async () => {
		const before = state();
		vi.spyOn(npmOps, "runNpmCommand").mockImplementation(async () => {
			fakeInstall({ name: "other", version: "2.0.0" }, {});
		});

		await expect(packageManager.install("npm:example@2.0.0")).rejects.toThrow(/"other"/);
		expect(state()).toEqual(before);
	});

	it("removes a package that was not installed before when its first install fails", async () => {
		rmSync(pkgDir, { recursive: true, force: true });
		vi.spyOn(npmOps, "runNpmCommand").mockImplementation(async () => {
			fakeInstall({ name: "example", version: "2.0.0", nycode: { skills: ["skills/missing"] } }, {});
		});

		await expect(packageManager.install("npm:example")).rejects.toThrow(/skills entry/);

		expect(existsSync(pkgDir)).toBe(false);
		expect(readFileSync(join(npmRoot, "package.json"), "utf-8")).toBe(PREVIOUS_PACKAGE_JSON);
	});

	it("keeps the new install and removes the backups when everything is in place", async () => {
		vi.spyOn(npmOps, "runNpmCommand").mockImplementation(async () => {
			fakeInstall(
				{
					name: "example",
					version: "2.0.0",
					nycode: { extensions: ["extensions/index.ts"], themes: ["themes/*.json"] },
				},
				{ "extensions/index.ts": "export default () => 2;" },
			);
		});

		await packageManager.install("npm:example@2.0.0");

		expect(JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf-8")).version).toBe("2.0.0");
		expect(existsSync(join(pkgDir, "old-only.txt"))).toBe(false);
		expect(backups()).toEqual([]);
	});
});
