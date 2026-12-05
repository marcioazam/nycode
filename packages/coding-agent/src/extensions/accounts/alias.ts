// Extra account alias provider `<base><n>` (e.g. anthropic2) with its own credential in auth.json; sign-in, refresh,
// auth derivation, and wire format delegate to the effective base provider at call time. Spec: docs/specs/0012-accounts.md
import {
	type AnyModel,
	type ApiKeyAuth,
	type ApiKeyCredential,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type AuthContext,
	createAssistantMessageEventStream,
	type Message,
	type OAuthAuth,
	type Provider,
	type ProviderAuth,
	type ProviderId,
	type TranscriptContext,
} from "@nycode/ai";
import { VIRTUAL_MODEL_API } from "../../core/models/virtual-models.ts";

/** Provider tag given to the base account's assistant messages inside an alias request: another account's history. */
export const OTHER_ACCOUNT = "@other-account";

/** True when /login can sign this provider in (the Core's own test in cli/auth-login.ts). */
export function canLogin(provider: Provider | undefined): boolean {
	return !!(provider?.auth.oauth || provider?.auth.apiKey?.login);
}

/** The account number of `aliasId` for `baseId` (`anthropic2` -> 2), or undefined when it is not `<base><n>`, n >= 2. */
export function accountNumber(baseId: string, aliasId: string): number | undefined {
	if (!aliasId.startsWith(baseId)) return undefined;
	const digits = aliasId.slice(baseId.length);
	if (!/^[1-9][0-9]{0,2}$/.test(digits)) return undefined;
	const n = Number(digits);
	return n >= 2 ? n : undefined;
}

/** The base's models re-tagged with provider `id`, virtual models dropped; memoized per source list (stable identity). */
export function modelsAs(baseId: string, id: string): <TModel extends AnyModel>(list: readonly TModel[]) => TModel[] {
	const memo = new WeakMap<readonly AnyModel[], AnyModel[]>();
	return <TModel extends AnyModel>(list: readonly TModel[]): TModel[] => {
		let hit = memo.get(list);
		if (!hit) {
			hit = list
				.filter((m) => m.provider === baseId && m.api !== VIRTUAL_MODEL_API)
				.map((m) => ({ ...m, provider: id }));
			memo.set(list, hit);
		}
		return hit as TModel[];
	};
}

/**
 * Builds alias `aliasId` of `shape` (the built-in base, which fixes which optional capabilities exist). `current()`
 * returns the effective base at call time (the session registry's composed provider, else the built-in) and throws when
 * it is gone, so a missing base fails loudly instead of using another account.
 */
export function aliasProvider(shape: Provider, aliasId: string, current: () => Provider): Provider {
	const baseId = shape.id;
	const n = accountNumber(baseId, aliasId);
	if (n === undefined)
		throw new Error(`multi-accounts: "${aliasId}" is not an account id of ${baseId} (${baseId}2, ${baseId}3, …)`);
	const suffix = `#${n}`;

	const own = modelsAs(baseId, aliasId);
	const toBase = <TModel extends { provider: ProviderId }>(model: TModel): TModel => ({ ...model, provider: baseId });
	const toAlias = <TModel extends AnyModel>(list: readonly TModel[]): TModel[] =>
		list.map((m) => (m.provider === baseId ? { ...m, provider: aliasId } : m));

	/** API code branches on `model.provider` (copilot headers, openai quirks), so the base sees its own id; its replay
	 * rules then must see this account's history as its own and the base account's as foreign. */
	const baseContext = (context: TranscriptContext): TranscriptContext => {
		let changed = false;
		const messages = context.messages.map((m): Message => {
			if (m.role !== "assistant") return m;
			if (m.provider === aliasId) {
				changed = true;
				return { ...m, provider: baseId };
			}
			if (m.provider === baseId) {
				changed = true;
				return { ...m, provider: `${baseId}${OTHER_ACCOUNT}` };
			}
			return m;
		});
		return changed ? { ...context, messages } : context;
	};

	const tag = (message: AssistantMessage): void => {
		if (message.provider === baseId) message.provider = aliasId;
	};
	const tagEvent = (event: AssistantMessageEvent): void => {
		switch (event.type) {
			case "done":
				tag(event.message);
				break;
			case "error":
				tag(event.error);
				break;
			default:
				tag(event.partial);
				break;
		}
	};

	/** Re-emits the base stream with the messages tagged as this account: resume and context limits key on it. */
	const relay = (inner: AssistantMessageEventStream): AssistantMessageEventStream => {
		const out = createAssistantMessageEventStream();
		void (async () => {
			try {
				for await (const event of inner) {
					tagEvent(event);
					out.push(event);
				}
			} catch {
				// Fall through so finalization still resolves from inner.result() when available.
			}
			try {
				const result = await inner.result();
				tag(result);
				out.end(result);
			} catch {
				out.end();
			}
		})();
		return out;
	};

	// No ambient env or files: those belong to whichever account the machine is set up for, not to this one.
	const isolated = (credential: ApiKeyCredential | undefined): AuthContext => ({
		env: async (name: string) =>
			credential?.env && Object.hasOwn(credential.env, name) ? credential.env[name] : undefined,
		fileExists: async () => false,
	});
	// The stored key is the account: a credential without one (env only) would let the base pick an ambient key.
	const hasKey = (credential: ApiKeyCredential | undefined): boolean =>
		credential?.key !== undefined && credential.key.length > 0;
	const baseApiKey = (): ApiKeyAuth => {
		const apiKey = current().auth.apiKey;
		if (!apiKey) throw new Error(`multi-accounts: ${baseId} no longer has API key auth (${aliasId})`);
		return apiKey;
	};
	const baseOAuth = (): OAuthAuth => {
		const oauth = current().auth.oauth;
		if (!oauth) throw new Error(`multi-accounts: ${baseId} no longer has account sign-in (${aliasId})`);
		return oauth;
	};

	const auth: ProviderAuth = {};
	const shapeKey = shape.auth.apiKey;
	if (shapeKey?.login) {
		auth.apiKey = {
			name: `${shapeKey.name} ${suffix}`,
			login: async (interaction) => {
				const apiKey = baseApiKey();
				if (!apiKey.login) throw new Error(`multi-accounts: ${baseId} no longer has API key login (${aliasId})`);
				const credential = await apiKey.login(interaction);
				if (!hasKey(credential)) {
					throw new Error(
						`${aliasId}: contas extras precisam de uma chave explícita; perfis e cadeias de credencial do ambiente não são isolados por conta`,
					);
				}
				return credential;
			},
			check: async (input) => {
				if (!hasKey(input.credential)) return undefined;
				const apiKey = baseApiKey();
				const scoped = { ...input, ctx: isolated(input.credential) };
				if (apiKey.check) return apiKey.check(scoped);
				const result = await apiKey.resolve(scoped);
				return result ? { type: "api_key", source: result.source } : undefined;
			},
			resolve: async (input) =>
				hasKey(input.credential) ? baseApiKey().resolve({ ...input, ctx: isolated(input.credential) }) : undefined,
		};
	}
	const shapeOAuth = shape.auth.oauth;
	if (shapeOAuth) {
		auth.oauth = {
			name: `${shapeOAuth.name} ${suffix}`,
			...(shapeOAuth.isSubscription !== undefined ? { isSubscription: shapeOAuth.isSubscription } : {}),
			...(shapeOAuth.loginLabel !== undefined ? { loginLabel: shapeOAuth.loginLabel } : {}),
			login: (interaction, options) => baseOAuth().login(interaction, options),
			refresh: (credential, signal) => baseOAuth().refresh(credential, signal),
			toAuth: (credential) => baseOAuth().toAuth(credential),
		};
	}

	return {
		id: aliasId,
		name: `${shape.name} ${suffix}`,
		...(shape.baseUrl !== undefined ? { baseUrl: shape.baseUrl } : {}),
		...(shape.headers !== undefined ? { headers: shape.headers } : {}),
		auth,
		getModels: () => own(current().getModels()),
		getAllModels: () => {
			const base = current();
			return own(base.getAllModels?.() ?? base.getModels());
		},
		stream: (model, context, options) => relay(current().stream(toBase(model), baseContext(context), options)),
		streamSimple: (model, context, options) =>
			relay(current().streamSimple(toBase(model), baseContext(context), options)),
		...(shape.filterModels
			? {
					filterModels: (models, credential) => {
						const filter = current().filterModels;
						return filter ? toAlias(filter(models.map(toBase), credential)) : models;
					},
				}
			: {}),
		...(shape.filterAllModels
			? {
					filterAllModels: (models, credential) => {
						const filter = current().filterAllModels;
						return filter ? toAlias(filter(models.map(toBase), credential)) : models;
					},
				}
			: {}),
		...(shape.fetchDeferred
			? {
					fetchDeferred: (model, handle, options) => {
						const fn = current().fetchDeferred;
						if (!fn) throw new Error(`multi-accounts: ${baseId} no longer supports fetchDeferred (${aliasId})`);
						return relay(fn(toBase(model), handle, options));
					},
				}
			: {}),
		...(shape.cancelDeferred
			? {
					cancelDeferred: (model, handle, options) => {
						const fn = current().cancelDeferred;
						if (!fn) throw new Error(`multi-accounts: ${baseId} no longer supports cancelDeferred (${aliasId})`);
						return fn(toBase(model), handle, options);
					},
				}
			: {}),
		...(shape.generateImages
			? {
					generateImages: (model, context, options) => {
						const fn = current().generateImages;
						if (!fn) throw new Error(`multi-accounts: ${baseId} no longer supports generateImages (${aliasId})`);
						return fn(toBase(model), context, options);
					},
				}
			: {}),
		...(shape.classify
			? {
					classify: (model, context, options) => {
						const fn = current().classify;
						if (!fn) throw new Error(`multi-accounts: ${baseId} no longer supports classify (${aliasId})`);
						return fn(toBase(model), context, options);
					},
				}
			: {}),
	};
}
