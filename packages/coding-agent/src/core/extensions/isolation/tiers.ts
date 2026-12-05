/**
 * Tiered extension dispatch (`prepend` > `user` > `append` > `builtin` > `core`),
 * host-stamped origin metadata, `next.to()` jumping restricted to privileged tiers,
 * and prepend policy guard preventing `user` tier from loosening deny/ask verdicts.
 */

import {
	EXTENSION_TIERS,
	type Extension,
	type ExtensionContext,
	type ExtensionMiddlewareControl,
	type ExtensionOrigin,
	type ExtensionOriginSource,
	type ExtensionTier,
	type ToolCallEvent,
	type ToolCallEventResult,
} from "../types.ts";

const TIER_RANK: Record<ExtensionTier, number> = {
	prepend: 0,
	user: 1,
	append: 2,
	builtin: 3,
	core: 4,
};

const DEFAULT_BUDGET_MS = 30_000;

export function tierRank(tier: ExtensionTier): number {
	return TIER_RANK[tier];
}

export function canJumpTier(tier: ExtensionTier): boolean {
	return tier === "prepend" || tier === "builtin" || tier === "core";
}

export function createExtensionOrigin(params: {
	extensionId: string;
	tier: ExtensionTier;
	source: ExtensionOriginSource;
	isolated: boolean;
}): ExtensionOrigin {
	return Object.freeze({
		extensionId: params.extensionId,
		tier: params.tier,
		source: params.source,
		isolated: params.isolated,
	});
}

export function resolveExtensionTier(ext: Extension): ExtensionTier {
	return ext.origin?.tier ?? ext.tier ?? "builtin";
}

export function resolveExtensionOrigin(ext: Extension): ExtensionOrigin {
	if (ext.origin) return ext.origin;
	const tier = resolveExtensionTier(ext);
	const source: ExtensionOriginSource = ext.path.startsWith("builtin:") ? "builtin" : "user";
	return createExtensionOrigin({
		extensionId: ext.path,
		tier,
		source,
		isolated: false,
	});
}

/**
 * Fast-path check: when every loaded extension is in-process in the default `builtin` tier,
 * `ExtensionRunner` skips tier sorting and middleware allocation completely (0 overhead).
 */
export function hasCustomTiers(extensions: readonly Extension[]): boolean {
	for (const ext of extensions) {
		if (ext.tier !== undefined && ext.tier !== "builtin") return true;
		if (ext.origin !== undefined && (ext.origin.tier !== "builtin" || ext.origin.isolated)) return true;
	}
	return false;
}

/** Stable sort of extensions by authority tier (`prepend` -> `user` -> `append` -> `builtin` -> `core`). */
export function sortExtensionsByTier(extensions: readonly Extension[]): Extension[] {
	if (!hasCustomTiers(extensions)) return extensions.slice();
	return extensions
		.map((ext, index) => ({ ext, index, rank: tierRank(resolveExtensionTier(ext)) }))
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.map((entry) => entry.ext);
}

export interface TieredHandlerEntry {
	ext: Extension;
	tier: ExtensionTier;
	origin: ExtensionOrigin;
	handler: (...args: unknown[]) => Promise<unknown>;
}

export function collectTieredHandlers(extensions: readonly Extension[], eventType: string): TieredHandlerEntry[] {
	const ordered = sortExtensionsByTier(extensions);
	const entries: TieredHandlerEntry[] = [];
	for (const ext of ordered) {
		const handlers = ext.handlers.get(eventType);
		if (!handlers || handlers.length === 0) continue;
		const origin = resolveExtensionOrigin(ext);
		const tier = origin.tier;
		for (const handler of handlers.slice()) {
			entries.push({ ext, tier, origin, handler });
		}
	}
	return entries;
}

export interface TieredToolCallOptions {
	budgetMs?: number;
	allowUserOverrideDeny?: boolean;
	onPrependDeny?: (origin: ExtensionOrigin, reason: string | undefined) => void;
}

/**
 * Dispatches `tool_call` through the 5-tier onion/flat chain.
 * - `prepend`/`builtin`/`core` handlers may invoke `next.to("append")` to bypass `user` tier.
 * - `user`/`append` handlers attempting `next.to(...)` fail closed with an error.
 * - A `block: true` result from `prepend`, `append`, `builtin`, or `core` cannot be loosened by `user` tier.
 */
export async function dispatchTieredToolCall(
	extensions: readonly Extension[],
	event: ToolCallEvent,
	ctx: ExtensionContext,
	options: TieredToolCallOptions = {},
): Promise<ToolCallEventResult | undefined> {
	const entries = collectTieredHandlers(extensions, "tool_call");
	if (entries.length === 0) return undefined;

	const totalBudgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
	const startedAt = Date.now();
	const allowUserOverrideDeny = options.allowUserOverrideDeny === true;

	const runFrom = async (index: number, currentEvent: ToolCallEvent): Promise<ToolCallEventResult | undefined> => {
		const entry = entries[index];
		if (entry === undefined) return undefined;
		let nextCalled = false;
		let innerResult: ToolCallEventResult | undefined;

		const remainingBudget = (): number => Math.max(0, totalBudgetMs - (Date.now() - startedAt));

		const invokeNext = async (
			nextIndex: number,
			overrideEvent?: ToolCallEvent,
		): Promise<ToolCallEventResult | undefined> => {
			if (nextCalled) {
				throw new Error(`Extension "${entry.origin.extensionId}" called next() more than once`);
			}
			nextCalled = true;
			innerResult = await runFrom(nextIndex, overrideEvent ?? currentEvent);
			return innerResult;
		};

		const nextControl = Object.assign((overrideEvent?: ToolCallEvent) => invokeNext(index + 1, overrideEvent), {
			to(targetTier: ExtensionTier, overrideEvent?: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
				if (!canJumpTier(entry.tier)) {
					return Promise.reject(
						new Error(
							`Extension "${entry.origin.extensionId}" in tier "${entry.tier}" is not permitted to call next.to("${targetTier}")`,
						),
					);
				}
				const targetRank = tierRank(targetTier);
				if (targetRank <= tierRank(entry.tier)) {
					return Promise.reject(
						new Error(
							`Invalid next.to("${targetTier}") from tier "${entry.tier}": target tier must be strictly inner`,
						),
					);
				}
				const innerIndex = entries.findIndex(
					(candidate, at) => at > index && tierRank(candidate.tier) >= targetRank,
				);
				return invokeNext(innerIndex === -1 ? entries.length : innerIndex, overrideEvent);
			},
			origin: entry.origin,
			get budgetMs(): number {
				return remainingBudget();
			},
		}) as ExtensionMiddlewareControl<ToolCallEvent, ToolCallEventResult | undefined>;
		Object.freeze(nextControl);

		const rawResult = (await entry.handler(currentEvent, ctx, nextControl)) as ToolCallEventResult | undefined;

		// Prepend policy guard: if a user-tier handler wrapped next() and inner blocked,
		// the user tier cannot loosen a deny/ask verdict.
		if (nextCalled) {
			if (!allowUserOverrideDeny && entry.tier === "user" && innerResult?.block) {
				if (!rawResult || !rawResult.block) {
					return innerResult;
				}
			}
			return rawResult ?? innerResult;
		}

		// Classic flat handler (did not call next()): a block short-circuits immediately.
		if (rawResult?.block) {
			if (entry.tier === "prepend") {
				options.onPrependDeny?.(entry.origin, rawResult.reason);
			}
			return rawResult;
		}

		const downstream = await runFrom(index + 1, currentEvent);
		if (downstream?.block) return downstream;
		return downstream ?? rawResult;
	};

	return runFrom(0, event);
}

/**
 * Helper to create a prepend-tier policy guard handler that re-checks or skips user tier
 * when a deny/ask decision applies.
 */
export function createPrependPolicyGuard(
	evaluate: (
		event: ToolCallEvent,
		ctx: ExtensionContext,
	) => Promise<ToolCallEventResult | undefined> | ToolCallEventResult | undefined,
): (
	event: ToolCallEvent,
	ctx: ExtensionContext,
	next?: ExtensionMiddlewareControl<ToolCallEvent, ToolCallEventResult | undefined>,
) => Promise<ToolCallEventResult | undefined> {
	return async (event, ctx, next) => {
		const verdict = await evaluate(event, ctx);
		if (verdict?.block) {
			return verdict;
		}
		if (!next) return verdict;
		const userResult = await next(event);
		if (userResult?.block) return userResult;
		// Verify authoritative inner decision cannot be weakened by user-tier mutations.
		const recheck = await evaluate(event, ctx);
		if (recheck?.block) return recheck;
		return userResult;
	};
}

export { EXTENSION_TIERS };
