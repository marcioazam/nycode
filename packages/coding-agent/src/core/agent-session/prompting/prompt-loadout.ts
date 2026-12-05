/**
 * System prompt and tool loadout for a request: rebuilds the base prompt options, diffs the structured sections
 * the model has against the current ones, and projects hidden declarations and forced prompts onto requests.
 */

import type { AgentMessage } from "@nycode/agent-core";
import { getCurrentSystemMessage } from "@nycode/ai";
import type { SystemMessage } from "@nycode/ai/compat";
import {
	buildSectionUpdates,
	buildSystemPromptSections,
	diffSystemPromptSections,
	type NormalizedBuildSystemPromptOptions,
	normalizeBuildSystemPromptOptions,
} from "../../prompts/system-prompt.ts";

import type { SessionState } from "../state/session-state.ts";

export class PromptLoadout {
	readonly #s: SessionState;

	constructor(state: SessionState) {
		this.#s = state;
	}

	rebuildSystemPrompt(toolNames: string[]): void {
		const validToolNames = toolNames.filter((name) => this.#s.toolRegistry.has(name));
		const toolSnippets: Record<string, string> = {};
		for (const name of this.#s.toolRegistry.keys()) {
			const snippet = this.#s.toolPromptSnippets.get(name);
			// Tools without a snippet are not listed.
			if (snippet) toolSnippets[name] = snippet;
		}

		const loaderSystemPrompt = this.#s.resourceLoader.getSystemPrompt();
		const loaderAppendSystemPrompt = this.#s.resourceLoader.getAppendSystemPrompt();
		const appendSystemPrompt = loaderAppendSystemPrompt.length > 0 ? loaderAppendSystemPrompt.join("\n\n") : "";
		const loadedSkills = this.#s.resourceLoader.getSkills().skills;
		const loadedContextFiles = this.#s.resourceLoader.getAgentsFiles().agentsFiles;

		this.#s.baseSystemPromptOptions = normalizeBuildSystemPromptOptions({
			cwd: this.#s.cwd,
			skills: loadedSkills,
			contextFiles: loadedContextFiles,
			customPrompt: loaderSystemPrompt,
			appendSystemPrompt,
			selectedTools: validToolNames,
			hiddenTools: [...this.#s.hiddenDeclarations],
			toolSnippets,
			toolGuidelines: Object.fromEntries(this.#s.toolPromptGuidelines),
			includeDynamicBoundary: true,
			excludeDynamicSections: this.#s.excludeDynamicSystemPromptSections,
		});
	}

	/**
	 * Apply a prompt and tool loadout for the next request. Sets the executable tools and
	 * returns a system message patching the prompt sections the model currently has (replayed
	 * from `messages`), or undefined when the prompt is unchanged. Tool changes are declared by
	 * the agent loop before the request.
	 *
	 * A forced prompt does not affect the transcript: the structured sections are still diffed
	 * and persisted, and the forced text is projected onto the request by
	 * {@link installAgentForcedPromptProjection}.
	 */
	preparePromptAndToolLoadout(
		options: NormalizedBuildSystemPromptOptions,
		messages: AgentMessage[] = this.#s.agent.state.messages,
	): SystemMessage | undefined {
		options.selectedTools = this.#s.tools.applyToolLoadout(options.selectedTools).map((tool) => tool.name);
		// The tool list and rules must match the declarations the request carries.
		options.hiddenTools = [...this.#s.hiddenDeclarations];
		const previous = getCurrentSystemMessage(messages)?.sections ?? {};
		const sections = diffSystemPromptSections(previous, buildSystemPromptSections(options));
		if (!sections) return undefined;
		// The full section stays in `sections` for replay; the note only changes what the model reads (experimental.instructionDiff).
		const sectionUpdates = this.#s.experimental("instructionDiff")
			? buildSectionUpdates(previous, sections)
			: undefined;
		return {
			role: "system",
			content: "",
			sections,
			...(sectionUpdates ? { sectionUpdates } : {}),
			timestamp: Date.now(),
		};
	}

	/**
	 * Remove the declarations that `prepareLoadout` hooks hide from every request. The whole
	 * transcript is filtered with the current set, so the projected declarations stay consistent
	 * across requests and only change when the loadout does.
	 */
	installHiddenDeclarationsProjection(): void {
		const previousTransformContext = this.#s.agent.transformContext;
		this.#s.agent.transformContext = async (messages, signal) => {
			const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
			const hidden = this.#s.hiddenDeclarations;
			if (hidden.size === 0) return transformed;
			return transformed.map((message) => {
				if (message.role !== "system" || (!message.toolsAdded && !message.toolsRemoved)) return message;
				const { toolsAdded, toolsRemoved, ...rest } = message;
				const added = toolsAdded?.filter((tool) => !hidden.has(tool.name)) ?? [];
				const removed = toolsRemoved?.filter((tool) => !hidden.has(tool.name)) ?? [];
				return {
					...rest,
					...(added.length > 0 ? { toolsAdded: added } : {}),
					...(removed.length > 0 ? { toolsRemoved: removed } : {}),
				};
			});
		};
	}

	/**
	 * Send a forced prompt as the provider's leading system prompt without recording it.
	 *
	 * A `before_agent_start` handler that returns `systemPrompt` needs that exact text at the
	 * head of the request; a mid-conversation system message would leave the original prompt
	 * in place. The forced text is a rendering of the current prompt, so the transcript keeps
	 * its structured sections and the request is projected instead: the system messages
	 * collapse into one head holding the forced text and the current tools. Runs after the
	 * `context` extension handlers.
	 */
	installAgentForcedPromptProjection(): void {
		const previousTransformContext = this.#s.agent.transformContext;
		this.#s.agent.transformContext = async (messages, signal) => {
			const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
			const forced = this.#s.runSystemPromptOptions?.forceSystemPrompt;
			if (forced === undefined) return transformed;
			const current = getCurrentSystemMessage(transformed);
			const head: SystemMessage = {
				role: "system",
				content: forced,
				...(current?.toolsAdded ? { toolsAdded: current.toolsAdded } : {}),
				timestamp: current?.timestamp ?? Date.now(),
			};
			return [head, ...transformed.filter((message) => message.role !== "system")];
		};
	}
}
