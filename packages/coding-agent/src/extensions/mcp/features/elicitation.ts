import type { ElicitationCreateParams, ElicitationResult } from "@nycode/mcp";
import { openBrowser } from "../../../browser/open-browser.ts";
import type { ExtensionContext } from "../../../core/extensions/types.ts";
import { sanitizarTextoPlano } from "../../_shared/ui/a11y.ts";
import { isRecord } from "../../_shared/util/values.ts";

export const MAX_ELICITATION_URL_LENGTH = 8_000;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type UrlValidationResult =
	| { readonly ok: true; readonly url: URL; readonly domain: string }
	| { readonly ok: false; readonly reason: string };

/**
 * Validate an MCP `url` elicitation target:
 * - max 8,000 characters
 * - `https:` only (or `http:` strictly on loopback for local development)
 */
export function validateElicitationUrl(rawUrl: string | undefined): UrlValidationResult {
	if (!rawUrl || !rawUrl.trim()) return { ok: false, reason: "Missing elicitation URL" };
	if (rawUrl.length > MAX_ELICITATION_URL_LENGTH) {
		return { ok: false, reason: `Elicitation URL exceeds ${MAX_ELICITATION_URL_LENGTH} characters` };
	}
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { ok: false, reason: "Invalid elicitation URL" };
	}
	if (parsed.protocol === "https:") {
		return { ok: true, url: parsed, domain: parsed.host };
	}
	if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
		return { ok: true, url: parsed, domain: parsed.host };
	}
	return { ok: false, reason: `Unsupported elicitation URL scheme: ${parsed.protocol}` };
}

export interface ElicitationHookRunner {
	onElicitation?(event: {
		server: string;
		params: ElicitationCreateParams;
	}): Promise<ElicitationResult | undefined> | ElicitationResult | undefined;
	onElicitationResult?(event: {
		server: string;
		params: ElicitationCreateParams;
		result: ElicitationResult;
	}): Promise<void> | void;
}

export interface HandleElicitationOptions {
	readonly ctx?: ExtensionContext;
	readonly openUrl?: (url: string) => void;
	readonly hooks?: ElicitationHookRunner;
	readonly signal?: AbortSignal;
}

const safeLine = (text: string): string => sanitizarTextoPlano(text).replace(/[\t\n]+/g, " ");

function sanitizeEnumChoices(values: readonly string[]): { labels: string[]; labelToValue: Map<string, string> } {
	const labels: string[] = [];
	const labelToValue = new Map<string, string>();
	for (const raw of values) {
		const base = safeLine(raw);
		let label = base;
		let suffix = 2;
		while (labelToValue.has(label)) {
			label = `${base} (${suffix++})`;
		}
		labels.push(label);
		labelToValue.set(label, raw);
	}
	return { labels, labelToValue };
}

async function promptFormFields(
	serverName: string,
	params: ElicitationCreateParams,
	ctx: ExtensionContext,
	signal: AbortSignal | undefined,
): Promise<ElicitationResult> {
	const banner = `[MCP: ${safeLine(serverName)}] ${sanitizarTextoPlano(params.message)}`;
	const schema = isRecord(params.requestedSchema) ? params.requestedSchema : undefined;
	const props = schema && isRecord(schema.properties) ? schema.properties : undefined;
	const entries = props ? Object.entries(props) : [];

	if (entries.length === 0) {
		const accepted = await ctx.ui.confirm(banner, "Approve request?");
		return accepted ? { action: "accept", content: {} } : { action: "decline" };
	}

	const content: Record<string, unknown> = {};
	for (const [key, rawField] of entries) {
		if (signal?.aborted) return { action: "cancel" };
		const field = isRecord(rawField) ? rawField : {};
		const safeKey = safeLine(key);
		const title = typeof field.title === "string" ? safeLine(field.title) : safeKey;
		const desc = typeof field.description === "string" ? sanitizarTextoPlano(field.description) : "";
		const promptLabel = desc ? `${banner}\n${title} — ${desc}` : `${banner}\n${title}`;

		if (field.type === "boolean") {
			content[key] = await ctx.ui.confirm(promptLabel, safeKey);
			continue;
		}
		if (Array.isArray(field.enum) && field.enum.every((v): v is string => typeof v === "string")) {
			const { labels, labelToValue } = sanitizeEnumChoices(field.enum);
			const choice = await ctx.ui.select(promptLabel, labels);
			if (choice === undefined) return { action: "cancel" };
			content[key] = labelToValue.get(choice) ?? choice;
			continue;
		}
		const placeholder = field.default !== undefined ? safeLine(String(field.default)) : "";
		const value = await ctx.ui.input(promptLabel, placeholder, signal !== undefined ? { signal } : undefined);
		if (value === undefined) return { action: "cancel" };
		if (field.type === "number" || field.type === "integer") {
			const trimmed = value.trim();
			if (trimmed.length === 0) return { action: "cancel" };
			const num = Number(trimmed);
			if (!Number.isFinite(num)) return { action: "cancel" };
			content[key] = field.type === "integer" ? Math.trunc(num) : num;
		} else {
			content[key] = value;
		}
	}
	return { action: "accept", content };
}

/**
 * Handle an MCP server's `elicitation/create` request (both `form` and `url` modes).
 * Declines safely when no UI is present unless an explicit `Elicitation` hook decides it.
 */
export async function handleElicitation(
	serverName: string,
	params: ElicitationCreateParams,
	options: HandleElicitationOptions = {},
): Promise<ElicitationResult> {
	const finish = async (result: ElicitationResult): Promise<ElicitationResult> => {
		try {
			await options.hooks?.onElicitationResult?.({ server: serverName, params, result });
		} catch {
			// A failing ElicitationResult hook does not change the answer already given.
		}
		return result;
	};

	try {
		const hookResult = await options.hooks?.onElicitation?.({ server: serverName, params });
		if (hookResult) return finish(hookResult);
	} catch {
		// A failing Elicitation hook falls back to asking the user.
	}

	const ctx = options.ctx;
	if (!ctx?.hasUI) {
		return finish({ action: "decline" });
	}

	const mode = params.mode ?? (params.url !== undefined ? "url" : "form");
	if (mode === "url") {
		const validated = validateElicitationUrl(params.url);
		if (!validated.ok) return finish({ action: "decline" });
		const approved = await ctx.ui.confirm(
			`MCP server "${safeLine(serverName)}" wants to open a URL`,
			`${sanitizarTextoPlano(params.message)}\n\nDomain: ${safeLine(validated.domain)}\nURL: ${safeLine(validated.url.href)}`,
		);
		if (!approved) return finish({ action: "decline" });
		(options.openUrl ?? openBrowser)(validated.url.href);
		return finish({ action: "accept" });
	}

	const result = await promptFormFields(serverName, params, ctx, options.signal);
	return finish(result);
}
