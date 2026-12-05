import { APP_NAME } from "../config.ts";
import { configureHttpDispatcher } from "../core/http/http-dispatcher.ts";

const SUPPRESSED_WARNING_TYPES = new Set(["ExperimentalWarning"]);
const SUPPRESSED_WARNING_CODES = new Set(["DEP0040"]);

const originalEmitWarning = process.emitWarning.bind(process);

/**
 * Filter noisy runtime warnings (`ExperimentalWarning`, punycode `DEP0040`) while keeping genuine
 * TLS, permission, and descriptor warnings visible.
 */
export function shouldSuppressProcessWarning(warning: string | Error, typeOrOptions?: unknown, code?: string): boolean {
	let resolvedType: string | undefined;
	let resolvedCode = code;

	if (warning instanceof Error) {
		resolvedType = warning.name;
		if ("code" in warning && typeof warning.code === "string") {
			resolvedCode ??= warning.code;
		}
	}
	if (typeof typeOrOptions === "string") {
		resolvedType = typeOrOptions;
	} else if (typeof typeOrOptions === "object" && typeOrOptions !== null) {
		const opts = typeOrOptions as { type?: unknown; code?: unknown };
		if (typeof opts.type === "string") resolvedType = opts.type;
		if (typeof opts.code === "string") resolvedCode = opts.code;
	}

	if (resolvedType && SUPPRESSED_WARNING_TYPES.has(resolvedType)) return true;
	if (resolvedCode && SUPPRESSED_WARNING_CODES.has(resolvedCode)) return true;
	const text = warning instanceof Error ? warning.message : warning;
	if (text.includes("punycode")) return true;
	return false;
}

export function setupCli(): void {
	process.title = APP_NAME;
	process.env.NYCODE_CODING_AGENT = "true";
	process.env.AI_AGENT = "nycode";
	process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
		if (shouldSuppressProcessWarning(warning, rest[0], typeof rest[1] === "string" ? rest[1] : undefined)) {
			return;
		}
		(originalEmitWarning as (warning: string | Error, ...args: unknown[]) => void)(warning, ...rest);
	}) as typeof process.emitWarning;

	// Configure undici before provider SDKs issue requests. Settings are applied
	// once SettingsManager has loaded global/project configuration.
	configureHttpDispatcher();
}
