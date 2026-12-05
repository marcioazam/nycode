import type { ExecuteToolOptions, ExtensionCommandContext, ExtensionContext, ExtensionToolContext } from "../types.ts";
import { noOpUIContext } from "./no-op-ui.ts";
import type { RunnerState } from "./state.ts";

export function assertActive(s: RunnerState): void {
	if (s.staleMessage) {
		throw new Error(s.staleMessage);
	}
}

/**
 * Create an ExtensionContext for use in event handlers and tool execution.
 * Every value is read from `s` when the extension reads it, so later binds are reflected and a stale runner throws.
 */
export function createContext(s: RunnerState): ExtensionContext {
	return {
		get ui() {
			assertActive(s);
			return s.uiContext;
		},
		get mode() {
			assertActive(s);
			return s.mode;
		},
		get hasUI() {
			assertActive(s);
			return s.uiContext !== noOpUIContext;
		},
		get cwd() {
			assertActive(s);
			return s.cwd;
		},
		get sessionManager() {
			assertActive(s);
			return s.sessionManager;
		},
		get modelRegistry() {
			assertActive(s);
			return s.modelRegistry;
		},
		get model() {
			assertActive(s);
			return s.getModel();
		},
		get scopedModels() {
			assertActive(s);
			return s.getScopedModels();
		},
		get thinkingLevel() {
			assertActive(s);
			return s.runtime.getThinkingLevel();
		},
		isIdle: () => {
			assertActive(s);
			return s.isIdleFn();
		},
		isProjectTrusted: () => {
			assertActive(s);
			return s.isProjectTrustedFn();
		},
		get signal() {
			assertActive(s);
			return s.getSignalFn();
		},
		abort: () => {
			assertActive(s);
			s.abortFn();
		},
		hasPendingMessages: () => {
			assertActive(s);
			return s.hasPendingMessagesFn();
		},
		shutdown: () => {
			assertActive(s);
			s.shutdownHandler();
		},
		getContextUsage: () => {
			assertActive(s);
			return s.getContextUsageFn();
		},
		compact: (options) => {
			assertActive(s);
			s.compactFn(options);
		},
		getSystemPrompt: () => {
			assertActive(s);
			return s.getSystemPromptFn();
		},
	};
}

/**
 * Create the context for executing the tool call `toolCallId`: the extension context plus
 * `tools` and `executeTool()`. `signal` is the default signal of nested calls.
 */
export function createToolContext(
	s: RunnerState,
	toolCallId: string,
	signal: AbortSignal | undefined,
): ExtensionToolContext {
	// createContext() returns a fresh object, so adding properties does not affect other contexts.
	return Object.defineProperties(createContext(s) as ExtensionToolContext, {
		tools: {
			get() {
				assertActive(s);
				return s.getCallableToolsFn();
			},
		},
		executeTool: {
			value: async (name: string, args: unknown, options: ExecuteToolOptions = {}) => {
				assertActive(s);
				if (!s.executeToolFn) {
					return {
						toolCall: { type: "toolCall", id: `${toolCallId}/0`, name, arguments: {} },
						result: {
							content: [{ type: "text", text: "Nested tool calls are not available in this context" }],
							details: {},
						},
						isError: true,
					};
				}
				const callSignal = options.signal ?? signal;
				return s.executeToolFn(toolCallId, name, args, {
					...options,
					...(callSignal === undefined ? {} : { signal: callSignal }),
				});
			},
		},
	});
}

export function createCommandContext(s: RunnerState): ExtensionCommandContext {
	// Use property descriptors instead of object spread so the guarded getters from
	// createContext() stay lazy. A spread would eagerly read them once and freeze the
	// old values into the returned object, bypassing stale-instance checks.
	const context = Object.defineProperties(
		{},
		Object.getOwnPropertyDescriptors(createContext(s)),
	) as ExtensionCommandContext;
	context.getSystemPromptOptions = () => {
		assertActive(s);
		return s.getSystemPromptOptionsFn();
	};
	context.waitForIdle = () => {
		assertActive(s);
		return s.waitForIdleFn();
	};
	context.newSession = (options) => {
		assertActive(s);
		return s.newSessionHandler(options);
	};
	context.fork = (entryId, options) => {
		assertActive(s);
		return s.forkHandler(entryId, options);
	};
	context.navigateTree = (targetId, options) => {
		assertActive(s);
		return s.navigateTreeHandler(targetId, options);
	};
	context.switchSession = (sessionPath, options) => {
		assertActive(s);
		return s.switchSessionHandler(sessionPath, options);
	};
	context.reload = () => {
		assertActive(s);
		return s.reloadHandler();
	};
	const completeSideQuestion = s.completeSideQuestionFn;
	if (completeSideQuestion) {
		context.completeSideQuestion = (question, options) => {
			assertActive(s);
			return completeSideQuestion(question, options);
		};
	}
	return context;
}
