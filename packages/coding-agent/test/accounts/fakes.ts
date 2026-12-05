import {
	type Api,
	type AssistantMessage,
	type AuthContext,
	createAssistantMessageEventStream,
	type LoginOptions,
	type Message,
	type Model,
	type OAuthCredential,
	type Provider,
	type ProviderAuthInteraction,
	type StreamOptions,
	type TranscriptContext,
} from "@nycode/ai";
import type { ExtensionAPI, ExtensionContext } from "../../src/core/extensions/types.ts";
import type { ModelRegistry } from "../../src/core/models/model-registry.ts";
import { VIRTUAL_MODEL_API } from "../../src/core/models/virtual-models.ts";
import type { AuthStatus } from "../../src/core/providers/provider-composer.ts";
import type { POOL_ACCOUNT, PoolAssistantMessage } from "../../src/extensions/accounts/pool.ts";

export function makeTranscriptContext(messages: Message[] = []): TranscriptContext {
	return { messages } as unknown as TranscriptContext;
}

export function makeModel(provider: string, id = "m1", api: Api = "anthropic-messages"): Model<Api> {
	return {
		id,
		name: id,
		api,
		provider,
		baseUrl: "https://example.invalid",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 8_192,
	};
}

export function makeVirtualModel(provider: string, id = "v1"): Model<Api> {
	return {
		id,
		name: id,
		api: VIRTUAL_MODEL_API,
		provider,
		baseUrl: "",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 8_192,
	} as unknown as Model<Api>;
}

export function makeAssistantMessage(
	provider: string,
	model = "m1",
	overrides: Partial<AssistantMessage> & { [POOL_ACCOUNT]?: string } = {},
): PoolAssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "anthropic-messages",
		provider,
		model,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 0,
		...overrides,
	};
}

export type BaseProviderSeen = {
	loginOptions?: LoginOptions;
	filterProvider?: string;
	model?: Model<Api>;
	context?: TranscriptContext;
	options?: StreamOptions;
};

export function makeBaseProvider(
	overrides: {
		id?: string;
		name?: string;
		models?: Model<Api>[];
		ambientEnvVar?: string;
		seen?: BaseProviderSeen;
		auth?: Provider["auth"];
	} = {},
): { provider: Provider; models: Model<Api>[]; seen: BaseProviderSeen } {
	const id = overrides.id ?? "base";
	const name = overrides.name ?? "Base";
	const seen: BaseProviderSeen = overrides.seen ?? {};
	const models: Model<Api>[] = overrides.models ?? [makeModel(id, "m1"), makeVirtualModel(id, "v1")];
	const ambientEnvVar = overrides.ambientEnvVar ?? "MULTI_ACCOUNTS_CHECK_AMBIENT";

	const defaultAuth: Provider["auth"] = {
		apiKey: {
			name: `${name} key`,
			login: async () => ({ type: "api_key", key: "K" }),
			resolve: async ({ ctx, credential }) => {
				const key = credential?.key || (await ctx.env("BASE_KEY")) || process.env[ambientEnvVar];
				return key ? { auth: { apiKey: key }, source: credential?.key ? "stored" : "env" } : undefined;
			},
		},
		oauth: {
			name: `${name} account`,
			isSubscription: true,
			login: async (_interaction: ProviderAuthInteraction, options?: LoginOptions): Promise<OAuthCredential> => {
				seen.loginOptions = options;
				return { type: "oauth", access: "A", refresh: "R", expires: 1 };
			},
			refresh: async (cred: OAuthCredential): Promise<OAuthCredential> => ({ ...cred, access: "A2" }),
			toAuth: async (cred: OAuthCredential) => ({ apiKey: cred.access }),
		},
	};

	const provider: Provider = {
		id,
		name,
		auth: overrides.auth ?? defaultAuth,
		getModels: () => models,
		filterModels: (ms, cred) => {
			seen.filterProvider = ms[0]?.provider;
			return cred ? [...ms] : [];
		},
		streamSimple: (model, context, options) => {
			seen.model = model;
			seen.context = context;
			seen.options = options;
			const stream = createAssistantMessageEventStream();
			const msg = makeAssistantMessage(model.provider, model.id);
			queueMicrotask(() => {
				stream.push({ type: "start", partial: msg });
				stream.push({ type: "done", reason: "stop", message: msg });
			});
			return stream;
		},
		stream: (model, context, options) => {
			seen.model = model;
			seen.context = context;
			seen.options = options;
			const stream = createAssistantMessageEventStream();
			const msg = makeAssistantMessage(model.provider, model.id);
			queueMicrotask(() => {
				stream.push({ type: "start", partial: msg });
				stream.push({ type: "done", reason: "stop", message: msg });
			});
			return stream;
		},
	};

	return { provider, models, seen };
}

export function makeAmbientOnlyProvider(id: string, name: string): Provider {
	const models: Model<Api>[] = [makeModel(id, "m1")];
	return {
		id,
		name,
		auth: {
			apiKey: {
				name: `${name} ambient`,
				resolve: async () => undefined,
			},
		},
		getModels: () => models,
		streamSimple: () => createAssistantMessageEventStream(),
		stream: () => createAssistantMessageEventStream(),
	};
}

export function makeAuthContext(envMap: Record<string, string | undefined> = {}, fileExistsResult = true): AuthContext {
	return {
		env: async (name: string) => envMap[name],
		fileExists: async () => fileExistsResult,
	};
}

export type RegisteredFakeCommand = {
	description?: string;
	getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }> | null;
	handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
};

export type FakeExtensionHarness = {
	api: ExtensionAPI;
	regs: Map<string, Provider>;
	commands: Map<string, RegisteredFakeCommand>;
	emitted: Array<[string, unknown]>;
	triggerSessionStart: (ctx: ExtensionContext) => void;
};

export function createFakeExtensionApi(onEmit?: (name: string, data: unknown) => void): FakeExtensionHarness {
	const regs = new Map<string, Provider>();
	const commands = new Map<string, RegisteredFakeCommand>();
	const emitted: Array<[string, unknown]> = [];
	const sessionStartHandlers: Array<(event: unknown, ctx: ExtensionContext) => void> = [];

	const api = {
		events: {
			emit: (name: string, data: unknown) => {
				emitted.push([name, data]);
				onEmit?.(name, data);
			},
		},
		registerProvider: (provider: Provider) => {
			regs.set(provider.id, provider);
		},
		unregisterProvider: (id: string) => {
			regs.delete(id);
		},
		registerCommand: (name: string, command: RegisteredFakeCommand) => {
			commands.set(name, command);
		},
		on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => void) => {
			if (event === "session_start") sessionStartHandlers.push(handler);
		},
	} as unknown as ExtensionAPI;

	return {
		api,
		regs,
		commands,
		emitted,
		triggerSessionStart: (ctx: ExtensionContext) => {
			for (const handler of sessionStartHandlers) handler({}, ctx);
		},
	};
}

export type FakeRegistryLike = Pick<ModelRegistry, "getProvider" | "getProviderAuthStatus"> &
	Partial<Pick<ModelRegistry, "stream" | "streamSimple">>;

export function makeExtensionContext(registry: FakeRegistryLike, notes: Array<[string, string]>): ExtensionContext {
	return {
		modelRegistry: registry,
		ui: {
			notify: (message: string, type: string) => {
				notes.push([type, message]);
			},
		},
	} as unknown as ExtensionContext;
}

export function authStatusFromSets(
	stored: ReadonlySet<string>,
	opts: { runtime?: ReadonlySet<string>; envOnly?: ReadonlySet<string> } = {},
): (id: string) => AuthStatus {
	return (id: string): AuthStatus => {
		if (stored.has(id)) return { configured: true, source: "stored" };
		if (opts.runtime?.has(id)) return { configured: true, source: "runtime" };
		if (opts.envOnly?.has(id)) return { configured: true, source: "environment" };
		return { configured: false };
	};
}
