/**
 * InteractiveMode methods, applied to InteractiveMode.prototype in interactive-mode.ts; `this` is the mode.
 */

import * as fs from "node:fs";
import type { Model } from "@nycode/ai/compat";
import { Spacer } from "@nycode/tui";
import { copyToClipboard } from "../../../clipboard/clipboard.ts";
import { resolveTreeNavigationTarget } from "../../../core/agent-session/user-actions/tree-navigation.ts";
import { hasSessionCwd, sessionCwdTransition, type TransitionHost } from "../../../core/cwd-switch/transition.ts";
import type { ExtensionCommandContext } from "../../../core/extensions/index.ts";
import { resolveModelScopeFromModels } from "../../../core/models/model-resolver.ts";
import { MissingSessionCwdError } from "../../../core/session/session-cwd.ts";
import { SessionLockError, SessionManager } from "../../../core/session/session-manager.ts";
import { BranchSummaryStatusIndicator } from "../components/input-area/status-indicator.ts";
import { ScopedModelsSelectorComponent } from "../components/model-selectors/scoped-models-selector.ts";
import { SessionSelectorComponent } from "../components/session-selectors/session-selector.ts";
import { TreeSelectorComponent } from "../components/session-selectors/tree-selector.ts";
import { UserMessageSelectorComponent } from "../components/session-selectors/user-message-selector.ts";
import type { InteractiveMode } from "../interactive-mode.ts";
import { refreshModelCatalogs } from "../model-catalog-refresh.ts";
import { type ResumeHost, showResumeDivider } from "../resume-divider/index.ts";

type SwitchSessionOptions = Parameters<ExtensionCommandContext["switchSession"]>[1];

/** The `withSession` callback to forward, if any: an absent one must stay absent (exactOptionalPropertyTypes). */
function withSessionOption(options: SwitchSessionOptions) {
	return options?.withSession === undefined ? {} : { withSession: options.withSession };
}

/** Model, message, tree and session selectors; resume and fork. */
export const sessionSelectorMethods = {
	showModelsSelector(this: InteractiveMode): void {
		let availableModels = [...this.session.modelRuntime.getAvailableSnapshot()];
		let availableModelIds = new Set(availableModels.map((model) => `${model.provider}/${model.id}`));
		const configuredPatterns = this.settingsManager.getEnabledModels();
		const sessionScopedModels = this.session.scopedModels;
		const configuredEnabledIds = (models: readonly Model<any>[]): string[] | null => {
			if (!configuredPatterns?.length) return null;
			const resolved = resolveModelScopeFromModels(configuredPatterns, models);
			const ids = resolved.scopedModels.map((scoped) => `${scoped.model.provider}/${scoped.model.id}`);
			for (const diagnostic of resolved.diagnostics) {
				if (diagnostic.code === "no-match" && !ids.includes(diagnostic.pattern)) ids.push(diagnostic.pattern);
			}
			return ids;
		};

		let currentEnabledIds =
			sessionScopedModels.length > 0
				? sessionScopedModels.map((scoped) => `${scoped.model.provider}/${scoped.model.id}`)
				: configuredEnabledIds(availableModels);
		let selectionChanged = false;

		const updateSessionModels = (enabledIds: string[] | null): void => {
			currentEnabledIds = enabledIds === null ? null : [...enabledIds];
			const hasEnabledAvailableModel = enabledIds?.some((id) => availableModelIds.has(id)) ?? false;
			const allAvailableModelsEnabled =
				enabledIds !== null && [...availableModelIds].every((id) => enabledIds.includes(id));
			if (enabledIds && hasEnabledAvailableModel && !allAvailableModelsEnabled) {
				const newScopedModels = resolveModelScopeFromModels(enabledIds, availableModels).scopedModels;
				this.session.setScopedModels(newScopedModels);
			} else {
				this.session.setScopedModels([]);
			}
			this.updateAvailableProviderCount();
			this.ui.requestRender();
		};

		this.showSelector((done) => {
			let disposed = false;
			let timedOut = false;
			const controller = new AbortController();
			const timeout = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, 15_000);
			const selector = new ScopedModelsSelectorComponent(
				{
					allModels: availableModels,
					enabledModelIds: currentEnabledIds,
					refreshStatus: "Refreshing model catalogs…",
				},
				{
					onChange: (enabledIds) => {
						selectionChanged = true;
						updateSessionModels(enabledIds);
					},
					onPersist: (enabledIds) => {
						const allEnabled =
							enabledIds !== null &&
							enabledIds.length === availableModels.length &&
							enabledIds.every((id) => availableModelIds.has(id));
						const newPatterns = enabledIds === null || allEnabled ? undefined : enabledIds;
						this.settingsManager.setEnabledModels(newPatterns ? [...newPatterns] : undefined);
						this.showStatus("Model selection saved to settings");
					},
					onCancel: () => {
						done();
						this.ui.requestRender();
					},
				},
			);
			void refreshModelCatalogs(this.session.modelRuntime, controller.signal)
				.then((result) => {
					if (disposed) return;
					availableModels = [...this.session.modelRuntime.getAvailableSnapshot()];
					availableModelIds = new Set(availableModels.map((model) => `${model.provider}/${model.id}`));
					if (!selectionChanged && sessionScopedModels.length === 0) {
						currentEnabledIds = configuredEnabledIds(availableModels);
						selector.updateModels(availableModels, currentEnabledIds);
					} else {
						selector.updateModels(availableModels);
					}
					if (currentEnabledIds !== null) updateSessionModels(currentEnabledIds);
					if (result.aborted && timedOut) {
						selector.setRefreshStatus("Model refresh timed out; showing cached models.", "warning");
					} else if (result.errors.size > 0) {
						selector.setRefreshStatus(
							`Could not refresh ${[...result.errors.keys()].join(", ")}; showing cached models.`,
							"warning",
						);
					} else {
						selector.setRefreshStatus("Model catalogs refreshed.", "success");
					}
					this.ui.requestRender();
				})
				.catch((error: unknown) => {
					if (disposed) return;
					selector.setRefreshStatus(
						timedOut
							? "Model refresh timed out; showing cached models."
							: `Could not refresh model catalogs: ${error instanceof Error ? error.message : String(error)}`,
						"warning",
					);
					this.ui.requestRender();
				})
				.finally(() => clearTimeout(timeout));
			return {
				component: selector,
				focus: selector,
				dispose: () => {
					disposed = true;
					clearTimeout(timeout);
					controller.abort();
				},
			};
		});
	},

	showUserMessageSelector(this: InteractiveMode): void {
		const userMessages = this.session.getUserMessagesForForking();

		if (userMessages.length === 0) {
			this.showStatus("No messages to fork from");
			return;
		}

		const initialSelectedId = userMessages.at(-1)?.entryId;

		this.showSelector((done) => {
			const selector = new UserMessageSelectorComponent(
				userMessages.map((m) => ({ id: m.entryId, text: m.text })),
				async (entryId) => {
					done();
					try {
						const result = await this.runtimeHost.fork(entryId);
						if (result.cancelled) {
							this.ui.requestRender();
							return;
						}

						this.editor.setText(result.selectedText ?? "");
						this.showStatus("Forked to new session");
					} catch (error: unknown) {
						this.showError(error instanceof Error ? error.message : String(error));
					}
				},
				() => {
					done();
					this.ui.requestRender();
				},
				initialSelectedId,
			);
			return { component: selector, focus: selector.getMessageList() };
		});
	},

	async handleCloneCommand(this: InteractiveMode): Promise<void> {
		const leafId = this.sessionManager.getLeafId();
		if (!leafId) {
			this.showStatus("Nothing to clone yet");
			return;
		}

		try {
			const result = await this.runtimeHost.fork(leafId, { position: "at" });
			if (result.cancelled) {
				this.ui.requestRender();
				return;
			}

			this.editor.setText("");
			this.showStatus("Cloned to new session");
		} catch (error: unknown) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	},

	showTreeSelector(this: InteractiveMode, initialSelectedId?: string): void {
		const tree = this.sessionManager.getTree();
		const realLeafId = this.sessionManager.getLeafId();
		const initialFilterMode = this.settingsManager.getTreeFilterMode();

		if (tree.length === 0) {
			this.showStatus("No entries in session");
			return;
		}

		this.showSelector((done) => {
			const selector = new TreeSelectorComponent(
				tree,
				realLeafId,
				this.ui.terminal.rows,
				async (entryId) => {
					// Selecting the current leaf is a no-op (already there), unless it is a user or custom message,
					// which moves the leaf to its parent.
					const entry = this.sessionManager.getEntry(entryId);
					if (
						entryId === this.sessionManager.getLeafId() &&
						entry &&
						resolveTreeNavigationTarget(entry).newLeafId === entryId
					) {
						done();
						this.showStatus("Already at this point");
						return;
					}

					// Ask about summarization
					done(); // Close selector first

					// Loop until user makes a complete choice or cancels to tree
					let wantsSummary = false;
					let customInstructions: string | undefined;

					// Check if we should skip the prompt (user preference to always default to no summary)
					if (!this.settingsManager.getBranchSummarySkipPrompt()) {
						while (true) {
							const summaryChoice = await this.showExtensionSelector("Summarize branch?", [
								"No summary",
								"Summarize",
								"Summarize with custom prompt",
							]);

							if (summaryChoice === undefined) {
								// User pressed escape - re-show tree selector with same selection
								this.showTreeSelector(entryId);
								return;
							}

							wantsSummary = summaryChoice !== "No summary";

							if (summaryChoice === "Summarize with custom prompt") {
								customInstructions = await this.showExtensionEditor("Custom summarization instructions");
								if (customInstructions === undefined) {
									// User cancelled - loop back to summary selector
									continue;
								}
							}

							// User made a complete choice
							break;
						}
					}

					// The user committed to navigating: stop the active response first.
					if (this.session.isStreaming) {
						this.restoreQueuedMessagesToEditor();
						await this.session.abort();
					}

					// Recheck after the dialogs and streaming abort, before replacing another operation's UI.
					if (this.session.isCompacting) {
						this.showError(
							"Wait for the current compaction or tree navigation to finish before navigating the session tree.",
						);
						return;
					}

					// Set up escape handler and status indicator if summarizing
					let showingSummaryIndicator = false;
					const originalOnEscape = this.defaultEditor.onEscape;

					if (wantsSummary) {
						this.defaultEditor.onEscape = () => {
							this.session.abortBranchSummary();
						};
						this.chatContainer.addChild(new Spacer(1));
						this.showStatusIndicator(new BranchSummaryStatusIndicator(this.ui));
						showingSummaryIndicator = true;
						this.ui.requestRender();
					}

					try {
						const result = await this.session.navigateTree(entryId, {
							summarize: wantsSummary,
							...(customInstructions === undefined ? {} : { customInstructions }),
						});

						if (result.aborted) {
							// Summarization aborted - re-show tree selector with same selection
							this.showStatus("Branch summarization cancelled");
							this.showTreeSelector(entryId);
							return;
						}
						if (result.cancelled) {
							this.showStatus("Navigation cancelled");
							return;
						}

						// Update UI
						this.chatContainer.clear();
						this.renderInitialMessages();
						if (result.editorText && !this.editor.getText().trim()) {
							this.editor.setText(result.editorText);
						}
						this.showStatus("Navigated to selected point");
						void this.flushCompactionQueue({ willRetry: false });
					} catch (error) {
						this.showError(error instanceof Error ? error.message : String(error));
					} finally {
						if (showingSummaryIndicator) {
							this.clearStatusIndicator("branchSummary");
						}
						this.defaultEditor.onEscape = originalOnEscape;
					}
				},
				() => {
					done();
					this.ui.requestRender();
				},
				(entryId, label) => {
					this.sessionManager.appendLabelChange(entryId, label);
					this.ui.requestRender();
				},
				initialSelectedId,
				initialFilterMode,
			);
			selector.onCopy = async (text) => {
				if (!text) {
					this.showError("Selected entry has no text to copy");
					return;
				}
				try {
					await copyToClipboard(text);
					this.showStatus("Copied selected message to clipboard");
				} catch (error) {
					this.showError(error instanceof Error ? error.message : String(error));
				}
			};
			return { component: selector, focus: selector };
		});
	},

	showSessionSelector(this: InteractiveMode): void {
		this.showSelector((done) => {
			const selector = new SessionSelectorComponent(
				(onProgress, signal) =>
					SessionManager.list(
						this.sessionManager.getCwd(),
						this.sessionManager.getCustomSessionDir(),
						onProgress,
						signal,
					),
				(onProgress, signal) =>
					SessionManager.listAll(this.sessionManager.getCustomSessionDir(), onProgress, signal),
				async (sessionPath) => {
					done();
					await this.handleResumeSession(sessionPath);
				},
				() => {
					done();
					this.ui.requestRender();
				},
				() => {
					void this.shutdown();
				},
				() => this.ui.requestRender(),
				{
					renameSession: async (sessionFilePath: string, nextName: string | undefined) => {
						const next = (nextName ?? "").trim();
						if (!next) return;
						const mgr = SessionManager.open(sessionFilePath);
						try {
							mgr.appendSessionInfo(next);
						} finally {
							// The rename opened its own writer: release its lock share so another process can resume it.
							mgr.dispose();
						}
					},
					showRenameHint: true,
					keybindings: this.keybindings,
				},

				this.sessionManager.getSessionFile(),
			);
			return { component: selector, focus: selector };
		});
	},

	async handleResumeSession(
		this: InteractiveMode,
		sessionPath: string,
		options?: SwitchSessionOptions,
	): Promise<{ cancelled: boolean }> {
		if (hasSessionCwd(options)) return sessionCwdTransition(this as unknown as TransitionHost, sessionPath, options); // nycode: K23
		this.clearStatusIndicator();
		try {
			const result = await this.runtimeHost.switchSession(sessionPath, {
				...withSessionOption(options),
				projectTrustContextFactory: (cwd) => this.createProjectTrustContext(cwd),
			});
			if (result.cancelled) {
				return result;
			}
			showResumeDivider(this as unknown as ResumeHost); // nycode: K20
			return result;
		} catch (error: unknown) {
			// SessionManager.open takes the lock before the teardown: the current session is intact, so refuse instead of crashing.
			if (error instanceof SessionLockError) {
				this.showError(`Cannot resume: ${error.message}. Close that nycode first.`);
				return { cancelled: true };
			}
			if (error instanceof MissingSessionCwdError) {
				const choice = await this.promptForMissingSessionCwd(error);
				// The recovery switches below are session replacements like the first one: a failure
				// after the teardown would otherwise escape into the extension-command machinery and
				// leave the process alive with the chrome hidden, so they get the same fatal treatment.
				try {
					switch (choice) {
						case "continue": {
							const result = await this.runtimeHost.switchSession(sessionPath, {
								cwdOverride: error.issue.fallbackCwd,
								...withSessionOption(options),
								projectTrustContextFactory: (cwd) => this.createProjectTrustContext(cwd),
							});
							if (!result.cancelled) this.showStatus(`Resumed session in ${error.issue.fallbackCwd}`);
							return result;
						}
						case "fork":
							return await this.switchToForkedSession(sessionPath, error.issue.fallbackCwd, options);
						case undefined:
							this.showStatus("Resume cancelled");
							return { cancelled: true };
					}
				} catch (recoveryError: unknown) {
					return this.handleFatalRuntimeError("Failed to resume session", recoveryError);
				}
			}
			return this.handleFatalRuntimeError("Failed to resume session", error);
		}
	},

	/** Fork a session whose stored cwd is gone into `cwd` and switch to the fork, like `--session <id>` from another project (#11060). */
	async switchToForkedSession(
		this: InteractiveMode,
		sourcePath: string,
		cwd: string,
		options?: SwitchSessionOptions,
	): Promise<{ cancelled: boolean }> {
		const fork = SessionManager.forkFrom(sourcePath, cwd, this.sessionManager.getCustomSessionDir());
		const forkPath = fork.getSessionFile();
		if (!forkPath) {
			fork.dispose();
			throw new Error("Forked session has no session file");
		}
		const result = await this.runtimeHost
			.switchSession(forkPath, {
				...withSessionOption(options),
				projectTrustContextFactory: (cwd) => this.createProjectTrustContext(cwd),
			})
			.finally(() => {
				// switchSession opens its own manager on the fork; this one only wrote it and must drop its lock share.
				fork.dispose();
			});
		if (result.cancelled) {
			// An extension vetoed the switch; drop the fork so cancelling leaves no copy behind.
			fs.rmSync(forkPath, { force: true });
			return result;
		}
		this.showStatus(`Forked into new session ${fork.getSessionId()} in ${cwd}`);
		return result;
	},
};
