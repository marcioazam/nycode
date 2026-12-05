/**
 * Shared small/fast model selector for auxiliary tasks (web_fetch summarization, session-title, etc.).
 *
 * Precedence:
 * 1. Explicit override spec (feature setting -> NYCODE_FAST_MODEL -> ANTHROPIC_SMALL_FAST_MODEL -> ANTHROPIC_DEFAULT_HAIKU_MODEL)
 * 2. Same-provider fast tier from authenticated available models, iterating tier priority patterns first
 * 3. Session model (`ctx.model`) fallback
 *
 * Respects NYCODE_MODEL_LOCK (deEnv): blocked candidates are skipped and fall back to `ctx.model`.
 */

import type { Api, Model } from "@nycode/ai";
import { chave, deEnv } from "./model-lock-policy.ts";
import { findModel } from "./model-lookup.ts";

export interface FastModelContext {
	model?: Model<Api>;
	modelRegistry?: { getAvailable?: () => ReadonlyArray<Model<Api>> };
}

const ANTHROPIC_TIERS: readonly RegExp[] = [/claude-haiku-4-5/i, /haiku/i];
const OPENAI_TIERS: readonly RegExp[] = [/gpt-5\.4-mini/i, /gpt-4\.1-mini/i, /gpt-4o-mini/i, /\bmini\b/i];
const GOOGLE_TIERS: readonly RegExp[] = [/gemini-2\.5-flash/i, /gemini-3-flash/i, /flash/i];

const DATED_SUFFIX = /-\d{8}(?:-v\d+:\d+)?$/;

function tiersForModel(model: Pick<Model<Api>, "provider" | "id">): readonly RegExp[] {
	const provider = model.provider.toLowerCase();
	if (provider.includes("anthropic") || provider.includes("bedrock")) return ANTHROPIC_TIERS;
	if (provider.includes("openai")) return OPENAI_TIERS;
	if (provider.includes("vertex")) {
		return /claude/i.test(model.id) ? ANTHROPIC_TIERS : GOOGLE_TIERS;
	}
	if (provider.includes("google") || provider.includes("gemini")) return GOOGLE_TIERS;
	return [...ANTHROPIC_TIERS, ...OPENAI_TIERS, ...GOOGLE_TIERS];
}

function modelVersion(id: string): [number, number] {
	const match = /(\d+)[.-](\d+)/.exec(id);
	if (!match) return [0, 0];
	return [Number(match[1]), Number(match[2])];
}

function dateStamp(id: string): number {
	const match = /(\d{8})/.exec(id);
	return match ? Number(match[1]) : 0;
}

function pickBestMatch(models: ReadonlyArray<Model<Api>>, pattern: RegExp): Model<Api> | undefined {
	const matches = models.filter((model) => pattern.test(model.id));
	if (matches.length === 0) return undefined;
	matches.sort((a, b) => {
		const aDated = DATED_SUFFIX.test(a.id) ? 1 : 0;
		const bDated = DATED_SUFFIX.test(b.id) ? 1 : 0;
		if (aDated !== bDated) return aDated - bDated;
		const [aMajor, aMinor] = modelVersion(a.id);
		const [bMajor, bMinor] = modelVersion(b.id);
		if (aMajor !== bMajor) return bMajor - aMajor;
		if (aMinor !== bMinor) return bMinor - aMinor;
		return dateStamp(b.id) - dateStamp(a.id);
	});
	return matches[0];
}

function findBySpec(spec: string, available: ReadonlyArray<Model<Api>>): Model<Api> | undefined {
	const slash = spec.indexOf("/");
	if (slash > 0 && slash < spec.length - 1) {
		const provider = spec.slice(0, slash).toLowerCase();
		const id = spec.slice(slash + 1);
		const scoped = available.filter((model) => model.provider.toLowerCase() === provider);
		const match = findModel(id, scoped);
		if (match) return match;
	}
	return findModel(spec, available);
}

/** Resolve the small/fast model for auxiliary calls, falling back safely to `ctx.model`. */
export function resolveSmallFastModel(
	ctx: FastModelContext,
	overrideSpec?: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): Model<Api> | undefined {
	const { trava, erro } = deEnv(env);
	// Fail closed on a malformed NYCODE_MODEL_LOCK: never switch away from the session model.
	if (erro) return ctx.model;

	const rawAvailable = ctx.modelRegistry?.getAvailable?.() ?? [];
	const available = trava ? rawAvailable.filter((model) => Object.hasOwn(trava.models, chave(model))) : rawAvailable;

	const explicit =
		overrideSpec?.trim() ||
		env.NYCODE_FAST_MODEL?.trim() ||
		env.ANTHROPIC_SMALL_FAST_MODEL?.trim() ||
		env.ANTHROPIC_DEFAULT_HAIKU_MODEL?.trim();
	if (explicit) {
		const matched = findBySpec(explicit, available);
		if (matched) return matched;
	}

	const session = ctx.model;
	if (!session) return undefined;
	const sameProvider = available.filter((model) => model.provider === session.provider);
	for (const pattern of tiersForModel(session)) {
		const candidate = pickBestMatch(sameProvider, pattern);
		if (candidate) return candidate;
	}

	return session;
}
