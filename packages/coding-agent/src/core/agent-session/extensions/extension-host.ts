/**
 * Extension runtime of a session: builds the tool definitions and the ExtensionRunner, binds the core actions the
 * runner exposes to extensions, applies host bindings, discovers extension resources and reloads everything.
 */

import { basename, dirname } from "node:path";
import { resetApiProviders } from "@nycode/ai/compat";
import { type CompactUpToHandler, setCompactUpToHandler } from "../../../extensions/_shared/seams/rewind-files.ts";
import { ExtensionRunner, type ReplacedSessionContext, type ToolDefinition } from "../../extensions/index.ts";
import { emitSessionShutdownEvent } from "../../extensions/runner.ts";
import { ModelRegistry } from "../../models/model-registry.ts";
import type { ResourceExtensionPaths } from "../../resources/resource-loader/types.ts";
import type { SlashCommandInfo } from "../../resources/slash-commands.ts";
import { isSyntheticPath } from "../../resources/source-info.ts";
import { getActiveSandboxRuntime, SandboxRuntime, setActiveSandboxRuntime } from "../../sandbox/runtime.ts";
import { applyToolModifiers, DEFAULT_TOOL_NAMES } from "../../settings/store/settings-merge.ts";
import { createAllToolDefinitions, type ReadBeforeEditMode } from "../../tools/index.ts";
import { createLocalBashOperations } from "../../tools/shell/bash.ts";
import { createToolDefinitionFromAgentTool } from "../../tools/tool-definition-wrapper.ts";
import type { ExtensionBindings } from "../agent-session-types.ts";

import type { SessionState } from "../state/session-state.ts";

export class ExtensionHost {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	async bindExtensions(bindings: ExtensionBindings): Promise<void> {
		if (bindings.uiContext !== undefined) {
			this.#s.extensionUIContext = bindings.uiContext;
		}
		if (bindings.mode !== undefined) {
			this.#s.extensionMode = bindings.mode;
		}
		if (bindings.commandContextActions !== undefined) {
			this.#s.extensionCommandContextActions = bindings.commandContextActions;
		}
		if (bindings.abortHandler !== undefined) {
			this.#s.extensionAbortHandler = bindings.abortHandler;
		}
		if (bindings.shutdownHandler !== undefined) {
			this.#s.extensionShutdownHandler = bindings.shutdownHandler;
		}
		if (bindings.onError !== undefined) {
			this.#s.extensionErrorListener = bindings.onError;
		}

		this.#s.extensionsBound = true;
		this.applyExtensionBindings(this.#s.extensionRunner);
		await this.#s.extensionRunner.emit(this.#s.sessionStartEvent);
		this.#s.extensionRunner.reportUnhandledMcpServers();
		await this.extendResourcesFromExtensions(this.#s.sessionStartEvent.reason === "reload" ? "reload" : "startup");
	}

	async extendResourcesFromExtensions(reason: "startup" | "reload"): Promise<void> {
		if (!this.#s.extensionRunner.hasHandlers("resources_discover")) {
			return;
		}

		const { skillPaths, promptPaths, themePaths } = await this.#s.extensionRunner.emitResourcesDiscover(
			this.#s.cwd,
			reason,
		);

		if (skillPaths.length === 0 && promptPaths.length === 0 && themePaths.length === 0) {
			return;
		}

		const extensionPaths: ResourceExtensionPaths = {
			skillPaths: this.buildExtensionResourcePaths(skillPaths),
			promptPaths: this.buildExtensionResourcePaths(promptPaths),
			themePaths: this.buildExtensionResourcePaths(themePaths),
		};

		this.#s.resourceLoader.extendResources(extensionPaths);
		this.#s.loadout.rebuildSystemPrompt(this.#s.session.getActiveToolNames());
	}

	buildExtensionResourcePaths(entries: Array<{ path: string; extensionPath: string }>): Array<{
		path: string;
		metadata: { source: string; scope: "temporary"; origin: "top-level"; baseDir?: string };
	}> {
		return entries.map((entry) => {
			const source = this.getExtensionSourceLabel(entry.extensionPath);
			const baseDir = isSyntheticPath(entry.extensionPath) ? undefined : dirname(entry.extensionPath);
			return {
				path: entry.path,
				metadata: {
					source,
					scope: "temporary",
					origin: "top-level",
					baseDir,
				},
			};
		});
	}

	getExtensionSourceLabel(extensionPath: string): string {
		if (isSyntheticPath(extensionPath)) {
			return `extension:${extensionPath.replace(/[<>]/g, "")}`;
		}
		const base = basename(extensionPath);
		const name = base.replace(/\.(ts|js)$/, "");
		return `extension:${name}`;
	}

	applyExtensionBindings(runner: ExtensionRunner): void {
		runner.setUIContext(this.#s.extensionUIContext, this.#s.extensionMode);
		runner.bindCommandContext(this.#s.extensionCommandContextActions);

		this.#s.extensionErrorUnsubscriber?.();
		this.#s.extensionErrorUnsubscriber = this.#s.extensionErrorListener
			? runner.onError(this.#s.extensionErrorListener)
			: undefined;
	}

	refreshCurrentModelFromRegistry(): void {
		const currentModel = this.#s.session.model;
		if (!currentModel) {
			return;
		}

		const refreshedModel = this.#s.modelRuntime.getModel(currentModel.provider, currentModel.id);
		if (!refreshedModel || refreshedModel === currentModel) {
			return;
		}

		this.#s.agent.state.model = refreshedModel;
	}

	bindExtensionCore(runner: ExtensionRunner): void {
		const getCommands = (): SlashCommandInfo[] => {
			const extensionCommands: SlashCommandInfo[] = runner.getRegisteredCommands().map((command) => ({
				name: command.invocationName,
				description: command.description,
				source: "extension",
				sourceInfo: command.sourceInfo,
			}));

			const templates: SlashCommandInfo[] = this.#s.session.promptTemplates.map((template) => ({
				name: template.name,
				description: template.description,
				source: "prompt",
				sourceInfo: template.sourceInfo,
			}));

			const skills: SlashCommandInfo[] = this.#s.resourceLoader
				.getSkills()
				.skills.filter((skill) => skill.userInvocable !== false)
				.map((skill) => ({
					name: `skill:${skill.name}`,
					description: skill.description,
					source: "skill",
					sourceInfo: skill.sourceInfo,
				}));

			return [...extensionCommands, ...templates, ...skills];
		};

		runner.bindCore(
			{
				sendMessage: (message, options) => {
					this.#s.session.sendCustomMessage(message, options).catch((err) => {
						runner.emitError({
							extensionPath: "<runtime>",
							event: "send_message",
							error: err instanceof Error ? err.message : String(err),
						});
					});
				},
				sendUserMessage: (content, options) => {
					this.#s.session.sendUserMessage(content, options).catch((err) => {
						runner.emitError({
							extensionPath: "<runtime>",
							event: "send_user_message",
							error: err instanceof Error ? err.message : String(err),
						});
					});
				},
				appendEntry: (customType, data) => {
					const entryId = this.#s.sessionManager.appendCustomEntry(customType, data);
					const entry = this.#s.sessionManager.getEntry(entryId);
					if (entry) {
						this.#s.dispatch.emit({ type: "entry_appended", entry });
					}
				},
				appendUsage: ({ kind, provider, model, usage, note }) => {
					const entry = this.#s.sessionManager.appendUsage(kind, provider, model, usage, note);
					this.#s.dispatch.emit({ type: "entry_appended", entry });
					this.#s.run.syncRemainingBudgetEnv();
				},
				setSessionName: (name, options) => {
					this.#s.session.setSessionName(name, options);
				},
				getSessionName: () => {
					return this.#s.sessionManager.getSessionName();
				},
				setLabel: (entryId, label) => {
					this.#s.sessionManager.appendLabelChange(entryId, label);
				},
				getActiveTools: () => this.#s.session.getActiveToolNames(),
				getAllTools: () => this.#s.session.getAllTools(),
				getSettings: () => this.#s.settingsManager.getSettings(),
				setActiveTools: (toolNames) => this.#s.session.setActiveToolsByName(toolNames),
				refreshTools: () => this.#s.tools.refreshToolRegistry(),
				getCommands,
				setModel: async (model) => {
					if (!this.#s.modelRuntime.hasConfiguredAuth(model.provider)) return false;
					await this.#s.session.setModel(model);
					return true;
				},
				getThinkingLevel: () => this.#s.session.thinkingLevel,
				setThinkingLevel: (level) => this.#s.session.setThinkingLevel(level),
			},
			{
				getModel: () => this.#s.session.model,
				getScopedModels: () => this.#s.scopedModels,
				isIdle: () => this.#s.session.isIdle,
				isProjectTrusted: () => this.#s.settingsManager.isProjectTrusted(),
				getSignal: () => this.#s.agent.signal,
				abort: () => {
					if (this.#s.extensionAbortHandler) {
						this.#s.extensionAbortHandler();
						return;
					}
					void this.#s.session.abort();
				},
				hasPendingMessages: () => this.#s.session.pendingMessageCount > 0,
				shutdown: () => {
					this.#s.extensionShutdownHandler?.();
				},
				getContextUsage: () => this.#s.session.getContextUsage(),
				compact: (options) => {
					void (async () => {
						try {
							const firstKeptEntryId = (options as { firstKeptEntryId?: string } | undefined)?.firstKeptEntryId;
							const result = firstKeptEntryId
								? await this.#s.session.compactUpTo(firstKeptEntryId, options?.customInstructions)
								: await this.#s.session.compact(options?.customInstructions);
							options?.onComplete?.(result);
						} catch (error) {
							const err = error instanceof Error ? error : new Error(String(error));
							options?.onError?.(err);
						}
					})();
				},
				getSystemPrompt: () => this.#s.session.systemPrompt,
				getSystemPromptOptions: () => this.#s.baseSystemPromptOptions,
				executeTool: (callerId, name, args, options) =>
					this.#s.toolHooks.executeNestedToolCall(callerId, name, args, options),
				getCallableTools: () => this.#s.tools.getCallableTools(),
				completeSideQuestion: (question, options) => this.#s.session.completeSideQuestion(question, options),
			},
			{
				registerProvider: (name, config) => {
					this.#s.modelRuntime.registerProvider(name, config);
					this.refreshCurrentModelFromRegistry();
				},
				registerNativeProvider: (provider) => {
					this.#s.modelRuntime.registerNativeProvider(provider);
					this.refreshCurrentModelFromRegistry();
				},
				unregisterProvider: (name) => {
					this.#s.modelRuntime.unregisterProvider(name);
					this.refreshCurrentModelFromRegistry();
				},
				registerVirtualModel: (definition) => {
					this.#s.modelRuntime.registerVirtualModel(definition);
					this.refreshCurrentModelFromRegistry();
				},
				unregisterVirtualModel: (provider, id) => {
					this.#s.modelRuntime.unregisterVirtualModel(provider, id);
					this.refreshCurrentModelFromRegistry();
				},
			},
		);
	}

	buildRuntime(options: {
		activeToolNames?: string[];
		flagValues?: Map<string, boolean | string>;
		includeAllExtensionTools?: boolean;
	}): void {
		const autoResizeImages = this.#s.settingsManager.getImageAutoResize();
		const shellCommandPrefix = this.#s.settingsManager.getShellCommandPrefix();
		const shellPath = this.#s.settingsManager.getShellPath();
		const previousSandbox = this.#s.sandboxRuntime;
		if (previousSandbox) {
			if (getActiveSandboxRuntime() === previousSandbox) {
				setActiveSandboxRuntime(undefined);
			}
			// Best effort: a failed close leaves temp dirs that the runtime's process-exit hook removes.
			previousSandbox.dispose().catch(() => {});
		}
		this.#s.sandboxRuntime = new SandboxRuntime({
			cwd: this.#s.cwd,
			shellPath,
		});
		setActiveSandboxRuntime(this.#s.sandboxRuntime);
		// The runtime sandbox (sandbox.enabled) spawns its own wrapped shell; otherwise the local operations apply the
		// opt-in bash wrap (sandbox.mode), so the two never nest.
		const sandboxedBashOperations = this.#s.sandboxRuntime.wrapBashOperations(
			createLocalBashOperations({ shellPath, sandbox: () => this.#s.settingsManager.getNycodeSettings().sandbox }),
		);
		const getReadBeforeEditMode = (): ReadBeforeEditMode =>
			this.#s.settingsManager.getNycodeSettings().tools.edit.requireReadBeforeEdit;
		const baseToolDefinitions = this.#s.baseToolsOverride
			? Object.fromEntries(
					Object.entries(this.#s.baseToolsOverride).map(([name, tool]) => [
						name,
						createToolDefinitionFromAgentTool(tool),
					]),
				)
			: createAllToolDefinitions(this.#s.cwd, {
					read: { autoResizeImages, fileReadState: this.#s.fileReadState },
					// nycode: K8 background-on-timeout comes from the resolved Nycode settings
					grep: { searchV2: this.#s.experimental("searchV2") },
					find: { searchV2: this.#s.experimental("searchV2") },
					bash: {
						commandPrefix: shellCommandPrefix,
						shellPath,
						operations: sandboxedBashOperations,
						backgroundOnTimeout: this.#s.settingsManager.getNycodeSettings().tools.bash.backgroundOnTimeout,
						sandbox: () => this.#s.settingsManager.getNycodeSettings().sandbox,
						defaultTimeoutMs: this.#s.settingsManager.getNycodeSettings().tools.timeouts.bash,
					},
					edit: {
						fileReadState: this.#s.fileReadState,
						readBeforeEditMode: getReadBeforeEditMode,
						missHint: this.#s.experimental("editMissHint"),
					},
					write: {
						fileReadState: this.#s.fileReadState,
						readBeforeEditMode: getReadBeforeEditMode,
					},
				});

		this.#s.baseToolDefinitions = new Map(
			Object.entries(baseToolDefinitions).map(([name, tool]) => [name, tool as ToolDefinition]),
		);

		const extensionsResult = this.#s.resourceLoader.getExtensions();
		if (options.flagValues) {
			for (const [name, value] of options.flagValues) {
				extensionsResult.runtime.flagValues.set(name, value);
			}
		}

		this.#s.extensionRunner = new ExtensionRunner(
			extensionsResult.extensions,
			extensionsResult.runtime,
			this.#s.cwd,
			this.#s.sessionManager,
			new ModelRegistry(this.#s.modelRuntime),
		);
		this.#s.extensionRunner.setToolCallTimeoutMs(
			this.#s.settingsManager.getNycodeSettings().tools.timeouts.extension_tool_call,
		);
		if (this.#s.extensionRunnerRef) {
			this.#s.extensionRunnerRef.current = this.#s.extensionRunner;
		}
		this.bindExtensionCore(this.#s.extensionRunner);
		this.applyExtensionBindings(this.#s.extensionRunner);
		const compactUpToHandler: CompactUpToHandler = (firstKeptEntryId, customInstructions) =>
			this.#s.session.compactUpTo(firstKeptEntryId, customInstructions);
		this.#s.compactUpToHandler = compactUpToHandler;
		setCompactUpToHandler(compactUpToHandler);

		const defaultActiveToolNames = this.#s.baseToolsOverride
			? Object.keys(this.#s.baseToolsOverride)
			: ["read", "bash", "edit", "write"];
		const baseActiveToolNames = options.activeToolNames ?? defaultActiveToolNames;
		this.#s.tools.refreshToolRegistry({
			activeToolNames: baseActiveToolNames,
			includeAllExtensionTools: options.includeAllExtensionTools,
		});
	}

	async reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void> {
		if (this.#s.session.isStreaming) {
			throw new Error("Wait for the current response to finish before reloading.");
		}
		if (this.#s.session.isCompacting) {
			throw new Error("Wait for compaction to finish before reloading.");
		}

		const oldRunner = this.#s.extensionRunner;
		const previousFlagValues = oldRunner.getFlagValues();
		await emitSessionShutdownEvent(oldRunner, { type: "session_shutdown", reason: "reload" });
		oldRunner.invalidate();
		const getDefaultTools = () =>
			this.#s.usesDefaultTools
				? applyToolModifiers(
						this.#s.settingsManager.getDefaultTools() ?? DEFAULT_TOOL_NAMES,
						this.#s.defaultToolModifiers,
					)
				: [];
		const previousDefaultTools = new Set(getDefaultTools());
		await this.#s.settingsManager.reload();
		this.#s.input.syncQueueModesFromSettings();
		resetApiProviders();
		await this.#s.resourceLoader.reload();
		// Activate tools newly added to defaultTools. Removed ones stay active, and tools disabled
		// during the session stay disabled unless the setting newly adds them.
		const addedDefaultTools = getDefaultTools().filter((name) => !previousDefaultTools.has(name));
		// Tools the new extensions register later, such as MCP tools, are pending until then.
		for (const name of this.#s.session.getActiveToolNames()) this.#s.pendingToolNames.add(name);
		this.#s.restoredToolNames = new Set(this.#s.session.getActiveToolNames());
		this.buildRuntime({
			activeToolNames: [...this.#s.session.getActiveToolNames(), ...addedDefaultTools],
			flagValues: previousFlagValues,
			includeAllExtensionTools: true,
		});

		if (this.#s.extensionsBound) {
			await options?.beforeSessionStart?.();
			await this.#s.extensionRunner.emit({ type: "session_start", reason: "reload" });
			this.#s.extensionRunner.reportUnhandledMcpServers();
			await this.extendResourcesFromExtensions("reload");
		}
	}

	createReplacedSessionContext(): ReplacedSessionContext {
		const context = Object.defineProperties(
			{},
			Object.getOwnPropertyDescriptors(this.#s.extensionRunner.createCommandContext()),
		) as ReplacedSessionContext;
		context.sendMessage = (message, options) => this.#s.session.sendCustomMessage(message, options);
		context.sendUserMessage = (content, options) => this.#s.session.sendUserMessage(content, options);
		return context;
	}
}
