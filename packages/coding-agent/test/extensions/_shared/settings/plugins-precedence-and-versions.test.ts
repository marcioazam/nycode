// Regression tests for S02G3R0-002 (pluginStates vs pluginEnabled split-key precedence)
// and S02G3R0-003 (versionDir fallback ordering for commit-sha directories).
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveCliSettings, setCliSettingsReader } from "../../../../src/extensions/_shared/settings/cli-settings.ts";
import { setManagedSettingsPath } from "../../../../src/extensions/_shared/settings/managed-settings.ts";
import {
	installedPlugins,
	pluginStates,
	resetInstalledPluginsCache,
	substitutePluginVars,
} from "../../../../src/extensions/_shared/settings/plugins.ts";

describe("plugins split-key precedence (S02G3R0-002) and sha version fallback (S02G3R0-003)", () => {
	const savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
	let tmp: string;
	let agentDir: string;
	let managedFile: string;

	const writeJson = (file: string, data: unknown): void => {
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, JSON.stringify(data));
	};

	const addCachedPlugin = (marketplace: string, plugin: string, version: string, manifest: unknown = {}): string => {
		const versionRoot = join(agentDir, "plugins", "cache", marketplace, plugin, version);
		writeJson(join(versionRoot, ".claude-plugin", "plugin.json"), manifest);
		return versionRoot;
	};

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "plugins-l2a-"));
		agentDir = join(tmp, "agent");
		managedFile = join(tmp, "managed", "managed-settings.json");
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;
		setManagedSettingsPath(managedFile);
		setCliSettingsReader(undefined);
		resetInstalledPluginsCache();
	});

	afterEach(() => {
		setCliSettingsReader(undefined);
		setManagedSettingsPath(undefined);
		resetInstalledPluginsCache();
		if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
		else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
		rmSync(tmp, { recursive: true, force: true });
	});

	describe("S02G3R0-002: pluginStates matches pluginEnabled when qualified and bare keys are split across user and flag", () => {
		it("reports enabled=true/user when user sets qualified=true and --settings sets bare=false", () => {
			addCachedPlugin("mk", "plug", "1.0.0");
			writeJson(join(agentDir, "settings.json"), { enabledPlugins: { "plug@mk": true } });
			const flagFile = join(tmp, "flag-settings.json");
			writeJson(flagFile, { enabledPlugins: { plug: false } });
			const cli = resolveCliSettings({ settings: flagFile }, tmp, managedFile);
			setCliSettingsReader(() => cli);

			expect(installedPlugins(tmp).map((p) => p.enablementKeys.qualified)).toEqual(["plug@mk"]);
			expect(pluginStates()).toEqual([{ qualified: "plug@mk", enabled: true, decidedBy: "user" }]);
		});

		it("reports enabled=false/user when user sets qualified=false and --settings sets bare=true", () => {
			addCachedPlugin("mk", "plug", "1.0.0");
			writeJson(join(agentDir, "settings.json"), { enabledPlugins: { "plug@mk": false } });
			const flagFile = join(tmp, "flag-settings.json");
			writeJson(flagFile, { enabledPlugins: { plug: true } });
			const cli = resolveCliSettings({ settings: flagFile }, tmp, managedFile);
			setCliSettingsReader(() => cli);

			expect(installedPlugins(tmp)).toEqual([]);
			expect(pluginStates()).toEqual([{ qualified: "plug@mk", enabled: false, decidedBy: "user" }]);
		});

		it("reports decidedBy=flag when --settings overrides the same key or sets the qualified key", () => {
			addCachedPlugin("mk", "plug", "1.0.0");
			writeJson(join(agentDir, "settings.json"), { enabledPlugins: { plug: true } });
			const flagFile = join(tmp, "flag-settings.json");
			writeJson(flagFile, { enabledPlugins: { "plug@mk": false } });
			const cli = resolveCliSettings({ settings: flagFile }, tmp, managedFile);
			setCliSettingsReader(() => cli);

			expect(installedPlugins(tmp)).toEqual([]);
			expect(pluginStates()).toEqual([{ qualified: "plug@mk", enabled: false, decidedBy: "flag" }]);
		});
	});

	describe("S02G3R0-003: versionDir fallback does not let commit shas beat semver or depend on readdir order", () => {
		it("prefers semver 1.5.0 over a commit sha 9abc123 starting with a larger digit", () => {
			addCachedPlugin("mk", "plug", "9abc123", { name: "plug" });
			const semverRoot = addCachedPlugin("mk", "plug", "1.5.0", { name: "plug" });

			const plugins = installedPlugins(tmp);
			expect(plugins).toHaveLength(1);
			expect(plugins[0]?.root).toBe(semverRoot);
		});

		it("picks the most recently modified directory when versions are pure commit shas", () => {
			const first = addCachedPlugin("mk", "plug", "aa11bb", { name: "plug" });
			const second = addCachedPlugin("mk", "plug", "cc22dd", { name: "plug" });

			// Make aa11bb strictly newer than cc22dd (opposite of lexicographical order).
			utimesSync(second, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
			utimesSync(first, new Date(1_700_000_100_000), new Date(1_700_000_100_000));
			resetInstalledPluginsCache();
			expect(installedPlugins(tmp)[0]?.root).toBe(first);

			// Flip mtimes so cc22dd is now strictly newer.
			utimesSync(second, new Date(1_700_000_200_000), new Date(1_700_000_200_000));
			resetInstalledPluginsCache();
			expect(installedPlugins(tmp)[0]?.root).toBe(second);
		});

		it("preserves semver precedence (1.10.0 > 1.9.0, 10.0.0 > v2.0.0, release > prerelease)", () => {
			addCachedPlugin("mk", "a", "1.9.0", { name: "a" });
			const aNew = addCachedPlugin("mk", "a", "1.10.0", { name: "a" });
			addCachedPlugin("mk", "b", "v2.0.0", { name: "b" });
			const bNew = addCachedPlugin("mk", "b", "10.0.0", { name: "b" });
			addCachedPlugin("mk", "c", "1.0.0-beta.1", { name: "c" });
			const cNew = addCachedPlugin("mk", "c", "1.0.0", { name: "c" });

			const byName = new Map(installedPlugins(tmp).map((p) => [p.name, p.root]));
			expect(byName.get("a")).toBe(aNew);
			expect(byName.get("b")).toBe(bNew);
			expect(byName.get("c")).toBe(cNew);
		});
	});

	describe("prototype-property safety in pluginConfigs and substitutePluginVars", () => {
		it(`does not leak Object.prototype properties through \${user_config.toString} or mutate prototypes`, () => {
			addCachedPlugin("mk", "plug", "1.0.0", { name: "plug" });
			writeJson(join(agentDir, "settings.json"), {
				enabledPlugins: { "plug@mk": true },
				pluginConfigs: {
					"plug@mk": { options: { token: "abc" } },
					toString: { options: { evil: "1" } },
				},
			});
			const plugins = installedPlugins(tmp);
			expect(plugins).toHaveLength(1);
			const plugin = plugins[0];
			expect(plugin).toBeDefined();
			if (plugin !== undefined) {
				expect(
					substitutePluginVars(
						`\${user_config.token}:\${user_config.toString}:\${user_config.constructor}`,
						plugin,
					),
				).toBe("abc::");
			}
			expect((Object.prototype.toString as unknown as Record<string, unknown>).evil).toBeUndefined();
		});
	});
});
