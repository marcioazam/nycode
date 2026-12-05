// Opt-in `<base>-pool` provider: routes each request to one eligible account, pins it per session, cools down and
// fails over on pre-content rate-limit/quota/auth errors, and holds onResponse until commit or final failure.
// Spec: docs/specs/0012-accounts.md
import {
	type Api,
	type ApiStreamOptions,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type Context,
	createAssistantMessageEventStream,
	type Message,
	type Model,
	type ModelsApiStreamOptions,
	type Provider,
	type ProviderResponse,
	type StreamOptions,
	type TranscriptContext,
} from "@nycode/ai";
import type { ModelRegistry } from "../../core/models/model-registry.ts";
import type { AuthStatus } from "../../core/providers/provider-composer.ts";
import { modelsAs, OTHER_ACCOUNT } from "./alias.ts";
import { markCooldown, pin, readState, resetAt, updateState } from "./state.ts";

export const POOL_SUFFIX = "-pool";
/** Field set on the pool's assistant messages: the account that produced it (persisted with the session). Thinking
 * signatures and encrypted reasoning only replay to that same account. */
export const POOL_ACCOUNT = "poolAccount";
/** The pool has no credential of its own: each account resolves its own at request time (registry.streamSimple). */
const POOL_TOKEN = "multi-accounts-pool";

export type PoolAssistantMessage = AssistantMessage & { [POOL_ACCOUNT]?: string };
export type PoolRegistry = Pick<ModelRegistry, "getProviderAuthStatus" | "stream" | "streamSimple">;

export type PoolDeps = {
	/** Account ids in pool order (base and extra accounts, disabled ones already left out). */
	members(): string[];
	/** The session's model registry: request-time auth per account. Throws before session_start. */
	registry(): PoolRegistry;
	statePath: string;
	now(): number;
};

type StartEvent = Extract<AssistantMessageEvent, { type: "start" }>;
type ErrorEvent = Extract<AssistantMessageEvent, { type: "error" }>;
type PendingResponse = { response: ProviderResponse; model: Model<Api> };

/** Errors another account may not have: rate limit, quota, missing or rejected credential. Overload (529) and context
 * overflow are the same on every account, so they are not here. */
const SWITCH =
	/\b(?:429|401|403)\b|rate.?limit|exceed your account|usage limit|hit your (?:usage )?limit|quota|Server requested \d+s retry delay|unauthori[sz]ed|invalid (?:x-api-key|api key|bearer)|authentication|No API key found|not configured|OAuth refresh|invalid_grant/i;

const LOGIN_SOURCES = new Set<AuthStatus["source"]>(["stored", "runtime"]);
const errorText = (error: AssistantMessage): string => error.errorMessage ?? "";

export function poolProvider(shape: Provider, current: () => Provider, deps: PoolDeps): Provider {
	const baseId = shape.id;
	const poolId = `${baseId}${POOL_SUFFIX}`;
	const own = modelsAs(baseId, poolId);

	/** The history as account `id` must see it: its own pool turns as its own, other accounts' pool turns as foreign. */
	const memberContext = (context: TranscriptContext, id: string): Context => {
		let changed = false;
		const messages = context.messages.map((m): Message => {
			if (m.role !== "assistant" || m.provider !== poolId) return m;
			changed = true;
			const account = (m as PoolAssistantMessage)[POOL_ACCOUNT];
			return { ...m, provider: account === id ? id : `${baseId}${OTHER_ACCOUNT}` };
		});
		return changed ? { ...context, messages } : context;
	};

	/** Order for this request: the session's pinned account first, then pool order, skipping cooling accounts. With all
	 * cooling, the one that frees first is tried once (estimates can be pessimistic). */
	const plan = (session: string, registry: PoolRegistry): { order: string[]; reason?: string } => {
		const now = deps.now();
		const state = readState(deps.statePath, now);
		// Only a saved login (or an explicit --api-key) counts: a key from the environment (source "environment") would
		// put a credential the user never added to the pool into it.
		const ready = deps.members().filter((id) => LOGIN_SOURCES.has(registry.getProviderAuthStatus(id).source));
		if (ready.length === 0)
			throw new Error(
				`${poolId}: nenhuma conta ativa do pool tem login salvo (/login <conta>); chaves do ambiente não são usadas`,
			);
		const pinned = state.sticky[`${poolId}:${session}`]?.id;
		const free = ready.filter((id) => !state.cooldowns[id]);
		if (free.length > 0)
			return { order: pinned && free.includes(pinned) ? [pinned, ...free.filter((id) => id !== pinned)] : free };
		const [soonest] = [...ready].sort(
			(a, b) => (state.cooldowns[a] ?? Number.POSITIVE_INFINITY) - (state.cooldowns[b] ?? Number.POSITIVE_INFINITY),
		);
		if (!soonest) {
			throw new Error(
				`${poolId}: nenhuma conta ativa do pool tem login salvo (/login <conta>); chaves do ambiente não são usadas`,
			);
		}
		const until = state.cooldowns[soonest] ?? now;
		return {
			order: [soonest],
			reason: `todas as contas em cooldown (a próxima libera às ${new Date(until).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })})`,
		};
	};

	const run = (
		model: Model<Api>,
		context: TranscriptContext,
		options: StreamOptions | undefined,
		dispatch: (
			registry: PoolRegistry,
			memberModel: Model<Api>,
			memberCtx: Context,
			onResponse: (response: ProviderResponse, m: Model<Api>) => Promise<void>,
		) => AssistantMessageEventStream,
	): AssistantMessageEventStream => {
		const registry = deps.registry();
		const session = options?.sessionId ?? "default";
		const { order, reason } = plan(session, registry);
		const key = `${poolId}:${session}`;
		const keep = (write: () => void) => {
			try {
				write();
			} catch {
				// State writes are bookkeeping: a lock timeout must not break the answer already streaming.
			}
		};

		const attempt = (id: string) => {
			let limitHeaders: Record<string, string> | undefined;
			let pending: PendingResponse | undefined;
			let released = false;
			const onResponse = async (response: ProviderResponse, m: Model<Api>): Promise<void> => {
				if (response.status >= 400) limitHeaders = response.headers;
				if (released) {
					await options?.onResponse?.(response, m);
					return;
				}
				pending = { response, model: m };
			};
			const flushResponse = async (): Promise<void> => {
				released = true;
				if (!pending) return;
				const { response, model: m } = pending;
				pending = undefined;
				await options?.onResponse?.(response, m);
			};
			const inner = dispatch(registry, { ...model, provider: id }, memberContext(context, id), onResponse);
			return { id, inner, headers: () => limitHeaders, flushResponse };
		};

		const tag = (id: string, message: AssistantMessage): void => {
			if (message.provider === id) {
				message.provider = poolId;
				(message as PoolAssistantMessage)[POOL_ACCOUNT] = id;
			}
		};
		const tagEvent = (id: string, event: AssistantMessageEvent): void => {
			switch (event.type) {
				case "done":
					tag(id, event.message);
					break;
				case "error":
					tag(id, event.error);
					break;
				default:
					tag(id, event.partial);
					break;
			}
		};

		const first = order[0];
		if (!first) throw new Error(`${poolId}: nenhuma conta disponível para a requisição`);
		let live = attempt(first);
		const out = createAssistantMessageEventStream();
		(async () => {
			for (let i = 0; ; i++) {
				const { id, inner } = live;
				const held: StartEvent[] = [];
				let committed = false;
				let failed: ErrorEvent | undefined;
				for await (const event of inner) {
					if (!committed && event.type === "start") {
						held.push(event);
						continue;
					}
					if (
						!committed &&
						event.type === "error" &&
						event.reason === "error" &&
						SWITCH.test(errorText(event.error))
					) {
						failed = event;
						break;
					}
					if (!committed) {
						committed = true;
						await live.flushResponse();
						for (const e of held) {
							tag(id, e.partial);
							out.push(e);
						}
					}
					tagEvent(id, event);
					out.push(event);
				}
				const now = deps.now();
				if (!failed) {
					await live.flushResponse();
					const result = await inner.result();
					tag(id, result);
					if (result.stopReason !== "error" && result.stopReason !== "aborted") {
						const state = readState(deps.statePath, now);
						if (state.sticky[key]?.id !== id) keep(() => pin(deps.statePath, key, id, now));
						if (state.cooldowns[id]) {
							keep(() => {
								updateState(
									deps.statePath,
									(s) => {
										delete s.cooldowns[id];
									},
									now,
								);
							});
						}
					}
					out.end(result);
					return;
				}
				// Consume any rejection on the abandoned attempt before failing over.
				void inner.result().catch(() => {});
				keep(() => markCooldown(deps.statePath, id, resetAt(live.headers(), errorText(failed.error), now), now));
				const next = order[i + 1];
				if (next && !options?.signal?.aborted) {
					live = attempt(next);
					continue;
				}
				const why =
					reason ??
					(order.length > 1 ? "todas as contas do pool falharam" : "nenhuma outra conta do pool está livre");
				failed.error.errorMessage = `multi-accounts: ${poolId}: ${why}. ${errorText(failed.error)}`;
				await live.flushResponse();
				for (const e of held) {
					tag(id, e.partial);
					out.push(e);
				}
				tag(id, failed.error);
				out.push(failed);
				out.end(failed.error);
				return;
			}
		})().catch((error) => {
			const failure: AssistantMessage = {
				role: "assistant",
				content: [],
				api: model.api,
				provider: poolId,
				model: model.id,
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "error",
				errorMessage: `multi-accounts: ${poolId}: ${error instanceof Error ? error.message : String(error)}`,
				timestamp: deps.now(),
			};
			out.push({ type: "error", reason: "error", error: failure });
			out.end(failure);
		});
		return out;
	};

	return {
		id: poolId,
		name: `${shape.name} pool`,
		...(shape.baseUrl !== undefined ? { baseUrl: shape.baseUrl } : {}),
		auth: {
			apiKey: {
				name: `${shape.name} pool`,
				resolve: async () => ({ auth: { apiKey: POOL_TOKEN }, source: "multi-accounts pool" }),
			},
		},
		getModels: () => own(current().getModels()),
		getAllModels: () => {
			const base = current();
			return own(base.getAllModels?.() ?? base.getModels());
		},
		stream: <T extends Api>(model: Model<T>, context: TranscriptContext, options?: ApiStreamOptions<T>) => {
			// The Core resolved the pool's placeholder key; each account resolves its own.
			const {
				apiKey: _placeholder,
				env: _env,
				...rest
			} = (options ?? {}) as StreamOptions & Record<string, unknown>;
			return run(model, context, options, (registry, memberModel, memberCtx, onResponse) =>
				registry.stream(memberModel as Model<T>, memberCtx, { ...rest, onResponse } as ModelsApiStreamOptions<T>),
			);
		},
		streamSimple: (model, context, options) => {
			// The Core resolved the pool's placeholder key; each account resolves its own.
			const { apiKey: _placeholder, env: _env, ...rest } = options ?? {};
			return run(model, context, options, (registry, memberModel, memberCtx, onResponse) =>
				registry.streamSimple(memberModel, memberCtx, { ...rest, onResponse }),
			);
		},
	};
}
