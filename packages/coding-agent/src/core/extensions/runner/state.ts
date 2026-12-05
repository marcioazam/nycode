import type { AgentTool } from "@nycode/agent-core";
import type { Model } from "@nycode/ai";
import type { ModelRegistry } from "../../models/model-registry.ts";
import type { ScopedModel } from "../../models/model-resolver.ts";
import { type BuildSystemPromptOptions, normalizeBuildSystemPromptOptions } from "../../prompts/system-prompt.ts";
import type { SessionManager } from "../../session/session-manager.ts";
import type {
	CompactOptions,
	ContextUsage,
	ExtensionContextActions,
	ExtensionMode,
	ExtensionRuntime,
	ExtensionUIContext,
	ReplacedSessionContext,
} from "../types.ts";
import { noOpUIContext } from "./no-op-ui.ts";

export type NewSessionHandler = (options?: {
	parentSession?: string;
	setup?: (sessionManager: SessionManager) => Promise<void>;
	withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
}) => Promise<{ cancelled: boolean }>;

export type ForkHandler = (
	entryId: string,
	options?: { position?: "before" | "at"; withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
) => Promise<{ cancelled: boolean }>;

export type NavigateTreeHandler = (
	targetId: string,
	options?: { summarize?: boolean; customInstructions?: string; replaceInstructions?: boolean; label?: string },
) => Promise<{ cancelled: boolean }>;

export type SwitchSessionHandler = (
	sessionPath: string,
	options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
) => Promise<{ cancelled: boolean }>;

export type ReloadHandler = () => Promise<void>;

export type ShutdownHandler = () => void;

/**
 * What the runner's collaborators read at call time. The runner owns the one instance and rebinds fields in
 * `bindCore`, `bindCommandContext` and `setUIContext`, so every context built later sees the new values.
 */
export interface RunnerState {
	runtime: ExtensionRuntime;
	uiContext: ExtensionUIContext;
	mode: ExtensionMode;
	cwd: string;
	sessionManager: SessionManager;
	modelRegistry: ModelRegistry;
	staleMessage: string | undefined;
	// `any`: the model's api type is chosen by the host session and never inspected here (same as ExtensionContextActions).
	getModel: () => Model<any> | undefined;
	getScopedModels: () => readonly ScopedModel[];
	isIdleFn: () => boolean;
	isProjectTrustedFn: () => boolean;
	getSignalFn: () => AbortSignal | undefined;
	waitForIdleFn: () => Promise<void>;
	abortFn: () => void;
	hasPendingMessagesFn: () => boolean;
	getContextUsageFn: () => ContextUsage | undefined;
	compactFn: (options?: CompactOptions) => void;
	getSystemPromptFn: () => string;
	getSystemPromptOptionsFn: () => BuildSystemPromptOptions;
	executeToolFn: ExtensionContextActions["executeTool"];
	getCallableToolsFn: () => readonly AgentTool[];
	completeSideQuestionFn: ExtensionContextActions["completeSideQuestion"];
	newSessionHandler: NewSessionHandler;
	forkHandler: ForkHandler;
	navigateTreeHandler: NavigateTreeHandler;
	switchSessionHandler: SwitchSessionHandler;
	reloadHandler: ReloadHandler;
	shutdownHandler: ShutdownHandler;
}

export function createRunnerState(
	runtime: ExtensionRuntime,
	cwd: string,
	sessionManager: SessionManager,
	modelRegistry: ModelRegistry,
): RunnerState {
	const state: RunnerState = {
		runtime,
		uiContext: noOpUIContext,
		mode: "print",
		cwd,
		sessionManager,
		modelRegistry,
		staleMessage: undefined,
		getModel: () => undefined,
		getScopedModels: () => [],
		isIdleFn: () => true,
		isProjectTrustedFn: () => true,
		getSignalFn: () => undefined,
		waitForIdleFn: async () => {},
		abortFn: () => {},
		hasPendingMessagesFn: () => false,
		getContextUsageFn: () => undefined,
		compactFn: () => {},
		getSystemPromptFn: () => "",
		getSystemPromptOptionsFn: () => normalizeBuildSystemPromptOptions({ cwd: state.cwd }),
		executeToolFn: undefined,
		getCallableToolsFn: () => [],
		completeSideQuestionFn: undefined,
		newSessionHandler: async () => ({ cancelled: false }),
		forkHandler: async () => ({ cancelled: false }),
		navigateTreeHandler: async () => ({ cancelled: false }),
		switchSessionHandler: async () => ({ cancelled: false }),
		reloadHandler: async () => {},
		shutdownHandler: () => {},
	};
	return state;
}
