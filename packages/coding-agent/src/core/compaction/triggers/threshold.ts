// nycode: K9 absolute-size compaction rule, called once from agent-session.ts when the session settles
// Absolute-size compaction safety net (K9): once the session settles, compact when the context passed the limit.
// Covers models without a compaction.modelOverrides entry. Awaited by the caller so `-p` does not exit mid-compaction.
// The limit is `compaction.maxContextTokens` (env NYCODE_COMPACT_AT), resolved by settings-nycode.ts.
import type { Env } from "../../settings/settings-nycode.ts";
import type { CompactionSettings } from "../../settings/settings-schema.ts";

/**
 * Resolve the effective compaction token limit for `model`.
 * Precedence: valid `NYCODE_COMPACT_AT` env > exact `modelThresholds["provider/id"]` or
 * `modelOverrides["provider/id"].maxContextTokens` > wildcard `modelThresholds["provider/*"]` > `baseLimit`.
 */
export function resolveModelCompactionLimit(
	model: { provider: string; id: string } | undefined,
	baseLimit: number,
	compactionSettings?: Pick<CompactionSettings, "modelThresholds" | "modelOverrides">,
	env: Env = process.env,
): number {
	const rawEnv = env.NYCODE_COMPACT_AT?.trim();
	if (rawEnv) {
		const envLimit = Number(rawEnv);
		if (Number.isSafeInteger(envLimit) && envLimit > 0) return envLimit;
	}
	if (!model || !compactionSettings) return baseLimit;
	const exactKey = `${model.provider}/${model.id}`;
	const exactThreshold =
		compactionSettings.modelThresholds?.[exactKey] ?? compactionSettings.modelOverrides?.[exactKey]?.maxContextTokens;
	if (exactThreshold !== undefined && Number.isSafeInteger(exactThreshold) && exactThreshold > 0) {
		return exactThreshold;
	}
	const wildcardThreshold = compactionSettings.modelThresholds?.[`${model.provider}/*`];
	if (wildcardThreshold !== undefined && Number.isSafeInteger(wildcardThreshold) && wildcardThreshold > 0) {
		return wildcardThreshold;
	}
	return baseLimit;
}

/** The slice of ExtensionContext this rule uses. */
export interface CompactThresholdContext {
	hasUI: boolean;
	ui: { notify: (message: string, type: "info" | "error") => void };
}

/** Sizes in the unit tokens, as the session reports them. */
export interface CompactThresholdInput {
	aborted: boolean;
	isCompacting: boolean;
	/** Context window of the model in use; undefined when there is no model. */
	contextWindow: number | undefined;
	/** Lazy: the session projects its messages on each call. */
	getTokens: () => number | null | undefined;
	limit: number;
	/** Lazy: only built when the rule compacts or notifies. */
	getContext: () => CompactThresholdContext;
	compact: () => Promise<unknown>;
}

let warnedInvalidEnv = false;

/** Warns once when NYCODE_COMPACT_AT is set but is not a positive integer (the resolver then skips it silently). */
export function warnInvalidCompactAt(env: Env, limit: number, warn: (message: string) => void = console.error): void {
	const raw = env.NYCODE_COMPACT_AT;
	if (raw === undefined || warnedInvalidEnv) return;
	const n = Number(raw);
	if (raw.trim() !== "" && Number.isSafeInteger(n) && n > 0) return;
	warnedInvalidEnv = true;
	warn(`NYCODE_COMPACT_AT="${raw}" recusado (esperado inteiro positivo); usando ${limit}`);
}

/** Reports a failed compaction: a notification with UI, stderr without. */
export function reportCompactError(
	ctx: CompactThresholdContext,
	error: Error,
	warn: (message: string) => void = console.error,
): void {
	if (ctx.hasUI) ctx.ui.notify(`Compactação falhou: ${error.message}`, "error");
	else warn(`Compactação falhou: ${error.message}`);
}

/** Compacts and waits when the settled session holds `limit` tokens or more. Never throws. */
export async function compactWhenOverLimit(input: CompactThresholdInput): Promise<void> {
	const { limit, contextWindow } = input;
	if (input.aborted || input.isCompacting) return;
	// A non-positive limit or window below the limit never reaches it (usage is unknown without a model or window); native overflow compaction covers it.
	if (limit <= 0 || contextWindow === undefined || contextWindow <= 0 || contextWindow < limit) return;
	const tokens = input.getTokens();
	if (tokens == null || tokens < limit) return;
	const ctx = input.getContext();
	if (ctx.hasUI) ctx.ui.notify(`Contexto em ${Math.round(tokens / 1000)}k ≥ ${limit / 1000}k: compactando`, "info");
	try {
		await input.compact();
	} catch (error) {
		reportCompactError(ctx, error instanceof Error ? error : new Error(String(error)));
	}
}
