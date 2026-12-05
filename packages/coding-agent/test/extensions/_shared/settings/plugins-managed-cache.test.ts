// Regression test for S02G3R0-001: installedPlugins() memoization fingerprint must cover
// managed-settings.json and managed-settings.d/*.json so enterprise force-enable/disable
// edits take effect immediately without touching user settings or the plugin cache tree.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setManagedSettingsPath } from "../../../../src/extensions/_shared/settings/managed-settings.ts";
import { installedPlugins, resetInstalledPluginsCache } from "../../../../src/extensions/_shared/settings/plugins.ts";

describe("installedPlugins managed-settings cache invalidation (S02G3R0-001)", () => {
	const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
	let tmp: string;
	let agentDir: string;
	let managedFile: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "plugins-managed-cache-"));
		agentDir = join(tmp, "agent");
		managedFile = join(tmp, "managed", "managed-settings.json");
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;
		setManagedSettingsPath(managedFile);
		resetInstalledPluginsCache();

		const manifestPath = join(agentDir, "plugins", "cache", "mk", "plug", "1.0.0", ".claude-plugin", "plugin.json");
		mkdirSync(join(manifestPath, ".."), { recursive: true });
		writeFileSync(manifestPath, JSON.stringify({ name: "plug" }));
	});

	afterEach(() => {
		setManagedSettingsPath(undefined);
		resetInstalledPluginsCache();
		if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
		else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
		rmSync(tmp, { recursive: true, force: true });
	});

	it("invalidates the memo when managed-settings.json disables or re-enables a plugin", () => {
		expect(installedPlugins(tmp).map((p) => p.enablementKeys.qualified)).toEqual(["plug@mk"]);

		mkdirSync(join(managedFile, ".."), { recursive: true });
		writeFileSync(managedFile, JSON.stringify({ enabledPlugins: { "plug@mk": false } }));
		expect(installedPlugins(tmp)).toEqual([]);

		writeFileSync(managedFile, JSON.stringify({ enabledPlugins: { "plug@mk": true } }));
		expect(installedPlugins(tmp).map((p) => p.enablementKeys.qualified)).toEqual(["plug@mk"]);
	});

	it("invalidates the memo when a managed-settings.d drop-in changes plugin enablement", () => {
		expect(installedPlugins(tmp).map((p) => p.enablementKeys.qualified)).toEqual(["plug@mk"]);

		const dropInDir = join(tmp, "managed", "managed-settings.d");
		mkdirSync(dropInDir, { recursive: true });
		const dropIn = join(dropInDir, "10-policy.json");
		writeFileSync(dropIn, JSON.stringify({ enabledPlugins: { "plug@mk": false } }));
		expect(installedPlugins(tmp)).toEqual([]);

		writeFileSync(dropIn, JSON.stringify({ enabledPlugins: { "plug@mk": true } }));
		expect(installedPlugins(tmp).map((p) => p.enablementKeys.qualified)).toEqual(["plug@mk"]);
	});
});
