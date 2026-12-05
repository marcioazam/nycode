# Observabilidade SOTA para o nycode (frente W3 do épico de revisão do codebase)

Data: 2026-12-02. Estado: concluído (ver "Diário"). Raiz lida: `~/source/nycode-epic-codebase-review`.

Pedido do dono, literal: "Nesse Plan em paralelo garantir Observabilidade SOTA no meu projeto, eventos, metricas,
debug, trace tudo para observailidade maximo e correcao e autoaprimoramento SOTA".

Alvo de projeto: local-first e barato. Nada sai da máquina por padrão, o overhead é medido, e todo sinal novo tem um
consumidor nomeado (uma visão humana, um gate, uma métrica de bench ou um loop de autoaprimoramento).

## 1. Estado atual no código

Caminhos relativos a `packages/` salvo indicação. `diag/` = `<agentDir>/diag/` (padrão `~/.nycode/agent/diag/`).
Linhas conferidas nesta execução (HEAD `6fe7959d`) por leitura integral dos arquivos de `diagnostico/` e por `rg`; as
linhas de `subagent/`, `context-usage`, `mcp`, `chord` e `bench` vêm de uma lane `Explore` e foram conferidas por amostragem
(`respawn/index.ts:14-18`, `usage-map.ts:10-21`, `fleet/store.ts:27`, `mcp/src/client.ts:537-541`).

### 1.1 Sinais que existem

| Sinal | O que emite | Onde fica, retenção | Esquema, ids de correlação | Redação | Quem lê hoje |
|---|---|---|---|---|---|
| Trilha de spans (`diagnostico`) | Raiz `nycode`, `invoke_agent nycode`, `turn`, `chat <provider/model>`, `execute_tool <nome>`, eventos `session_start/shutdown`, `input`, `model_select`, `thinking_level_select`, `session_compact(_failed/_aborted)`, `model_fallback`, `nycode.subagent start/stop`, `nycode.hook <evento>` (`coding-agent/src/extensions/diagnostics/index.ts:466-534`, `observability/otel-config.ts:259-333`, `observability/wire-observer.ts:56-71`) | `diag/traces.jsonl` em OTLP/JSON TracesData por linha, rotação 5 MiB × 3 arquivos (`exportar.ts:140,176`; `registro.ts:77`), um arquivo para todos os processos da máquina; anel de 500 spans em memória (`trilha.ts:38`) | Nomes GenAI (`gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.usage.*`, `gen_ai.tool.call.id`) (`fio.ts:78-113`, `index.ts:505-512`); recurso `nycode.session.id`, `nycode.subagent`, `nycode.run.id` (`otel-config.ts:224-232`); trace id herdado de `TRACEPARENT` (`index.ts:86-95`) | Atributos de texto redigidos antes do envio OTLP (`exportar.ts:34-58`); stderr de hook fora da rede (`otel-config.ts:248-251`) | Aba `eventos` do `/diagnostico` (ctrl+e), `/diagnostico trace` (`index.ts:674-700`) |
| Métricas (`diagnostico`) | `nycode.session.count`, `nycode.token.usage` (por `token.type`), `nycode.cost.usage`, `nycode.tool.calls`, `nycode.tool.duration_ms`, `nycode.llm.duration_ms`, `nycode.api.errors` (`observability/schema.ts:11-112`, `fio.ts:117-147`, `index.ts:556-561`) | Só memória; saem apenas por OTLP/HTTP se `OTEL_EXPORTER_OTLP_*METRICS*` estiver definido (`exportar.ts:254-258`) | Esquema tipado `version: 1` (`schema.ts:11`) | n/a (sem texto livre) | Ninguém sem coletor OTLP: não há arquivo local de métricas |
| Logs OTLP (`diagnostico`) | `api_request`/`api_error` por chamada de modelo com tokens, custo e `traceId`/`spanId` (`fio.ts:152-178`) | Só rede, e só se o endpoint de logs existir (`exportar.ts:260-267`); fila de 1000 (`exportar.ts:139`) | Correlacionado com a trilha | `redigirLog` (`exportar.ts:63-70`) | Coletor externo |
| Registro de problemas | Erros/avisos de notify, console (TUI), hooks, tools, modelo, compactação, OTLP, crashes, detector (`index.ts:187-200,258-313`) | `diag/diag.jsonl`, rotação 1 MiB × 3 (`registro.ts:108`); o filho não grava: manda linha TSV ao `NYCODE_DIAG_INBOX` do pai (`index.ts:162-188`), inbox podado em 7 dias (`index.ts:226-234`) | Severidade OTel 9/13/17/21 (`registro.ts:17`); `traceId`/`spanId` da trilha (`index.ts:193-195`) | `redigir` (`registro.ts:61-70`) | Rodapé `✕ n · ▲ n`, modal, e bloco injetado no prompt quando o usuário pergunta do diagnóstico (`contexto.ts:110-158`) |
| Detector de anomalias | `hook-lento` (2 s), `modelo-lento` (120 s), `erros-de-modelo` (3 em 5 min), `tool-em-laco` (3 erros seguidos), `tool-travada` (10 min) (`trilha.ts:172-333`); bloqueio da 6ª chamada idêntica com o mesmo resultado (`trilha.ts:181-227`, `index.ts:518-533`) | Entra no registro de problemas | `chave` por regra (`trilha.ts:240-249`) | — | Usuário (rodapé); o bloqueio fala com o modelo |
| Corpos brutos de API | Requisição e resposta por chamada, `index.jsonl` com `traceId`/`spanId`/uso (`observability/body-capture.ts:136-177`) | Opt-in `NYCODE_OTEL_RAW_API_BODIES=file:<dir>`, teto 500 MiB, 0600/0700 (`body-capture.ts:5,73-100`) | — | Remove cabeçalhos sensíveis; pensamento omitido salvo opt-in (`body-capture.ts:46-62`) | Análise offline manual |
| Exportação OTLP | Traces, métricas, logs por OTLP/HTTP JSON | Desligada sem `OTEL_EXPORTER_OTLP_*` (`otel-config.ts:58-70,99-147`); timeout 5 s, teto 4 MiB por payload, `redirect: "error"` (`exportar.ts:20,183-199`); flush no `agent_end`/`turn_end` e no shutdown com teto de 2 s (`index.ts:435-465`) | Cabeçalhos dinâmicos via `otelHeadersHelper` só de settings globais (`otel-config.ts:76-97`) | `redigirTextoTelemetria` (`exportar.ts:24-46`) | Coletor do usuário |
| `packages/ai` telemetria | Spans `nycode.ai.request`/`nycode.ai.poll`, eventos `first_chunk`/`block`, métricas `nycode.ai.request.duration`, `first_chunk.duration`, `tokens`, `cost` (`ai/src/telemetry.ts:41-115`) | Usa `options.telemetry` (`ai/src/telemetry.ts:121-151`, `ai/src/types.ts:166`) | `AI_TELEMETRY_SCHEMA` (`ai/src/telemetry.ts:64`) | — | **Ninguém na CLI**: `rg "telemetry:" coding-agent/src` não acha quem passe o contexto, então cai no NOOP (`ai/src/telemetry.ts:128,151`) |
| Retentativas de provedor | `onRetry({attempt, delayMs, decision, statusCode})` (`ai/src/utils/retry/provider-retry.ts:27-50,295-343`); esquema `retry` pronto em `telemetry/src/index.ts:607-640` | — | — | — | **Ninguém**: nenhum assinante de `onRetry` fora do próprio arquivo (`rg onRetry`) |
| Eventos do agente | `agent_start/end`, `turn_start/end`, `message_*`, `tool_execution_start/update/end` com `durationMs` monotônico de `execute()` (`agent/src/types.ts:589-610`, `agent/src/tool-calls/tool-call-execution.ts:147-163`) | Barramento em processo | `toolCallId` | — | `diagnostico`, UI, modo JSON |
| Sessão JSONL | Cabeçalho `session` v3 com `parentSession`, entradas com `id`/`parentId`/`timestamp`; mensagem do assistente com `provider`, `model`, `responseModel`, `responseId`, `usage` e `cost.total`, `stopReason`, `errorMessage` (`coding-agent/src/core/session/session-manager.ts:63,71,79-84`; `ai/src/types.ts:551-562,680-692`); `CompactionEntry` com `tokensBefore`, `firstKeptEntryId`, `summary` (`session-manager.ts:116-129`) | `~/.nycode/agent/sessions/…`; subagentes rodam `--no-session` salvo fork/foreground (`subagent/core/child.ts:207,366`) | Versionado | — | `/session`, export HTML, `/resume` |
| Registro de runs de subagente | `RunRecord` com `parentId`, `depth`, `toolCallId`, `pid`, `exitCode`, `partial`, `error` ≤ 300, `stoppedBy`, tokens e custo do próprio run; transcript `.transcript.jsonl` até 4 MiB (`subagent/fleet/types.ts:46-107`, `fleet/store.ts:22,117-120`) | `os.tmpdir()/nycode-fleet-<uid>/` (`fleet/store.ts:27`): some no reboot | `v: 1`; **sem** `sessionId` nem `traceId` | `error` truncado | Painel de frota |
| Respawn e limite de uso | Não reinicia filho morto por `usage limit`/`quota exceeded`/cobrança (`subagent/respawn/index.ts:16-18`); até 2 respawns, 20 s e 60 s (`respawn/index.ts:14-15`) | Fica só `failed` + `error` livre no registro | Nada diz qual padrão casou | — | Registro |
| Relógio de travamento do filho | Aviso após 15 min sem progresso, opt-in `NYCODE_SUBAGENT_STALL_WARN=1` (`subagent/stall/index.ts:1-12`) | Mensagem ao coordenador | — | — | Modelo coordenador |
| Auditoria do guard | `ask`/`deny` com regra, motivo, `cwd`, sujeito ≤ 1024 (`coding-agent/src/core/permissions/guard/audit.ts:1-23`, `permissions/gate.ts:84-108`) | `<agentDir>/audit/guard/AAAA-MM-DD.jsonl`, 14 dias, 0600 | — | `redactSecretsText` | Investigação manual |
| Crashes | `uncaught_exception`/`fatal_error`, versão, pilha, `sessionFile`, `cwd` (`coding-agent/src/core/bug-report/crash-log.ts:10-21,128-150`; `modes/interactive/mode-actions/lifecycle.ts:176-193`) | `<agentDir>/crashes.json`, 5 registros, 7 dias (`crash-log.ts:21-22`) | — | `sanitizeErrorText(redactSecretsText(...))` | `/bug-report`, aviso na próxima sessão, `diagnostico` (`index.ts:236-256`) |
| Tempo de partida | `NYCODE_TIMING=1` imprime fases no stderr (`coding-agent/src/core/lifecycle/timings.ts:1-50`) | Só stderr | — | — | Humano, sob demanda |
| Log de debug | `/debug` grava `nycode-debug.log` sob demanda (`modes/interactive/mode-actions/commands.ts:589-612`, `config.ts:708-709`) | Sobrescreve | — | — | Humano |
| Orçamento do contexto | `/context`: estimativa por categoria (`system-base`, `project-docs`, `capabilities`, `tools-*`, mensagens, `tool-io`, reserva) (`coding-agent/src/core/context-usage/usage-map.ts:10-21`) | Calculado sob demanda, nunca persistido | — | — | Humano |
| MCP | Só as `notifications/message` dos servidores (`coding-agent/src/extensions/mcp/log.ts:1-25`) | `<agentDir>/mcp.log`, rotação 5 MiB | — | ANSI removido, segredos redigidos | Humano (`cat`) |
| Chord | Tabelas `telemetry_spans`, `telemetry_metrics` (`chord/src/telemetry-sqlite/schema.ts:18-30`), retenção 7 dias (`telemetry-sqlite/index.ts:62`), ingestão de páginas e workers (`telemetry-ingest/index.ts:1-3`) | SQLite do Chord | `trace_id`, `parent_id` | — | UI do Chord; **a CLI não importa Chord nem Durable** (`rg` por imports de `@nycode/chord` ou `@nycode/durable` em `coding-agent/src` vazio) |
| Bench | Por execução: `passed`, `cost_usd`, `wall_s`, `tokens` (número único), `turns`, `tool_errors`, `first_request_tokens`, `subagents_used`, `error` (`bench/runners.py:45-71`); `meta.json` com `git_sha`, `overlay_sha`, modelo (`bench/run.py:13-14,389,511`) | `<out>/runs.jsonl`, `verdict.json` | — | — | `report.py`, `gate.py`, `metrics/summary.py`, check `bench-pr` |
| Varreduras do harness | `currency.json`, `skills.txt` por dia (`~/.nycode/agent/bin/telemetry/harness-scan.sh`, `harness_currency.py`) | `~/.nycode/agent/telemetry/scans/<dia>/` (88 KiB, 2 dias) | — | — | Dono, manual |

### 1.2 Medição da trilha real (2026-12-02, `/tmp/w3-traces.py` e `/tmp/w3-traces2.py`, só leitura)

- 12,2 MB em 3 arquivos cobrem só **3,2 h**: 18 854 spans, 649 B/span, 747 sessões (682 principais, 65 subagentes), 7 trace ids.
  A execução anterior desta lane mediu ~28 h às 07:35; a janela encolheu porque o volume subiu. Retenção em horas não
  sustenta análise de um dia de trabalho, muito menos comparação entre versões.
- `nycode.hook` = 39,5% dos spans; só o hook `Status` (status line, `node`) = 4 860 spans (25,8%) e 441 s somados.
- `chat` 3 231 spans, 8 com erro. `execute_tool` 2 772 com `nycode.tool.duration_ms`.
- Duração do span `execute_tool` menos `execute()`: p50 25 ms, p90 92 ms, p99 1,6 s, máx 5,4 s. É o tempo de
  preparação (hooks `PreToolUse`, permissão, validação), porque o evento de início sai antes de `prepareToolCall`
  (`agent/src/tool-calls/tool-call-batch.ts:199-201,227-229`). Hoje esse tempo só existe como diferença implícita.

### 1.3 Mapa de cobertura: o que é invisível hoje

| Passo do run | Situação | Evidência |
|---|---|---|
| Fases da partida | Só com `NYCODE_TIMING=1`, no stderr, sem trilha | `core/lifecycle/timings.ts:6,45-50` |
| Montagem do prompt e orçamento por seção | Só `/context` sob demanda; nada por chamada | `usage-map.ts:10-21` |
| Cache hit/miss | Tokens de cache por chamada estão na trilha; misses atribuídos por causa só no resumo do painel | `fio.ts:105-110`, `trilha.ts:147-163` |
| Cada tentativa e retentativa de provedor | Invisível: `onRetry` sem assinante; os spans `nycode.ai.request` caem no NOOP | `provider-retry.ts:50`, `ai/src/telemetry.ts:128,151` |
| Fila da tool vs execução | Implícito (diferença acima); sem span de permissão/hook | `tool-call-batch.ts:199-201` |
| Decisões de permissão | Só `ask`/`deny` do guard nativo, em arquivo próprio sem `traceId`; `allow` e decisões de hooks não | `permissions/gate.ts:84-108`, `claude-hooks/decisions.ts` (lane Explore) |
| Compactação: o que se perdeu | `tokensBefore` e resumo na sessão; sem `tokensAfter` nem contagem de mensagens; texto descartado só com `experimental.layeredCompaction` | `session-manager.ts:116-129`, `core/compaction/layered/archive.ts:1-70` |
| Spawn, roteamento e teto de subagentes | `start/stop` na trilha; nenhuma decisão de roteamento/teto registrada; registro sem `traceId` | `otel-config.ts:311-333`, `subagent/routing/policy.ts` (lane Explore) |
| Filho morto por limite de uso | `failed` + texto livre; nada estruturado sobre o que ficou por fazer | `respawn/index.ts:16-18`, `fleet/types.ts:46-96` |
| Hierarquia pai → filho | O filho herda o span **raiz** do pai, não o span `execute_tool subagent`; o neto herda a raiz do avô (o filho não republica) | `index.ts:95` (`if (!filho)`) |
| MCP connect e latência de chamada | Não medido; sem propagação de contexto | `mcp/src/client.ts:537-541`; `rg traceparent packages/mcp` vazio |
| Ciclo de vida de processos filhos | Só subagentes; `run` grava log por processo sem teto | `extensions/run/shell.ts:338,346` (lane Explore) |
| Tempo de render da TUI | Não medido | `rg` sem instrumentação em `packages/tui` (não exaustivo) |
| Erros engolidos | `catch {}` vazio é a regra no próprio `diagnostico` (de propósito, para nunca quebrar o loop) e no `subagent/fleet/store.ts` (>10, incluindo a gravação do registro) | `index.ts` passim; `fleet/store.ts:37-302` (lane Explore) |
| Métricas sem coletor | Sem arquivo local: quem não roda coletor OTLP nunca vê `nycode.tool.calls` etc. | `exportar.ts:224,254-258` |

## 2. SOTA

Método: buscas por Perplexity (`perplexity_ask`, fontes web + scholar) e Exa (`web_search_exa`) em paralelo, com ângulos
diferentes; as execuções anteriores desta lane usaram também keenable. Cada página primária foi baixada com `curl`
para `/tmp/w3src/` e a citação conferida por busca literal no texto (`/tmp/w3q.py`). "verified" = página aberta contém a
frase. Números de fornecedor ou autodeclarados estão marcados. Citações em inglês, literais.

### 2.1 Padrões (OpenTelemetry, MCP)

| # | Claim | URL | Quote | Provider | Published | Status |
|---|---|---|---|---|---|---|
| S1 | As convenções GenAI continuam em Development e saíram do repositório principal | <https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/README.md> | "**Status**: \[Development]\[DocumentStatus]" | perplexity → curl | main em 2026-12-02 | verified |
| S2 | v0.1.0 é o primeiro release separado e renomeia o atributo de cache que o nycode usa | <https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/CHANGELOG.md> | "Rename `gen_ai.usage.cache_creation.input_tokens` to `gen_ai.usage.cache_write.input_tokens`." | perplexity → curl | v0.1.0 | verified |
| S3 | O histograma de tokens mudou de nome | idem S2 | "Replace the `gen_ai.client.token.usage` histogram and its `gen_ai.token.type` attribute with the `gen_ai.client.inference.operation.input_tokens` and `gen_ai.client.inference.operation.output_tokens` histograms for inference." | curl | v0.1.0 | verified |
| S4 | Novas métricas de agente | <https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-metrics.md> | "### Metric: `gen_ai.invoke_agent.duration`" / "### Metric: `gen_ai.invoke_agent.tool_calls`" | curl | main | verified |
| S5 | Conteúdo (prompts, respostas, instruções) é opt-in, variável padronizada, padrão sem conteúdo | <https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-spans.md> | "OpenTelemetry instrumentations SHOULD NOT capture them by default, but SHOULD provide an option for users to opt in." / "the environment variable MUST be named `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`." / "`NO_CONTENT` \| Do not capture content on spans or events. (Default)" | curl | main | verified |
| S6 | Variável de ambiente como portador de contexto entre processos é Stable | <https://raw.githubusercontent.com/open-telemetry/opentelemetry-specification/main/specification/context/env-carriers.md> | "**Status**: Stable" (no original, link para `document-status.md`) / "Environment variables provide a mechanism to propagate context and baggage information across process boundaries when network protocols are not applicable." | curl | main | verified |
| S7 | Exportador para arquivo OTLP em JSON Lines existe, mas em Development | <https://raw.githubusercontent.com/open-telemetry/opentelemetry-specification/main/specification/protocol/file-exporter.md> | "**Status**: Development" (no original, link para `document-status.md`) / "The preferred file extension is `jsonl`." | curl | main | verified |
| S8 | Contexto de trace no MCP vai em `params._meta`, chaves sem prefixo | <https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/mcp.md> | "Instrumentations SHOULD propagate context using the configured OpenTelemetry propagators by injecting it into the MCP request `params._meta` property bag" / "the context propagation keys SHOULD be written unprefixed." | curl | main | verified |
| S9 | MCP tem convenções de métricas de operação e sessão | idem S2 | "Remove `network.transport` and `network.protocol.version` from `mcp.client.session.duration` and `mcp.server.session.duration`." | curl | v0.1.0 | verified |

### 2.2 O que os agentes de referência expõem

| # | Claim | URL | Quote | Provider | Published | Status |
|---|---|---|---|---|---|---|
| C1 | Claude Code: um span raiz por prompt; filhos para API, tool e hook; a tool tem filhos separados para espera de permissão e execução; o subagente aninha sob o span da tool | <https://code.claude.com/docs/en/monitoring-usage.md> | "Tool spans have two child spans of their own: one for the time spent waiting on a permission decision and one for the execution itself. When the Agent tool, or legacy Task tool, spawns a subagent, the subagent's API and tool spans nest under the parent's `claude_code.tool` span." | perplexity → curl | página viva 2026-12-02 | verified |
| C2 | Claude Code: `TRACEPARENT` no ambiente vira pai | idem C1 | "`claude_code.interaction` itself becomes a child of the caller's span when `TRACEPARENT` is set in the environment." | curl | idem | verified |
| C3 | Claude Code: `prompt.id` correlaciona todos os eventos de um prompt | idem C1 | "`prompt.id` \| UUID v4 identifier linking all events produced while processing a single user prompt" | curl | idem | verified |
| C4 | Claude Code: evento de requisição de API com `request_id` e duração | idem C1 | "`request_id`: API request ID, such as `"req_011..."`" | curl | idem | verified |
| C5 | Claude Code: decisão de permissão é evento | idem C1 | "Logged when a tool permission decision is made (accept/reject)." | curl | idem | verified |
| C6 | Claude Code: conexão MCP é evento com status e duração | idem C1 | "`duration_ms`: Connection attempt duration in milliseconds" (evento MCP server connection, com `status`: `"connected"`, `"failed"`, `"disconnected"`) | curl | idem | verified |
| C7 | Claude Code: erro interno capturado vira evento sem mensagem nem pilha | idem C1 | "Only the error class name and an errno-style code are recorded. The error message and stack trace are never included." | curl | idem | verified |
| C8 | Claude Code: conteúdo e detalhes de tool redigidos por padrão, opt-in por variável | idem C1 | "Spans redact user prompt text, tool input details, and tool content by default." | curl | idem | verified |
| X1 | Codex: OTel desligado por padrão; prompt redigido salvo opt-in; com `exporter = "none"` registra mas não envia | <https://developers.openai.com/codex/config-advanced.md> | "Disabled by default; opt in via `[otel]`" / "If `exporter = "none"` Codex records events but sends nothing." | perplexity → curl | página viva | verified |
| X2 | Codex: evento por tentativa de API e decisão de tool com origem | idem X1 | "`codex.api_request` (attempt, status/success, duration, and error details)" / "`codex.tool_decision` (approved/denied and whether the decision came from config vs user)" | curl | idem | verified |
| O1 | opencode: log local em arquivo, filtrável por run | <https://opencode.ai/docs/troubleshooting> | "~/.local/share/opencode/log/opencode.log" / "grep 'run=8fc3b1d5' ~/.local/share/opencode/log/opencode.log" | keenable → curl (execução anterior), reconferido | página viva | verified |
| P1 | pi: sessão JSONL v3 com `parentSession` (mesmo formato que o nycode herdou) | <https://docs.pi.dev/latest/session-format> | `"type" : "session" , " version " : 3` … `" parentSession " : "/path/to/original/session.jsonl"` | curl | latest | verified |
| A1 | ATIF: formato de troca de trajetórias (mensagens, raciocínio, tool calls, observações, métricas), v1.8, com referência a trajetórias de subagente | <https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md> | "records an agent's complete interaction history as JSON: messages, reasoning, tool calls, observations, and metrics." (docs) / "Added `trajectory_id` field to `SubagentTrajectoryRef`" (RFC) | curl | v1.8 | verified |

### 2.3 Prática específica de agentes (evidência medida)

| # | Claim | URL | Quote | Provider | Published | Status |
|---|---|---|---|---|---|---|
| E1 | Taxonomia de falhas por anotação de traces, com concordância alta; repetição de passo é o modo mais frequente | <https://arxiv.org/html/2503.13657v3> | "validated by high inter-annotator agreement ( κ = 0.88 )" / "step repetitions (FM-1.3, 15.7%)" | perplexity → curl | 2025 (NeurIPS) | verified |
| E2 | Em agentes de CLI, a falha decisiva é sobretudo epistêmica (premissa falsa) | <https://arxiv.org/html/2607.09510> | "Epistemic (57.9%) 1) False premise Acts on an unverified assumption about the task or environment. 30.7" | perplexity → curl | 2026-07 | verified |
| E3 | LLMs leem mal traces longos para achar o erro (LLM-juiz de trace não é confiável sozinho) | <https://arxiv.org/html/2505.08638v1> | "the best gemini-2.5-pro model scoring a mere 11% on TRAIL" | perplexity → curl | 2025-05 | verified |
| E4 | Produção (Meta): laços em 5,21% das trajetórias, 29,2% com algum mau comportamento | <https://arxiv.org/html/2602.17037> | "Loops 2232 5.21% … Total Misbehavior Categories 12,499 29.2%" | exa → curl | 2026-02 | verified (autodeclarado, dados internos) |
| E5 | Observador assíncrono que injeta correção reduziu tokens por sessão em A/B de produção | idem E4 | "We observed that Token Usage per Session decreased by 5.3% (95% CI, … p-value=0.003 )" | curl | 2026-02 | verified (autodeclarado) |
| E6 | Monitor determinístico de regras (sem LLM) que só chama um conselheiro quando detecta deriva: +9,9 pp em média por US$ 0,08/instância | <https://arxiv.org/html/2608.06701v1> | "a deterministic, rule-based monitor examines general signals over the trajectory to detect issues without invoking an LLM" / "consistent gains of up to 15.2% (average: 9.9%), while incurring only an additional cost of $0.08 per instance" | exa → curl | 2026-08 | verified |
| E7 | Monitor online de oscilação e estagnação: oscilação cai >90%, resolução +6,9 a +23,5 pp nas instâncias problemáticas | <https://dl.acm.org/doi/full/10.1145/3798271> | "online monitoring and process-centric analysis, when accompanied by appropriate interventions, can improve resolution rates by 6.9%-23.5% across models for problematic instances" | exa (texto devolvido pelo exa; dl.acm.org bloqueia curl) | 2026-04 | verified via exa, não via curl |
| E8 | Passar no teste não basta: 10,7% dos passes são "sorte" (ciclos de regressão, retentativas cegas, sem verificação) | <https://arxiv.org/abs/2605.12925> | "Among passing trajectories in this subset, 10.7% exhibit behavior we call a Lucky Pass" | curl (link da página AOT) | 2026-05 | verified |
| E9 | Agentes notam erro explícito de tool em 91,3% mas valor errado plausível só em 58,8%; repetição ≥3× da mesma tool após falha em até 22,2% | <https://arxiv.org/abs/2610.10062> | "Agents treat a failure as a problem in 91.3% of trials when the tool returns an explicit error, but in 58.8% of trials when it returns a plausible wrong value" / "agents return to the same tool three or more times in a row in up to 22.2% of trial" | curl | 2026-10 | verified |
| E10 | Laço definido como chamada repetida com observação idêntica; fica bem mais comum com histórico comprimido | <https://arxiv.org/abs/2610.19376> | "they re-issue a tool call they made earlier and get back exactly the same observation" / "become far more common once the agent's history is compressed to fit its context window" | curl | 2026-10 | verified |
| E11 | Parar cedo runs fadados: monitor pequeno treinado em trajetórias reduz custo por solução retida | <https://arxiv.org/abs/2610.25525> | "StopLoss lowers cost per retained solve by 4.5\% on Verified while preserving 99\% of successful runs, and by up to 31\% on the costlier Pro subset" | curl | 2026-10 | verified |
| E12 | Autoaprimoramento por contexto evolutivo (playbook) a partir de feedback de execução; risco de "context collapse" com reescrita integral | <https://arxiv.org/abs/2510.04618> | "+10.6% on agents and +8.6% on finance" (abstract) | perplexity → curl | 2025-10 | verified (números dos autores) |
| E13 | Evolução reflexiva de prompts a partir de trajetórias | <https://arxiv.org/abs/2507.19457> | "GEPA outperforms GRPO by 6% on average and by up to 20%, while using up to 35x fewer rollouts" | perplexity → curl | 2025-07 | verified (números dos autores) |
| E14 | Agente que edita o próprio código guiado por benchmark | <https://arxiv.org/abs/2504.15228> | "We find performance gains from 17% to 53% on a random subset of SWE Bench Verified" | perplexity → curl | 2025-04 | verified (subconjunto de 50, autores) |

Riscos do autoaprimoramento (só via Perplexity, páginas não abertas nesta execução, portanto **lacuna**, não evidência):
reward hacking em otimização iterativa de código (OpenReview `ikrQWGgxYg`; o `curl` devolveu 284 bytes), ganhos do GEPA que
não se transferem em réplica (Semantic Scholar), "misevolution" de segurança (arXiv 2509.26354).

## 3. Gaps

Cada gap tem os dois lados: o código de hoje (file:line, seção 1) e a fonte da seção 2. Custo: P (≤ 1 dia), M (2-4 dias),
G (> 4 dias). Ganho "esperado" é estimativa minha, não medição; a coluna "como medir" diz como confirmar.

| id | Gap | Evidência no código | Fonte | Correção | Custo | Risco | Ganho esperado | Como medir |
|---|---|---|---|---|---|---|---|---|
| G1 | A trilha cobre só ~3 h de trabalho; o hook `Status` da status line ocupa 25,8% dos spans | `exportar.ts:140` (5 MiB × 3), um arquivo para todos os processos; `index.ts:396-397` grava todo hook que deu certo na trilha; medição 1.2 | E1, E4, E8 analisam trajetórias completas por sessão; nenhuma análise de laço, regressão ou custo cabe numa janela de 3 h | (a) Hook `Status` que deu certo e abaixo de `hookLentoMs` vira contador, não span; (b) teto da trilha configurável (`NYCODE_DIAG_TRACES_MAX_MB`) com padrão que dê ≥ 24 h ao volume medido (~3,8 MB/h hoje; ~2,8 MB/h sem `Status`) | P | Disco: ~70 MiB no padrão proposto (decisão do dono); perder spans de `Status` lentos se o filtro errar o limite | Janela de 3,2 h → ≥ 24 h | Script 1.2 de novo: horas cobertas e % de `nycode.hook` |
| G2 | O filho herda o span **raiz** do pai, não o span da tool `subagent`; neto herda a raiz do avô | `index.ts:95` (`if (!filho) env.TRACEPARENT = trilha.traceparent()`), `TRACEPARENT` vai pelo `process.env` inteiro | C1 (subagente aninha sob o span da tool), C2, S6 (Stable) | Ao lançar o filho, o `subagent` passa `TRACEPARENT=00-<trace>-<span execute_tool>-01` no env do filho; o filho republica o próprio para netos | P | Baixo; formato já validado (`trilha.ts:28-35`) | Árvore pai→filho→neto reconstruível por `parentSpanId`; atribuição de custo e tempo por subagente | Teste: span raiz do filho tem `parentSpanId` = span `execute_tool subagent` |
| G3 | Retentativas de provedor invisíveis | `ai/src/utils/retry/provider-retry.ts:50` (`onRetry`) sem assinante; os provedores não repassam (`ai/src/api/anthropic/anthropic-messages.ts:1072-1076`); spans `nycode.ai.request` caem no NOOP (`ai/src/telemetry.ts:128,151`) | X2 (`codex.api_request` por tentativa), S3 (spans de inferência por operação); esquema `retry` já existe (`telemetry/src/index.ts:607-640`) | `StreamOptions.onRetry` repassado nos 5 pontos de `retryProviderRequest`; o `fio` injeta o callback e grava evento `nycode.retry` (tentativa, espera, decisão, status HTTP) filho do span `chat` | M | Tocar 5 provedores enquanto outra lane mexe em `packages/ai`; nenhum risco de comportamento (callback só observa) | Separar "modelo lento" de "provedor com 429"; base para decidir fallback | Teste com provedor faux que devolve 429 e depois 200: um evento `nycode.retry` sob o `chat` |
| G4 | Atributos GenAI desatualizados e sem id da resposta | `fio.ts:107` e leitor `trilha.ts:158` usam `gen_ai.usage.cache_creation.input_tokens`; `chat` não grava `responseId`, que a mensagem tem (`ai/src/types.ts:680-692`) | S2 (renomeado para `cache_write`), C4 (`request_id` por chamada) | Renomear para `gen_ai.usage.cache_write.input_tokens` (escritor e leitor juntos); gravar `gen_ai.response.id` | P | Convenções em Development (S1): podem mudar de novo | Backends que entendem a convenção leem cache; correlação com suporte do provedor e com `body-capture` | Teste de `fio`: atributo novo presente, antigo ausente |
| G5 | Tempo de preparação da tool (hooks `PreToolUse`, permissão) não é separado da execução | Evento de início sai antes de `prepareToolCall` (`agent/src/tool-calls/tool-call-batch.ts:199-201,227-229`); span grava só `nycode.tool.duration_ms` (`index.ts:541-546`); p99 da diferença 1,6 s, máx 5,4 s (1.2) | C1 (filhos separados para espera de permissão e execução) | Ao fechar, gravar `nycode.tool.prepare_ms = duração do span − durationMs` (sem tocar `packages/agent`) | P | Inclui tempo de emissão de eventos, não só permissão (documentar) | Achar hooks `PreToolUse` caros e esperas de permissão | Teste: atributo = fim − início − durationMs |
| G6 | Filho morto por limite de uso fica só como texto livre; registro sem `traceId` e em `tmpdir` | `subagent/respawn/index.ts:16-18` (regex, sem registrar qual casou), `fleet/types.ts:46-96` (sem `traceId`), `fleet/store.ts:27` (`os.tmpdir()`) | A1 (`SubagentTrajectoryRef` com `trajectory_id`), C1 | `RunRecord` ganha `stopCategory` (`usage_limit`, `rate_limit`, `auth`, `crash`, `aborted`, `ok`) a partir do mesmo regex e `traceId` do filho | P | Nenhum (campo novo opcional, `v` do registro sobe) | Handback e painel dizem "morto por cota" sem ler texto; mineração conta runs perdidos por conta | Teste do respawn: erro `usage limit` → `stopCategory: "usage_limit"` |
| G7 | Compactação na trilha sem o que se perdeu | `otel-config.ts:303-307` grava só `reason` e `will_retry`; o evento traz `compactionEntry` com `tokensBefore`, `summary`, `firstKeptEntryId` (`core/extensions/types.ts:829-837`) | E10 (laços ficam bem mais comuns com histórico comprimido): correlacionar laço com compactação exige o marco com tamanho | Gravar `nycode.compact.tokens_before` e `nycode.compact.summary_chars` | P | Nenhum | Medir laços e erros nos N turnos após compactar | Teste de `registrarEventosTrilha` |
| G8 | Sem mineração de trajetórias: laços A-B-A-B, estagnação, "lucky pass" e custo por causa não são medidos | Detector online cobre só repetição idêntica (6×) e 3 erros seguidos (`trilha.ts:180-227,317-332`); bloqueios vão ao `diag.jsonl` sem contagem agregada (`index.ts:518-533`) | E4 (5,21% laços em produção), E6/E7 (monitor de regras com ganho medido), E8 (10,7% lucky pass), E9 (22,2% repetem a mesma tool após falha), E3 (LLM lê mal trace longo: agregar de forma determinística primeiro) | Script offline só-leitura sobre sessões JSONL + `traces.jsonl` que conta: repetição exata, oscilação A-B-A-B, sequências de erro, retentativas, hooks lentos, custo por modelo e por subagente, laço pós-compactação | M | Falso positivo em polling legítimo (o guard já inclui o resultado na chave: `trilha.ts:217-226`) | Saber a prevalência real antes de mexer no detector online (sem mudança sem ganho medido) | Rodar sobre uma semana de sessões e conferir 20 casos à mão (precisão) |
| G9 | Bench mede só resultado e um número de tokens | `bench/runners.py:45-71` (`tokens` único, sem cache, sem sinais de processo) | E8 (passe não distingue processo caótico), A1 (`prompt_tokens` inclui cache, `cached_tokens` separado) | Por run: `input`, `output`, `cache_read`, `cache_write`, retentativas, bloqueios de laço, erros de tool; o gate compara entre versões | M | Mudança de formato do `runs.jsonl` (consumidores `report.py`, `gate.py`) | Detectar regressão de custo e de processo com o mesmo `passed` | `gate.py` acusa um aumento sintético de `cache_write` |
| G10 | Decisões de permissão fora da trilha | `permissions/gate.ts:84-108` grava só `ask`/`deny` em `audit/guard/` sem `traceId`; decisões de hook não são registradas (lane Explore) | C5, X2 (`tool_decision` com origem config vs usuário) | O gate manda entrada ao `SINK` do diagnóstico (mesmo caminho dos hooks, `index.ts:390-400`) com decisão, regra e origem; `capturar` já correlaciona com o span da tool | P | Volume (só `ask`/`deny`, não `allow`) | Ver na trilha por que e onde o agente parou | Teste do gate com `SINK` falso |
| G11 | MCP sem latência de conexão/chamada e sem contexto de trace | `mcp/src/client.ts:537-541` (só prazo); `extensions/mcp/log.ts:1-25` guarda só notificações; `rg traceparent packages/mcp` vazio | S8 (`params._meta.traceparent`), S9, C6 (evento de conexão com status e duração) | (a) Spans `mcp connect <server>` e `mcp call <tool>` na extensão MCP; (b) depois, `_meta.traceparent` nas requisições | M | (b) expõe ids de trace a servidores de terceiros: só opt-in | Diagnosticar servidor MCP lento ou caído | Teste com servidor MCP falso lento |
| G12 | Nenhum laço fechado de autoaprimoramento a partir dos traces | Não há consumidor que transforme `diag.jsonl`/`traces.jsonl` em mudança validada; `docs/MEMORY.md` é manual | E5/E6 (correção guiada por observador com ganho medido), E12 (atualização incremental evita "context collapse"), E13/E14 (ganhos autodeclarados) | Procedimento: digest semanal do minerador (G8) → candidatos (descrição de tool, regra de detector, entrada de MEMORY) → mudança só entra se `bench-pr` melhorar em tarefas que o minerador não viu; nunca editar testes ou limiares para passar | M | Reward hacking e overfitting (lacuna: fontes não abertas), custo de bench | Melhorias guiadas por dado, não por anedota | Ganho no `bench-pr` em tarefas fora do conjunto minerado |

## 4. Unidades de implementação

Ordem = ganho esperado sobre custo. Arquivos disjuntos entre unidades (os testes ficam com a unidade dona). Testes do
diagnóstico vivem em `packages/coding-agent/test/harness/extensions/diagnostics/`. Os ids seguem os gaps; U6 (compactação) foi fundida em U1 por dividir o mesmo arquivo. Nenhuma unidade liga rede por padrão,
captura conteúdo novo ou adiciona dependência. Cada uma nomeia o consumidor do sinal.

| id | Objetivo (gap) | Arquivos donos | Aceite (um item) | Testes a escrever | Risco | Depende de | Consumidor |
|---|---|---|---|---|---|---|---|
| U1 | Trilha útil por byte: cobre ≥ 24 h e marca compactações com tamanho (G1, G7) | `diagnostics/observability/otel-config.ts` (`registrarHookNaTrilha`: hook `Status` quieto abaixo de `hookLentoMs` não vira span, só contador; handler `session_compact` grava `nycode.compact.tokens_before` e `nycode.compact.summary_chars`) e `diagnostics/observability/otlp-export.ts` (teto por `NYCODE_DIAG_TRACES_MAX_MB`, inválido → padrão) | Um replay sintético com a mistura medida em 1.2 (incluindo um `Status` de 2,5 s e uma compactação) grava ≤ 75% dos bytes de antes, mantém o `Status` lento e a compactação com os dois atributos, e rotaciona no teto lido do env | `obs/trilha-util.test.ts` | low | — | Minerador (U7), aba `eventos` |
| U2 | Atributos da chamada de modelo e da tool: `cache_write`, `gen_ai.response.id`, evento `nycode.retry` sob o `chat`, `nycode.tool.prepare_ms` (G4, G5, parte do G3) | `diagnostics/observability/wire-observer.ts`, `diagnostics/observability/span-trail.ts` (leitor `cacheDosSpans` na linha 158; `fechar` calcula `prepare_ms = durMs − nycode.tool.duration_ms` quando este existe) | Um cenário faux (chamada com `responseId`, `cacheWrite` e um `onRetry`; tool com `durationMs`) produz `chat` com `gen_ai.response.id` e `gen_ai.usage.cache_write.input_tokens` sem o nome antigo, um evento `nycode.retry` filho do `chat`, e `execute_tool` com `prepare_ms` = duração − `durationMs` | estender `obs/correlacao.test.ts` | low | U3 só para a parte de retentativa | `/diagnostico eventos`, backends OTLP, minerador |
| U3 | Provedores repassam `onRetry` (G3) | `ai/src/types.ts` (`StreamOptions.onRetry`), `ai/src/api/{anthropic-messages,openai-completions,openai-responses,google-shared,classifier-shared}.ts` nos pontos de `retryProviderRequest` | Provedor faux que responde 429 e depois 200 chama `onRetry` uma vez com `attempt: 1` e `statusCode: 429` em cada um dos 5 caminhos | `ai/test/provider-retry-onretry.test.ts` | medium (outra lane mexe em `packages/ai`; coordenar) | — | U2 |
| U4 | Hierarquia de trace pai→filho→neto (G2) | `diagnostics/index.ts` (publica, por `Symbol.for("nycode:diag-traceparent")`, o traceparent do span de tool de um `toolCallId`; o filho também publica o seu) e `subagent/env/child-env.ts` + a chamada em `subagent/core/child.ts` (passa `TRACEPARENT` no env do filho) | O span raiz de um filho lançado por `subagent` tem `parentSpanId` igual ao span `execute_tool subagent` do pai, e o do neto aponta para o span de tool do filho | `obs/hierarquia.test.ts` com dois `montar` encadeados por env | low | — | Árvore no backend OTLP, custo e tempo por subagente no minerador |
| U5 | `RunRecord` com `stopCategory` e `traceId` (G6) | `subagent/fleet/types.ts`, `subagent/respawn/index.ts`, `subagent/fleet/store.ts` | Filho que morre com `usage limit` fica com `stopCategory: "usage_limit"`, sem respawn; filho com 429 simples fica `rate_limit` e é reiniciado como hoje | estender o teste do respawn | low | — | Painel de frota, handback `incomplete`, minerador |
| U7 | Minerador de trajetórias só-leitura (G8) | `scripts/harness/trajetorias.py` + `scripts/harness/test_trajetorias.py` (padrão de `scripts/harness/cache-misses.sh` e `test_cache_misses.py`) | Sobre fixtures com repetição exata, A-B-A-B, polling com resultado mutante e laço após compactação, o relatório conta exatamente os 3 laços e não conta o polling | `test_trajetorias.py` (ruff, `mypy --strict`) | low (só lê) | U1 (janela) | Dono (relatório semanal), U10 |
| U8 | Bench com tokens por tipo e sinais de processo (G9) | `bench/runners.py`, `bench/metrics/summary.py`, `bench/gate.py` | `gate.py` reprova um par de rodadas em que só `cache_write` médio sobe acima do limiar configurado, com `passed` igual | testes do bench existentes + caso novo | medium (formato do `runs.jsonl`; refs guardadas no RUNBOOK) | — | Gate `bench-pr`, comparação entre versões |
| U9 | Decisões de permissão na trilha (G10) | `coding-agent/src/core/permissions/gate.ts` | Um `ask` ou `deny` do guard entra no `diag.jsonl` pelo `SINK` (sev 9, fonte `permissão`) com regra, decisão e o `trace_id`/`span_id` do span da tool em curso, que `capturar` já anexa (`index.ts:193-195`); sem tocar `index.ts` | teste do gate com `SINK` falso | medium (caminho de segurança; só observa) | — | Aba `eventos`, minerador |
| U10 | Laço de autoaprimoramento documentado (G12) | `docs/harness/autoaprimoramento-por-traces.md` (novo), entrada em `docs/ADR.md` | Documento define entrada (relatório U7), candidatos, validação só por `bench-pr` em tarefas fora do conjunto minerado, e proibições (editar testes, limiares, gates) | n/a (docs; validação de links) | low | U7, U8 | Dono |
| U11 | MCP: spans de conexão e chamada (G11a) | `coding-agent/src/extensions/mcp/` (arquivo novo `telemetria.ts` + ligação no gerenciador) | Servidor MCP falso com 300 ms de atraso gera span `mcp call <tool>` com duração ≥ 300 ms e conexão falha gera evento com `status: failed` | teste com servidor falso existente em `test/mcp-conformance` | medium | — | `/doctor`, aba `eventos` |
| U12 | MCP: `_meta.traceparent` opt-in (G11b) | `mcp/src/client.ts` | Com opt-in, `tools/call` leva `params._meta.traceparent` no formato W3C; sem opt-in, nada muda | teste de cliente | medium (dado a terceiros) | U11 | Servidores MCP instrumentados |

Não proposto agora (sem consumidor nomeado ou sem ganho medido): exportação ATIF (A1) até haver um visualizador ou
dataset que a consuma; arquivo local de métricas (as métricas são deriváveis da trilha pelo minerador); detector online
de oscilação A-B-A-B e conselheiro LLM à la E6 até U7 medir a prevalência no uso real; spans de partida e de render da
TUI (sem fonte primária conferida nesta pesquisa).

## 5. O que já está bom

Não mexer: estes pontos já batem com a evidência.

- **Zero rede por padrão e opt-in por variáveis OTel padrão.** A exportação só liga com `OTEL_EXPORTER_OTLP_*` e
  respeita `OTEL_*_EXPORTER=none` (`otel-config.ts:58-70,99-147`), como Codex (X1) e Claude Code (C8). Endpoint com
  credencial na URL é recusado e redirect é erro (`exportar.ts:123-136,196`).
- **Conteúdo fora por padrão.** Spans e logs levam só nomes, tamanhos, ids e tokens (`fio.ts:73`); corpos brutos só com
  `NYCODE_OTEL_RAW_API_BODIES=file:<dir>`, teto de 500 MiB, 0600, sem cabeçalhos sensíveis e sem pensamento salvo outro
  opt-in (`body-capture.ts:5-62`). É o que S5 pede ("SHOULD NOT capture them by default") e o que C8 e X1 fazem. Adotar
  o nome `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` só faria sentido se o nycode capturasse conteúdo em spans, o que
  não faz.
- **Redação em camadas.** `redigir` no registro (`registro.ts:61-70`), `redigirTextoTelemetria` antes da rede
  (`exportar.ts:24-58`), stderr de hook nunca vai à rede (`otel-config.ts:248-251`), `redactSecretsText` no crash log e
  na auditoria do guard (`crash-log.ts:128-150`, `guard/audit.ts:28-35`).
- **Correlação log ↔ trace.** Cada entrada do registro leva `traceId` e o span ativo (`index.ts:193-195`); logs OTLP
  levam `traceId`/`spanId` (`fio.ts:179-180`); o `body-capture` indexa por `traceId`/`spanId` (`body-capture.ts:163-174`).
  É o que C3 faz com `prompt.id`, com ids W3C em vez de um UUID próprio.
- **Propagação por `TRACEPARENT`.** Formato W3C estrito, ids zerados recusados (`trilha.ts:28-35`), como S6 (Stable) e
  C2. O defeito é só o span de pai escolhido (G2).
- **Definição de laço do guard.** A chave inclui entrada **e resultado** (`trilha.ts:217-226`): é exatamente a definição
  de E10 ("get back exactly the same observation") e evita punir polling. O recado ao modelo (`trilha.ts:210`) segue
  E6/E7 (diagnóstico curto e pedido de mudar de abordagem) sem custo de LLM. Não há base para mudar o limiar de 6 antes
  de U7 medir.
- **Detector de regras barato, sem LLM.** Hook lento, modelo lento, erros seguidos, tool travada (`trilha.ts:172-333`)
  seguem o desenho "monitor determinístico" de E6, e E3 mostra que LLM lê mal trace longo.
- **Overhead limitado por construção.** Anel de 500 spans e 1000 abertos (`trilha.ts:27,38`), fila de 1000 e lote de
  100 (`exportar.ts:138-139`), teto de payload de 4 MiB e timeout de 5 s (`exportar.ts:20,197`), flush final com teto
  de 2 s (`index.ts:450-465`), `unref` no relógio do vigia (`index.ts:421-422`); tudo envolto em `seguro`/`catch` para
  nunca quebrar o loop. Custo em tokens: zero, salvo o bloco de diagnóstico injetado quando o usuário pergunta
  (≤ 20 entradas, `contexto.ts:68-70`). Overhead de CPU por span **não foi medido** (lacuna).
- **Sessão JSONL v3 como log de eventos.** `id`/`parentId`/`timestamp` por entrada, `parentSession`, uso, custo,
  `stopReason` e `responseId` por mensagem (`session-manager.ts:63-84`, `ai/src/types.ts:551-562,680-692`), igual ao
  formato do pi (P1). Já serve de fonte para mineração (`scripts/harness/cache-misses.sh` lê as sessões hoje).
- **Filho por cota não é reiniciado em vão** (`respawn/index.ts:16-18`); só falta estruturar o motivo (G6).
- **Política de retenção explícita onde há dado sensível:** auditoria do guard 14 dias, crash log 5 registros e 7
  dias, inbox 7 dias (`guard/audit.ts:21`, `crash-log.ts:21-22`, `index.ts:226-234`).

## 6. Lacunas da pesquisa e Diário

### Lacunas da pesquisa

- **Scouts não disponíveis.** Nesta lane o `subagent` só oferece `Explore` e `gate-runner`; a busca foi feita por mim com
  Perplexity e Exa nesta execução (keenable nas anteriores). Brave, you.com, octen, parallel e firecrawl não foram usados.
- **Riscos do autoaprimoramento sem fonte aberta:** reward hacking em agentes que se otimizam (OpenReview `ikrQWGgxYg`:
  `curl` devolveu 284 bytes), réplicas do GEPA e "misevolution" (arXiv 2509.26354) vieram só do resumo do Perplexity.
  U10 depende deles: abrir antes de escrever o documento.
- **Graphectory (E7)** foi lido pelo texto que o Exa devolveu; `dl.acm.org` bloqueia `curl`. O LivePlan (E6), do mesmo
  grupo, foi aberto e sustenta a mesma conclusão.
- **Sem fonte primária conferida** para: spans de fases de partida, tempo de render de TUI, orçamento de prompt por seção
  por chamada, retenção recomendada de traces locais e amostragem para agentes locais. Por isso não viraram gaps.
- **Não medido:** overhead de CPU e latência por span do `diagnostico`; a origem das 682 sessões principais em 3,2 h
  (provavelmente processos `nycode -p` de bench, hooks ou scripts; não investigado); quanto o guard de laço dispara no uso
  real (U7 mede).
- **Não lido inteiro:** `subagent/routing/*`, `status-line`, `monitor`, `plan-gate`, `completion-gate` (só cabeçalhos, pela
  lane `Explore`); tabelas do `durable`. As afirmações sobre eles na seção 1 vêm da lane e estão marcadas.
- **Outras lanes editam `packages/telemetry`, `packages/agent` e `packages/ai` agora:** as linhas citadas valem para o
  HEAD `6fe7959d` com a árvore suja de 2026-12-02 12:10; reconferir antes de implementar U2, U3 e U4.
- **Convenções GenAI em Development (S1):** U2 segue o v0.1.0; o nome pode mudar de novo.

### Diário

- 2026-12-02 06:56 feito: li `contrato-de-pesquisa.md`, `AGENTS.md` e o contrato de subagentes; criei este esqueleto.
  Próximo: inventário do código (packages/telemetry, chord, agent, ai, mcp, durable, env, coding-agent).
- 2026-12-02 07:10 feito: 2 lanes `Explore` devolveram o inventário de `packages/coding-agent` (núcleo e extensões,
  bench, scripts); li `packages/telemetry/src/{index,otlp,metrics}.ts`. Achado central: já existe
  `src/extensions/diagnostics/observability/` (spans GenAI, métricas, OTLP opt-in, TRACEPARENT, trilha local).
  Meio-feito: conferir as linhas citadas pelas lanes. Próximo: ler `diagnostico/` inteiro, depois chord/agent/ai/mcp/durable/env.
- 2026-12-02 07:20 feito: li inteiros `diagnostics/index.ts`, `observabilidade/{fio,otel-config,exportar,trilha,schema,body-capture}.ts`,
  `contexto.ts`, `registro.ts:1-150`. Próximo: uso de telemetria em agent/ai/mcp/durable/env/chord (rg), depois bench/metrics e scripts.
- 2026-12-02 07:35 feito: inventário de `packages/ai/src/telemetry.ts` (spans `nycode.ai.request` nunca ligados na CLI),
  `provider-retry.ts` (`onRetry` sem assinante), agent (durationMs), mcp/env (zero telemetria), durable e chord
  (schemas + store SQLite); medi `~/.nycode/agent/diag/` (3 arquivos de trilha = 19 689 spans, ~28 h, 48–60% hooks).
  Conferi por amostragem as linhas das lanes Explore (session-manager, crash-log, guard/audit, agent-session, json-event).
  Próximo: ler docs/harness/pi-observabilidade-2026-11-14.md e ADR; depois pesquisa web (OTel GenAI, Claude Code, Codex, opencode, pi).
- 2026-12-02 07:45 feito: li `docs/harness/pi-observabilidade-2026-11-14.md` (pesquisa anterior, base da trilha atual).
  Scouts: os agentes `perplexity-scout`/`web-scout`/`research-scout` não estão disponíveis nesta lane (só `Explore` e
  `gate-runner`), então a busca é feita por mim: Perplexity + keenable + exa, e leitura da fonte primária com curl/web_fetch.
  Meio-feito: 1ª onda (OTel GenAI status, Claude Code monitoring, Codex otel) devolveu URLs; falta abrir as páginas e extrair as frases.
  Próximo: baixar as fontes primárias em /tmp/w3src e conferir cada citação com grep.
- 2026-12-02 08:00 feito: fontes primárias baixadas em /tmp/w3src e citações conferidas com grep/sed para: OTel GenAI
  (README, CHANGELOG v0.1.0, agent-spans, metrics, mcp.md), env-carriers (Stable), file-exporter (Development),
  MCP spec 2026-07-28 (`_meta` traceparent), Claude Code monitoring-usage (eventos, spans, correlação, privacidade).
  Achado: `gen_ai.usage.cache_creation.input_tokens` foi renomeado para `cache_write` no v0.1.0 (nycode usa o antigo em fio.ts:109).
  Próximo: Codex (otel README), opencode, pi, Gemini CLI; depois prática de agentes (taxonomias, trajetórias, loops de autoaprimoramento).
- 2026-12-02 08:15 feito: conferidas no texto primário as citações de Codex (config-advanced), opencode (troubleshooting,
  permissions v1/v2), pi (session, cli-integration, usage) e ATIF (RFC 0001 + docs Harbor, v1.8).
  Próximo: prática específica de agentes (taxonomias de falha, avaliação online, loops, autoaprimoramento por traces, riscos);
  depois escrever seções 1–5.
- 2026-12-02 12:10 retomada (3ª execução; a anterior morreu sem escrever as seções 1–5). Estado em disco: só o
  Diário; as fontes de /tmp/w3src (25 arquivos) sobreviveram. HEAD do worktree `6fe7959d`, outras lanes editando
  `packages/agent`, `packages/codemode` e `packages/telemetry`. Próximo: refazer o inventário (passo 1) com file:line
  conferido nesta execução e escrever a seção 1 assim que pronta.
- 2026-12-02 12:25 feito: reli inteiros `diagnostics/index.ts`, `observabilidade/{fio,trilha,otel-config,exportar,body-capture}.ts`;
  conferi `ai/src/telemetry.ts`, `provider-retry.ts` (`onRetry` sem assinante), `agent` tool-call-batch (start antes do
  prepare), crash-log, guard audit, timings. Medi de novo a trilha: 12,2 MB = só 3,2 h hoje (18 854 spans, 745 sessões,
  7 trace ids; hooks 39,5%). Próximo: lane `Explore` para extensões (subagent, context-usage, status-line, hooks,
  plan-gate, completion-gate, run, monitor), mcp, durable, chord e bench; em paralelo, pesquisa de prática de agentes.
- 2026-12-02 12:55 feito: seção 1 escrita (inventário, medição da trilha, mapa de cobertura). Pesquisa de prática de
  agentes feita e conferida no texto primário em /tmp/w3src (MAST, Failure as a Process, TRAIL, LivePlan, Graphectory,
  Wink, AgentLens, Loud/Quiet failures, DeLoop, StopLoss, ACE, GEPA, SICA); OTel/Claude Code/Codex/opencode/pi/ATIF
  reconferidos. Próximo: escrever seção 2 (SOTA), depois 3-5.
- 2026-12-02 13:10 feito: seção 2 escrita (9 padrões, 13 de agentes de referência, 14 de prática). Próximo: conferir 3
  pontos de código para gaps (o que o `subagent` passa ao filho em env, onde o hook Status roda, `json-event` e
  bench `tokens`), depois escrever seções 3 e 4.
- 2026-12-02 13:30 feito: conferi `SessionCompactEvent` (`types.ts:829-837`), `onRetry` não repassado pelos provedores
  (`anthropic-messages.ts:1072-1076`), hook `Status` (`status-line/index.ts:277`), `quieto` (`claude-hooks/runners.ts:192`).
  Seção 3 escrita (G1-G12). Próximo: seções 4, 5 e 6.
- 2026-12-02 13:55 feito: seções 4 (U1-U12, U6 fundida em U1 para manter arquivos disjuntos), 5 e 6 escritas; linhas
  citadas nas seções 1 e 5 reconferidas com `rg`. Próximo: revisão final de consistência e handback.
- 2026-12-02 14:05 feito: revisão final (sem `(pendente)`, colunas das tabelas conferidas por script, estado no topo
  = concluído). Relatório completo; nenhum arquivo fora deste foi editado. Próximo (do orquestrador): abrir as fontes
  de risco de autoaprimoramento antes de U10 e reconferir linhas de `packages/ai` e `packages/agent` antes de U2-U4.

## Implementação (2026-12-05)

### U4, U5 e U7 (lane W3-implementation, 2026-12-05)

**U4 — hierarquia de trace pai→filho→neto (G2).** `diagnostics/index.ts` publica em
`Symbol.for("nycode:diag-traceparent")` uma função `(toolCallId) => traceparent | undefined` do span da tool em curso
(o filho, que roda a mesma `montar` em modo reduzido, republica o seu para os netos). `subagent/env/child-env.ts` ganha
`traceparentEnv(toolCallId)`, que lê o lookup sem lançar exceção; sem lookup (diagnóstico desligado ou id desconhecido)
o filho herda o env como antes. Aplicado nos dois caminhos de spawn: `core/run.ts` (primeiro plano, com o
`parentToolUseId` do `toolCallScope`) e `core/modes/background.ts` (background, mesmo escopo). Os caminhos do documento
haviam mudado: o spawn mora em `core/run.ts` (o antigo `child.ts` foi dividido) e o background em `core/modes/background.ts`.
TDD: red `esperava lookup publicado: undefined` → green `1 passed` em
`test/extensions/diagnostics/observability/hierarquia.test.ts` (dois `montar` encadeados por env, mais o neto: raiz do
filho com `parentSpanId` = span `execute_tool subagent` do pai, raiz do neto sob o span da tool do filho, mesmo trace id).

**U5 — `RunRecord` com `stopCategory` e `traceId` (G6).** `fleet/types.ts` ganha `StopCategory`
(`usage_limit | rate_limit | auth | crash | aborted | ok`) e os campos opcionais `stopCategory` e `traceId`; o `v` do
registro **não** subiu (decisão): campos opcionais aditivos não quebram leitores antigos e a frota compartilha o tmpdir
entre versões. `respawn/index.ts` decompõe o `NON_RETRYABLE` nos regexes por categoria (mesma alternância, comportamento
de respawn idêntico) e exporta `categorizeStop`. O carimbo fica em `fleet/store.ts` `writeRecord` — o funil único de
gravação, cobrindo primeiro plano, background e resumes sem tocar `tracker.ts` (fora dos arquivos da unidade): categoria
só quando o estado é final, uma vez só; `traceId` do `TRACEPARENT` do processo (a árvore inteira compartilha um trace,
então o do filho é o mesmo). TDD: red `categorizeStop is not a function` + falha do teste de `writeRecord` → green
`30 passed` em `respawn.test.ts`/`fleet.test.ts` (inclui: 429 simples continua retentável; `usage limit` vira
`usage_limit` sem respawn). Suítes adjacentes verdes: `subagent/fleet/`, `env/`, `nesting/`, `diagnostics/` (3 falhas
em `trilha-util.test.ts` e no teste U2 de `trace-correlation.test.ts` são o red de TDD da lane U1/U2, fora dos meus
arquivos), `subagent/core/`, `register`, `delegation-unit` — 41 passed.

**U7 — minerador de trajetórias só-leitura (G8).** `scripts/harness/trajetorias.py` (+ `test_trajetorias.py`, únicos
arquivos meus em `scripts/harness/`): lê as sessões JSONL (sem escrever nada), pareia call/resultado por `toolCallId`
e conta repetição exata (mesma tool+entrada+resultado 3+ vezes seguidas, a definição de E10) e oscilação A-B-A-B
(4+ alternadas); polling (mesma entrada, resultado mutante) é relatado à parte e nunca conta; laço após compactação da
sessão é marcado `pos_compactacao`. TDD: red `FileNotFoundError` na coleta → green `5 passed`; o aceite conta exatamente
os 3 laços das fixtures e não conta o polling. ruff check/format limpos, `mypy --strict` sem achados. Prova real sobre
`~/.nycode/agent/sessions` (só leitura): 654 sessões, 85 522 chamadas, 16 laços (12 pós-compactação), 180 corridas de
polling — a prevalência existe e a correlação com compactação de E10 se confirma no uso real.

Checagens da lane: `tsc --noEmit` na raiz sem erros nos meus arquivos (erros restantes são de lanes de `core/exec`,
`extensions/lsp` e `extensions/dap` em voo); biome limpo nos 10 arquivos tocados.

### U1 e U2 (lane W3-implementation, 2026-12-05)

**U1 — retenção e utilidade da trilha (G1/G3).** `otlp-export.ts` ganha `lerTetoTrilhaBytes(env)`:
`NYCODE_DIAG_TRACES_MAX_MB` é o orçamento total de MiB para o arquivo atual mais `.1` e `.2`; o teto por arquivo é
um terço desse total. O padrão é 72 MiB totais (24 MiB por arquivo), cobrindo mais de 24 h ao ritmo medido depois da
supressão. Hooks `Status` quietos e bem-sucedidos abaixo de `hookLentoMs` não viram mais um span cada: são contados na
raiz como `nycode.hook.status.quiet.count` quando ela fecha; hooks lentos continuam spans medidos. `session_compact`
registra `nycode.compact.tokens_before` e `nycode.compact.summary_chars`. Decisão: o limiar usa `process.env` porque
`diagnostics/index.ts` pertence a outra lane e não pôde receber repasse do `deps.env`. TDD: red no replay
(`16072/16072 bytes`) e `lerTetoTrilhaBytes is not a function` → green; replay de 30 hooks quietos caiu de 16 206 para
1 494 bytes (9,2%, abaixo do aceite de 75%) e manteve o contador 30.

**U2 — atributos de modelo/tool (G4/G5).** O span `chat` usa `gen_ai.usage.cache_write.input_tokens` (o nome antigo
`cache_creation` sai), copia `gen_ai.response.id` da resposta e passa a observar `StreamOptions.onRetry` sem mutar as
opções do chamador: cada retry vira evento filho `nycode.retry` do span `chat` com `retry.attempt`, `retry.delay_ms`,
`retry.decision` e, quando presente, `http.response.status_code`; um `onRetry` original continua encadeado. Spans
`execute_tool` ganham `nycode.tool.prepare_ms = duração_total - nycode.tool.duration_ms`. Provedores reais ainda não
emitem esses eventos até U3 repassar `onRetry`; o teste usa o faux provider chamando a opção injetada. TDD: red
`gen_ai.response.id undefined` → green.

Checagens da lane U1/U2: vitest focado `3 passed`/`33 passed`; toda `test/extensions/diagnostics` `14 passed`/`192
passed`; biome sem correções nos 7 arquivos; `tsc --noEmit -p tsconfig.json` na raiz exit 0.
