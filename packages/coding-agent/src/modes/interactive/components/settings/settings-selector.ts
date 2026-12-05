import type { ThinkingLevel } from "@nycode/agent-core";
import type { Api, Model, Transport } from "@nycode/ai";
import { Container, getCapabilities, type ScrollViewScrollbar, SettingsList, type WheelScrollLines } from "@nycode/tui";
import { formatHttpIdleTimeoutMs, HTTP_IDLE_TIMEOUT_CHOICES } from "../../../../core/http/http-dispatcher.ts";
import { SETTINGS_DEFAULTS } from "../../../../core/settings/settings-defaults.ts";
import {
	CACHE_WARMING_MODES,
	type CacheWarmingMode,
	type DefaultProjectTrust,
	type FullscreenExitOutput,
	type MermaidRenderingMode,
	type NoticeSettings,
	type QuietStartup,
	type SessionShareDestination,
	type TuiMode,
	type WarningSettings,
} from "../../../../core/settings/settings-manager.ts";
import type { TerminalTheme } from "../../theme/terminal/terminal-colors.ts";
import { getSettingsListTheme } from "../../theme/theme.ts";
import { DynamicBorder } from "../widgets/dynamic-border.ts";
import { keyDisplayText } from "../widgets/keybinding-hints.ts";
import {
	createModelThinkingSubmenu,
	modelSettingKey,
	modelThinkingOverridesSummary,
} from "./settings-selector/model-thinking-submenu.ts";
import { choice, labeledChoice, numberChoice, type SettingEntry, toggle } from "./settings-selector/setting-entries.ts";
import { ThemeSubmenu } from "./settings-selector/theme-submenu.ts";
import {
	NOTICE_TOGGLES,
	ToggleSettingsSubmenu,
	WARNING_TOGGLES,
} from "./settings-selector/warning-settings-submenu.ts";

const DEFAULT_PROJECT_TRUST_LABELS: Record<DefaultProjectTrust, string> = {
	ask: "Ask",
	always: "Always trust",
	never: "Never trust",
};
const DEFAULT_PROJECT_TRUSTS = ["ask", "always", "never"] as const satisfies readonly DefaultProjectTrust[];
const DEFAULT_PROJECT_TRUST_OPTIONS = DEFAULT_PROJECT_TRUSTS.map((value) => ({
	label: DEFAULT_PROJECT_TRUST_LABELS[value],
	value,
}));

export interface SettingsConfig {
	autoCompact: boolean;
	defaultModel: string;
	currentModel?: Model<Api>;
	availableDefaultModels: readonly Model<Api>[];
	showImages: boolean;
	imageWidthCells: number;
	autoResizeImages: boolean;
	blockImages: boolean;
	enableSkillCommands: boolean;
	steeringMode: "all" | "one-at-a-time";
	followUpMode: "all" | "one-at-a-time";
	transport: Transport;
	sessionShareDestination: SessionShareDestination;
	httpIdleTimeoutMs: number;
	cacheWarmingMode: CacheWarmingMode;
	thinkingLevel: ThinkingLevel;
	availableThinkingLevels: ThinkingLevel[];
	modelThinkingLevels: Record<string, ThinkingLevel>;
	currentTheme: string;
	terminalTheme: TerminalTheme;
	availableThemes: string[];
	hideThinkingBlock: boolean;
	mermaidRenderingMode: MermaidRenderingMode;
	collapseChangelog: boolean;
	doubleEscapeAction: "fork" | "tree" | "none";
	treeFilterMode: "default" | "no-tools" | "user-only" | "labeled-only" | "all";
	showHardwareCursor: boolean;
	editorPaddingX: number;
	outputPad: 0 | 1;
	autocompleteMaxVisible: number;
	quietStartup: QuietStartup;
	defaultProjectTrust: DefaultProjectTrust;
	clearOnShrink: boolean;
	showTerminalProgress: boolean;
	tuiMode: TuiMode;
	fullscreenExitOutput: FullscreenExitOutput;
	fullscreenScrollbar: ScrollViewScrollbar;
	fullscreenCopyOnSelect: boolean;
	fullscreenWheelScrollLines: WheelScrollLines;
	warnings: WarningSettings;
	notices: NoticeSettings;
}

export interface SettingsCallbacks {
	onAutoCompactChange: (enabled: boolean) => void;
	onShowImagesChange: (enabled: boolean) => void;
	onImageWidthCellsChange: (width: number) => void;
	onAutoResizeImagesChange: (enabled: boolean) => void;
	onBlockImagesChange: (blocked: boolean) => void;
	onEnableSkillCommandsChange: (enabled: boolean) => void;
	onSteeringModeChange: (mode: "all" | "one-at-a-time") => void;
	onFollowUpModeChange: (mode: "all" | "one-at-a-time") => void;
	onTransportChange: (transport: Transport) => void;
	onSessionShareDestinationChange: (destination: SessionShareDestination) => void;
	onHttpIdleTimeoutMsChange: (timeoutMs: number) => void;
	onCacheWarmingModeChange: (mode: CacheWarmingMode) => void;
	onModelThinkingLevelChange: (provider: string, modelId: string, level: ThinkingLevel) => void;
	onModelThinkingLevelRemove: (provider: string, modelId: string) => void;
	onThemeChange: (theme: string) => void;
	onThemePreview?: (theme: string) => void;
	onHideThinkingBlockChange: (hidden: boolean) => void;
	onMermaidRenderingModeChange: (mode: MermaidRenderingMode) => void;
	onCollapseChangelogChange: (collapsed: boolean) => void;
	onDoubleEscapeActionChange: (action: "fork" | "tree" | "none") => void;
	onTreeFilterModeChange: (mode: "default" | "no-tools" | "user-only" | "labeled-only" | "all") => void;
	onShowHardwareCursorChange: (enabled: boolean) => void;
	onEditorPaddingXChange: (padding: number) => void;
	onOutputPadChange: (padding: 0 | 1) => void;
	onAutocompleteMaxVisibleChange: (maxVisible: number) => void;
	onQuietStartupChange: (quiet: QuietStartup) => void;
	onDefaultProjectTrustChange: (defaultProjectTrust: DefaultProjectTrust) => void;
	onClearOnShrinkChange: (enabled: boolean) => void;
	onShowTerminalProgressChange: (enabled: boolean) => void;
	onTuiModeChange: (mode: TuiMode) => void;
	onFullscreenExitOutputChange: (output: FullscreenExitOutput) => void;
	onFullscreenScrollbarChange: (mode: ScrollViewScrollbar) => void;
	onFullscreenCopyOnSelectChange: (enabled: boolean) => void;
	onFullscreenWheelScrollLinesChange: (lines: WheelScrollLines) => void;
	onWarningsChange: (warnings: WarningSettings) => void;
	onNoticeChange: (key: keyof NoticeSettings, shown: boolean) => void;
	onCancel: () => void;
}

/** Main settings selector component. */
export class SettingsSelectorComponent extends Container {
	private settingsList: SettingsList;

	constructor(config: SettingsConfig, callbacks: SettingsCallbacks) {
		super();

		const supportsImages = getCapabilities().images;
		const followUpKey = keyDisplayText("app.message.followUp");
		const cycleThinkingKey = keyDisplayText("app.thinking.cycle");
		let currentWarnings = { ...config.warnings };
		let currentNotices = { ...config.notices };
		const currentModelThinkingLevels = { ...config.modelThinkingLevels };
		const defaultModelKeys = new Set(config.availableDefaultModels.map(modelSettingKey));
		const currentDefaultModelKey = defaultModelKeys.has(config.defaultModel) ? config.defaultModel : undefined;
		const currentModelKey = config.currentModel ? modelSettingKey(config.currentModel) : undefined;
		const wheelLines = [...new Set([1, 2, 3, 5, 10, config.fullscreenWheelScrollLines])]
			.filter((lines) => lines !== "auto")
			.sort((a, b) => a - b);

		// Display order: auto-compact, the image and editor rows, then the behavior, fullscreen and theme rows.
		const entries: SettingEntry[] = [
			toggle(
				{
					id: "autocompact",
					label: "Auto-compact",
					description: "Automatically compact context when it gets too large",
				},
				config.autoCompact,
				callbacks.onAutoCompactChange,
			),
			...(supportsImages
				? [
						toggle(
							{ id: "show-images", label: "Show images", description: "Render images inline in terminal" },
							config.showImages,
							callbacks.onShowImagesChange,
						),
						numberChoice(
							{
								id: "image-width-cells",
								label: "Image width",
								description: "Preferred inline image width in terminal cells",
							},
							config.imageWidthCells,
							[60, 80, 120],
							callbacks.onImageWidthCellsChange,
						),
					]
				: []),
			toggle(
				{
					id: "auto-resize-images",
					label: "Auto-resize images",
					description: "Resize large images to 2000x2000 max for better model compatibility",
				},
				config.autoResizeImages,
				callbacks.onAutoResizeImagesChange,
			),
			toggle(
				{
					id: "block-images",
					label: "Block images",
					description: "Prevent images from being sent to LLM providers",
				},
				config.blockImages,
				callbacks.onBlockImagesChange,
			),
			toggle(
				{ id: "skill-commands", label: "Skill commands", description: "Register skills as /skill:name commands" },
				config.enableSkillCommands,
				callbacks.onEnableSkillCommandsChange,
			),
			toggle(
				{
					id: "show-hardware-cursor",
					label: "Show hardware cursor",
					description: "Use the terminal cursor instead of Nycode's drawn cursor",
				},
				config.showHardwareCursor,
				callbacks.onShowHardwareCursorChange,
			),
			numberChoice(
				{ id: "editor-padding", label: "Editor padding", description: "Horizontal padding for input editor (0-3)" },
				config.editorPaddingX,
				[0, 1, 2, 3],
				callbacks.onEditorPaddingXChange,
			),
			numberChoice(
				{
					id: "output-padding",
					label: "Output padding",
					description: "Horizontal padding for messages, tool output, and command output",
				},
				config.outputPad,
				[0, 1] as const,
				callbacks.onOutputPadChange,
			),
			numberChoice(
				{
					id: "autocomplete-max-visible",
					label: "Autocomplete max items",
					description: "Max visible items in autocomplete dropdown (3-20)",
				},
				config.autocompleteMaxVisible,
				[3, 5, 7, 10, 15, 20],
				callbacks.onAutocompleteMaxVisibleChange,
			),
			toggle(
				{
					id: "clear-on-shrink",
					label: "Clear on shrink",
					description: "Clear empty rows when content shrinks (may cause flicker)",
				},
				config.clearOnShrink,
				callbacks.onClearOnShrinkChange,
			),
			toggle(
				{
					id: "terminal-progress",
					label: "Terminal progress",
					description: "Show OSC 9;4 progress indicators in the terminal tab bar",
				},
				config.showTerminalProgress,
				callbacks.onShowTerminalProgressChange,
			),
			choice(
				{
					id: "steering-mode",
					label: "Steering mode",
					description:
						"Enter while streaming queues steering messages. 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.",
				},
				config.steeringMode,
				["one-at-a-time", "all"],
				callbacks.onSteeringModeChange,
			),
			choice(
				{
					id: "follow-up-mode",
					label: "Follow-up mode",
					description: `${followUpKey} queues follow-up messages until agent stops. 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.`,
				},
				config.followUpMode,
				["one-at-a-time", "all"],
				callbacks.onFollowUpModeChange,
			),
			choice(
				{
					id: "transport",
					label: "Transport",
					description: "Preferred transport for providers that support multiple transports",
				},
				config.transport,
				["sse", "websocket", "websocket-cached", "auto"],
				callbacks.onTransportChange,
			),
			choice(
				{
					id: "share-destination",
					label: "Session share destination",
					description:
						"Where to upload sessions with /share (auto prefers Radius when authenticated, otherwise GitHub Gist)",
				},
				config.sessionShareDestination,
				["auto", "gist", "radius"],
				callbacks.onSessionShareDestinationChange,
			),
			labeledChoice(
				{
					id: "http-idle-timeout",
					label: "HTTP idle timeout",
					description:
						"Maximum idle gap while waiting for HTTP headers or body chunks. Disable for local models that pause longer than five minutes.",
				},
				formatHttpIdleTimeoutMs(config.httpIdleTimeoutMs),
				HTTP_IDLE_TIMEOUT_CHOICES.map((item) => ({ label: item.label, value: item.timeoutMs })),
				callbacks.onHttpIdleTimeoutMsChange,
			),
			choice(
				{
					id: "cache-warming-mode",
					label: "Cache warming",
					description:
						"off; streaming while the agent runs; idle also between runs while continuation stays profitable",
				},
				config.cacheWarmingMode,
				CACHE_WARMING_MODES,
				callbacks.onCacheWarmingModeChange,
			),
			toggle(
				{ id: "hide-thinking", label: "Hide thinking", description: "Hide thinking blocks in assistant responses" },
				config.hideThinkingBlock,
				callbacks.onHideThinkingBlockChange,
			),
			choice(
				{
					id: "mermaid-rendering",
					label: "Mermaid diagrams",
					description: "Render Mermaid code blocks as Unicode diagrams",
				},
				config.mermaidRenderingMode,
				["off", "final", "streaming"],
				callbacks.onMermaidRenderingModeChange,
			),
			toggle(
				{
					id: "collapse-changelog",
					label: "Collapse changelog",
					description: "Show condensed changelog after updates",
				},
				config.collapseChangelog,
				callbacks.onCollapseChangelogChange,
			),
			labeledChoice<QuietStartup>(
				{
					id: "quiet-startup",
					label: "Quiet startup",
					description: "Disable verbose printing at startup (header: keep only the startup header)",
				},
				String(config.quietStartup),
				[
					{ label: "true", value: true },
					{ label: "header", value: "header" },
					{ label: "false", value: false },
				],
				callbacks.onQuietStartupChange,
			),
			labeledChoice(
				{
					id: "default-project-trust",
					label: "Default project trust",
					description: "Fallback behavior when no extension or saved trust decision decides project trust",
				},
				DEFAULT_PROJECT_TRUST_LABELS[config.defaultProjectTrust],
				DEFAULT_PROJECT_TRUST_OPTIONS,
				callbacks.onDefaultProjectTrustChange,
			),
			choice(
				{
					id: "double-escape-action",
					label: "Double-escape action",
					description: "Action when pressing Escape twice with empty editor",
				},
				config.doubleEscapeAction,
				["tree", "fork", "none"],
				callbacks.onDoubleEscapeActionChange,
			),
			choice(
				{ id: "tree-filter-mode", label: "Tree filter mode", description: "Default filter when opening /tree" },
				config.treeFilterMode,
				["default", "no-tools", "user-only", "labeled-only", "all"],
				callbacks.onTreeFilterModeChange,
			),
			{
				item: {
					id: "warnings",
					label: "Warnings",
					description: "Enable or disable individual warnings",
					currentValue: "configure",
					submenu: (_currentValue, done) =>
						new ToggleSettingsSubmenu(
							WARNING_TOGGLES,
							currentWarnings,
							SETTINGS_DEFAULTS.warnings,
							(key, value) => {
								currentWarnings = { ...currentWarnings, [key]: value };
								callbacks.onWarningsChange(currentWarnings);
							},
							() => done(),
						),
				},
			},
			{
				item: {
					id: "notices",
					label: "Notices",
					description: "Notices about cache misses, cache warming, compaction costs and dropped reasoning",
					currentValue: "configure",
					submenu: (_currentValue, done) =>
						new ToggleSettingsSubmenu(
							NOTICE_TOGGLES,
							currentNotices,
							SETTINGS_DEFAULTS.notices,
							(key, shown) => {
								currentNotices = { ...currentNotices, [key]: shown };
								callbacks.onNoticeChange(key, shown);
							},
							() => done(),
						),
				},
			},
			{
				item: {
					id: "model-thinking",
					label: "Default thinking level per model",
					description: `Override the default thinking level for specific models. ${cycleThinkingKey} cycles in-session.`,
					currentValue: modelThinkingOverridesSummary(currentModelThinkingLevels),
					submenu: (_currentValue, done) =>
						createModelThinkingSubmenu({
							models: config.availableDefaultModels,
							currentModelKey,
							defaultModelKey: currentDefaultModelKey,
							globalThinkingLevel: config.thinkingLevel,
							overrides: currentModelThinkingLevels,
							onChange: callbacks.onModelThinkingLevelChange,
							onRemove: callbacks.onModelThinkingLevelRemove,
							done,
						}),
				},
			},
			choice(
				{
					id: "tui-mode",
					label: "TUI mode",
					description: "Interface layout; regular mode uses the terminal's normal scrollback",
				},
				config.tuiMode,
				["regular", "fullscreen"],
				callbacks.onTuiModeChange,
			),
			choice(
				{
					id: "fullscreen-exit-output",
					label: "Fullscreen exit output",
					description: "Print the transcript or only a session resume hint when exiting fullscreen mode",
				},
				config.fullscreenExitOutput,
				["transcript", "resume-hint"],
				callbacks.onFullscreenExitOutputChange,
			),
			choice(
				{
					id: "fullscreen-scrollbar",
					label: "Fullscreen scrollbar",
					description: "Scrollbar behavior in fullscreen mode; has no effect in regular mode",
				},
				config.fullscreenScrollbar,
				["auto", "always", "hidden"],
				callbacks.onFullscreenScrollbarChange,
			),
			toggle(
				{
					id: "fullscreen-copy-on-select",
					label: "Fullscreen copy on select",
					description: `Automatically copy selected text in fullscreen mode; disable to copy selections with ${keyDisplayText("app.message.copy")}`,
				},
				config.fullscreenCopyOnSelect,
				callbacks.onFullscreenCopyOnSelectChange,
			),
			labeledChoice<WheelScrollLines>(
				{
					id: "fullscreen-wheel-scroll-lines",
					label: "Fullscreen wheel scrolling",
					description:
						"Lines per mouse-wheel event in fullscreen mode; 'auto' speeds up fast wheel spins where the terminal does not",
				},
				String(config.fullscreenWheelScrollLines),
				[{ label: "auto", value: "auto" }, ...wheelLines.map((lines) => ({ label: String(lines), value: lines }))],
				callbacks.onFullscreenWheelScrollLinesChange,
			),
			{
				item: {
					id: "theme",
					label: "Theme",
					description: "Color theme for the interface",
					currentValue: config.currentTheme,
					submenu: (currentValue, done) =>
						new ThemeSubmenu(
							currentValue,
							config.terminalTheme,
							config.availableThemes,
							callbacks.onThemePreview,
							done,
						),
				},
				apply: callbacks.onThemeChange,
			},
		];
		const entryById = new Map(entries.map((entry) => [entry.item.id, entry]));

		// Add borders
		this.addChild(new DynamicBorder());

		this.settingsList = new SettingsList(
			entries.map((entry) => entry.item),
			10,
			getSettingsListTheme(),
			(id, newValue) => entryById.get(id)?.apply?.(newValue),
			callbacks.onCancel,
			{ enableSearch: true },
		);

		this.addChild(this.settingsList);
		this.addChild(new DynamicBorder());
	}

	getSettingsList(): SettingsList {
		return this.settingsList;
	}
}
