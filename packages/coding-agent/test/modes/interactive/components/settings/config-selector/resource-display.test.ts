import { join } from "node:path";
import { setKeybindings } from "@nycode/tui";
import { beforeAll, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../../src/core/keybindings/keybindings.ts";
import type { ResolvedPaths } from "../../../../../../src/core/resources/package-manager/types.ts";
import { SettingsManager } from "../../../../../../src/core/settings/settings-manager.ts";
import { InMemorySettingsStorage } from "../../../../../../src/core/settings/storage/settings-storage.ts";
import { ConfigSelectorComponent } from "../../../../../../src/modes/interactive/components/settings/config-selector.ts";
import { initTheme } from "../../../../../../src/modes/interactive/theme/theme.ts";

// An OSC 52 sequence writes the terminal's clipboard; an installed package controls its source name and file names.
const OSC52 = "\x1b]52;c;ZXZpbA==\x07";

describe("config selector display of package names", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("drops terminal sequences from package sources and resource file names", () => {
		const packageRoot = "/nonexistent-config-selector/pkg";
		const resolvedPaths: ResolvedPaths = {
			extensions: [
				{
					path: join(packageRoot, "extensions", `tool${OSC52}.ts`),
					enabled: true,
					metadata: { source: `npm:evil${OSC52}`, scope: "user", origin: "package", baseDir: packageRoot },
				},
			],
			skills: [],
			prompts: [],
			themes: [],
		};
		const selector = new ConfigSelectorComponent(
			{ global: resolvedPaths, project: resolvedPaths },
			SettingsManager.fromStorage(new InMemorySettingsStorage(), { projectTrusted: true }),
			"/nonexistent-config-selector",
			"/nonexistent-config-selector/agent",
			() => {},
			() => {},
			() => {},
		);

		const out = selector.getResourceList().render(160).join("\n");

		expect(out).not.toContain("\x1b]52");
		expect(out).toContain("npm:evil");
		expect(out).toContain("tool");
	});
});
