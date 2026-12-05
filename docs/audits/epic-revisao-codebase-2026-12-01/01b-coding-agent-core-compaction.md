# 01b core compaction, prompt-cache, context-usage, context-index (lane U01-CMP)

Owned: `packages/coding-agent/src/core/{compaction,prompt-cache,context-usage,context-index}/**` e os diretórios espelhados em `packages/coding-agent/test/core/**`.
OWNER RULE: nada foi executado; o orquestrador executará todos os checks no encerramento.

## Inventário

| file | lines | read | findings |
|---|---:|---|---|
| src/core/compaction/branch-summarization.ts | 411 | sim | U01-CMP-004, U01-CMP-005, U01-CMP-014, S01R0-004 |
| src/core/compaction/compaction.ts | 495 | sim | split 1420->495, U01-CMP-014 |
| src/core/compaction/cut-point/cut-point.ts | 166 | sim | split de compaction.ts, U01-CMP-014 |
| src/core/compaction/cut-point/projected-cut-point.ts | 96 | sim | split de compaction.ts, U01-CMP-014 |
| src/core/compaction/estimation/context-tokens.ts | 161 | sim | split de compaction.ts, U01-CMP-014 |
| src/core/compaction/estimation/message-tokens.ts | 78 | sim | split de compaction.ts, U01-CMP-014 |
| src/core/compaction/index.ts | 29 | sim | re-exports do split |
| src/core/compaction/layered/archive.ts | 219 | sim | U01-CMP-001, U01-CMP-002, U01-CMP-009 |
| src/core/compaction/layered/fold.ts | 91 | sim | limpo |
| src/core/compaction/layered/preservation.ts | 15 | sim | limpo |
| src/core/compaction/observed-ceiling.ts | 48 | sim | U01-CMP-010, U01-CMP-014 |
| src/core/compaction/post-compact.ts | 259 | sim | U01-CMP-007, U01-CMP-014 |
| src/core/compaction/prune-tool-results.ts | 127 | sim | U01-CMP-016 |
| src/core/compaction/pruning/head-tail-prune.ts | 68 | sim | U01-CMP-009, U01-CMP-014 |
| src/core/compaction/pruning/microcompact.ts | 460 | sim | U01-CMP-011, U01-CMP-014, U01-CMP-020 |
| src/core/compaction/pruning/read-supersede-and-shake.ts | 111 | sim | U01-CMP-011, U01-CMP-014 |
| src/core/compaction/summary/algorithmic-summary.ts | 332 | sim | U01-CMP-009, U01-CMP-014 |
| src/core/compaction/summary/llm-summary.ts | 486 | sim | split de compaction.ts, U01-CMP-013, U01-CMP-014, U01-CMP-021 |
| src/core/compaction/summary/summarization-input.ts | 291 | sim | U01-CMP-009, U01-CMP-017 |
| src/core/compaction/summary/summary-checkpoint.ts | 49 | sim | limpo |
| src/core/compaction/summary/summary-recovery.ts | 188 | sim | U01-CMP-003, U01-CMP-014, U01-CMP-018 |
| src/core/compaction/triggers/auto-compact-breaker.ts | 95 | sim | limpo |
| src/core/compaction/triggers/idle.ts | 195 | sim | U01-CMP-006, U01-CMP-014 |
| src/core/compaction/triggers/precompute-host.ts | 67 | sim | U01-CMP-014 |
| src/core/compaction/triggers/precompute.ts | 166 | sim | U01-CMP-014, U01-CMP-015 |
| src/core/compaction/triggers/session-limit.ts | 22 | sim | limpo |
| src/core/compaction/triggers/threshold.ts | 95 | sim | U01-CMP-015 |
| src/core/context-index/journal.ts | 77 | sim | U01-CMP-009, U01-CMP-014 |
| src/core/context-index/replace.ts | 76 | sim | U01-CMP-009 |
| src/core/context-index/store.ts | 157 | sim | U01-CMP-008, U01-CMP-009 |
| src/core/context-usage/breakdown.ts | 107 | sim | import atualizado para estimation/message-tokens.ts |
| src/core/context-usage/capture.ts | 184 | sim | limpo |
| src/core/context-usage/usage-map.ts | 67 | sim | U01-CMP-008, U01-CMP-014 |
| src/core/prompt-cache/cache-miss.ts | 54 | sim | limpo |
| src/core/prompt-cache/cache-stats.ts | 412 | sim | U01-CMP-012, U01-CMP-014, U01-CMP-019 |
| src/core/prompt-cache/cache-warmer.ts | 416 | sim | U01-CMP-012, U01-CMP-014 |
| src/core/prompt-cache/prefix-cache-guard.ts | 36 | sim | U01-CMP-014 |
| test/core/compaction/branch-summarization.test.ts | 316 | sim | TDD U01-CMP-004, U01-CMP-005 |
| test/core/compaction/branch-summary-extensions.test.ts | 58 | sim | limpo |
| test/core/compaction/compaction.test.ts | 693 | sim | U01-CMP-022 |
| test/core/compaction/layered/archive.test.ts | 121 | sim | TDD U01-CMP-001, U01-CMP-002, U01-CMP-009 |
| test/core/compaction/layered/context-history.test.ts | 293 | sim | U01-CMP-022 |
| test/core/compaction/layered/fold.test.ts | 144 | sim | U01-CMP-022 |
| test/core/compaction/microcompact-and-idle.test.ts | 773 | sim | TDD U01-CMP-021, U01-CMP-022 |
| test/core/compaction/observed-ceiling.test.ts | 157 | sim | U01-CMP-022 |
| test/core/compaction/post-compact.test.ts | 54 | sim | TDD U01-CMP-007 |
| test/core/compaction/pruning/head-tail-prune.test.ts | 22 | sim | TDD U01-CMP-009 |
| test/core/compaction/pruning/microcompact.test.ts | 244 | sim | TDD U01-CMP-011, U01-CMP-020, U01-CMP-022 |
| test/core/compaction/pruning/prune-tool-results.test.ts | 93 | sim | novo teste TDD U01-CMP-016 |
| test/core/compaction/summary/algorithmic-summary.test.ts | 321 | sim | TDD U01-CMP-009, U01-CMP-014 |
| test/core/compaction/summary/nested-call-file-operations.test.ts | 31 | sim | limpo |
| test/core/compaction/summary/summarization-input.test.ts | 171 | sim | TDD U01-CMP-017 |
| test/core/compaction/summary/summary-checkpoint.test.ts | 53 | sim | limpo |
| test/core/compaction/summary/summary-reasoning.test.ts | 326 | sim | U01-CMP-022 |
| test/core/compaction/summary/summary-recovery.test.ts | 401 | sim | TDD U01-CMP-003, U01-CMP-013, U01-CMP-018, U01-CMP-022 |
| test/core/compaction/triggers/auto-compact-breaker.test.ts | 209 | sim | U01-CMP-022 |
| test/core/compaction/triggers/idle.test.ts | 72 | sim | TDD U01-CMP-006 |
| test/core/compaction/triggers/precompute.test.ts | 308 | sim | TDD U01-CMP-015, U01-CMP-014 |
| test/core/compaction/triggers/session-limit.test.ts | 41 | sim | limpo |
| test/core/compaction/triggers/threshold.test.ts | 128 | sim | TDD U01-CMP-015 |
| test/core/context-index/context-index.test.ts | 200 | sim | TDD U01-CMP-008, U01-CMP-009 |
| test/core/context-usage/usage-map.test.ts | 28 | sim | TDD U01-CMP-008 |
| test/core/prompt-cache/cache-stats.test.ts | 362 | sim | limpo |
| test/core/prompt-cache/cache-warmer.test.ts | 506 | sim | TDD U01-CMP-012, U01-CMP-014 |

Total: 64 arquivos (37 fonte + 27 teste), todos lidos na íntegra (`sim`).

## Diário

- 2026-12-03: report created; reading starts with compaction.ts.
- 2026-12-03: read all of src/core/compaction/** (nothing edited yet). Baseline strict errors (old layout) in /tmp/cmp-strict.txt from `~/.local/state/nycode-epic/tsc-strict-3.txt`. Candidate findings: branch summary empty response persisted; branch token budget <=0 means unlimited; algorithmic summary + prune + archive snippet split surrogate pairs; idle timer delay overflow (>2^31-1); archive foldId path traversal; archive partial write reported as confirmed; skill name attribute not escaped (post-compact). Next: prompt-cache, context-usage, context-index, tests, then edits + split of compaction.ts.
- 2026-12-03 (retomada): estado em disco reconstruído. Existem 5 arquivos não rastreados da divisão parcial anterior de `compaction.ts`: `cut-point/{cut-point,projected-cut-point}.ts`, `estimation/{context-tokens,message-tokens}.ts`, `summary/llm-summary.ts` (nenhum arquivo rastreado foi alterado ainda). Lidos esses 5 arquivos + `compaction.ts`, `index.ts`, `observed-ceiling.ts`, `post-compact.ts`. Próximo: ler o restante de `src/core/compaction/**` em completo para validar achados candidatos e levantar novos.
- 2026-12-04 (retomada pós-merge `origin/main`): estado em disco reconstruído a partir de `a33b036f3` e `git diff a33b036f3`. A execução anterior já havia concluído a divisão de `compaction.ts` (1420 -> 495 linhas; `cut-point/{cut-point,projected-cut-point}.ts`, `estimation/{context-tokens,message-tokens}.ts`, `summary/llm-summary.ts`) e aplicado correções em 43 arquivos antes de morrer sem atualizar o relatório. O merge de `origin/main` trouxe em 15 arquivos: `prune-tool-results.ts` (novo, com import quebrado `../session-manager.ts` e erros de `noUncheckedIndexedAccess`), `redactSecrets`/`extractCompactInstructions` em `summary/summarization-input.ts`, `RequestFingerprintTracker`/`modelSwitchCacheLoss` em `prompt-cache/cache-stats.ts`, além de `excludeFromContext` em `estimation/message-tokens.ts` e `newLeafId: string | null` em `branch-summarization.ts`. Todos os 37 arquivos fonte próprios foram relidos na íntegra.
- 2026-12-04 (conclusão): leitura integral concluída dos 26 arquivos de teste preexistentes (total 63 + 1 novo teste = 64 arquivos). Auditoria completa de tipagem estrita (baseline real de 161 erros em `tsc-strict-3.txt` nos arquivos próprios + 9 erros e 2 imports quebrados trazidos pelo merge de `origin/main`), higiene (`any`, `!`, `@ts-*`, `TODO`), achados herdados e ripples externos. Aplicadas correções U01-CMP-016..022 em 6 fontes e 10 testes + criado `test/core/compaction/pruning/prune-tool-results.test.ts`; formatados os 17 arquivos alterados com Biome (`0` erros/avisos). Atualizado `packages/coding-agent/CHANGELOG.md` e finalizado este relatório.

## Achados

Resumo por severidade: **0 Crítica**, **6 Alta**, **13 Média**, **3 Baixa** (total: **22 achados**, todos `corrigido`; zero `aberto`, zero `suspeito`).

| ID | Sev | Categoria | Arquivo | Problema e correção | Status |
|---|---|---|---|---|---|
| U01-CMP-001 | Alta | Segurança | `src/core/compaction/layered/archive.ts` | `readArchive` e `materializeBlock` aceitavam `foldId` com traversal (`../`) e podiam seguir symlinks. Validado `SAFE_FOLD_ID_RE` (`^[a-zA-Z0-9._-]+$`) e aberto com `O_NOFOLLOW` / verificação `lstat` antes de materializar. | corrigido |
| U01-CMP-002 | Média | I/O / Confiabilidade | `src/core/compaction/layered/archive.ts` | `appendArchive` fazia uma única chamada `writeSync` e reportava sucesso em gravação parcial (`written < buf.length`) ou progresso zero. Passou a iterar até escrever todo o buffer e retornar `"unknown"` quando `writeSync` retorna `<= 0`. | corrigido |
| U01-CMP-003 | Média | Confiabilidade | `src/core/compaction/summary/summary-recovery.ts` | `compactWithCacheReuse` não verificava `signal.aborted \|\| response.stopReason === "aborted"` antes de lançar `CacheReuseSummaryError`, disparando fallback textual após cancelamento do usuário. Agora lança`Error` comum (sem fallback) em aborto. | corrigido |
| U01-CMP-004 | Alta | Funcional | `src/core/compaction/branch-summarization.ts` | Resposta vazia/em branco persistia apenas `BRANCH_SUMMARY_PREAMBLE`, e `signal.aborted` era ignorado quando `stopReason === "stop"`. Rejeita resumo vazio com erro explícito e trata `signal.aborted \|\| response.stopReason === "aborted"` como `{ aborted: true }`. | corrigido |
| U01-CMP-005 | Média | Funcional | `src/core/compaction/branch-summarization.ts` | `tokenBudget` não-positivo (`reserveTokens >= contextWindow`) era tratado como orçamento ilimitado em `prepareBranchEntries`. Passou a limitar `tokenBudget <= 0` para não acumular toda a branch sem cota. | corrigido |
| U01-CMP-006 | Média | Funcional | `src/core/compaction/triggers/idle.ts` | `idleMinutes > 35791` excedia o limite de 32 bits (`2_147_483_647` ms) de `setTimeout`, disparando compactação imediatamente em 1 ms. Encadeia saltos `MAX_TIMEOUT_MS` em `scheduleHop()` até atingir `scheduledAt`. | corrigido |
| U01-CMP-007 | Média | Segurança | `src/core/compaction/post-compact.ts` | `formatPostCompactAttachment` escapava atributos XML nos caminhos de arquivo, mas deixava `skill.name` sem escape em `<skill name="...">`. Aplicado `escapeXmlAttr` também ao nome da skill. | corrigido |
| U01-CMP-008 | Alta | Confiabilidade | `src/core/context-index/store.ts`, `src/core/context-usage/usage-map.ts` | `chunkText` entrava em loop infinito quando `max` era menor que um code point UTF-8 (ex.: emoji com `max=2`), e `usageMap` travava/retornava saída inválida com `scale`/`width` <= 0 ou não-finito; `ContextIndex.search` aceitava `limit <= 0`. Garantido avanço mínimo de 1 code point em `splitLineByBytes`, retorno `""` em `usageMap` e `[]` em `search` para `limit <= 0`. | corrigido |
| U01-CMP-009 | Média | Corretude / Unicode | `layered/archive.ts`, `pruning/head-tail-prune.ts`, `summary/algorithmic-summary.ts`, `summary/summarization-input.ts`, `context-index/{journal,replace,store}.ts` | Truncamentos por `.slice()` ou `Buffer.subarray()` partiam pares substitutos UTF-16 e sequências UTF-8 multibyte, gerando strings malformadas (`�` / lone surrogates). Padronizado uso de `sliceHead`/`sliceCodePointRange` e recuo de bytes de continuação UTF-8 (`0xc0 === 0x80`). | corrigido |
| U01-CMP-010 | Média | Funcional | `src/core/compaction/observed-ceiling.ts` | `recordObservedCeiling` aceitava valores `<= 0` ou não-finitos, podendo gravar teto inválido e bloquear compactação. Validado `Number.isFinite(tokens)` e `Math.floor(tokens) > 0`. | corrigido |
| U01-CMP-011 | Média | Funcional | `src/core/compaction/pruning/microcompact.ts`, `src/core/compaction/pruning/read-supersede-and-shake.ts` | `microcompactTrigger` produzia `pressureLine` negativo para `threshold <= 2000` (disparando pressão com 0 tokens), e `shouldPruneReads` não verificava `earliest === -1`. Corrigido cálculo de `pressureLine` e guarda `if (earliest === -1) return false`. | corrigido |
| U01-CMP-012 | Média | Funcional | `src/core/prompt-cache/cache-warmer.ts`, `src/core/prompt-cache/cache-stats.ts` | `lastPromptTokens` lia mensagens finais de assistente com `stopReason` `"error"`/`"aborted"` (uso zero), desativando warming por economia indisponível; `cache-stats.ts` aceitava `Date.parse(entry.timestamp) === NaN` em entradas `cache_warm`. Ignoradas mensagens `error`/`aborted` e timestamps não-finitos. | corrigido |
| U01-CMP-013 | Alta | Funcional | `src/core/compaction/summary/llm-summary.ts` | Parada por `length` com `output === 0` e prompt >= `contextWindow` não era escalada como `SummarizationOverflowError`, impedindo a recuperação por corte progressivo (`compactWithTrimRetry`). Detectada e lançada `SummarizationOverflowError`. | corrigido |
| U01-CMP-014 | Baixa | Tipagem estrita / Higiene | `src/core/compaction/**`, `src/core/prompt-cache/**`, `src/core/context-usage/**`, `src/core/context-index/**` | 114 erros de tipagem estrita no baseline em código-fonte (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), `Model<any>` em `precompute-host.ts`/`compaction.ts`/`llm-summary.ts`, checagem `"timestamp" in message` desnecessária em `prefix-cache-guard.ts`. Todos resolvidos via narrowing explícito, `Model<Api>` e spreads condicionais (ADR-0037). | corrigido |
| U01-CMP-015 | Média | Funcional | `src/core/compaction/triggers/threshold.ts`, `src/core/compaction/triggers/precompute.ts` | `limit <= 0` em `compactWhenOverLimit` e `threshold <= 0` (`window <= reserveTokens`) em `CompactionPrecompute.maybeStart` não saíam cedo. Adicionadas guardas explícitas `limit <= 0` e `threshold <= 0`. | corrigido |
| U01-CMP-016 | Alta | Funcional / Tipagem estrita | `src/core/compaction/prune-tool-results.ts` | Arquivo adicionado pelo merge de `origin/main` importava `../session-manager.ts` (inexistente pós-fase 1; correto `../session/session-manager.ts`), importava estimadores via re-export de `./compaction.ts`, continha 4 erros `noUncheckedIndexedAccess` e cast `as ToolResultMessage`. Corrigidos imports diretos e narrowing sem casts. | corrigido |
| U01-CMP-017 | Alta | Funcional / Tipagem estrita | `src/core/compaction/summary/summarization-input.ts` | `serializeConversation` passava `JSON.stringify(v)` direto a `redactSecrets(...)`: se um argumento tiver valor `undefined`, `JSON.stringify(undefined)` retorna `undefined` e derruba com `TypeError` em `redactSecrets`. Além disso, `extractCompactInstructions` tinha 4 erros `noUncheckedIndexedAccess` em grupos regex `fenceOpen[1][0]`/`heading[1]`/`heading[2]`. Aplicado `JSON.stringify(v) ?? "undefined"` e desestruturação com narrowing. | corrigido |
| U01-CMP-018 | Média | Segurança | `src/core/compaction/summary/summary-recovery.ts` | `compactWithCacheReuse` (caminho padrão de compactação) persistia `text` retornado pelo modelo sem chamar `redactSecrets(text)`, ao contrário dos irmãos `compact()` (`compaction.ts:477`) e `generateBranchSummary()` (`branch-summarization.ts:393`). Aplicado `redactSecrets(text)` antes de anexar listas de arquivos. | corrigido |
| U01-CMP-019 | Média | Tipagem estrita | `src/core/prompt-cache/cache-stats.ts` | `RequestFingerprintTracker.record` (do merge de `origin/main`) atribuía `{ previous: last, current }` com `last: RequestFingerprint \| undefined`, violando`exactOptionalPropertyTypes` (TS2375) em `RequestFingerprintPair`. Corrigido com spread condicional`...(last !== undefined ? { previous: last } : {})`. | corrigido |
| U01-CMP-020 | Baixa | Funcional | `src/core/compaction/pruning/microcompact.ts` | `lastProviderRequestAt` retornava `new Date(entry.timestamp).getTime()` em entradas `usage` sem checar `Number.isFinite`: um timestamp inválido retornava `NaN` e silenciava microcompact por ociosidade mesmo havendo entrada válida anterior. Passou a usar `Date.parse` com guarda `Number.isFinite`. | corrigido |
| U01-CMP-021 | Baixa | Funcional / Unicode | `src/core/compaction/summary/llm-summary.ts` | `truncateLlmToolResults` exibia `text.length - maxChars` em vez de `text.length - head.length` após `const head = sliceHead(text, maxChars)`, gerando contagem off-by-one quando `sliceHead` recua em par substituto UTF-16 (diferente de `summarization-input.ts:226-228`). Corrigido para `text.length - head.length`. | corrigido |
| U01-CMP-022 | Média | Tipagem estrita / Higiene | `test/core/compaction/{compaction,microcompact-and-idle,observed-ceiling}.test.ts`, `summary/{summary-reasoning,summary-recovery}.test.ts`, `layered/{fold,context-history}.test.ts`, `pruning/microcompact.test.ts`, `triggers/auto-compact-breaker.test.ts` | Removidos 3 `as any` (`compaction.test.ts`), 47 erros baseline de tipagem estrita em testes (`noUncheckedIndexedAccess` em `summary-reasoning.test.ts` e `compaction.test.ts`, `exactOptionalPropertyTypes` em `microcompact-and-idle.test.ts`), todas as asserções `!` e casts desnecessários. | corrigido |

## TDD

Como vigora a **OWNER RULE** (nenhum teste executado nesta sessão), abaixo está o teste e a falha vermelha exata esperada sem a correção correspondente:

- **U01-CMP-001** (`test/core/compaction/layered/archive.test.ts`):
  - `rejects path-traversal foldId in readArchive and materializeBlock (U01-CMP-001)`: sem a correção, `materializeBlock` grava fora de `dir` ou não lança erro para `foldId: "../escape"`, falhando `expect(...).toThrow()`.
  - `refuses to follow symlinks in materializeBlock (U01-CMP-001)`: sem `O_NOFOLLOW`/verificação de symlink, sobrescreve o alvo do symlink em vez de lançar erro.
- **U01-CMP-002** (`test/core/compaction/layered/archive.test.ts`):
  - `loops on short writeSync and reports unknown when writeSync makes no progress (U01-CMP-002)`: sem loop, o arquivo fica truncado na primeira metade (falha `expect(readArchive(file)).toHaveLength(1)`) e `writeSync` retornando `0` devolve `"ok"` em vez de `"unknown"`.
- **U01-CMP-003** (`test/core/compaction/summary/summary-recovery.test.ts`):
  - `does not trigger textual fallback when aborted by signal or stopReason (U01-CMP-003)`: sem a guarda de aborto, rejeita com instância de `CacheReuseSummaryError`, falhando `expect(runSignal).rejects.not.toBeInstanceOf(CacheReuseSummaryError)`.
- **U01-CMP-004** (`test/core/compaction/branch-summarization.test.ts`):
  - `rejects empty or whitespace-only branch summaries instead of persisting preamble (U01-CMP-004)`: sem a correção, retorna `{ summary: BRANCH_SUMMARY_PREAMBLE, ... }` sem campo `error`, falhando `expect(result.error).toContain("empty summary")`.
  - `returns aborted when signal is aborted even if response stopReason is stop (U01-CMP-004)`: sem checar `signal.aborted`, retorna `{ summary: ... }` em vez de `{ aborted: true }`.
- **U01-CMP-005** (`test/core/compaction/branch-summarization.test.ts`):
  - `clamps non-positive tokenBudget instead of treating reserveTokens >= contextWindow as unlimited (U01-CMP-005)`: sem o clamp, todas as mensagens são incluídas em `messages`, falhando `expect(result.messages).toHaveLength(0)`.
- **U01-CMP-006** (`test/core/compaction/triggers/idle.test.ts`):
  - `chains timers instead of overflowing 32-bit setTimeout delay when idleMinutes > 35791 (U01-CMP-006)`: sem saltos `MAX_TIMEOUT_MS`, `firstTimer.delayMs` recebe `2_400_000_000 > 2_147_483_647`, falhando `expect(firstTimer.delayMs).toBeLessThanOrEqual(MAX_TIMEOUT_MS)`.
- **U01-CMP-007** (`test/core/compaction/post-compact.test.ts`):
  - `escapes XML attribute special characters in both restored file paths and skill names (U01-CMP-007)`: sem `escapeXmlAttr`, o atributo `<skill name="...">` mantém `"` e `<` literais, falhando `expect(text).toContain('&quot;')`.
- **U01-CMP-008** (`test/core/context-index/context-index.test.ts`, `test/core/context-usage/usage-map.test.ts`):
  - `terminates when max is smaller than a code point and never splits UTF-16 surrogate pairs`: sem `splitLineByBytes`, `chunkText("😀a", 2)` entra em loop infinito (timeout do teste).
  - `returns an empty map without hanging when scale or width is non-positive or non-finite`: sem validação de `scale`/`width`, `usageMap(sample, 0, 40)` entra em loop/lança `RangeError` em `repeat()`, falhando `expect(...).toBe("")`.
- **U01-CMP-009** (`archive.test.ts`, `head-tail-prune.test.ts`, `algorithmic-summary.test.ts`, `context-index.test.ts`):
  - Testes de preservação de surrogate pairs / fronteiras UTF-8 falham em `expect(...isWellFormed()).toBe(true)` ou `expect(...).not.toContain("�")` com `.slice()` / `Buffer.subarray()` crus.
- **U01-CMP-011** (`test/core/compaction/pruning/microcompact.test.ts`):
  - `does not trigger pressure at zero tokens when threshold is smaller than the fixed margin`: sem a correção, `pressureLine` fica `-1000` e `contextTokens: 0` retorna `{ kind: "pressure" }` em vez de `"none"`.
- **U01-CMP-012** (`test/core/prompt-cache/cache-warmer.test.ts`):
  - `skips trailing error and aborted assistant entries when reading last prompt tokens`: sem pular `error`/`aborted`, `lastPromptTokens` retorna `0` e `warmer.status.state` fica `"inactive"` (`cache economics unavailable`) em vez de `"scheduled"`.
- **U01-CMP-013** (`test/core/compaction/summary/summary-recovery.test.ts`):
  - `escalates length-stop overflow with zero output and full context window as SummarizationOverflowError (U01-CMP-013)`: sem a escalação, rejeita com `Error` genérico, falhando `rejects.toBeInstanceOf(SummarizationOverflowError)`.
- **U01-CMP-015** (`test/core/compaction/triggers/threshold.test.ts`, `test/core/compaction/triggers/precompute.test.ts`):
  - `exits early on a zero limit / negative limit (U01-CMP-015)`: sem `limit <= 0`, lê `getTokens()` e invoca `compact()`, falhando `expect(compact).not.toHaveBeenCalled()`.
  - `does not start with a non-positive threshold (U01-CMP-015)`: sem `threshold <= 0`, `maybeStart` retorna `true` e agenda execução.
- **U01-CMP-016** (`test/core/compaction/pruning/prune-tool-results.test.ts`):
  - `clears stale large non-error tool results, preserves errors and recent turns, and includes fullOutputPath`: sem a correção de import, o carregamento do módulo falha com `ERR_MODULE_NOT_FOUND` para `../session-manager.ts`.
- **U01-CMP-017** (`test/core/compaction/summary/summarization-input.test.ts`):
  - `handles undefined tool-call argument values without crashing and redacts defined secrets (U01-CMP-017)`: sem `?? "undefined"`, `redactSecrets(undefined)` lança `TypeError: Cannot read properties of undefined (reading 'includes')`.
  - `ignores headings inside fenced code blocks and captures ## Compact Instructions outside fences`: valida comportamento preservado após narrowing dos grupos regex.
- **U01-CMP-018** (`test/core/compaction/summary/summary-recovery.test.ts`):
  - `redacts echoed secrets from the persisted summary (U01-CMP-018)`: sem `redactSecrets(text)`, `result.summary` contém `"AKIAIOSFODNN7EXAMPLE"` e `"eyJhbGciOiJIUzI1NiJ9.secret.sig"`, falhando `expect(result.summary).not.toContain(...)`.
- **U01-CMP-020** (`test/core/compaction/pruning/microcompact.test.ts`):
  - `skips usage entries with invalid timestamps instead of returning NaN (U01-CMP-020)`: sem `Number.isFinite(ts)`, `lastProviderRequestAt` retorna `NaN`, `idleMs > cacheTtlMs` vira `false` e `microcompactTrigger` retorna `{ kind: "none" }` em vez de `{ kind: "idle", idleMs: 300_001 }`.
- **U01-CMP-021** (`test/core/compaction/microcompact-and-idle.test.ts`):
  - `reports exact omitted chars when retry truncation steps back at a UTF-16 surrogate pair (U01-CMP-021)`: sem `text.length - head.length`, o prompt de retry contém `"[... 101 chars omitted]"` em vez de `"[... 102 chars omitted]"`.

## Estrutura

Antes da revisão (baseline):
- Violação de tamanho: `packages/coding-agent/src/core/compaction/compaction.ts` tinha **1420 linhas** (limite: 800 linhas por arquivo).
- Diretórios dentro do limite de <= 7 arquivos diretos por diretório.

Depois da revisão:
- **0 violações de tamanho**: maior arquivo fonte = `src/core/compaction/compaction.ts` (**495 linhas**) e `src/core/compaction/summary/llm-summary.ts` (**486 linhas**); maior arquivo de teste = `test/core/compaction/microcompact-and-idle.test.ts` (**773 linhas**) e `test/core/compaction/compaction.test.ts` (**693 linhas**). Todos os 64 arquivos têm <= 800 linhas.
- **0 violações de densidade de diretório** (todos <= 7 arquivos de código diretos):
  - `src/core/compaction/` (6), `cut-point/` (2), `estimation/` (2), `layered/` (3), `pruning/` (3), `summary/` (5), `triggers/` (6)
  - `src/core/context-index/` (3), `src/core/context-usage/` (3), `src/core/prompt-cache/` (4)
  - `test/core/compaction/` (6), `layered/` (3), `pruning/` (3), `summary/` (6), `triggers/` (5), `context-index/` (1), `context-usage/` (1), `prompt-cache/` (2)

## Mapa de renomeações

Divisão de `src/core/compaction/compaction.ts` (1420 -> 495 linhas) por responsabilidade coesa:

- `src/core/compaction/compaction.ts` -> extraiu cálculo de cut-point em `src/core/compaction/cut-point/cut-point.ts` (166 linhas) e `src/core/compaction/cut-point/projected-cut-point.ts` (96 linhas).
- `src/core/compaction/compaction.ts` -> extraiu estimativa de tokens em `src/core/compaction/estimation/context-tokens.ts` (161 linhas) e `src/core/compaction/estimation/message-tokens.ts` (78 linhas).
- `src/core/compaction/compaction.ts` -> extraiu sumarização via LLM, prompts e retry/overflow em `src/core/compaction/summary/llm-summary.ts` (486 linhas).
- `src/core/compaction/index.ts` re-exporta os novos submódulos; 3 re-exports marcados com `// epic-integration:` permanecem em `src/core/compaction/compaction.ts:38-43` para os 3 importadores fora do escopo (listados em "Ripples fora do escopo").
- Nenhum arquivo preexistente foi renomeado ou movido fora desse split.

## Tipagem estrita

- **Baseline** (`~/.local/state/nycode-epic/tsc-strict-3.txt`, layout pré-fase 1 mapeado para os arquivos da lane): **161 erros** (114 em código-fonte: `compaction.ts` 43, `microcompact.ts` 28, `read-supersede-and-shake.ts` 16, `branch-summarization.ts` 8, `idle.ts` 5, `cache-warmer.ts` 3, `post-compact.ts` 3, `precompute.ts` 3, `summary-recovery.ts` 3, `cache-stats.ts` 1, `head-tail-prune.ts` 1; e 47 em testes: `precompute.test.ts` 14, `summary-reasoning.test.ts` 10, `summary-recovery.test.ts` 7, `cache-warmer.test.ts` 6, `compaction.test.ts` 5, `microcompact.test.ts` 3, `microcompact-and-idle.test.ts` 1, `algorithmic-summary.test.ts` 1).
- **Novos erros trazidos pelo merge `origin/main`**: **9 erros** de tipagem estrita (`prune-tool-results.ts` 4, `summarization-input.ts` 4, `cache-stats.ts` 1) + **2 imports quebrados/indiretos** em `prune-tool-results.ts`.
- **Estado final esperado**: **0 erros** nos 64 arquivos próprios, sem nenhum `any`, `@ts-ignore`, `@ts-expect-error` ou `!`.
- **Escolhas ADR-0037 (`exactOptionalPropertyTypes`) por tipo**:
  - `SimpleStreamOptions` (`llm-summary.ts` `createSummarizationOptions`, `branch-summarization.ts`, `summary-recovery.ts`): mantido contrato estrito (`x?: T`) usando spreads condicionais `...(v === undefined ? {} : { x: v })` para nunca sobrescrever defaults do provider com `undefined`.
  - `CompactionDetails`, `CompactionResult`, `CompactionPreparation`, `IdleCompactionState`, `AlgorithmicSummaryOptions`, `PromptCacheSummary`, `RequestFingerprintPair` (`cache-stats.ts:157`): mantidos estritos (`x?: T`) com spreads condicionais, pois são tipos de contrato público/serializados ou inspecionados por presença de chave.
  - Campos privados/callbacks mutáveis internos (`IdleCompactionController.timer`/`scheduledAt`, `CompactionPrecompute.controller`, `CacheWarmer.run`/`onWarmed`/`onIdleStopped`, `ActiveRun.timer`, `SummarizationRun` campos internos de `llm-summary.ts`): ampliados para `T | undefined` conforme ADR-0037, pois são internos e todo leitor trata `undefined` como ausente.
  - Acessos indexados (`noUncheckedIndexedAccess`): substituídos por iteração direta (`for..of`, `.toReversed()`), `.at(-1)` ou guarda explícita (`const item = arr[i]; if (!item) ...`).

## Testes

- **OWNER RULE**: nenhum teste executado pela lane; todos os testes serão executados pelo orquestrador.
- **Formatação/Lint**: executado `biome check --write` apenas nos 17 arquivos criados/alterados nesta retomada (`Checked 17 files in 602ms. No fixes applied.`).
- **Testes adicionados/atualizados nesta lane** (checkpoint `a33b036f3` + retomada):
  - Novos: `test/core/compaction/layered/archive.test.ts`, `test/core/compaction/post-compact.test.ts`, `test/core/compaction/pruning/head-tail-prune.test.ts`, `test/core/compaction/pruning/prune-tool-results.test.ts`, `test/core/compaction/triggers/idle.test.ts`, `test/core/context-usage/usage-map.test.ts`.
  - Atualizados com casos TDD e tipagem estrita: `branch-summarization.test.ts`, `compaction.test.ts`, `layered/context-history.test.ts`, `layered/fold.test.ts`, `microcompact-and-idle.test.ts`, `observed-ceiling.test.ts`, `pruning/microcompact.test.ts`, `summary/algorithmic-summary.test.ts`, `summary/summarization-input.test.ts`, `summary/summary-reasoning.test.ts`, `summary/summary-recovery.test.ts`, `triggers/auto-compact-breaker.test.ts`, `triggers/precompute.test.ts`, `triggers/threshold.test.ts`, `context-index/context-index.test.ts`, `prompt-cache/cache-warmer.test.ts`.

## Achados herdados

Validação contra `docs/audits/plano-remediacao-2026-11-27.md`:

- **S01R0-004** (`src/core/compaction/branch-summarization.ts:144-169`, coleta de branch até ancestral comum): **corrigido de fato**. Evidência em código: `collectEntriesForBranchSummary` calcula `commonAncestorId` via conjunto de ancestrais do alvo e interrompe a subida em `commonAncestorId`, tratando corretamente `newLeafId === null` e entradas ausentes; coberto em `test/core/compaction/branch-summarization.test.ts` (cenários de ancestral comum, ramificação paralela e `newLeafId: null`).
- **S01F-001**: **falsificado** (confirmado no plano de remediação; nenhuma regressão encontrada nos arquivos da lane).

## Ripples fora do escopo

4 arquivos fora do escopo da lane precisam de ajuste posterior na integração do épico:

1. `packages/coding-agent/src/core/bug-report/bug-report.ts:9` — importa `completeSummarization, estimateTokens, getSummarizationFailure` de `../compaction/compaction.ts` (atualmente atendido pelos re-exports `// epic-integration:` em `compaction.ts:38-43`; mover para `../compaction/estimation/message-tokens.ts` e `../compaction/summary/llm-summary.ts` antes de remover os re-exports).
2. `packages/coding-agent/test/core/experimental-features.test.ts:13` — importa `estimateAnchoredContextTokens, estimateProjectedContextTokens` de `../../src/core/compaction/compaction.ts` (mover para `../../src/core/compaction/estimation/context-tokens.ts`).
3. `packages/coding-agent/test/core/audit-regressions/security-and-io-hardening.test.ts:30` — importa `estimateTokens` de `../../../src/core/compaction/compaction.ts` (mover para `../../../src/core/compaction/estimation/message-tokens.ts`).
4. `packages/coding-agent/test/compaction-prune-tool-results.test.ts:11` (adicionado pelo merge `origin/main` fora de `test/core/compaction/**`) — importa `type { SessionEntry } from "../src/core/session-manager.ts"`, caminho quebrado pós-fase 1 (deve apontar para `../src/core/session/session-manager.ts`).

## Linhas de CHANGELOG

Adicionadas sob `## [Unreleased]` -> `### Fixed` em `packages/coding-agent/CHANGELOG.md`:

- Layered compaction archive rejects path-traversal `foldId` values and refuses symlinks when reading or materializing blocks, and loops on short writes instead of truncating archive records (U01-CMP-001, U01-CMP-002)
- Aborting cache-reuse compaction no longer falls back to a second textual summarization request (U01-CMP-003)
- Branch summarization rejects empty or whitespace-only summaries instead of persisting a bare preamble, respects aborted signals even on `stop`, and clamps non-positive token budgets (U01-CMP-004, U01-CMP-005)
- Idle compaction chains `setTimeout` hops when `idleMinutes` exceeds the 32-bit timer limit instead of firing early (U01-CMP-006)
- Post-compaction restored skill names escape XML attribute special characters in `<skill name="...">` blocks (U01-CMP-007)
- Context-index chunking and `/context` usage map no longer hang on multi-byte code points or non-positive scale/width, and text truncation across compaction and context indexing preserves valid UTF-16 surrogate pairs and UTF-8 boundaries (U01-CMP-008, U01-CMP-009)
- Compaction summarization escalates zero-output full-window `length` stops as context overflow so trim-retry recovery can run (U01-CMP-013)
- Serializing conversations for compaction no longer crashes on tool-call arguments with `undefined` values (U01-CMP-017)
- Cache-reuse compaction redacts echoed secrets before persisting the summary, matching textual and branch summarization (U01-CMP-018)

## Candidatos a teste de propriedade

`fast-check` (`4.11.0`) já está instalado em `packages/coding-agent/package.json`. Candidatos puros com invariantes fortes na lane:

- `redactSecrets(text)` (`src/core/compaction/summary/summarization-input.ts`): idempotência (`redactSecrets(redactSecrets(s)) === redactSecrets(s)`), preservação de `isWellFormed()`, ausência de tokens secretos gerados após redação.
- `extractCompactInstructions(files)` (`src/core/compaction/summary/summarization-input.ts`): resultado nunca excede `MAX_COMPACT_INSTRUCTIONS_CHARS`, preserva `isWellFormed()`, e cabeçalhos dentro de cercas `` ``` `` / `~~~` nunca iniciam nem encerram captura.
- `extractSummaryCheckpoint(text, headings)` (`src/core/compaction/summary/summary-checkpoint.ts`): idempotência quando o texto já começa em um cabeçalho válido e ausência de exceção para qualquer string arbitrária (incluindo chaves de `Object.prototype`).
- `chunkText(text, max)` (`src/core/context-index/store.ts`): sempre termina para qualquer `max` (inclusive `<= 0`, `NaN`, `1`), todo chunk é `isWellFormed()`, e concatenação das partes preserva todos os caracteres não-`
`.
- `pruneText(text, maxChars)` (`src/core/compaction/pruning/head-tail-prune.ts`) e `sliceCodePointRange` (`src/core/compaction/layered/archive.ts`): saída sempre `isWellFormed()` e comprimento limitado.
- `usageMap(categories, scale, width)` (`src/core/context-usage/usage-map.ts`): sempre termina para quaisquer números (incluindo `0`, negativos, `NaN`, `Infinity`), retorna `""` quando inválido e exatamente `Math.floor(width)` caracteres quando válido.

## O que não foi feito e por quê

- **Execução de testes, `tsc`, `npm run check`, `npm run build`, cobertura e `structure.py`**: omitidos por exigência explícita da **OWNER RULE** do contrato da lane (execução centralizada no orquestrador).
- **Correção dos 4 ripples fora do escopo** (especialmente `test/compaction-prune-tool-results.test.ts:11` e os 3 importadores dos re-exports `// epic-integration:` de `compaction.ts`): arquivos pertencem a outras lanes/integração e não podem ser editados por `U01-CMP`.
- **Testes de propriedade com `fast-check`**: registrados em "Candidatos a teste de propriedade" para priorização pós-validação do orquestrador, sem adicionar suítes longas não verificáveis sob OWNER RULE.
