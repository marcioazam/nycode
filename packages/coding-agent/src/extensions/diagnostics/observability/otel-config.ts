import { exec } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type OtlpMetricInput, parseOtelHeaders, parseOtelResourceAttributes } from "@nycode/ai";
import type { ExtensionAPI } from "../../../core/extensions/types.ts";
import { readManagedSettings } from "../../_shared/settings/managed-settings.ts";
import { eventoModelo, MAX_LINHA, type SubagenteEvento, seguro } from "../base.ts";
import { type Entrada, redigir } from "../issue-log.ts";
import { criarExportador, lerTetoTrilhaBytes } from "./otlp-export.ts";
import { type Attrs, type criarTrilha, lerLimites } from "./span-trail.ts";

export interface GlobalOtelSettings {
	readonly otelHeadersHelper?: string;
}

export interface ResolvedOtelConfig {
	readonly resource: Record<string, string>;
	readonly endpoints: {
		readonly traces?: string;
		readonly metrics?: string;
		readonly logs?: string;
	};
	readonly headers: {
		readonly traces: Record<string, string>;
		readonly metrics: Record<string, string>;
		readonly logs: Record<string, string>;
	};
	readonly headersHelper?: string;
}

export type HelperExec = (
	command: string,
	timeoutMs: number,
) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;

const HELPER_TTL_MS = 29 * 60_000;
const HELPER_TIMEOUT_MS = 5_000;

function defaultHelperExec(
	command: string,
	timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		exec(command, { timeout: timeoutMs, maxBuffer: 256 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
			resolve({
				code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
				stdout: String(stdout ?? ""),
				stderr: String(stderr ?? ""),
			});
		});
	});
}

function isExporterDisabled(value: string | undefined): boolean {
	return typeof value === "string" && value.trim().toLowerCase() === "none";
}

function resolveSignalEndpoint(
	specific: string | undefined,
	base: string | undefined,
	suffix: string,
	exporterFlag: string | undefined,
): string | undefined {
	if (isExporterDisabled(exporterFlag)) return undefined;
	const trimmedSpecific = specific?.trim();
	if (trimmedSpecific) return trimmedSpecific;
	const trimmedBase = base?.trim();
	if (!trimmedBase) return undefined;
	return `${trimmedBase.replace(/\/+$/, "")}${suffix}`;
}

/**
 * Read `otelHeadersHelper` strictly from managed-settings.json or the user's global
 * `<agentDir>/settings.json`. Never reads project or local repo settings.
 */
export function readGlobalOtelSettings(agentDir: string): GlobalOtelSettings {
	try {
		const managed = readManagedSettings();
		if (managed && typeof managed.otelHeadersHelper === "string" && managed.otelHeadersHelper.trim()) {
			return { otelHeadersHelper: managed.otelHeadersHelper.trim() };
		}
	} catch {
		// Unreadable or invalid managed settings: no managed headers helper.
	}
	try {
		const userSettingsPath = join(agentDir, "settings.json");
		if (existsSync(userSettingsPath)) {
			const parsed: unknown = JSON.parse(readFileSync(userSettingsPath, "utf8"));
			if (
				parsed &&
				typeof parsed === "object" &&
				"otelHeadersHelper" in parsed &&
				typeof parsed.otelHeadersHelper === "string" &&
				parsed.otelHeadersHelper.trim()
			) {
				return { otelHeadersHelper: parsed.otelHeadersHelper.trim() };
			}
		}
	} catch {
		// Unreadable or invalid settings file: no headers helper from it.
	}
	return {};
}

export function resolveOtelConfig(
	env: Record<string, string | undefined>,
	globalSettings: GlobalOtelSettings | undefined,
	baseResource: Readonly<Record<string, string>>,
): ResolvedOtelConfig {
	const fromEnv = parseOtelResourceAttributes(env.OTEL_RESOURCE_ATTRIBUTES);
	const serviceName =
		env.OTEL_SERVICE_NAME?.trim() || fromEnv["service.name"] || baseResource["service.name"] || "nycode";
	const resource: Record<string, string> = {
		...baseResource,
		...fromEnv,
		"service.name": serviceName,
	};

	const baseEndpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT;
	const baseHeaders = parseOtelHeaders(env.OTEL_EXPORTER_OTLP_HEADERS);

	const tracesEndpoint = resolveSignalEndpoint(
		env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
		baseEndpoint,
		"/v1/traces",
		env.OTEL_TRACES_EXPORTER,
	);
	const metricsEndpoint = resolveSignalEndpoint(
		env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT,
		baseEndpoint,
		"/v1/metrics",
		env.OTEL_METRICS_EXPORTER,
	);
	const logsEndpoint = resolveSignalEndpoint(
		env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT,
		baseEndpoint,
		"/v1/logs",
		env.OTEL_LOGS_EXPORTER,
	);
	const endpoints = {
		...(tracesEndpoint !== undefined ? { traces: tracesEndpoint } : {}),
		...(metricsEndpoint !== undefined ? { metrics: metricsEndpoint } : {}),
		...(logsEndpoint !== undefined ? { logs: logsEndpoint } : {}),
	};

	const headers = {
		traces: { ...baseHeaders, ...parseOtelHeaders(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS) },
		metrics: { ...baseHeaders, ...parseOtelHeaders(env.OTEL_EXPORTER_OTLP_METRICS_HEADERS) },
		logs: { ...baseHeaders, ...parseOtelHeaders(env.OTEL_EXPORTER_OTLP_LOGS_HEADERS) },
	};

	const helper = globalSettings?.otelHeadersHelper?.trim();
	return {
		resource,
		endpoints,
		headers,
		...(helper ? { headersHelper: helper } : {}),
	};
}

export interface HeadersProviderOptions {
	readonly now?: () => number;
	readonly ttlMs?: number;
	readonly timeoutMs?: number;
	readonly exec?: HelperExec;
	readonly onError?: (msg: string) => void;
}

/**
 * Create a cached dynamic header provider backed by `otelHeadersHelper`
 * (29-min TTL cache, 5s timeout, non-blocking on failure).
 */
export function createHeadersProvider(
	helperCommand: string | undefined,
	options: HeadersProviderOptions = {},
): (() => Promise<Record<string, string>>) | undefined {
	if (!helperCommand) return undefined;
	const now = options.now ?? Date.now;
	const ttlMs = options.ttlMs ?? HELPER_TTL_MS;
	const timeoutMs = options.timeoutMs ?? HELPER_TIMEOUT_MS;
	const run = options.exec ?? defaultHelperExec;
	let cached: { headers: Record<string, string>; expiresAt: number } | undefined;
	let inFlight: Promise<Record<string, string>> | undefined;

	return async () => {
		const ts = now();
		if (cached && ts < cached.expiresAt) return cached.headers;
		if (inFlight) return inFlight;
		inFlight = (async () => {
			try {
				const res = await run(helperCommand, timeoutMs);
				if (res.code !== 0) {
					options.onError?.(`otelHeadersHelper falhou (exit ${res.code})`);
					return cached?.headers ?? {};
				}
				const parsed = JSON.parse(res.stdout) as unknown;
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
					options.onError?.("otelHeadersHelper retornou JSON inválido (esperado objeto)");
					return cached?.headers ?? {};
				}
				const next: Record<string, string> = {};
				for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
					const name = k.trim();
					if (
						typeof v !== "string" ||
						!name ||
						name === "__proto__" ||
						/[\r\n\0]/.test(name) ||
						/[\r\n\0]/.test(v)
					) {
						continue;
					}
					next[name] = v;
				}
				cached = { headers: next, expiresAt: now() + ttlMs };
				return next;
			} catch (e) {
				options.onError?.(`otelHeadersHelper: ${e instanceof Error ? e.message : String(e)}`);
				return cached?.headers ?? {};
			} finally {
				inFlight = undefined;
			}
		})();
		return inFlight;
	};
}

export interface PrepararExportadorInput {
	readonly env: Record<string, string | undefined>;
	readonly agentDir: string;
	readonly caminhoTrilha: string;
	readonly filho: boolean;
	readonly versao?: string;
	readonly sessao?: string;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly helperExec?: HelperExec;
	readonly coletarMetricas?: () => OtlpMetricInput[];
	readonly aoFalhar: (msg: string) => void;
}

export function criarExportadorSessao(input: PrepararExportadorInput) {
	const baseResource: Record<string, string> = {
		"service.name": "nycode",
		"nycode.subagent": input.filho ? "1" : "0",
	};
	if (input.versao) baseResource["service.version"] = input.versao;
	if (input.sessao) baseResource["nycode.session.id"] = input.sessao;
	const fleetRunId = input.env.NYCODE_FLEET_RUN_ID;
	if (input.filho && fleetRunId && /^[\w-]{1,40}$/.test(fleetRunId)) {
		baseResource["nycode.run.id"] = fleetRunId;
	}
	const globalSettings = readGlobalOtelSettings(input.agentDir);
	const resolved = resolveOtelConfig(input.env, globalSettings, baseResource);
	const headersProvider = createHeadersProvider(resolved.headersHelper, {
		...(input.now !== undefined ? { now: input.now } : {}),
		...(input.helperExec !== undefined ? { exec: input.helperExec } : {}),
		onError: input.aoFalhar,
	});
	return criarExportador({
		arquivo: input.caminhoTrilha,
		endpoints: resolved.endpoints,
		signalHeaders: resolved.headers,
		...(headersProvider !== undefined ? { headersProvider } : {}),
		recurso: resolved.resource,
		maxBytes: lerTetoTrilhaBytes(input.env),
		...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
		...(input.coletarMetricas !== undefined ? { coletarMetricas: input.coletarMetricas } : {}),
		filtro: (s) => {
			const { "nycode.hook.stderr": _omitido, ...attrs } = s.attrs;
			return { ...s, attrs };
		},
		aoFalhar: input.aoFalhar,
	});
}

type Trilha = ReturnType<typeof criarTrilha>;

/** Hook de comando (patch do Nycode, via sink) vira evento da trilha; stderr só no arquivo local e no painel. */
export function registrarHookNaTrilha(trilha: Trilha, e: Entrada, d: Record<string, unknown>): void {
	const evento = typeof d.evento === "string" ? d.evento : "hook";
	const hookLentoMs = lerLimites(process.env).hookLentoMs;
	if (
		evento === "Status" &&
		e.quieto === true &&
		e.sev < 13 &&
		typeof d.durMs === "number" &&
		d.durMs >= 0 &&
		(hookLentoMs === 0 || d.durMs < hookLentoMs)
	) {
		trilha.contar("nycode.hook.status.quiet");
		return;
	}
	const a: Attrs = {};
	if (typeof d.comando === "string") a["nycode.hook.command"] = redigir(d.comando).slice(0, 500);
	if (typeof d.code === "number") a["nycode.hook.exit_code"] = d.code;
	if (typeof d.durMs === "number") a["nycode.hook.duration_ms"] = d.durMs;
	if (typeof d.timedOut === "boolean") a["nycode.hook.timed_out"] = d.timedOut;
	if (e.detalhe) a["nycode.hook.stderr"] = redigir(e.detalhe).slice(0, MAX_LINHA);
	const nome = `nycode.hook ${evento}`;
	const erro = e.sev >= 13 ? redigir(e.msg).slice(0, 300) : undefined;
	e.spanId = (
		typeof d.durMs === "number" && d.durMs >= 0 ? trilha.medido(nome, d.durMs, a, erro) : trilha.evento(nome, a, erro)
	).spanId;
}

/** Liga os eventos de sessão/seleção/subagente do Nycode à trilha de spans. */
export function registrarEventosTrilha(nycode: ExtensionAPI, trilha: Trilha): void {
	nycode.on(
		"model_select",
		seguro((e) => {
			trilha.evento("model_select", {
				"nycode.model": eventoModelo(e?.model),
				"nycode.model.source": String(e?.source ?? ""),
			});
		}),
	);
	nycode.on(
		"thinking_level_select",
		seguro((e) => {
			trilha.evento("thinking_level_select", {
				"nycode.effort": String(e?.level ?? ""),
				"nycode.effort.previous": String(e?.previousLevel ?? ""),
			});
		}),
	);
	nycode.on(
		"input",
		seguro((e) => {
			trilha.evento("input", {
				"nycode.input.chars": typeof e?.text === "string" ? e.text.length : 0,
				"nycode.input.source": String(e?.source ?? ""),
			});
		}),
	);
	nycode.on(
		"session_compact",
		seguro((e) => {
			const attrs: Attrs = {
				"nycode.compact.reason": String(e?.reason ?? ""),
				"nycode.compact.will_retry": e?.willRetry === true,
			};
			if (typeof e?.compactionEntry?.tokensBefore === "number") {
				attrs["nycode.compact.tokens_before"] = e.compactionEntry.tokensBefore;
			}
			if (typeof e?.compactionEntry?.summary === "string") {
				attrs["nycode.compact.summary_chars"] = e.compactionEntry.summary.length;
			}
			trilha.evento("session_compact", attrs);
		}),
	);
	nycode.events?.on(
		"nycode:subagent",
		seguro((dado) => {
			const e = dado as SubagenteEvento;
			if (e?.phase !== "start" && e?.phase !== "stop") return;
			const attrs: Attrs = {
				"nycode.run.id": String(e.agentId ?? ""),
				"nycode.subagent.type": String(e.agentType ?? ""),
			};
			if (typeof e.toolCallId === "string") attrs["gen_ai.tool.call.id"] = e.toolCallId;
			if (typeof e.planStep === "number") attrs["nycode.plan.step"] = e.planStep;
			if (e.phase === "stop") {
				if (typeof e.state === "string") attrs["nycode.run.state"] = e.state;
				if (typeof e.exitCode === "number") attrs["nycode.run.exit_code"] = e.exitCode;
				if (e.partial === true) attrs["nycode.run.partial"] = true;
			}
			trilha.evento(`nycode.subagent ${e.phase}`, attrs);
		}),
	);
}
