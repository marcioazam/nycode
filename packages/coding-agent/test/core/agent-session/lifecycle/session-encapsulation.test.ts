// ADR-0038: `AgentSession` keeps its state in a `#` field. An own property or a prototype member that is not listed
// here is state or an internal member that leaked onto the object.

import { afterEach, describe, expect, it } from "vitest";
import { AgentSession } from "../../../../src/core/agent-session/agent-session.ts";
import { createHarness, type Harness } from "../../../suite/harness.ts";

const harnesses: Harness[] = [];

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

const PUBLIC_MEMBERS = [
	"abort",
	"abortBash",
	"abortBranchSummary",
	"abortCompaction",
	"abortRetry",
	"autoCompactionEnabled",
	"autoRetryEnabled",
	"bindExtensions",
	"cacheWarmingStatus",
	"clearQueue",
	"compact",
	"compactUpTo",
	"completeSideQuestion",
	"constructor",
	"createReplacedSessionContext",
	"cycleModel",
	"cycleThinkingLevel",
	"dispose",
	"executeBash",
	"exportToHtml",
	"exportToJsonl",
	"extensionRunner",
	"followUp",
	"followUpMode",
	"gateUserBashCall",
	"getActiveToolNames",
	"getAllTools",
	"getAvailableThinkingLevels",
	"getCallableToolNames",
	"getContextUsage",
	"getContextUsageBreakdown",
	"getFollowUpMessages",
	"getLastAssistantText",
	"getSessionStats",
	"getSteeringMessages",
	"getToolDefinition",
	"getUserMessagesForForking",
	"hasExtensionHandlers",
	"hasPendingBashMessages",
	"isBashRunning",
	"isCompacting",
	"isIdle",
	"isRetrying",
	"isStreaming",
	"messages",
	"model",
	"modelRuntime",
	"navigateTree",
	"pendingMessageCount",
	"prompt",
	"promptTemplates",
	"recordBashResult",
	"refreshContext",
	"reload",
	"requestFingerprintPair",
	"resourceLoader",
	"retryAttempt",
	"routedModel",
	"scopedModels",
	"sendCustomMessage",
	"sendUserMessage",
	"sessionFile",
	"sessionId",
	"sessionName",
	"setActiveToolsByName",
	"setAutoCompactionEnabled",
	"setAutoRetryEnabled",
	"setCacheWarmingMode",
	"setFollowUpMode",
	"setModel",
	"setScopedModels",
	"setSessionName",
	"setSteeringMode",
	"setThinkingLevel",
	"state",
	"steer",
	"steeringMode",
	"subscribe",
	"summarizeForBugReport",
	"supportsThinking",
	"systemPrompt",
	"thinkingLevel",
	"waitForIdle",
];

// Reached through a cast by tests and by `modes/interactive/send-now/queues.ts`.
const INTERNAL_MEMBERS = [
	"_checkCompaction",
	"_compactBeforeNextAssistantResponse",
	"_emitAgentSettled",
	"_emitExtensionEvent",
	"_emitQueueUpdate",
	"_extensionRunner",
	"_followUpMessages",
	"_handleAgentEvent",
	"_idleCompaction",
	"_precompute",
	"_rebuildSystemPrompt",
	"_runAutoCompaction",
	"_steeringMessages",
];

describe("AgentSession encapsulation", () => {
	it("exposes only its three public fields as own properties", async () => {
		const harness = await createHarness();
		harnesses.push(harness);

		expect(Object.getOwnPropertyNames(harness.session).sort()).toEqual([
			"agent",
			"sessionManager",
			"settingsManager",
		]);
		expect(Object.keys(harness.session).sort()).toEqual(["agent", "sessionManager", "settingsManager"]);
	});

	it("keeps the public prototype surface and the internal seams unchanged", () => {
		const names = Object.getOwnPropertyNames(AgentSession.prototype).sort();

		expect(names.filter((name) => !name.startsWith("_"))).toEqual(PUBLIC_MEMBERS);
		expect(names.filter((name) => name.startsWith("_"))).toEqual(INTERNAL_MEMBERS);
	});
});
