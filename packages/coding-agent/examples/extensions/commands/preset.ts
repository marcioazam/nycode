/**
 * Preset Extension
 *
 * Allows defining named presets that configure model, thinking level, tools,
 * and system prompt instructions. Presets are defined in JSON config files
 * and can be activated via CLI flag, /preset command, or Ctrl+Shift+U to cycle.
 *
 * Config files (merged, project takes precedence):
 * - ~/.nycode/agent/presets.json (global)
 * - <cwd>/.nycode/presets.json (project-local)
 *
 * Example presets.json:
 * ```json
 * {
 *   "plan": {
 *     "provider": "openai-codex",
 *     "model": "gpt-5.2-codex",
 *     "thinkingLevel": "high",
 *     "tools": ["read", "grep", "find", "ls"],
 *     "instructions": "You are in PLANNING MODE. Your job is to deeply understand the problem and create a detailed implementation plan.\n\nRules:\n- DO NOT make any changes. You cannot edit or write files.\n- Read files IN FULL (no offset/limit) to get complete context. Partial reads miss critical details.\n- Explore thoroughly: grep for related code, find similar patterns, understand the architecture.\n- Ask clarifying questions if requirements are ambiguous. Do not assume.\n- Identify risks, edge cases, and dependencies before proposing solutions.\n\nOutput:\n- Create a structured plan with numbered steps.\n- For each step: what to change, why, and potential risks.\n- List files that will be modified.\n- Note any tests that should be added or updated.\n\nWhen done, ask the user if they want you to:\n1. Write the plan to a markdown file (e.g., PLAN.md)\n2. Create a GitHub issue with the plan\n3. Proceed to implementation (they should switch to 'implement' preset)"
 *   },
 *   "implement": {
 *     "provider": "anthropic",
 *     "model": "claude-sonnet-4-5",
 *     "thinkingLevel": "high",
 *     "tools": ["read", "bash", "edit", "write"],
 *     "instructions": "You are in IMPLEMENTATION MODE. Your job is to make focused, correct changes.\n\nRules:\n- Keep scope tight. Do exactly what was asked, no more.\n- Read files before editing to understand current state.\n- Make surgical edits. Prefer edit over write for existing files.\n- Explain your reasoning briefly before each change.\n- Run tests or type checks after changes if the project has them (npm test, npm run check, etc.).\n- If you encounter unexpected complexity, STOP and explain the issue rather than hacking around it.\n\nIf no plan exists:\n- Ask clarifying questions before starting.\n- Propose what you'll do and get confirmation for non-trivial changes.\n\nAfter completing changes:\n- Summarize what was done.\n- Note any follow-up work or tests that should be added."
 *   }
 * }
 * ```
 *
 * Usage:
 * - `nycode --preset plan` - start with plan preset
 * - `/preset` - show selector to switch presets mid-session
 * - `/preset implement` - switch to implement preset directly
 * - `Ctrl+Shift+U` - cycle through presets
 *
 * CLI flags always override preset values.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Api, Model } from "@nycode/ai";
import type { ExtensionAPI, ExtensionContext } from "@nycode/coding-agent";
import { CONFIG_DIR_NAME, DynamicBorder, getAgentDir } from "@nycode/coding-agent";
import { Container, Key, type SelectItem, SelectList, Text } from "@nycode/tui";

type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

const VALID_THINKING_LEVELS: ReadonlySet<string> = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

const TERMINAL_SEQ_RE =
	/\u001b(?:\][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)|[P^_X][^\u001b\u009c]*(?:\u001b\\|\u009c)|\[[0-9:;<=>?]*[ -/]*[@-~])|\u009b[0-9:;<=>?]*[ -/]*[@-~]|[\u0090\u0098\u009d\u009e\u009f][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g;

function sanitizeInline(text: string): string {
	return text
		.replace(TERMINAL_SEQ_RE, "")
		.replace(/\r/g, "")
		.replace(/[\n\t]+/g, " ")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

// Preset configuration
interface Preset {
	/** Provider name (e.g., "anthropic", "openai") */
	provider?: string;
	/** Model ID (e.g., "claude-sonnet-4-5") */
	model?: string;
	/** Thinking level */
	thinkingLevel?: ThinkingLevel;
	/** Tools to enable (replaces default set) */
	tools?: string[];
	/** Instructions to append to system prompt */
	instructions?: string;
}

interface PresetsConfig {
	[name: string]: Preset;
}

interface LoadedPresets {
	presets: PresetsConfig;
	presetErrors: Map<string, string>;
	loadErrors: string[];
}

type PresetValidationResult = { kind: "valid"; preset: Preset } | { kind: "invalid"; error: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validatePresetEntry(name: string, raw: unknown, sourcePath: string): PresetValidationResult {
	const safeName = sanitizeInline(name);
	const safePath = sanitizeInline(sourcePath);
	if (!isPlainRecord(raw)) {
		return { kind: "invalid", error: `Invalid preset "${safeName}" in ${safePath}: expected an object` };
	}

	const preset: Preset = {};
	if (raw.provider !== undefined) {
		if (typeof raw.provider !== "string") {
			return {
				kind: "invalid",
				error: `Invalid preset "${safeName}" in ${safePath}: "provider" must be a string`,
			};
		}
		preset.provider = raw.provider;
	}
	if (raw.model !== undefined) {
		if (typeof raw.model !== "string") {
			return {
				kind: "invalid",
				error: `Invalid preset "${safeName}" in ${safePath}: "model" must be a string`,
			};
		}
		preset.model = raw.model;
	}
	if (raw.thinkingLevel !== undefined) {
		if (typeof raw.thinkingLevel !== "string" || !VALID_THINKING_LEVELS.has(raw.thinkingLevel)) {
			return {
				kind: "invalid",
				error: `Invalid preset "${safeName}" in ${safePath}: "thinkingLevel" must be one of ${[...VALID_THINKING_LEVELS].join(", ")}`,
			};
		}
		preset.thinkingLevel = raw.thinkingLevel as ThinkingLevel;
	}
	if (raw.tools !== undefined) {
		if (!Array.isArray(raw.tools) || !raw.tools.every((tool): tool is string => typeof tool === "string")) {
			return {
				kind: "invalid",
				error: `Invalid preset "${safeName}" in ${safePath}: "tools" must be an array of strings`,
			};
		}
		preset.tools = raw.tools;
	}
	if (raw.instructions !== undefined) {
		if (typeof raw.instructions !== "string") {
			return {
				kind: "invalid",
				error: `Invalid preset "${safeName}" in ${safePath}: "instructions" must be a string`,
			};
		}
		preset.instructions = raw.instructions;
	}

	return { kind: "valid", preset };
}

function loadPresetsFromFile(
	filePath: string,
	label: string,
	targetPresets: PresetsConfig,
	presetErrors: Map<string, string>,
	loadErrors: string[],
): void {
	if (!existsSync(filePath)) return;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(filePath, "utf-8")) as unknown;
	} catch (err) {
		const message = `Failed to load ${label} presets from ${sanitizeInline(filePath)}: ${sanitizeInline(String(err))}`;
		console.error(message);
		loadErrors.push(message);
		return;
	}

	if (!isPlainRecord(parsed)) {
		const message = `Invalid ${label} presets in ${sanitizeInline(filePath)}: expected a JSON object`;
		console.error(message);
		loadErrors.push(message);
		return;
	}

	for (const [name, rawPreset] of Object.entries(parsed)) {
		const validation = validatePresetEntry(name, rawPreset, filePath);
		if (validation.kind === "valid") {
			targetPresets[name] = validation.preset;
			presetErrors.delete(name);
		} else {
			delete targetPresets[name];
			presetErrors.set(name, validation.error);
			loadErrors.push(validation.error);
		}
	}
}

/**
 * Load presets from config files.
 * Project-local presets override global presets with the same name.
 */
function loadPresets(cwd: string): LoadedPresets {
	const globalPath = join(getAgentDir(), "presets.json");
	const projectPath = join(cwd, CONFIG_DIR_NAME, "presets.json");

	const presets: PresetsConfig = Object.create(null) as PresetsConfig;
	const presetErrors = new Map<string, string>();
	const loadErrors: string[] = [];

	loadPresetsFromFile(globalPath, "global", presets, presetErrors, loadErrors);
	loadPresetsFromFile(projectPath, "project", presets, presetErrors, loadErrors);

	return { presets, presetErrors, loadErrors };
}

interface OriginalState {
	model: Model<Api> | undefined;
	thinkingLevel: ThinkingLevel;
	tools: string[];
}

export default function presetExtension(nycode: ExtensionAPI) {
	let presets: PresetsConfig = Object.create(null) as PresetsConfig;
	let presetErrors = new Map<string, string>();
	let activePresetName: string | undefined;
	let activePreset: Preset | undefined;
	let originalState: OriginalState | undefined;

	// Register --preset CLI flag
	nycode.registerFlag("preset", {
		description: "Preset configuration to use",
		type: "string",
	});

	/**
	 * Apply a preset configuration.
	 */
	async function applyPreset(name: string, preset: Preset, ctx: ExtensionContext): Promise<boolean> {
		const safeName = sanitizeInline(name);

		// Snapshot state before the first mutation in this process.
		if (originalState === undefined) {
			originalState = {
				model: ctx.model,
				thinkingLevel: nycode.getThinkingLevel(),
				tools: nycode.getActiveTools(),
			};
		}

		// Apply model if specified
		if (preset.provider && preset.model) {
			const safeProvider = sanitizeInline(preset.provider);
			const safeModel = sanitizeInline(preset.model);
			const model = ctx.modelRegistry.find(preset.provider, preset.model);
			if (model) {
				const success = await nycode.setModel(model);
				if (!success) {
					ctx.ui.notify(`Preset "${safeName}": No API key for ${safeProvider}/${safeModel}`, "warning");
				}
			} else {
				ctx.ui.notify(`Preset "${safeName}": Model ${safeProvider}/${safeModel} not found`, "warning");
			}
		}

		// Apply thinking level if specified
		if (preset.thinkingLevel) {
			nycode.setThinkingLevel(preset.thinkingLevel);
		}

		// Apply tools if specified
		if (preset.tools && preset.tools.length > 0) {
			const allToolNames = nycode.getAllTools().map((t) => t.name);
			const validTools = preset.tools.filter((t) => allToolNames.includes(t));
			const invalidTools = preset.tools.filter((t) => !allToolNames.includes(t));

			if (invalidTools.length > 0) {
				ctx.ui.notify(
					`Preset "${safeName}": Unknown tools: ${invalidTools.map(sanitizeInline).join(", ")}`,
					"warning",
				);
			}

			if (validTools.length > 0) {
				nycode.setActiveTools(validTools);
			}
		}

		// Store active preset for system prompt injection
		activePresetName = name;
		activePreset = preset;

		return true;
	}

	/**
	 * Clear active preset and restore original state only if a preset previously mutated it.
	 */
	async function clearPreset(ctx: ExtensionContext): Promise<void> {
		activePresetName = undefined;
		activePreset = undefined;
		if (originalState) {
			const stateToRestore = originalState;
			originalState = undefined;
			if (stateToRestore.model) {
				await nycode.setModel(stateToRestore.model);
			}
			nycode.setThinkingLevel(stateToRestore.thinkingLevel);
			nycode.setActiveTools(stateToRestore.tools);
			ctx.ui.notify("Preset cleared, defaults restored", "info");
		} else {
			ctx.ui.notify("Preset cleared", "info");
		}
		updateStatus(ctx);
	}

	/**
	 * Build description string for a preset.
	 */
	function buildPresetDescription(preset: Preset): string {
		const parts: string[] = [];

		if (preset.provider && preset.model) {
			parts.push(`${sanitizeInline(preset.provider)}/${sanitizeInline(preset.model)}`);
		}
		if (preset.thinkingLevel) {
			parts.push(`thinking:${sanitizeInline(preset.thinkingLevel)}`);
		}
		if (preset.tools) {
			parts.push(`tools:${preset.tools.map(sanitizeInline).join(",")}`);
		}
		if (preset.instructions) {
			const safeInstructions = sanitizeInline(preset.instructions);
			const truncated = safeInstructions.length > 30 ? `${safeInstructions.slice(0, 27)}...` : safeInstructions;
			parts.push(`"${truncated}"`);
		}

		return parts.join(" | ");
	}

	function notifyNoPresets(ctx: ExtensionContext): void {
		const globalPath = sanitizeInline(join(getAgentDir(), "presets.json"));
		const projectPath = sanitizeInline(join(ctx.cwd, CONFIG_DIR_NAME, "presets.json"));
		ctx.ui.notify(`No presets defined. Add presets to ${globalPath} or ${projectPath}`, "warning");
	}

	/**
	 * Show preset selector UI using custom SelectList component.
	 */
	async function showPresetSelector(ctx: ExtensionContext): Promise<void> {
		const presetNames = Object.keys(presets);

		if (presetNames.length === 0) {
			notifyNoPresets(ctx);
			return;
		}

		// Build select items with descriptions
		const items: SelectItem[] = presetNames.map((name) => {
			const preset = presets[name];
			const isActive = name === activePresetName;
			const safeName = sanitizeInline(name);
			return {
				value: name,
				label: isActive ? `${safeName} (active)` : safeName,
				description: buildPresetDescription(preset),
			};
		});

		// Add "None" option to clear preset
		items.push({
			value: "(none)",
			label: "(none)",
			description: "Clear active preset, restore defaults",
		});

		const result = await ctx.ui.custom<string | null>((tui, theme, _kb, done) => {
			const container = new Container();
			container.addChild(new DynamicBorder((str) => theme.fg("accent", str)));

			// Header
			container.addChild(new Text(theme.fg("accent", theme.bold("Select Preset"))));

			// SelectList with themed styling
			const selectList = new SelectList(items, Math.min(items.length, 10), {
				selectedPrefix: (text) => theme.fg("accent", text),
				selectedText: (text) => theme.fg("accent", text),
				description: (text) => theme.fg("muted", text),
				scrollInfo: (text) => theme.fg("dim", text),
				noMatch: (text) => theme.fg("warning", text),
			});

			selectList.onSelect = (item) => done(item.value);
			selectList.onCancel = () => done(null);

			container.addChild(selectList);

			// Footer hint
			container.addChild(new Text(theme.fg("dim", "↑↓ navigate • enter select • esc cancel")));

			container.addChild(new DynamicBorder((str) => theme.fg("accent", str)));

			return {
				// Let PageUp/PageDown page the list instead of scrolling the fullscreen transcript.
				capturesViewportInput: selectList.capturesViewportInput,
				render(width: number) {
					return container.render(width);
				},
				invalidate() {
					container.invalidate();
				},
				handleInput(data: string) {
					selectList.handleInput(data);
					tui.requestRender();
				},
			};
		});

		if (!result) return;

		if (result === "(none)") {
			await clearPreset(ctx);
			return;
		}

		const preset = presets[result];
		if (preset) {
			await applyPreset(result, preset, ctx);
			ctx.ui.notify(`Preset "${sanitizeInline(result)}" activated`, "info");
			updateStatus(ctx);
		}
	}

	/**
	 * Update status indicator.
	 */
	function updateStatus(ctx: ExtensionContext) {
		if (activePresetName) {
			ctx.ui.setStatus("preset", ctx.ui.theme.fg("accent", `preset:${sanitizeInline(activePresetName)}`));
		} else {
			ctx.ui.setStatus("preset", undefined);
		}
	}

	function getPresetOrder(): string[] {
		return Object.keys(presets).sort();
	}

	async function cyclePreset(ctx: ExtensionContext): Promise<void> {
		const presetNames = getPresetOrder();
		if (presetNames.length === 0) {
			notifyNoPresets(ctx);
			return;
		}

		const cycleList = ["(none)", ...presetNames];
		const currentName = activePresetName ?? "(none)";
		const currentIndex = cycleList.indexOf(currentName);
		const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % cycleList.length;
		const nextName = cycleList[nextIndex];

		if (nextName === "(none)") {
			await clearPreset(ctx);
			return;
		}

		const preset = presets[nextName];
		if (!preset) return;

		await applyPreset(nextName, preset, ctx);
		ctx.ui.notify(`Preset "${sanitizeInline(nextName)}" activated`, "info");
		updateStatus(ctx);
	}

	nycode.registerShortcut(Key.ctrlShift("u"), {
		description: "Cycle presets",
		handler: async (ctx) => {
			await cyclePreset(ctx);
		},
	});

	// Register /preset command
	nycode.registerCommand("preset", {
		description: "Switch preset configuration",
		handler: async (args, ctx) => {
			// If preset name provided, apply directly
			if (args?.trim()) {
				const name = args.trim();
				const configError = presetErrors.get(name);
				if (configError) {
					ctx.ui.notify(configError, "error");
					return;
				}
				const preset = presets[name];

				if (!preset) {
					const available = Object.keys(presets).map(sanitizeInline).join(", ") || "(none defined)";
					ctx.ui.notify(`Unknown preset "${sanitizeInline(name)}". Available: ${available}`, "error");
					return;
				}

				await applyPreset(name, preset, ctx);
				ctx.ui.notify(`Preset "${sanitizeInline(name)}" activated`, "info");
				updateStatus(ctx);
				return;
			}

			// Otherwise show selector
			await showPresetSelector(ctx);
		},
	});

	// Inject preset instructions into system prompt
	nycode.on("before_agent_start", async (event) => {
		if (activePreset?.instructions) {
			return {
				systemPrompt: `${event.systemPrompt}\n\n${activePreset.instructions}`,
			};
		}
	});

	// Initialize on session start
	nycode.on("session_start", async (_event, ctx) => {
		// Load presets from config files
		const loaded = loadPresets(ctx.cwd);
		presets = loaded.presets;
		presetErrors = loaded.presetErrors;
		for (const loadError of loaded.loadErrors) {
			ctx.ui.notify(loadError, "warning");
		}

		// Check for --preset flag
		const presetFlag = nycode.getFlag("preset");
		if (typeof presetFlag === "string" && presetFlag) {
			const configError = presetErrors.get(presetFlag);
			if (configError) {
				ctx.ui.notify(configError, "error");
			} else {
				const preset = presets[presetFlag];
				if (preset) {
					await applyPreset(presetFlag, preset, ctx);
					ctx.ui.notify(`Preset "${sanitizeInline(presetFlag)}" activated`, "info");
				} else {
					const available = Object.keys(presets).map(sanitizeInline).join(", ") || "(none defined)";
					ctx.ui.notify(`Unknown preset "${sanitizeInline(presetFlag)}". Available: ${available}`, "warning");
				}
			}
		}

		// Restore preset from session state
		const entries = ctx.sessionManager.getEntries();
		const presetEntry = entries
			.filter((e: { type: string; customType?: string }) => e.type === "custom" && e.customType === "preset-state")
			.pop() as { data?: { name: string } } | undefined;

		if (presetEntry?.data?.name && !presetFlag) {
			const preset = presets[presetEntry.data.name];
			if (preset) {
				activePresetName = presetEntry.data.name;
				activePreset = preset;
				// Don't re-apply model/tools on restore, just keep the name for instructions
			}
		}

		updateStatus(ctx);
	});

	// Persist preset state
	nycode.on("turn_start", async () => {
		if (activePresetName) {
			nycode.appendEntry("preset-state", { name: activePresetName });
		}
	});
}
