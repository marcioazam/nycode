// Adapts an AgentSession to the CompactionPrecomputeHost the background-summary state machine reads
// (experimental.compactPrecompute). The session supplies what only it knows; the rules live here.
import type { AgentMessage } from "@nycode/agent-core";
import { type Api, getPromptCacheTtlMs } from "@nycode/ai";
import type { AssistantMessage, Model } from "@nycode/ai/compat";
import { isVirtualModel } from "../../models/virtual-models.ts";
import type { CompactionResult, CompactionSettings } from "../compaction.ts";
import type { CompactionPrecomputeHost } from "./precompute.ts";

/** What the host needs from the session. */
export interface PrecomputeSession {
	isEnabled(): boolean;
	isCompacting(): boolean;
	/** The session model; undefined when none is selected. */
	model(): Model<Api> | undefined;
	/** Context window of the model whose limits apply to the conversation. */
	contextWindow(): number | undefined;
	contextTokens(): number | null | undefined;
	compactionSettings(model: Model<Api>): CompactionSettings;
	hasBeforeCompactHandler(): boolean;
	messages(): readonly AgentMessage[];
	leafId(): string | null;
	/** Whether the entry is on the current branch. */
	onBranch(entryId: string): boolean;
	/** The cache-reuse summary request for the current branch; must honor `signal`. */
	summarize(signal: AbortSignal): Promise<CompactionResult>;
	onError(error: Error): void;
}

const NO_MODEL = "none";

/** The host for `session`; every call reads the session's current state. */
export function createPrecomputeHost(session: PrecomputeSession): CompactionPrecomputeHost {
	return {
		isEnabled: () => session.isEnabled(),
		isCompacting: () => session.isCompacting(),
		isVirtualModel: () => {
			const model = session.model();
			return model === undefined || isVirtualModel(model);
		},
		hasBeforeCompactHandler: () => session.hasBeforeCompactHandler(),
		getContextTokens: () => session.contextTokens(),
		getContextWindow: () => session.contextWindow(),
		getReserveTokens: () => {
			const model = session.model();
			return model ? session.compactionSettings(model).reserveTokens : 0;
		},
		getTailBudgetTokens: () => {
			const model = session.model();
			return model ? session.compactionSettings(model).keepRecentTokens : 0;
		},
		getLastAssistantAt: () =>
			session.messages().findLast((message): message is AssistantMessage => message.role === "assistant")?.timestamp,
		getCacheTtlMs: () => {
			const model = session.model();
			return model ? getPromptCacheTtlMs(model, undefined) : undefined;
		},
		getLeafId: () => session.leafId(),
		getModelKey: () => {
			const model = session.model();
			return model ? `${model.provider}/${model.id}` : NO_MODEL;
		},
		isOnBranch: (entryId) => session.onBranch(entryId),
		run: (signal) => session.summarize(signal),
		onError: (error) => session.onError(error),
	};
}
