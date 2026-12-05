/** Exportação OTLP JSON: TracesData em JSON Lines (arquivo com rotação) e POST OTLP/HTTP para traces, metrics e logs. */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
	type OtlpLogRecord,
	type OtlpMetricInput,
	type OtlpSpanInput,
	parseOtelHeaders,
	type SpanAttributes,
	toOtlpLogs,
	toOtlpMetrics,
	toOtlpTraces,
} from "@nycode/ai";
import { rotacionar } from "../issue-log.ts";
import type { Attrs, Span } from "./span-trail.ts";

const SCOPE = { name: "nycode.diagnostico" } as const;

/** Limite máximo de bytes por requisição HTTP OTLP exportada (4 MiB). */
export const MAX_OTLP_PAYLOAD_BYTES = 4 * 1024 * 1024;

/** Padrão: 72 MiB no total (arquivo atual + .1 + .2), ≥ 24 h ao volume medido sem Status quieto. */
const TETO_TRILHA_PADRAO_TOTAL_BYTES = 72 * 1024 * 1024;
const ARQUIVOS_TRILHA = 3;

/** `NYCODE_DIAG_TRACES_MAX_MB` é o teto total em MiB; o valor devolvido é o teto por arquivo da rotação. Inválido = padrão. */
export function lerTetoTrilhaBytes(env: Record<string, string | undefined>): number {
	const bruto = env.NYCODE_DIAG_TRACES_MAX_MB?.trim();
	const mb = bruto !== undefined && /^\d+(?:\.\d+)?$/.test(bruto) ? Number(bruto) : Number.NaN;
	const total = Number.isFinite(mb) && mb > 0 ? mb * 1024 * 1024 : TETO_TRILHA_PADRAO_TOTAL_BYTES;
	return Math.max(1024, Math.ceil(total / ARQUIVOS_TRILHA));
}

export type RedatorTelemetria = (texto: string) => string;

const PADROES_SEGREDO_PADRAO: readonly [RegExp, string][] = [
	[/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]"],
	[/\b(sk-[A-Za-z0-9_-]{12,})\b/g, "[redacted]"],
	[/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, "[redacted]"],
	[/\b(AKIA[0-9A-Z]{16})\b/g, "[redacted]"],
	[/([?&](?:api_key|apikey|token|access_token|client_secret|password)=)[^&\s"'#]+/gi, "$1[redacted]"],
	[/\b(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1[redacted]:[redacted]@"],
];

/** Redige tokens Bearer, chaves de API comuns e credenciais em URLs de textos exportados. */
export function redigirTextoTelemetria(texto: string, extras: readonly RedatorTelemetria[] = []): string {
	let atual = texto;
	for (const [rx, sub] of PADROES_SEGREDO_PADRAO) {
		atual = atual.replace(rx, sub);
	}
	for (const redator of extras) {
		try {
			atual = redator(atual);
		} catch {
			// Um redator customizado defeituoso não deve interromper os demais nem derrubar a exportação.
		}
	}
	return atual;
}

function redigirSpan(s: Span, extras: readonly RedatorTelemetria[]): Span {
	const attrsRedigidos: Attrs = {};
	for (const [k, v] of Object.entries(s.attrs)) {
		attrsRedigidos[k] = typeof v === "string" ? redigirTextoTelemetria(v, extras) : v;
	}
	return {
		...s,
		nome: redigirTextoTelemetria(s.nome, extras),
		attrs: attrsRedigidos,
		...(s.erro !== undefined ? { erro: redigirTextoTelemetria(s.erro, extras) } : {}),
	};
}

/** Redige o corpo e os atributos de texto de um registro de log exportado. */
function redigirLog(r: OtlpLogRecord, extras: readonly RedatorTelemetria[]): OtlpLogRecord {
	if (!r.attributes) return { ...r, body: redigirTextoTelemetria(r.body, extras) };
	const attributes: SpanAttributes = {};
	for (const [k, v] of Object.entries(r.attributes)) {
		if (v === undefined) continue;
		attributes[k] = typeof v === "string" ? redigirTextoTelemetria(v, extras) : v;
	}
	return { ...r, body: redigirTextoTelemetria(r.body, extras), attributes };
}

function toSpanInput(s: Span): OtlpSpanInput {
	return {
		traceId: s.traceId,
		spanId: s.spanId,
		...(s.parentId !== undefined ? { parentSpanId: s.parentId } : {}),
		name: s.nome,
		kind: s.nome.startsWith("chat ") ? 3 : 1,
		startTimeMs: s.inicio,
		endTimeMs: s.tipo === "evento" ? s.inicio : (s.fim ?? s.inicio),
		attributes: s.attrs,
		status: s.erro !== undefined ? { code: 2, message: s.erro } : { code: 1 },
	};
}

/** TracesData do OTLP/JSON; evento tem fim = início; kind 3 (CLIENT) para `chat …`, senão 1 (INTERNAL). */
export function paraOtlp(spans: Span[], recurso: Record<string, string>): object {
	return toOtlpTraces(spans.map(toSpanInput), recurso, SCOPE);
}

/** `OTEL_EXPORTER_OTLP_HEADERS`: `k=v,k2=v2`; pares sem `=` ou sem chave são ignorados. */
export function lerHeaders(v: string | undefined): Record<string, string> {
	return parseOtelHeaders(v);
}

export interface OpcoesExportador {
	arquivo?: string;
	endpoint?: string;
	endpoints?: {
		traces?: string;
		metrics?: string;
		logs?: string;
	};
	headers?: Record<string, string>;
	signalHeaders?: {
		traces?: Record<string, string>;
		metrics?: Record<string, string>;
		logs?: Record<string, string>;
	};
	headersProvider?: () => Promise<Record<string, string>>;
	recurso: Record<string, string>;
	fetch?: typeof fetch;
	lote?: number;
	fila?: number;
	maxBytes?: number;
	maxPayloadBytes?: number;
	redatores?: readonly RedatorTelemetria[];
	aoFalhar?: (msg: string) => void;
	filtro?: (s: Span) => Span;
	coletarMetricas?: () => OtlpMetricInput[];
}

function validarEndpoint(raw: string | undefined, falhar: (msg: string) => void): string | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	try {
		const u = new URL(trimmed);
		if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(u.protocol);
		if (u.username || u.password) throw new Error("credentials-in-url");
		return trimmed;
	} catch {
		falhar("endpoint OTLP inválido (só http: e https:, sem credenciais na URL)");
		return undefined;
	}
}

export function criarExportador(o: OpcoesExportador) {
	const lote = Math.max(1, o.lote ?? 100);
	const limite = o.fila ?? 1000;
	const maxBytes = o.maxBytes ?? lerTetoTrilhaBytes({});
	const maxPayloadBytes = Math.max(1024, o.maxPayloadBytes ?? MAX_OTLP_PAYLOAD_BYTES);
	const redatores: RedatorTelemetria[] = [...(o.redatores ?? [])];
	const dito = new Set<string>();
	let fila: Span[] = [];
	let filaLogs: OtlpLogRecord[] = [];
	let preparado = false;

	const falhar = (msg: string) => {
		if (dito.has(msg)) return;
		if (dito.size >= 500) dito.clear();
		dito.add(msg);
		try {
			o.aoFalhar?.(msg);
		} catch {
			// Ignora falhas no callback de diagnóstico.
		}
	};

	const legacyBase = o.endpoint ? validarEndpoint(o.endpoint, falhar) : undefined;
	const tracesUrl = o.endpoints
		? validarEndpoint(o.endpoints.traces, falhar)
		: legacyBase
			? `${legacyBase.replace(/\/+$/, "")}/v1/traces`
			: undefined;
	const metricsUrl = o.endpoints ? validarEndpoint(o.endpoints.metrics, falhar) : undefined;
	const logsUrl = o.endpoints ? validarEndpoint(o.endpoints.logs, falhar) : undefined;

	const gravar = (linha: string) => {
		const a = o.arquivo;
		if (!a) return;
		try {
			if (!preparado) {
				mkdirSync(dirname(a), { recursive: true, mode: 0o700 });
				preparado = true;
			}
			rotacionar(a, maxBytes);
			appendFileSync(a, `${linha}\n`, { mode: 0o600 });
		} catch (e) {
			falhar(`falha ao gravar ${a}: ${e instanceof Error ? e.message : String(e)}`);
		}
	};

	const enviar = async (targetUrl: string, corpo: string, extraHeaders: Record<string, string>) => {
		const payloadBytes = Buffer.byteLength(corpo, "utf-8");
		if (payloadBytes > maxPayloadBytes) {
			falhar(
				`OTLP ${targetUrl}: payload excedeu teto de ${maxPayloadBytes} bytes (${payloadBytes} bytes descartados)`,
			);
			return;
		}
		try {
			const f = o.fetch ?? globalThis.fetch;
			const r = await f(targetUrl, {
				method: "POST",
				headers: { ...o.headers, ...extraHeaders, "content-type": "application/json" },
				body: corpo,
				redirect: "error",
				signal: AbortSignal.timeout(5000),
			});
			if (!r.ok) falhar(`OTLP ${targetUrl}: HTTP ${r.status}`);
		} catch (e) {
			falhar(`OTLP ${targetUrl}: ${e instanceof Error ? e.message : String(e)}`);
		}
	};

	return {
		registrarRedator(r: RedatorTelemetria): void {
			redatores.push(r);
		},
		enfileirar(s: Span): void {
			fila.push(s);
			if (fila.length > limite) fila = fila.slice(fila.length - limite);
		},
		enfileirarLog(record: OtlpLogRecord): void {
			filaLogs.push(record);
			if (filaLogs.length > limite) filaLogs = filaLogs.slice(filaLogs.length - limite);
		},
		async descarregar(): Promise<void> {
			const pegos = fila; // troca síncrona: chamadas concorrentes veem a fila vazia
			fila = [];
			const logsPegos = filaLogs;
			filaLogs = [];
			const metricasPegas = metricsUrl && o.coletarMetricas ? o.coletarMetricas() : [];

			const needsNetwork =
				(tracesUrl !== undefined && pegos.length > 0) ||
				(metricsUrl !== undefined && metricasPegas.length > 0) ||
				(logsUrl !== undefined && logsPegos.length > 0);

			let dynamicHeaders: Record<string, string> = {};
			if (needsNetwork && o.headersProvider) {
				try {
					dynamicHeaders = await o.headersProvider();
				} catch {}
			}

			try {
				const recursoRedigido: Record<string, string> = {};
				for (const [k, v] of Object.entries(o.recurso)) {
					recursoRedigido[k] = redigirTextoTelemetria(v, redatores);
				}
				for (let i = 0; i < pegos.length; i += lote) {
					const parte = pegos.slice(i, i + lote);
					gravar(JSON.stringify(paraOtlp(parte, o.recurso)));
					if (tracesUrl) {
						const filtro = o.filtro;
						const rede = filtro
							? parte.map((s) => {
									try {
										return filtro(s);
									} catch {
										return s;
									}
								})
							: parte;
						await enviar(
							tracesUrl,
							JSON.stringify(
								paraOtlp(
									rede.map((sp) => redigirSpan(sp, redatores)),
									recursoRedigido,
								),
							),
							{
								...o.signalHeaders?.traces,
								...dynamicHeaders,
							},
						);
					}
				}
				if (metricsUrl && metricasPegas.length > 0) {
					await enviar(metricsUrl, JSON.stringify(toOtlpMetrics(metricasPegas, recursoRedigido, SCOPE)), {
						...o.signalHeaders?.metrics,
						...dynamicHeaders,
					});
				}
				if (logsUrl && logsPegos.length > 0) {
					for (let i = 0; i < logsPegos.length; i += lote) {
						const parteLogs = logsPegos.slice(i, i + lote).map((r) => redigirLog(r, redatores));
						await enviar(logsUrl, JSON.stringify(toOtlpLogs(parteLogs, recursoRedigido, SCOPE)), {
							...o.signalHeaders?.logs,
							...dynamicHeaders,
						});
					}
				}
			} catch (e) {
				falhar(`exportação: ${e instanceof Error ? e.message : String(e)}`);
			}
		},
	};
}
