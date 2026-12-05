import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultPackageManager } from "../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";

describe("DefaultPackageManager encapsulation (ADR-0038)", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `nycode-pm-encap-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("keeps all internal state in private fields with zero enumerable properties and exact public prototype", () => {
		const pm = new DefaultPackageManager({
			cwd: tempDir,
			agentDir,
			settingsManager: SettingsManager.inMemory(),
		});

		expect(Object.keys(pm)).toEqual([]);
		expect(Object.getOwnPropertyNames(pm)).toEqual([]);

		const protoMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(pm))
			.filter((name) => name !== "constructor")
			.sort();
		expect(protoMethods).toEqual([
			"addSourceToSettings",
			"checkForAvailableUpdates",
			"getInstalledPath",
			"install",
			"installAndPersist",
			"listConfiguredPackages",
			"remove",
			"removeAndPersist",
			"removeSourceFromSettings",
			"resolve",
			"resolveExtensionSources",
			"setProgressCallback",
			"update",
		]);
	});
});
