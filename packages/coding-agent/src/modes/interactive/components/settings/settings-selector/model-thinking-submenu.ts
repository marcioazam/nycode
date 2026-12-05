import type { ThinkingLevel } from "@nycode/agent-core";
import { type Api, getSupportedThinkingLevels, type Model } from "@nycode/ai";
import type { SelectItem } from "@nycode/tui";
import { sanitizeDisplayLine } from "../../../mode-ui/display-text/sanitize-display-text.ts";
import { theme } from "../../../theme/instance/theme-instance.ts";
import { isThinkingLevel, THINKING_LEVEL_DESCRIPTIONS } from "../../model-selectors/thinking-levels.ts";
import { SteppedSubmenu, type SteppedSubmenuStep } from "../settings-submenu.ts";

const MODEL_PICKER_LAYOUT = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 46 };
const CLEAR_OVERRIDE_VALUE = "__clear__";

// The model step always runs first, so later steps and the result carry its key; "" finds no model.
const modelKey = (selections: Record<string, string>): string => selections.model ?? "";

export function modelSettingKey(model: Model<Api>): string {
	return `${model.provider}/${model.id}`;
}

// Model ids and providers come from catalogs and custom provider configuration: no terminal sequence may pass.
function modelDisplayLabel(model: Model<Api>): string {
	return sanitizeDisplayLine(`${model.id} [${model.provider}]`);
}

function modelItemLabel(model: Model<Api>): string {
	return `${sanitizeDisplayLine(model.id)} ${theme.fg("muted", `[${sanitizeDisplayLine(model.provider)}]`)}`;
}

export function modelThinkingOverridesSummary(overrides: Record<string, ThinkingLevel>): string {
	const count = Object.keys(overrides).length;
	if (count === 0) return "none";
	return `${count} configured`;
}

export interface ModelThinkingSubmenuOptions {
	models: readonly Model<Api>[];
	currentModelKey: string | undefined;
	defaultModelKey: string | undefined;
	globalThinkingLevel: ThinkingLevel;
	/** The overrides by model key; the submenu updates it as the user changes them. */
	overrides: Record<string, ThinkingLevel>;
	onChange: (provider: string, modelId: string, level: ThinkingLevel) => void;
	onRemove: (provider: string, modelId: string) => void;
	done: (summary: string) => void;
}

/** "Default thinking level per model": pick a model, then its level or clear its override; loops until closed. */
export function createModelThinkingSubmenu(options: ModelThinkingSubmenuOptions): SteppedSubmenu {
	const { overrides } = options;
	const modelByKey = new Map(options.models.map((model) => [modelSettingKey(model), model]));
	const steps: SteppedSubmenuStep[] = [
		{
			key: "model",
			title: "Per-Model Thinking Level",
			description: "Select a model to configure",
			options: () => {
				const sorted = [...options.models].sort((a, b) => {
					const aKey = modelSettingKey(a);
					const bKey = modelSettingKey(b);
					if (aKey === options.currentModelKey) return -1;
					if (bKey === options.currentModelKey) return 1;
					if (aKey === options.defaultModelKey) return -1;
					if (bKey === options.defaultModelKey) return 1;
					return a.provider.localeCompare(b.provider);
				});
				const items: SelectItem[] = sorted.map((model) => {
					const key = modelSettingKey(model);
					const override = overrides[key];
					return {
						value: key,
						label: modelItemLabel(model),
						...(override === undefined ? {} : { description: override }),
					};
				});
				if (items.length === 0) {
					items.push({
						value: "__none__",
						label: "No models available",
						description: "Log in to a provider or configure an API key first",
					});
				}
				return items;
			},
			canSelect: (value) => value !== "__none__",
			preselect: () => options.currentModelKey ?? options.defaultModelKey,
			searchable: true,
			layout: MODEL_PICKER_LAYOUT,
		},
		{
			key: "level",
			title: (ctx) => {
				const m = modelByKey.get(modelKey(ctx));
				return `Thinking Level for ${m ? modelDisplayLabel(m) : sanitizeDisplayLine(modelKey(ctx))}`;
			},
			description: "Select default thinking level for this model",
			options: (ctx) => {
				const model = modelByKey.get(modelKey(ctx));
				if (!model) return [];
				const levels: ThinkingLevel[] = model.reasoning ? getSupportedThinkingLevels(model) : ["off"];
				const activeLevel = overrides[modelKey(ctx)];
				const items: SelectItem[] = levels.map((level) => ({
					value: level,
					label: `${level === activeLevel ? "✓ " : "  "}${level}`,
					description: THINKING_LEVEL_DESCRIPTIONS[level],
				}));
				if (activeLevel !== undefined) {
					items.push({
						value: CLEAR_OVERRIDE_VALUE,
						label: "  (clear override)",
						description: `Revert to global default (${options.globalThinkingLevel})`,
					});
				}
				return items;
			},
			preselect: (ctx) => overrides[modelKey(ctx)],
		},
	];

	return new SteppedSubmenu(
		steps,
		(selections) => {
			const model = modelByKey.get(modelKey(selections));
			if (!model) return;
			if (selections.level === CLEAR_OVERRIDE_VALUE) {
				options.onRemove(model.provider, model.id);
				delete overrides[modelKey(selections)];
			} else if (selections.level !== undefined && isThinkingLevel(selections.level)) {
				options.onChange(model.provider, model.id, selections.level);
				overrides[modelKey(selections)] = selections.level;
			}
		},
		() => {
			options.done(modelThinkingOverridesSummary(overrides));
		},
		{ loop: true },
	);
}
