/**
 * Tool registry and loadout: which tools are registered, active, callable or hidden, restored from the transcript
 * or refreshed after extensions register tools.
 */

import type { AgentTool } from "@nycode/agent-core";
import { getCurrentTools } from "@nycode/ai";
import {
	type ToolDefinition,
	type ToolExposure,
	type ToolInfo,
	type ToolLoadout,
	wrapRegisteredTools,
} from "../../extensions/index.ts";
import { isMcpToolName, orderMcpSlots } from "../../mcp/mcp-servers.ts";
import { BUILTIN_PATH_PREFIX, createSyntheticSourceInfo } from "../../resources/source-info.ts";
import { applyToolModifiers } from "../../settings/store/settings-merge.ts";
import { buildToolNameAliases } from "../../tools/tool-aliases.ts";
import { withoutDeniedTools } from "../hide-denied-tools.ts";
import type { SessionState, ToolDefinitionEntry } from "../state/session-state.ts";

export class ToolRegistry {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	setActiveTools(toolNames: string[]): void {
		// experimental.hideDeniedTools: every path that activates tools ends here, so a fully denied tool stays hidden.
		const visible = this.#s.experimental("hideDeniedTools")
			? withoutDeniedTools(toolNames, this.#s.cwd, () => this.#s.settingsManager.isProjectTrusted())
			: toolNames;
		const tools = this.applyToolLoadout(visible);
		for (const tool of tools) this.#s.pendingToolNames.delete(tool.name);
		this.#s.loadout.rebuildSystemPrompt(tools.map((tool) => tool.name));
	}

	/**
	 * Whether `--tools` and `--exclude-tools` keep the tool registered. MCP tools stay registered
	 * unless the allowlist filters them (see `allowlistFiltersMcp`).
	 */
	isAllowedTool(name: string): boolean {
		if (this.#s.excludedTools?.(name)) return false;
		if (!this.#s.allowedTools || this.#s.allowedTools(name)) return true;
		return !this.#s.allowlistFiltersMcp && isMcpToolName(name);
	}

	/**
	 * Whether the tool may be active, which declares it to the model. MCP tools the allowlist keeps
	 * without matching them are only for codemode and tool_search: they may be declared only when
	 * tool_search can load them (non-`direct` exposure and tool_search registered). This also applies
	 * to tools restored from the transcript or set by extensions.
	 */
	isActivatable(name: string): boolean {
		if (!this.#s.allowedTools || this.#s.allowedTools(name) || !isMcpToolName(name)) return true;
		return this.getToolExposure(name) !== "direct" && this.#s.toolRegistry.has("tool_search");
	}

	getToolExposure(name: string): ToolExposure {
		return this.#s.toolDefinitions.get(name)?.definition.exposure ?? "direct";
	}

	/**
	 * Tools callable through `ctx.executeTool()`: the active `direct` tools and every registered
	 * `codemode` or `deferred` tool.
	 */
	getCallableTools(active: ReadonlySet<string> = new Set(this.#s.session.getActiveToolNames())): AgentTool[] {
		return [...this.#s.toolRegistry.values()].filter((tool) => {
			const exposure = this.getToolExposure(tool.name);
			return exposure === "codemode" || exposure === "deferred" || (exposure === "direct" && active.has(tool.name));
		});
	}

	/**
	 * Set the agent's tools for the given active tool names and return them. The active tools are
	 * the registered, non-hidden ones; they are declared to the model. Active tools with a
	 * `prepareLoadout` hook can change the declared descriptions and hide declarations from
	 * requests (see {@link installHiddenDeclarationsProjection}).
	 *
	 * The active tools are a set: tools that stay active keep their current order and newly active
	 * ones are appended, so reordering the same names does not change the prompt (#11495).
	 */
	applyToolLoadout(toolNames: string[]): AgentTool[] {
		const requested = new Set(toolNames);
		const kept = this.#s.session.getActiveToolNames().filter((name) => requested.has(name));
		const tools = orderMcpSlots([...new Set([...kept, ...requested])]).flatMap((name) => {
			const tool = this.#s.toolRegistry.get(name);
			return tool && this.getToolExposure(name) !== "hidden" && this.isActivatable(name) ? [tool] : [];
		});
		const hooks = tools.flatMap((tool) => {
			const entry = this.#s.toolDefinitions.get(tool.name);
			return entry?.definition.prepareLoadout ? [entry] : [];
		});
		const hidden = new Set<string>();
		let declared = tools;
		if (hooks.length > 0) {
			const loadout: ToolLoadout = {
				declared: tools,
				callable: this.getCallableTools(new Set(tools.map((tool) => tool.name))),
				registered: [...this.#s.toolRegistry.values()],
				getExposure: (name) => this.getToolExposure(name),
				getNamespace: (name) => this.#s.toolDefinitions.get(name)?.definition.namespace,
				getPromptGuidelines: (name) => this.#s.toolPromptGuidelines.get(name) ?? [],
			};
			const descriptions = new Map<string, string>();
			for (const { definition, sourceInfo } of hooks) {
				try {
					const changes = definition.prepareLoadout?.(loadout);
					for (const [name, description] of Object.entries(changes?.descriptions ?? {})) {
						descriptions.set(name, description);
					}
					for (const name of changes?.hiddenDeclarations ?? []) hidden.add(name);
				} catch (error) {
					this.#s.extensionRunner.emitError({
						extensionPath: sourceInfo.path,
						event: "prepare_loadout",
						error: error instanceof Error ? error.message : String(error),
						stack: error instanceof Error ? error.stack : undefined,
					});
				}
			}
			declared = tools.map((tool) => {
				const description = descriptions.get(tool.name);
				return description === undefined ? tool : { ...tool, description };
			});
		}
		this.#s.hiddenDeclarations = hidden;
		this.#s.agent.state.tools = declared;
		return declared;
	}

	/**
	 * Get the names of currently active tools, which are the tools declared to the model.
	 * Tools with `codemode` or `deferred` exposure are callable from other tools without being active.
	 */
	getActiveToolNames(): string[] {
		return this.#s.agent.state.tools.map((t) => t.name);
	}

	/** Get the names of the tools that tools can call through `ctx.executeTool()`. */
	getCallableToolNames(): string[] {
		return this.getCallableTools().map((t) => t.name);
	}

	/**
	 * Get all configured tools with name, description, parameter schema, prompt guidelines, and source metadata.
	 */
	getAllTools(): ToolInfo[] {
		return Array.from(this.#s.toolDefinitions.values()).map(({ definition, sourceInfo }) => ({
			name: definition.name,
			description: definition.description,
			parameters: definition.parameters,
			promptGuidelines: definition.promptGuidelines,
			exposure: this.getToolExposure(definition.name),
			...(definition.namespace ? { namespace: definition.namespace } : {}),
			...(definition.annotations ? { annotations: { ...definition.annotations } } : {}),
			...(definition.reachesTools ? { reachesTools: definition.reachesTools } : {}),
			sourceInfo,
		}));
	}

	getToolDefinition(name: string): ToolDefinition | undefined {
		return this.#s.toolDefinitions.get(name)?.definition;
	}

	/**
	 * Set active tools by name.
	 * Only tools in the registry can be enabled. Unknown and hidden tool names are ignored.
	 * Also rebuilds the system prompt to reflect the new tool set.
	 * Changes take effect on the next agent turn.
	 */
	setActiveToolsByName(toolNames: string[]): void {
		const previous = this.#s.session.getActiveToolNames();
		this.setActiveTools(toolNames);
		// A loadout that deactivates a tool of the restored one replaces it, and its pending tools are
		// dropped. One that only adds tools, like activating tool_search, keeps them, and so does one
		// that only deactivates tools outside the restored loadout, such as an extension's own tool that
		// the restore or reload activated as newly registered.
		const active = new Set(this.#s.session.getActiveToolNames());
		if (previous.some((name) => !active.has(name) && this.#s.restoredToolNames.has(name))) {
			this.#s.pendingToolNames.clear();
		}
	}

	normalizePromptSnippet(text: string | undefined): string | undefined {
		if (!text) return undefined;
		const oneLine = text
			.replace(/[\r\n]+/g, " ")
			.replace(/\s+/g, " ")
			.trim();
		return oneLine.length > 0 ? oneLine : undefined;
	}

	normalizePromptGuidelines(guidelines: string[] | undefined): string[] {
		if (!guidelines || guidelines.length === 0) {
			return [];
		}

		const unique = new Set<string>();
		for (const guideline of guidelines) {
			const normalized = guideline.trim();
			if (normalized.length > 0) {
				unique.add(normalized);
			}
		}
		return Array.from(unique);
	}

	/**
	 * Restore the active tool loadout declared by the session transcript, if it declares one.
	 * Tools reachable only from other tools are never declared, but they do not depend on the active
	 * set, so the transcript's declarations are the whole loadout.
	 * @param modifiers `+name`/`-name` entries applied to the restored loadout.
	 */
	restoreToolsFromTranscript(modifiers: readonly string[] = []): void {
		this.#s.pendingToolNames.clear();
		this.#s.restoredToolNames.clear();
		// All system messages on the branch, including those before a compaction. Compaction snapshots
		// are derived from these, so replaying them gives the current loadout.
		const systemMessages = this.#s.sessionManager
			.getBranch()
			.flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
		// No recorded loadout: keep the current tools.
		if (systemMessages.length === 0) return;
		// Tools the branch ever added or removed. Removed tools stay inactive.
		const mentioned = new Set(
			systemMessages
				.flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])])
				.map((tool) => tool.name),
		);
		// Extension tools the branch never mentioned were registered after it recorded its loadout, so
		// they are activated like newly registered tools. Built-in tools follow `defaultTools` instead.
		const newTools = [...this.#s.toolRegistry.keys()].filter(
			(name) =>
				!mentioned.has(name) && !this.#s.baseToolDefinitions.has(name) && this.isActivatedOnRegistration(name),
		);
		// The recorded loadout plus the new tools, with `--tools +name`/`-name` applied.
		const names = applyToolModifiers(
			[...getCurrentTools(systemMessages).map((tool) => tool.name), ...newTools],
			modifiers,
		);
		// Recorded tools that are not registered yet, such as MCP tools of servers still connecting, are
		// activated when they register. Excluded tools never register, so they are not kept pending.
		this.#s.pendingToolNames = new Set(names.filter((name) => this.isAllowedTool(name)));
		this.#s.restoredToolNames = new Set(
			applyToolModifiers(
				getCurrentTools(systemMessages).map((tool) => tool.name),
				modifiers,
			),
		);
		// Ignores names that are not registered.
		this.setActiveTools(names);
	}

	refreshToolRegistry(options?: { activeToolNames?: string[]; includeAllExtensionTools?: boolean }): void {
		// Tools that were already activated on registration. A tool whose exposure changes to
		// `direct` or `model-only` (for example from `hidden`) is activated like a new tool.
		const previousActivatedOnRegistration = new Set(
			[...this.#s.toolRegistry.keys()].filter((name) => this.isActivatedOnRegistration(name)),
		);
		const previousActiveToolNames = this.#s.session.getActiveToolNames();
		const allowedTools = this.#s.allowedTools;

		const registeredTools = this.#s.extensionRunner.getAllRegisteredTools();
		const allCustomTools = [
			...registeredTools,
			...this.#s.customTools.map((definition) => ({
				definition,
				sourceInfo: createSyntheticSourceInfo(`<sdk:${definition.name}>`, { source: "sdk" }),
			})),
		].filter((tool) => this.isAllowedTool(tool.definition.name));
		const definitionRegistry = new Map<string, ToolDefinitionEntry>(
			Array.from(this.#s.baseToolDefinitions.entries())
				.filter(([name]) => this.isAllowedTool(name))
				.map(([name, definition]) => [
					name,
					{
						definition,
						sourceInfo: createSyntheticSourceInfo(`${BUILTIN_PATH_PREFIX}${name}`, { source: "builtin" }),
					},
				]),
		);
		for (const tool of allCustomTools) {
			definitionRegistry.set(tool.definition.name, {
				definition: tool.definition,
				sourceInfo: tool.sourceInfo,
			});
		}
		this.#s.toolDefinitions = definitionRegistry;
		this.#s.toolPromptSnippets = new Map(
			Array.from(definitionRegistry.values())
				.map(({ definition }) => {
					const snippet = this.normalizePromptSnippet(definition.promptSnippet);
					return snippet ? ([definition.name, snippet] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string] => entry !== undefined),
		);
		this.#s.toolPromptGuidelines = new Map(
			Array.from(definitionRegistry.values())
				.map(({ definition }) => {
					const guidelines = this.normalizePromptGuidelines(definition.promptGuidelines);
					return guidelines.length > 0 ? ([definition.name, guidelines] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string[]] => entry !== undefined),
		);
		const runner = this.#s.extensionRunner;
		const wrappedExtensionTools = wrapRegisteredTools(allCustomTools, runner);
		const wrappedBuiltInTools = wrapRegisteredTools(
			Array.from(this.#s.baseToolDefinitions.values())
				.filter((definition) => this.isAllowedTool(definition.name))
				.map((definition) => ({
					definition,
					sourceInfo: createSyntheticSourceInfo(`${BUILTIN_PATH_PREFIX}${definition.name}`, {
						source: "builtin",
					}),
				})),
			runner,
		);

		const toolRegistry = new Map(wrappedBuiltInTools.map((tool) => [tool.name, tool]));
		for (const tool of wrappedExtensionTools as AgentTool[]) {
			toolRegistry.set(tool.name, tool);
		}
		this.#s.toolRegistry = toolRegistry;
		// Claude spellings (`Bash`, `MultiEdit`) resolve to the registered tools, only when no tool has that exact name.
		this.#s.agent.toolNameAliases = buildToolNameAliases(toolRegistry.keys());

		const nextActiveToolNames = (
			options?.activeToolNames ? [...options.activeToolNames] : [...previousActiveToolNames]
		).filter((name) => this.isAllowedTool(name));

		if (allowedTools) {
			for (const toolName of this.#s.toolRegistry.keys()) {
				// Naming or matching a tool activates it even when it is not active by default. MCP tools
				// kept registered without being named stay inactive.
				if (allowedTools(toolName) && this.isDeclarable(toolName)) {
					nextActiveToolNames.push(toolName);
				}
			}
		} else if (options?.includeAllExtensionTools) {
			for (const tool of wrappedExtensionTools) {
				if (this.isActivatedOnRegistration(tool.name)) nextActiveToolNames.push(tool.name);
			}
		} else if (!options?.activeToolNames) {
			for (const toolName of this.#s.toolRegistry.keys()) {
				if (!previousActivatedOnRegistration.has(toolName) && this.isActivatedOnRegistration(toolName)) {
					nextActiveToolNames.push(toolName);
				}
			}
		}
		// Pending tools that are registered now become active.
		nextActiveToolNames.push(...this.#s.pendingToolNames);

		this.setActiveTools([...new Set(nextActiveToolNames)]);
	}

	/** Whether activating the tool declares it to the model. */
	isDeclarable(name: string): boolean {
		const exposure = this.getToolExposure(name);
		return exposure === "direct" || exposure === "model-only";
	}

	/** Whether registering the tool activates it, which declares it to the model. */
	isActivatedOnRegistration(name: string): boolean {
		return this.isDeclarable(name) && this.#s.toolDefinitions.get(name)?.definition.defaultActive !== false;
	}
}
