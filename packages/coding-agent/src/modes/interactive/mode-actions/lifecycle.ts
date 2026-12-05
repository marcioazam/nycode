/**
 * InteractiveMode methods, applied to InteractiveMode.prototype in interactive-mode.ts; `this` is the mode.
 */

import { getCapabilities, hyperlink, Spacer, TruncatedText } from "@nycode/tui";
import chalk from "chalk";
import { APP_NAME } from "../../../config.ts";
import { PROCESS_SHUTDOWN_TIMEOUT_MS } from "../../../core/lifecycle/process-shutdown.ts";
import type { SessionEntry } from "../../../core/session/session-manager.ts";
import { type LatestNycodeRelease, RELEASES_URL } from "../../../management-http/version-check.ts";
import { killTrackedDetachedChildren } from "../../../process/shell.ts";
import { flushStdout } from "../../../terminal/flush-stdout.ts";
import { AssistantMessageComponent } from "../components/messages/assistant-message.ts";
import { DynamicBorder } from "../components/widgets/dynamic-border.ts";
import { ThemedText } from "../components/widgets/themed-text.ts";
import { editInExternalEditor } from "../external-editor.ts";
import type { InteractiveMode } from "../interactive-mode.ts";
import { isExpandable } from "../mode-ui/chrome-components/expandable-text.ts";
import { formatResumeCommand } from "../mode-ui/command-text/resume-command.ts";
import { isDeadTerminalError, TERMINAL_LOST_EXIT_TIMEOUT_MS } from "../mode-ui/crash/crash-diagnostics.ts";
import { sanitizeDisplayLine, sanitizeDisplayLines } from "../mode-ui/display-text/sanitize-display-text.ts";
import * as notices from "../notices/index.ts";
import { theme } from "../theme/instance/theme-instance.ts";
import { type ControlsHost, installUiControls } from "../ui-controls/index.ts";
import { cacheLossNotice } from "./selectors.ts";

/** An assistant reply that was aborted before any text or tool call: thinking blocks do not count as an answer. */
function isEmptyAbortedReply(entry: SessionEntry | undefined): boolean {
	if (entry?.type !== "message" || entry.message.role !== "assistant") return false;
	const { stopReason, content } = entry.message;
	return (
		stopReason === "aborted" &&
		content.every((block) => block.type === "thinking" || (block.type === "text" && block.text.trim() === ""))
	);
}

/**
 * Esc while the model has not answered yet: abort, and when the only thing after the last user message is one
 * empty aborted reply, step the session leaf back before that message and give its text back to the editor.
 * The session file stays append-only: the pair remains on a dead branch that /tree can still reach.
 */
async function retractUnansweredPrompt(mode: InteractiveMode): Promise<void> {
	const lastUser = mode.sessionManager
		.getBranch()
		.findLast((entry) => entry.type === "message" && entry.message.role === "user");
	await mode.session.abort();
	if (!lastUser) return;
	const branch = mode.sessionManager.getBranch();
	const after = branch.slice(branch.findIndex((entry) => entry.id === lastUser.id) + 1);
	if (after.length !== 1 || !isEmptyAbortedReply(after[0])) return;
	// The user may have started typing while the abort settled.
	if (mode.editor.getText().trim()) return;
	try {
		const result = await mode.session.navigateTree(lastUser.id, { reason: "retract" });
		if (result.cancelled) return;
		mode.chatContainer.clear();
		mode.renderInitialMessages();
		if (result.editorText) mode.editor.setText(result.editorText);
	} catch (error) {
		mode.showError(error instanceof Error ? error.message : String(error));
	}
}

/** Ctrl+C/D/Z, shutdown and signals, follow-ups, toggles, notifications and message queues. */
export const lifecycleMethods = {
	// =========================================================================
	// Key handlers
	// =========================================================================

	handleCtrlC(this: InteractiveMode): void {
		const now = Date.now();
		if (now - this.lastSigintTime < 500) {
			void this.shutdown();
		} else {
			this.clearEditor();
			this.lastSigintTime = now;
		}
	},

	handleCtrlD(this: InteractiveMode): void {
		// Only called when editor is empty (enforced by CustomEditor)
		void this.shutdown();
	},

	async shutdown(this: InteractiveMode, options?: { fromSignal?: boolean }): Promise<void> {
		if (this.isShuttingDown) return;
		this.isShuttingDown = true;
		// Keep signal handlers registered until terminal cleanup has completed.
		// `signal-exit` checks the listener list during the same SIGTERM/SIGHUP
		// dispatch and re-sends the signal if only its own listeners remain.
		// Bounds a hung dispose. No clearTimeout: every path below ends in process.exit, and a throw must still exit.
		setTimeout(() => this.forceExitStuckShutdown(0), PROCESS_SHUTDOWN_TIMEOUT_MS).unref();

		if (options?.fromSignal) {
			// Signal-triggered shutdown (SIGTERM/SIGHUP, SIGBREAK on Windows). Emit extension cleanup
			// (session_shutdown) BEFORE touching the terminal. Extension teardown
			// such as removing sockets does not write to the tty, so it must not be
			// skipped if a later terminal-restore write fails on a dead or stalled
			// terminal. If the terminal is gone, dispose() still runs to the end:
			// the stream error handler only bounds the remaining shutdown with
			// handleTerminalLost's timeout, and the restore writes fail harmlessly.
			await this.runtimeHost.dispose();
			this.themeController.disableAutoSync();
			await this.ui.terminal.drainInput(1000);
			this.stop();
			await flushStdout();
			killTrackedDetachedChildren();
			process.exit(0);
		}

		// Interactive quit (Ctrl+D, Ctrl+C, /quit, extension shutdown()). Stop the
		// TUI before emitting shutdown events so extension UI cleanup cannot repaint
		// the final frame while the process is exiting.
		// Drain any in-flight Kitty key release events before stopping.
		// This prevents escape sequences from leaking to the parent shell over slow SSH.
		this.themeController.disableAutoSync();
		await this.ui.terminal.drainInput(1000);
		// The user ended nycode, so the terminal must not bring it back. Signal shutdowns above keep the command.
		this.programResume?.clear();

		this.stop();
		await this.runtimeHost.dispose();

		const resumeCommand = formatResumeCommand(this.sessionManager);
		if (resumeCommand) {
			// Own line so the command can be selected with a triple-click (#12237).
			process.stdout.write(`${chalk.dim("To resume this session:")}\n${resumeCommand}\n`);
		}

		await flushStdout();
		// dispose() only starts killing a running `!` command, which on Windows loses the race with
		// exit. After the last await, so it also catches a shell spawned after the abort.
		killTrackedDetachedChildren();
		process.exit(0);
	},

	/** Exit while a graceful shutdown is stuck: kill shell trees and restore the terminal on a best-effort basis. */
	forceExitStuckShutdown(this: InteractiveMode, code: number): never {
		killTrackedDetachedChildren();
		try {
			// The signal path disposes before stopping the TUI, so raw mode and the hidden cursor may still be active.
			this.ui.stop();
		} catch {
			// A dead terminal cannot be restored; exiting is all that is left.
		}
		process.exit(code);
	},

	/**
	 * Shut down after the terminal went away (see DEAD_TERMINAL_ERROR_CODES). No output can be shown
	 * and no input can arrive anymore, so running on would leave a headless process nobody can reach.
	 * Unix usually sends SIGHUP as well, which starts the signal shutdown; Windows sends no signal when
	 * the console host exits, so this is its only shutdown path (#12317).
	 *
	 * Like the signal shutdown, it settles the session and emits session_shutdown so the aborted turn is
	 * saved and extensions can stop their work, but it writes nothing to the terminal. The error is
	 * recorded instead, so the next start can say why nycode disappeared; stderr is the same dead terminal.
	 * A shutdown that is already running (SIGHUP) finishes on its own and records nothing. Either way
	 * the process exits with 129 (128 + SIGHUP) after at most TERMINAL_LOST_EXIT_TIMEOUT_MS.
	 */
	handleTerminalLost(this: InteractiveMode, error: Error): void {
		if (this.terminalLost) return;
		this.terminalLost = true;
		const exit = () => {
			// dispose() only starts killing a running `!` command (see shutdown()).
			killTrackedDetachedChildren();
			process.exit(129);
		};
		setTimeout(exit, TERMINAL_LOST_EXIT_TIMEOUT_MS);
		if (this.isShuttingDown) return;
		this.isShuttingDown = true;
		this.recordCrash("terminal_lost", error);
		killTrackedDetachedChildren();
		void this.runtimeHost.dispose().finally(exit);
	},

	/**
	 * Last-resort handler for uncaught exceptions. The TUI puts stdin into raw
	 * mode and hides the cursor; without this handler, an uncaught throw from
	 * anywhere (e.g. an extension's async `ChildProcess.on("exit")` callback)
	 * tears down the process while leaving the terminal in raw mode with no
	 * cursor, requiring `stty sane && reset` to recover.
	 *
	 * Unlike handleTerminalLost, the terminal is still alive here, so we
	 * call ui.stop() to restore cooked mode, the cursor, and disable bracketed
	 * paste / Kitty / modifyOtherKeys sequences.
	 *
	 * Terminal errors never get here: they are emitted on the std streams,
	 * whose error handler takes them. An uncaught EPIPE or EIO comes from
	 * something else, such as a write to the stdin of an exited child process,
	 * and is a real crash (#12317).
	 */
	uncaughtCrash(this: InteractiveMode, error: Error): never {
		if (this.isShuttingDown) {
			process.exit(1);
		}
		this.isShuttingDown = true;
		// Best effort: each step may fail on a half-torn-down process, and the exit below must still happen.
		try {
			this.unregisterSignalHandlers();
		} catch {
			// Nothing left to unregister on a crashed process.
		}
		try {
			killTrackedDetachedChildren();
		} catch {
			// A child that cannot be killed must not block the exit.
		}
		try {
			this.ui.stop();
		} catch {
			// A dead terminal cannot be restored.
		}
		console.error(`${APP_NAME} exiting due to uncaughtException:`);
		console.error(error);
		const extensionHint = this.getCrashExtensionHint(error);
		if (extensionHint) console.error(`\n${extensionHint}`);
		if (this.recordCrash("uncaught_exception", error)) {
			console.error(`\n${this.crashReportInstructions()}`);
		}
		process.exit(1);
	},

	/**
	 * Check if shutdown was requested and perform shutdown if so.
	 */
	async checkShutdownRequested(this: InteractiveMode): Promise<void> {
		if (!this.shutdownRequested) return;
		await this.shutdown();
	},

	registerSignalHandlers(this: InteractiveMode): void {
		this.unregisterSignalHandlers();

		const signals: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];
		// Without a listener, a console Ctrl+Break ends the process without running any JavaScript,
		// leaving the alternate screen, mouse reporting and keyboard modes on (#12133). Raw mode does
		// not block it, and a console child calling GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT) on a
		// process that is not a group leader sends it to every process in the console.
		if (process.platform === "win32") signals.push("SIGBREAK");
		let signalCount = 0;

		for (const signal of signals) {
			const exitCode = signal === "SIGHUP" ? 129 : 143;
			const handler = () => {
				signalCount += 1;
				// SIGHUP no longer hard-exits on the first signal: graceful shutdown emits
				// session_shutdown first, then attempts terminal restore. A genuinely dead terminal
				// surfaces as EIO, which the stream error handler turns into a bounded
				// wait for this shutdown (see #4144, #5080). A repeated signal
				// while cleanup is already stuck escalates immediately instead of returning
				// early from `if (this.isShuttingDown) return`.
				killTrackedDetachedChildren();
				if (signalCount > 1 && this.isShuttingDown) {
					this.forceExitStuckShutdown(exitCode);
				}
				void this.shutdown({ fromSignal: true });
			};
			process.prependListener(signal, handler);
			this.signalCleanupHandlers.push(() => process.off(signal, handler));
		}

		const terminalErrorHandler = (error: Error) => {
			if (!isDeadTerminalError(error)) throw error;
			this.handleTerminalLost(error);
		};
		// stdin needs the handler too: once the terminal is gone, reads and setRawMode
		// fail with EIO (orphaned background process group) or ENOTTY (revoked tty).
		// Node emits these as stream errors, which are uncaught without a listener.
		for (const stream of [process.stdin, process.stdout, process.stderr]) {
			stream.on("error", terminalErrorHandler);
			this.signalCleanupHandlers.push(() => stream.off("error", terminalErrorHandler));
		}

		// Restore the terminal before the process dies on any uncaught throw.
		// Without this, an unhandled exception from extension code (or anywhere
		// in Nycode) leaves the terminal in raw mode with no cursor.
		const uncaughtExceptionHandler = (error: Error) => this.uncaughtCrash(error);
		process.prependListener("uncaughtException", uncaughtExceptionHandler);
		this.signalCleanupHandlers.push(() => process.off("uncaughtException", uncaughtExceptionHandler));
	},

	unregisterSignalHandlers(this: InteractiveMode): void {
		for (const cleanup of this.signalCleanupHandlers) {
			cleanup();
		}
		this.signalCleanupHandlers = [];
	},

	handleCtrlZ(this: InteractiveMode): void {
		if (process.platform === "win32") {
			this.showStatus("Suspend to background is not supported on Windows");
			return;
		}

		// Keep the event loop alive while suspended. Without this, stopping the TUI
		// can leave Node with no ref'ed handles, causing the process to exit on fg
		// before the SIGCONT handler gets a chance to restore the terminal.
		const suspendKeepAlive = setInterval(() => {}, 2 ** 30);

		// Ignore SIGINT while suspended so Ctrl+C in the terminal does not
		// kill the backgrounded process. The handler is removed on resume.
		const ignoreSigint = () => {};
		process.on("SIGINT", ignoreSigint);

		// Set up handler to restore TUI when resumed
		process.once("SIGCONT", () => {
			clearInterval(suspendKeepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			this.ui.start();
			this.programResume?.reportAgain();
			this.ui.requestRender(true);
		});

		try {
			// Stop the TUI (restore terminal to normal mode)
			this.ui.stop();

			// Send SIGTSTP to process group (pid=0 means all processes in group)
			process.kill(0, "SIGTSTP");
		} catch (error) {
			clearInterval(suspendKeepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			throw error;
		}
	},

	async handleFollowUp(this: InteractiveMode): Promise<void> {
		const text = (this.editor.getExpandedText?.() ?? this.editor.getText()).trim();
		if (!text) return;

		// Queue input during compaction (extension commands execute immediately)
		if (this.session.isCompacting) {
			if (this.isExtensionCommand(text)) {
				this.editor.addToHistory?.(text);
				this.editor.setText("");
				await this.session.prompt(text);
			} else {
				this.queueCompactionMessage(text, "followUp");
			}
			return;
		}

		// Alt+Enter queues a follow-up message (waits until agent finishes)
		// This handles extension commands (execute immediately), prompt template expansion, and queueing
		if (this.session.isStreaming) {
			this.editor.addToHistory?.(text);
			this.editor.setText("");
			await this.session.prompt(text, { streamingBehavior: "followUp" });
			this.updatePendingMessagesDisplay();
			this.ui.requestRender();
		}
		// If not streaming, Alt+Enter acts like regular Enter (trigger onSubmit)
		else if (this.editor.onSubmit) {
			const raw = this.editor.getText().trim();
			this.editor.setText("");
			this.editor.onSubmit(text, raw);
		}
	},

	handleDequeue(this: InteractiveMode): void {
		const restored = this.restoreQueuedMessagesToEditor();
		if (restored === 0) {
			this.showStatus("No queued messages to restore");
		} else {
			this.showStatus(`Restored ${restored} queued message${restored > 1 ? "s" : ""} to editor`);
		}
	},

	updateEditorBorderColor(this: InteractiveMode): void {
		installUiControls(this as unknown as ControlsHost); // nycode: K19
		if (this.isBashMode) {
			this.editor.borderColor = theme.getBashModeBorderColor();
		} else {
			const level = this.session.thinkingLevel || "off";
			this.editor.borderColor = theme.getThinkingBorderColor(level);
		}
		this.activeStatusIndicator?.invalidate();
		this.ui.requestRender();
	},

	cycleThinkingLevel(this: InteractiveMode): void {
		const newLevel = this.session.cycleThinkingLevel();
		if (newLevel === undefined) {
			this.showStatus("Current model does not support thinking");
		} else {
			this.footer.invalidate();
			this.updateEditorBorderColor();
			this.showStatus(`Thinking level: ${newLevel}`);
		}
	},

	async cycleModel(this: InteractiveMode, direction: "forward" | "backward"): Promise<void> {
		try {
			const result = await this.session.cycleModel(direction);
			if (result === undefined) {
				const msg = this.session.scopedModels.length > 0 ? "Only one model in scope" : "Only one model available";
				this.showStatus(msg);
			} else {
				this.footer.invalidate();
				this.updateEditorBorderColor();
				const thinkingStr =
					result.model.reasoning && result.thinkingLevel !== "off" ? ` (thinking: ${result.thinkingLevel})` : "";
				this.showStatus(
					`Switched to ${result.model.name || result.model.id}${thinkingStr}${cacheLossNotice(this, result.model)}`,
				);
				void this.maybeWarnAboutAnthropicSubscriptionAuth(result.model);
			}
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	},

	toggleToolOutputExpansion(this: InteractiveMode): void {
		this.setToolsExpanded(!this.toolOutputExpanded);
	},

	setToolsExpanded(this: InteractiveMode, expanded: boolean): void {
		if (expanded === this.toolOutputExpanded) return;

		this.toolOutputExpanded = expanded;
		const activeHeader = this.customHeader ?? this.builtInHeader;
		if (isExpandable(activeHeader)) {
			activeHeader.setExpanded(expanded);
		}
		for (const container of [this.loadedResourcesContainer, this.chatContainer, this.pendingMessagesContainer]) {
			for (const child of container.children) {
				if (isExpandable(child)) {
					child.setExpanded(expanded);
				}
			}
		}
		this.showStatus(`Tool output: ${expanded ? "expanded" : "collapsed"}`);
	},

	/** Update rendered assistant messages without rebuilding live tool components. */
	updateThinkingBlockVisibility(this: InteractiveMode): void {
		for (const child of this.chatContainer.children) {
			if (child instanceof AssistantMessageComponent) {
				child.setHideThinkingBlock(this.hideThinkingBlock);
			}
		}
		this.ui.requestRender();
	},

	toggleThinkingBlockVisibility(this: InteractiveMode): void {
		this.hideThinkingBlock = !this.hideThinkingBlock;
		this.settingsManager.setHideThinkingBlock(this.hideThinkingBlock);
		this.updateThinkingBlockVisibility();
		this.showStatus(`Thinking blocks: ${this.hideThinkingBlock ? "hidden" : "visible"}`);
	},

	async handleOpenExternalEditor(this: InteractiveMode): Promise<void> {
		const editorCmd = this.settingsManager.getExternalEditorCommand();
		const content = this.editor.getExpandedText?.() ?? this.editor.getText();
		this.ui.stop();
		try {
			const result = await editInExternalEditor({
				command: editorCmd,
				content,
			});
			if (result.status === "complete") {
				this.editor.setText(result.content);
			} else {
				this.showStatus(result.message);
			}
		} finally {
			this.ui.start();
			this.ui.requestRender(true);
		}
	},

	// =========================================================================
	// UI helpers
	// =========================================================================

	clearEditor(this: InteractiveMode): void {
		this.editor.setText("");
		this.ui.requestRender();
	},

	showError(this: InteractiveMode, rawErrorMessage: string): void {
		// Error text comes from providers, extensions and the file system: no escape sequences reach the terminal.
		const errorMessage = sanitizeDisplayLines(rawErrorMessage);
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new ThemedText(
				() => theme.fg("error", notices.withoutPrefix(errorMessage) ?? `Error: ${errorMessage}`),
				this.outputPad,
				0,
			),
		); // nycode: K17
		this.ui.requestRender();
	},

	showWarning(this: InteractiveMode, rawWarningMessage: string): void {
		const warningMessage = sanitizeDisplayLines(rawWarningMessage);
		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(
			new ThemedText(
				() => theme.fg("warning", notices.withoutPrefix(warningMessage) ?? `Warning: ${warningMessage}`),
				1,
				0,
			),
		); // nycode: K17
		this.ui.requestRender();
	},

	showNewVersionNotification(this: InteractiveMode, release: LatestNycodeRelease): void {
		const updateInstruction = () =>
			theme.fg("muted", `New version ${sanitizeDisplayLine(release.version)} is available. Run `) +
			theme.fg("accent", `${APP_NAME} update`);
		const changelogUrl = RELEASES_URL;
		const changelogLine = () => {
			const changelogLink = getCapabilities().hyperlinks
				? hyperlink(theme.fg("accent", changelogUrl), changelogUrl)
				: theme.fg("accent", changelogUrl);
			return theme.fg("muted", "Changelog: ") + changelogLink;
		};

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.chatContainer.addChild(
			new ThemedText(() => `${theme.bold(theme.fg("warning", "Update Available"))}\n${updateInstruction()}`, 1, 0),
		);
		this.chatContainer.addChild(new ThemedText(changelogLine, 1, 0));
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.ui.requestRender();
	},

	showPackageUpdateNotification(this: InteractiveMode, packages: string[]): void {
		const updateInstruction = () =>
			theme.fg("muted", "Package updates are available. Run ") +
			theme.fg("accent", `${APP_NAME} update --extensions`);
		const packageLines = packages.map((pkg) => `- ${sanitizeDisplayLine(pkg)}`).join("\n");

		this.chatContainer.addChild(new Spacer(1));
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.chatContainer.addChild(
			new ThemedText(
				() =>
					`${theme.bold(theme.fg("warning", "Package Updates Available"))}\n${updateInstruction()}\n${theme.fg("muted", "Packages:")}\n${packageLines}`,
				1,
				0,
			),
		);
		this.chatContainer.addChild(new DynamicBorder((text) => theme.fg("warning", text)));
		this.ui.requestRender();
	},

	/**
	 * Get all queued messages (read-only).
	 * Combines session queue and compaction queue.
	 */
	getAllQueuedMessages(this: InteractiveMode): { steering: string[]; followUp: string[] } {
		return {
			steering: [
				...this.session.getSteeringMessages(),
				...this.compactionQueuedMessages.filter((msg) => msg.mode === "steer").map((msg) => msg.text),
			],
			followUp: [
				...this.session.getFollowUpMessages(),
				...this.compactionQueuedMessages.filter((msg) => msg.mode === "followUp").map((msg) => msg.text),
			],
		};
	},

	/**
	 * Clear all queued messages and return their contents.
	 * Clears both session queue and compaction queue.
	 */
	clearAllQueues(this: InteractiveMode): { steering: string[]; followUp: string[] } {
		const { steering, followUp } = this.session.clearQueue();
		const compactionSteering = this.compactionQueuedMessages
			.filter((msg) => msg.mode === "steer")
			.map((msg) => msg.text);
		const compactionFollowUp = this.compactionQueuedMessages
			.filter((msg) => msg.mode === "followUp")
			.map((msg) => msg.text);
		this.compactionQueuedMessages = [];
		return {
			steering: [...steering, ...compactionSteering],
			followUp: [...followUp, ...compactionFollowUp],
		};
	},

	updatePendingMessagesDisplay(this: InteractiveMode): void {
		this.pendingMessagesContainer.clear();
		// User bash output shown while the agent works lives here until it moves to the chat.
		for (const component of this.pendingBashComponents) {
			this.pendingMessagesContainer.addChild(component);
		}
		const { steering: steeringMessages, followUp: followUpMessages } = this.getAllQueuedMessages();
		if (steeringMessages.length > 0 || followUpMessages.length > 0) {
			this.pendingMessagesContainer.addChild(new Spacer(1));
			for (const message of steeringMessages) {
				const text = theme.fg("dim", `Steering: ${message}`);
				this.pendingMessagesContainer.addChild(new TruncatedText(text, 1, 0));
			}
			for (const message of followUpMessages) {
				const text = theme.fg("dim", `Follow-up: ${message}`);
				this.pendingMessagesContainer.addChild(new TruncatedText(text, 1, 0));
			}
			const dequeueHint = this.getAppKeyDisplay("app.message.dequeue");
			const hintText = theme.fg("dim", `↳ ${dequeueHint} to edit all queued messages`);
			this.pendingMessagesContainer.addChild(new TruncatedText(hintText, 1, 0));
		}
	},

	restoreQueuedMessagesToEditor(this: InteractiveMode, options?: { abort?: boolean; currentText?: string }): number {
		const { steering, followUp } = this.clearAllQueues();
		const allQueued = [...steering, ...followUp];
		if (allQueued.length === 0) {
			this.updatePendingMessagesDisplay();
			if (options?.abort) {
				// Esc with nothing queued: when the model has not answered yet and the editor is empty, retract the prompt.
				const retract =
					this.session.isStreaming &&
					!(options.currentText ?? this.editor.getExpandedText?.() ?? this.editor.getText()).trim();
				if (retract) void retractUnansweredPrompt(this);
				else void this.session.abort();
			}
			return 0;
		}
		const queuedText = allQueued.join("\n\n");
		const currentText = options?.currentText ?? this.editor.getExpandedText?.() ?? this.editor.getText();
		const combinedText = [queuedText, currentText].filter((t) => t.trim()).join("\n\n");
		this.editor.setText(combinedText);
		this.updatePendingMessagesDisplay();
		if (options?.abort) {
			void this.session.abort();
		}
		return allQueued.length;
	},

	queueCompactionMessage(this: InteractiveMode, text: string, mode: "steer" | "followUp"): void {
		this.compactionQueuedMessages.push({ text, mode });
		this.editor.addToHistory?.(text);
		this.editor.setText("");
		this.updatePendingMessagesDisplay();
		this.showStatus("Queued message for after compaction");
	},

	isExtensionCommand(this: InteractiveMode, text: string): boolean {
		if (!text.startsWith("/")) return false;

		const extensionRunner = this.session.extensionRunner;

		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		return !!extensionRunner.getCommand(commandName);
	},
};
