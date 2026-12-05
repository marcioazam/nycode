/**
 * Read-only views of a session: statistics, context usage and its breakdown, HTML and JSONL export, bug report
 * summary and the last assistant text.
 */

import type { AssistantMessage } from "@nycode/ai/compat";
import { theme } from "../../../modes/interactive/theme/instance/theme-instance.ts";
import { getThemeByName } from "../../../modes/interactive/theme/theme.ts";
import type { RpcContextUsageBreakdown } from "../../../modes/rpc/rpc-types.ts";
import { generateBugReportSummary } from "../../bug-report/bug-report.ts";
import { calculateContextTokens, estimateProjectedContextTokens, estimateTokens } from "../../compaction/index.ts";
import { exportSessionToHtml, type ToolHtmlRenderer } from "../../export-html/index.ts";
import { createToolHtmlRenderer } from "../../export-html/tool-renderer.ts";
import type { ContextUsage } from "../../extensions/index.ts";
import { exportSessionToJsonl } from "../../session/session-export.ts";
import { getLatestCompactionEntry } from "../../session/session-manager.ts";
import { getTotalSessionUsage } from "../../session/usage-totals.ts";
import { experimentalEnabled } from "../../settings/settings-nycode.ts";
import type { SessionStats } from "../agent-session-types.ts";

import type { SessionState } from "../state/session-state.ts";

export class SessionReporting {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	/**
	 * Get session statistics. Aggregates over ALL session entries (including
	 * history that was compacted away), so token/cost totals reflect what was
	 * actually billed across the session.
	 */
	getSessionStats(): SessionStats {
		let userMessages = 0;
		let assistantMessages = 0;
		let toolResults = 0;
		let totalMessages = 0;
		let toolCalls = 0;
		const entries = this.#s.sessionManager.getEntries();
		const usageTotals = getTotalSessionUsage(entries);

		for (const entry of entries) {
			if (entry.type !== "message") continue;
			totalMessages++;
			const message = entry.message;
			if (message.role === "user") {
				userMessages++;
			} else if (message.role === "toolResult") {
				toolResults++;
			} else if (message.role === "assistant") {
				assistantMessages++;
				const assistantMsg = message as AssistantMessage;
				if (Array.isArray(assistantMsg.content)) {
					toolCalls += assistantMsg.content.filter((c) => c.type === "toolCall").length;
				}
			}
		}

		return {
			sessionFile: this.#s.session.sessionFile,
			sessionId: this.#s.session.sessionId,
			userMessages,
			assistantMessages,
			toolCalls,
			toolResults,
			totalMessages,
			tokens: {
				input: usageTotals.input,
				output: usageTotals.output,
				cacheRead: usageTotals.cacheRead,
				cacheWrite: usageTotals.cacheWrite,
				total: usageTotals.input + usageTotals.output + usageTotals.cacheRead + usageTotals.cacheWrite,
			},
			cost: usageTotals.cost,
			contextUsage: this.#s.session.getContextUsage(),
		};
	}

	getContextUsage(): ContextUsage | undefined {
		const model = this.#s.models.limitsModel();
		if (!model) return undefined;

		const contextWindow = model.contextWindow ?? 0;
		if (contextWindow <= 0) return undefined;

		// After compaction, the last assistant usage reflects pre-compaction context size.
		// We can only trust usage from an assistant that responded after the latest compaction.
		// If no such assistant exists, context token count is unknown until the next LLM response.
		const projection = this.#s.sessionManager.buildSessionProjection();
		const branch = this.#s.sessionManager.getBranch();
		const latestCompaction = getLatestCompactionEntry(branch);
		// experimental.anchoredContextDelta: estimate from the last usage plus a signed delta instead of "unknown".
		const anchored = experimentalEnabled(this.#s.settingsManager.getSettings(), process.env, "anchoredContextDelta");

		if (latestCompaction && !anchored) {
			const projectedAssistants = new Set(
				projection.entries.flatMap((entry) =>
					entry.messages.some(
						(message) =>
							message.role === "assistant" &&
							message.stopReason !== "aborted" &&
							message.stopReason !== "error" &&
							calculateContextTokens(message.usage) > 0,
					)
						? [entry.sourceEntry.id]
						: [],
				),
			);
			const compactionIndex = branch.findIndex((entry) => entry.id === latestCompaction.id);
			const hasPostCompactionUsage = branch
				.slice(compactionIndex + 1)
				.some((entry) => projectedAssistants.has(entry.id));
			if (!hasPostCompactionUsage) return { tokens: null, contextWindow, percent: null };
		}

		const estimate = estimateProjectedContextTokens(projection, branch, { anchored });
		const percent = (estimate.tokens / contextWindow) * 100;

		return {
			tokens: estimate.tokens,
			contextWindow,
			percent,
		};
	}

	getContextUsageBreakdown(): RpcContextUsageBreakdown | undefined {
		const usage = this.#s.session.getContextUsage();
		const maxTokens = usage?.contextWindow ?? this.#s.models.limitsModel()?.contextWindow ?? 0;
		if (maxTokens <= 0) return undefined;

		const estimateText = (text: string): number => (text.length > 0 ? Math.ceil(text.length / 4) : 0);
		const systemTokens = estimateText(this.#s.session.systemPrompt);
		const activeToolNames = new Set(this.#s.session.getActiveToolNames());
		const toolsTokens = this.#s.session
			.getAllTools()
			.filter((tool) => activeToolNames.has(tool.name))
			.reduce((sum, tool) => {
				const schema = tool.parameters ? JSON.stringify(tool.parameters) : "";
				return sum + estimateText(tool.name) + estimateText(tool.description ?? "") + estimateText(schema);
			}, 0);
		const skillsTokens = this.#s.resourceLoader
			.getSkills()
			.skills.reduce((sum, skill) => sum + estimateText(skill.name) + estimateText(skill.description ?? ""), 0);
		const projectContextTokens = this.#s.resourceLoader
			.getAgentsFiles()
			.agentsFiles.reduce((sum, file) => sum + estimateText(file.content), 0);

		let messagesTokens = 0;
		let toolResultsTokens = 0;
		const projection = this.#s.sessionManager.buildSessionProjection();
		for (const msg of projection.messages) {
			const est = estimateTokens(msg);
			if (msg.role === "toolResult") {
				toolResultsTokens += est;
			} else {
				messagesTokens += est;
			}
		}

		const autoCompactEnabled = this.#s.session.autoCompactionEnabled;
		const compactionSettings = this.#s.settingsManager.getCompactionSettings(this.#s.session.model);
		const autoCompactThreshold = autoCompactEnabled
			? Math.max(
					0,
					this.#s.economy.compactionWindow(maxTokens, compactionSettings.reserveTokens) -
						compactionSettings.reserveTokens,
				)
			: null;

		return {
			totalTokens: usage?.tokens ?? null,
			maxTokens,
			percentage: usage?.percent ?? null,
			categories: {
				system: systemTokens,
				tools: toolsTokens,
				projectContext: projectContextTokens,
				skills: skillsTokens,
				messages: messagesTokens,
				toolResults: toolResultsTokens,
			},
			autoCompactThreshold,
			autoCompactEnabled,
		};
	}

	/**
	 * Export session to HTML.
	 * @param outputPath Optional output path (defaults to session directory)
	 * @param options Optional export presentation settings
	 * @returns Path to exported file
	 */
	async exportToHtml(outputPath?: string, options: { themeName?: string } = {}): Promise<string> {
		const themeName = [options.themeName, this.#s.settingsManager.getTheme()].find(
			(candidate) => candidate !== undefined && getThemeByName(candidate) !== undefined,
		);

		// Create tool renderer if we have an extension runner (for custom tool HTML rendering)
		const toolRenderer: ToolHtmlRenderer = createToolHtmlRenderer({
			getToolRenderers: (name) =>
				this.#s.extensionRunner.resolveToolRenderers(name, () => this.#s.session.getToolDefinition(name)),
			theme,
			cwd: this.#s.sessionManager.getCwd(),
		});

		return await exportSessionToHtml(this.#s.sessionManager, this.#s.session.state, {
			outputPath,
			themeName,
			toolRenderer,
		});
	}

	/**
	 * Export the current session branch to a JSONL file.
	 * Writes the session header followed by all entries on the current branch path.
	 * @param outputPath Target file path. If omitted, generates a timestamped file in cwd.
	 * @returns The resolved output file path.
	 */
	exportToJsonl(outputPath?: string): string {
		return exportSessionToJsonl(this.#s.sessionManager, outputPath);
	}

	/**
	 * Ask the current model to describe what went wrong in this session for a bug report.
	 * Used when the user declines to share the transcript itself.
	 */
	async summarizeForBugReport(options: { hint?: string; signal: AbortSignal }): Promise<string> {
		const model = this.#s.session.model;
		if (!model) {
			throw new Error("No model selected");
		}
		return generateBugReportSummary({
			...(await this.#s.summarizer.getSummarizationRequestAuth(model, options.signal)),
			messages: this.#s.session.messages,
			hint: options.hint,
			signal: options.signal,
			streamFn: this.#s.agent.streamFunction,
			retry: this.#s.settingsManager.getRetrySettings(),
			sessionId: this.#s.session.sessionId,
		});
	}

	/**
	 * Get text content of the last assistant reply.
	 * Useful for /copy command.
	 * @returns Text content, or undefined if no assistant message exists or the last reply has no text
	 */
	getLastAssistantText(): string | undefined {
		const lastAssistant = this.#s.session.messages
			.slice()
			.reverse()
			.find((m) => {
				if (m.role !== "assistant") return false;
				const msg = m as AssistantMessage;
				// Skip messages without text from a turn that did not end normally: aborted, failed or only
				// calling tools (#12119). A reply that ended normally stays the last reply even without text.
				if (msg.stopReason !== "stop" && !msg.content.some((c) => c.type === "text" && c.text.trim())) return false;
				return true;
			});

		if (!lastAssistant) return undefined;

		let text = "";
		for (const content of (lastAssistant as AssistantMessage).content) {
			if (content.type === "text") {
				text += content.text;
			}
		}

		return text.trim() || undefined;
	}
}
