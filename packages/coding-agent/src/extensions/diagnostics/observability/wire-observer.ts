/** Wire observation: wraps the runtime stream functions once per instance and turns each model call into a `chat` span. */
import type { OtlpLogRecord } from "@nycode/ai";
import type { ExtensionAPI, ExtensionContext } from "../../../core/extensions/types.ts";
import { eventoModelo, MARCA_FIO, mensagem, seguro } from "../base.ts";
import { redigir } from "../issue-log.ts";
import type { RawApiBodyCapture } from "./body-capture.ts";
import type { DiagTypedMetrics } from "./schema.ts";
import type { Attrs, criarTrilha } from "./span-trail.ts";

type Trilha = ReturnType<typeof criarTrilha>;
type ModeloLike = { provider?: string; id?: string };
type OpcoesLike = { reasoning?: unknown; onRetry?: unknown };
type RetryDecisionLike = { readonly kind: string };
type RetryInfoLike = {
	readonly attempt: number;
	readonly delayMs: number;
	readonly decision: RetryDecisionLike;
	readonly statusCode?: number;
};
type CostLike = { total?: unknown };
type UsoLike = {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	cacheWrite1h?: unknown;
	cost?: CostLike;
};
type MensagemLike = {
	usage?: UsoLike;
	stopReason?: unknown;
	errorMessage?: unknown;
	responseModel?: unknown;
	responseId?: unknown;
	content?: unknown;
};
type Fim = (msg?: MensagemLike, err?: unknown) => void;
type Observacao = { fim: Fim; retry: (info: RetryInfoLike) => void };
type Holder = { obs?: (nome: string, model: ModeloLike | undefined, options: OpcoesLike | undefined) => Observacao };
type FioFn = ((this: unknown, ...args: unknown[]) => unknown) & { [MARCA_FIO]?: Holder; original?: FioFn };
type Runtime = Partial<Record<"streamSimple" | "stream", FioFn>>;
type Resultado = { result?: () => unknown; then?: unknown };

export type Fio = { embrulhar(ctx: ExtensionContext): void; limpar(): void };

export type DepsFio = {
	trilha: Trilha;
	spansChat: Set<string>;
	pai: () => string | undefined;
	reportarModelo: (quem: "fio" | "fim", msg: string, tipo: string, spanId?: string) => void;
	nycode?: ExtensionAPI;
	metricas?: DiagTypedMetrics;
	filho?: boolean;
	agora?: () => number;
	registrarLog?: (record: OtlpLogRecord) => void;
	bodyCapture?: RawApiBodyCapture;
};

export function criarFio(d: DepsFio): Fio {
	const { trilha, spansChat, pai, reportarModelo, metricas, registrarLog, bodyCapture } = d;
	const agora = d.agora ?? Date.now;
	const subagent = d.filho === true;
	let holders: Holder[] = [];

	const comRetry = (options: unknown, observer: (info: RetryInfoLike) => void): Record<string, unknown> => {
		const base = options && typeof options === "object" ? { ...(options as Record<string, unknown>) } : {};
		const original =
			options && typeof options === "object" && typeof (options as OpcoesLike).onRetry === "function"
				? ((options as OpcoesLike).onRetry as (info: RetryInfoLike) => void)
				: undefined;
		return {
			...base,
			onRetry: (info: RetryInfoLike) => {
				try {
					observer(info);
				} catch {
					// Observability never breaks a provider retry.
				}
				original?.(info);
			},
		};
	};

	d.nycode?.on(
		"model_fallback",
		seguro((e) => {
			const attrs: Attrs = {
				"nycode.fallback.from_provider": String(e.fromProvider),
				"nycode.fallback.from_model": String(e.fromModel),
				"nycode.fallback.to_provider": String(e.toProvider),
				"nycode.fallback.to_model": String(e.toModel),
				"nycode.fallback.reason": String(e.reason),
				"nycode.fallback.scope": String(e.scope),
			};
			if (e.refusalCategory) attrs["nycode.fallback.refusal_category"] = e.refusalCategory;
			trilha.evento("model_fallback", attrs);
		}),
	);

	/** Abre o span `chat` de uma chamada de modelo; devolve fechamento idempotente e observador de retries. Só nomes, tamanhos e ids. */
	const observarChamada = (
		nome: string,
		model: ModeloLike | undefined,
		options: OpcoesLike | undefined,
	): Observacao => {
		const provider = String(model?.provider ?? "desconhecido");
		const modelId = String(model?.id ?? "desconhecido");
		const esforco =
			typeof options?.reasoning === "string" ? options.reasoning : nome === "streamSimple" ? "off" : undefined;
		const attrs: Attrs = {
			"gen_ai.operation.name": "chat",
			"gen_ai.provider.name": provider,
			"gen_ai.request.model": modelId,
		};
		if (esforco) attrs["nycode.effort"] = esforco;
		const startedAt = agora();
		const id = trilha.abrir(`chat ${eventoModelo(model)}`, attrs, pai());
		spansChat.add(id);
		let fechado = false;
		const fim: Fim = (msg, err) => {
			if (fechado) return;
			fechado = true;
			spansChat.delete(id);
			const endedAt = agora();
			const durMs = Math.max(0, endedAt - startedAt);
			const a: Attrs = {};
			const u = msg?.usage;
			const inputTokens = typeof u?.input === "number" ? u.input : undefined;
			const outputTokens = typeof u?.output === "number" ? u.output : undefined;
			const cacheRead = typeof u?.cacheRead === "number" ? u.cacheRead : undefined;
			const cacheWrite = typeof u?.cacheWrite === "number" ? u.cacheWrite : undefined;
			const cacheWrite1h = typeof u?.cacheWrite1h === "number" ? u.cacheWrite1h : undefined;
			const cacheWrite5m = cacheWrite !== undefined ? Math.max(0, cacheWrite - (cacheWrite1h ?? 0)) : undefined;
			const costUsd = typeof u?.cost?.total === "number" && Number.isFinite(u.cost.total) ? u.cost.total : undefined;

			if (inputTokens !== undefined) a["gen_ai.usage.input_tokens"] = inputTokens;
			if (outputTokens !== undefined) a["gen_ai.usage.output_tokens"] = outputTokens;
			if (cacheRead !== undefined) a["gen_ai.usage.cache_read.input_tokens"] = cacheRead;
			if (cacheWrite !== undefined) a["gen_ai.usage.cache_write.input_tokens"] = cacheWrite;
			if (cacheWrite1h !== undefined) a["nycode.usage.cache_creation_1h.input_tokens"] = cacheWrite1h;
			if (cacheWrite5m !== undefined) a["nycode.usage.cache_creation_5m.input_tokens"] = cacheWrite5m;
			if (costUsd !== undefined) a["nycode.usage.cost_usd"] = costUsd;
			if (typeof msg?.stopReason === "string") a["gen_ai.response.finish_reasons"] = msg.stopReason;
			if (typeof msg?.responseId === "string" && msg.responseId) a["gen_ai.response.id"] = msg.responseId;
			if (typeof msg?.responseModel === "string" && msg.responseModel) {
				a["gen_ai.response.model"] = msg.responseModel;
				if (model?.id && msg.responseModel !== model.id) a["nycode.fallback.server_side"] = true;
			}
			const bruto =
				err !== undefined
					? mensagem(err)
					: msg?.stopReason === "error"
						? String(msg.errorMessage ?? "erro sem mensagem")
						: undefined;
			const erroRedigido = bruto === undefined ? undefined : redigir(bruto).slice(0, 500);
			trilha.fechar(id, a, erroRedigido);

			try {
				if (metricas) {
					const tokCounter = metricas.counter("nycode.token.usage");
					if (inputTokens !== undefined && inputTokens > 0)
						tokCounter.add(inputTokens, { provider, model: modelId, "token.type": "input" });
					if (outputTokens !== undefined && outputTokens > 0)
						tokCounter.add(outputTokens, { provider, model: modelId, "token.type": "output" });
					if (cacheRead !== undefined && cacheRead > 0)
						tokCounter.add(cacheRead, { provider, model: modelId, "token.type": "cache_read" });
					if (cacheWrite5m !== undefined && cacheWrite5m > 0)
						tokCounter.add(cacheWrite5m, { provider, model: modelId, "token.type": "cache_creation_5m" });
					if (cacheWrite1h !== undefined && cacheWrite1h > 0)
						tokCounter.add(cacheWrite1h, { provider, model: modelId, "token.type": "cache_creation_1h" });
					if (costUsd !== undefined && costUsd > 0) {
						metricas.counter("nycode.cost.usage").add(costUsd, {
							provider,
							model: modelId,
							...(esforco ? { effort: esforco } : {}),
							subagent,
						});
					}
					metricas.histogram("nycode.llm.duration_ms").record(durMs, { provider, model: modelId });
					if (bruto !== undefined) {
						metricas.counter("nycode.api.errors").add(1, {
							provider,
							model: modelId,
							"error.kind": err !== undefined ? "transport" : "stop_error",
						});
					}
				}
			} catch {
				// Tracing is best-effort; a malformed event never breaks the agent loop.
			}

			try {
				if (registrarLog) {
					const logAttrs: Record<string, string | number | boolean> = {
						provider,
						model: modelId,
						duration_ms: durMs,
					};
					if (inputTokens !== undefined) logAttrs.input_tokens = inputTokens;
					if (outputTokens !== undefined) logAttrs.output_tokens = outputTokens;
					if (cacheRead !== undefined) logAttrs.cache_read_tokens = cacheRead;
					if (cacheWrite5m !== undefined) logAttrs.cache_creation_5m_tokens = cacheWrite5m;
					if (cacheWrite1h !== undefined) logAttrs.cache_creation_1h_tokens = cacheWrite1h;
					if (costUsd !== undefined) logAttrs.cost_usd = costUsd;
					if (erroRedigido !== undefined) logAttrs.error = erroRedigido;
					registrarLog({
						timeMs: endedAt,
						severityNumber: bruto !== undefined ? 17 : 9,
						severityText: bruto !== undefined ? "ERROR" : "INFO",
						body: bruto !== undefined ? "api_error" : "api_request",
						attributes: logAttrs,
						traceId: trilha.traceId,
						spanId: id,
					});
				}
			} catch {
				// Tracing is best-effort; a malformed event never breaks the agent loop.
			}

			try {
				if (bodyCapture) {
					const reqId = bodyCapture.takeLastRequestId();
					bodyCapture.recordResponse(reqId, msg ?? (erroRedigido ? { error: erroRedigido } : null), {
						traceId: trilha.traceId,
						spanId: id,
						provider,
						model: modelId,
						usage: u,
						stopReason: msg?.stopReason,
					});
				}
			} catch {
				// Tracing is best-effort; a malformed event never breaks the agent loop.
			}

			if (bruto !== undefined) reportarModelo("fio", bruto, "chamada", id);
		};
		const retry = (info: RetryInfoLike) => {
			const attrs: Attrs = {
				"retry.attempt": info.attempt,
				"retry.delay_ms": info.delayMs,
				"retry.decision": info.decision.kind,
			};
			if (info.statusCode !== undefined) attrs["http.response.status_code"] = info.statusCode;
			trilha.evento("nycode.retry", attrs, undefined, id);
		};
		return { fim, retry };
	};

	/** `.result()` do stream é uma promessa compartilhada (nunca consome o stream): chamar de novo é seguro. */
	const acompanhar = (ret: Resultado | undefined, fim: Fim) => {
		const p = typeof ret?.result === "function" ? ret.result() : typeof ret?.then === "function" ? ret : undefined;
		if (!p) return fim();
		Promise.resolve(p)
			.then(
				(m) => seguro(fim)(m as MensagemLike),
				(e) => seguro(fim)(undefined, e),
			)
			.catch(() => {});
	};

	return {
		/** Embrulha streamSimple/stream do runtime uma vez por instância (marca própria, também sob o wrapper do travar-modelos). */
		embrulhar(ctx) {
			// The registry keeps its runtime in a private field; the wrapper reaches it as the harness always did.
			const reg0 = ctx.modelRegistry as unknown as { runtime?: Runtime } | undefined;
			const rt = (reg0?.runtime ?? reg0) as Runtime | undefined;
			if (!rt) return;
			for (const nome of ["streamSimple", "stream"] as const) {
				const orig = rt[nome];
				if (typeof orig !== "function") continue;
				let holder: Holder | undefined;
				for (let x: FioFn | undefined = orig, i = 0; x && i < 10 && !holder; x = x.original, i++)
					holder = x[MARCA_FIO];
				if (!holder) {
					const h: Holder = {};
					holder = h;
					const f: FioFn = function (this: unknown, ...args: unknown[]) {
						let fim: Fim | undefined;
						let retry: ((info: RetryInfoLike) => void) | undefined;
						try {
							const observacao = h.obs?.(
								nome,
								args[0] as ModeloLike | undefined,
								args[2] as OpcoesLike | undefined,
							);
							fim = observacao?.fim;
							retry = observacao?.retry;
						} catch {
							// An observer that throws leaves the call untraced instead of failing it.
						}
						let ret: unknown;
						try {
							const argsChamada =
								retry === undefined ? args : [...args.slice(0, 2), comRetry(args[2], retry), ...args.slice(3)];
							ret = orig.apply(this, argsChamada);
						} catch (e) {
							seguro(() => fim?.(undefined, e))();
							throw e;
						}
						if (fim) {
							try {
								acompanhar(ret as Resultado | undefined, fim);
							} catch (e) {
								seguro(() => fim?.(undefined, e))();
							}
						}
						return ret;
					};
					f[MARCA_FIO] = h;
					f.original = orig;
					rt[nome] = f;
				}
				holder.obs = observarChamada;
				holders.push(holder);
			}
		},
		limpar() {
			for (const h of holders) delete h.obs;
			holders = [];
		},
	};
}
