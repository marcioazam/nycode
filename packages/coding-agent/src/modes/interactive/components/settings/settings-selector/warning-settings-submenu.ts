import { Container, type SettingItem, SettingsList } from "@nycode/tui";
import type { NoticeSettings, WarningSettings } from "../../../../../core/settings/settings-manager.ts";
import { getSettingsListTheme } from "../../../theme/theme.ts";

export interface ToggleSetting<K extends string> {
	key: K;
	label: string;
	description: string;
}

export const WARNING_TOGGLES: readonly ToggleSetting<keyof WarningSettings>[] = [
	{
		key: "anthropicExtraUsage",
		label: "Anthropic extra usage",
		description: "Warn when Anthropic subscription auth may use paid extra usage",
	},
];

export const NOTICE_TOGGLES: readonly ToggleSetting<keyof NoticeSettings>[] = [
	{
		key: "cacheMisses",
		label: "Cache misses",
		description: "Show a notice when a response re-bills a significant part of the prompt cache",
	},
	{
		key: "cacheWarming",
		label: "Cache warming",
		description: "Show the cost of cache warming requests",
	},
	{
		key: "compactionCosts",
		label: "Compaction costs",
		description: "Show the cost of compactions and branch summaries",
	},
	{
		key: "reasoningDrops",
		label: "Reasoning drops",
		description: "Show a notice when a provider drops reasoning items from a request",
	},
];

/**
 * A submenu of true/false settings that are stored together in one settings object, such as `warnings` or `notices`.
 */
export class ToggleSettingsSubmenu<K extends string> extends Container {
	private settingsList: SettingsList;

	constructor(
		toggles: readonly ToggleSetting<K>[],
		values: Partial<Record<K, boolean>>,
		defaults: Record<K, boolean>,
		onChange: (key: K, value: boolean) => void,
		onCancel: () => void,
	) {
		super();

		const keyById = new Map<string, K>(toggles.map((toggle) => [toggle.key, toggle.key]));
		const items: SettingItem[] = toggles.map((toggle) => ({
			id: toggle.key,
			label: toggle.label,
			description: toggle.description,
			currentValue: (values[toggle.key] ?? defaults[toggle.key]) ? "true" : "false",
			values: ["true", "false"],
		}));

		this.settingsList = new SettingsList(
			items,
			Math.min(items.length, 10),
			getSettingsListTheme(),
			(id, newValue) => {
				const key = keyById.get(id);
				if (key !== undefined) onChange(key, newValue === "true");
			},
			onCancel,
		);

		this.addChild(this.settingsList);
	}

	handleInput(data: string): void {
		this.settingsList.handleInput(data);
	}
}
