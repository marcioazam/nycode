import { setKeybindings } from "@nycode/tui";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../../src/core/keybindings/keybindings.ts";
import {
	type SettingsCallbacks,
	type SettingsConfig,
	SettingsSelectorComponent,
} from "../../../../../../src/modes/interactive/components/settings/settings-selector.ts";
import { initTheme } from "../../../../../../src/modes/interactive/theme/theme.ts";
import { createHarness, type Harness } from "../../../../../suite/harness.ts";

// Model ids come from catalogs and custom provider configuration; an OSC 52 sequence would write the clipboard.
const OSC52 = "\x1b]52;c;ZXZpbA==\x07";

describe("SettingsSelectorComponent model labels", () => {
	let harness: Harness | undefined;
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});
	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("drops terminal sequences from model ids in the per-model thinking picker", async () => {
		harness = await createHarness({ models: [{ id: `model${OSC52}`, reasoning: true }] });
		const model = harness.getModel(`model${OSC52}`);
		if (!model) throw new Error("the harness registers the model");
		const config = {
			defaultModel: `${model.provider}/${model.id}`,
			availableDefaultModels: [model],
			thinkingLevel: "high",
			modelThinkingLevels: {},
		} as unknown as SettingsConfig;
		const callbacks = { onCancel: () => {} } as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();

		list.selectItem("model-thinking");
		list.handleInput("\r");
		const out = list.render(120).join("\n");

		expect(out).not.toContain("\x1b]52");
		expect(out).toContain("model");
	});
});
