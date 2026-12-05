# U08-P4a: packages/durable, harness raiz + conversation-view + documents (testes: harness raiz + conversation-view + documents + telemetry)

Lane P4a. Prefixo dos achados: U08-P4a. O brief autorizou tsc e vitest focado nesta lane (exceção à regra do dono).

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| src/harness/context.ts | 383 | sim | nenhum |
| src/harness/harness.ts | 631 | sim | nenhum (ver falsificados) |
| src/harness/settings.ts | 240 | sim | nenhum |
| src/harness/submissions.ts | 321 | sim | U08-P4a-002 |
| src/harness/telemetry.ts | 143 | sim | nenhum |
| src/harness/types.ts | 772 | sim | nenhum |
| src/harness/util.ts | 86 | sim | nenhum |
| src/harness/conversation-view/transcript.ts | 286 | sim | U08-P4a-005 |
| src/harness/conversation-view/view.ts | 406 | sim | nenhum |
| src/harness/documents/agent.ts | 390 | sim | U08-P4a-003 |
| src/harness/documents/inbox.ts | 202 | sim | nenhum |
| src/harness/documents/live.ts | 477 | sim | nenhum |
| src/harness/documents/provider.ts | 44 | sim | U08-P4a-005 |
| src/harness/documents/usage.ts | 75 | sim | nenhum |
| test/harness/conversations.test.ts | 477 | sim | U08-P4a-004 |
| test/harness/host-inputs.test.ts | 125 | sim | nenhum |
| test/harness/inspect.test.ts | 162 | sim | nenhum |
| test/harness/lifecycle.test.ts | 713 | sim | nenhum |
| test/harness/read-only.test.ts | 184 | sim | nenhum |
| test/harness/reports.test.ts | 229 | sim | nenhum |
| test/harness/conversation-view/observers.test.ts | 595 | sim | nenhum |
| test/harness/conversation-view/transcript.test.ts | 358 | sim | nenhum |
| test/harness/conversation-view/view-run.test.ts | 619 | sim | nenhum |
| test/harness/conversation-view/view.test.ts | 606 | sim | nenhum |
| test/harness/documents/live-deltas.test.ts | 481 | sim | nenhum |
| test/harness/documents/run-failure.test.ts | 164 | sim | nenhum |
| test/harness/telemetry/options.test.ts | 24 | sim | nenhum (`@ts-expect-error` justificado: teste de falha de compilação) |
| test/harness/telemetry/events-and-reports.test.ts | 579 | sim | U08-P4a-001 |
| test/harness/telemetry/spans-and-traces.test.ts | 508 | sim | U08-P4a-001, U08-P4a-004 |
| test/harness/telemetry/telemetry-test-support.ts | 27 | sim | U08-P4a-001 |

## Diário

- 2026-12-04: relatório criado.
- 2026-12-04 (2): baseline verde: 86 arquivos, 1042 testes (test/harness inteiro). Lidos INTEGRALMENTE todos os 14 fontes e 16 arquivos de teste do escopo.
- 2026-12-04 (3): strict antes: 8 erros nos meus caminhos (6 em submissions.ts, 1 em conversations.test.ts, 1 em spans-and-traces.test.ts); plain tsc já era zero. Movidos os 3 arquivos de test/harness/telemetry/telemetry/ para telemetry/ (apply-move-map, 11 literais reescritos, 0 BROKEN/CHECK/REVIEW; audit-path-literal-rewrites: 0 CHANGED). Corrigidos os 8 erros strict. Removidos casts desnecessários de agent.ts. Comentários de prova em provider.ts e transcript.ts.
- 2026-12-04 (4): verificação final: plain tsc 0, strict tsc 0 nos meus caminhos; biome limpo; vitest test/harness inteiro 1042/1042 verde; cobertura das fontes alteradas 92-100% linhas. Relatório completo.

## Achados

| Id | Sev. | Arquivo | Defeito | Estado |
| --- | --- | --- | --- | --- |
| U08-P4a-001 | baixa (estrutura) | test/harness/telemetry/telemetry/ | Aninhamento duplo acidental `telemetry/telemetry`: 3 dos 4 arquivos de teste de telemetria um nível abaixo do diretório que os nomeia | corrigido: movidos para `test/harness/telemetry/` (4 arquivos diretos; ferramenta compartilhada, nenhuma referência fora) |
| U08-P4a-002 | baixa (tipagem) | src/harness/submissions.ts:240-245 | 6 erros de `exactOptionalPropertyTypes`: `requestId`/`trace`/`notify` entravam no registro com `undefined` explícito; o registro persistido não tem chave com valor undefined | corrigido: espalhamento condicional (ADR-0037: objeto serializado, sem alargar tipo público) |
| U08-P4a-003 | baixa (higiene) | src/harness/documents/agent.ts:347,361 | Casts `(filter as { remove: string[] })` e `(stored as { add?... })` desnecessários: `Array.isArray` já estreita a união | corrigido: casts removidos; tsc plain e strict confirmam o estreitamento |
| U08-P4a-004 | baixa (tipagem) | test/harness/conversations.test.ts:348, test/harness/telemetry/spans-and-traces.test.ts:171 | 2 erros strict em testes que passam `undefined` explícito de propósito (`model: undefined`, `trace: undefined`) | corrigido: `withUndefinedKey` de test/support/undefined-key.ts (mesmo padrão da lane P2); semântica do teste preservada — a chave continua presente com valor undefined em runtime |
| U08-P4a-005 | baixa (prova) | src/harness/documents/provider.ts:42, src/harness/conversation-view/transcript.ts:256 | `!` sem prova visível: `providerSessionsByRuntime.get(runtime)!` (invariante não-local) e `this.#last!` | corrigido: comentário de uma linha com a prova em cada um |

### Falsificados e justificados (sem achado)

- `harness.ts:245` `snapshot as RegistrySnapshot<Tool>`: fronteira de apagamento de genérico — o scheduler é não-tipado por desenho e a resolução do agente é tipada; o cast é a costura documentada do tipo, não silenciamento de erro.
- `view.ts:365` `appended as unknown as JsonValue[]`: `EntryRecord` não é atribuível a `JsonValue` pela limitação conhecida do TS (tipo sem assinatura de índice implícita); os registros são JSON por construção.
- `!` de índice garantido (`context.ts` busca binária e ordenação de tool results, `live.ts`, `transcript.ts`, `view.ts`, `inbox.ts`): invariante de laço local e óbvio; mesmo padrão que as outras lanes do durable deixaram em `model-requests/compaction.ts` e `assign-json.ts`. Mantidos por consistência da casa.
- Casts na fronteira JSON de submissions/inbox/agent (`copyJson` devolve `JsonValue`): necessários e no limite de confiança tipado da API do host.
- `types.ts` `any` em `ToolArgs`/`IsAny`: truque de tipagem deliberado e documentado no bloco de doc; não é `: any` de parâmetro nem `as any`.
- Risco de dados não validados em `write` de submission (`entry` vira JSON sem validação de forma): a API do host é tipada; `checkInputEntry` valida o que é contrato (`kind` fora de `nycode.`). Decisão de desenho, não defeito.
- `submissions.ts` admissão duplicada (`requestId`) que reporta `done` para uma submission `unanswered`: semântica documentada no schema de telemetria ("stale writes report done"), intencional.
- `endRun`, `applyBoundary`, `ConversationTranscript.#cover/#subtract`: lidos contra casos de borda (janela vazia com `before` passado, gap dentro de gap, reset em fila); testes de comportamento existentes cobrem cada ramo e passam.
- Nenhum teste com `.skip`/`.only`, relógio real dependente de resultado (os `setTimeout` de 120-150 ms ordenam eventos, como na lane P2), nem `any`/`@ts-ignore` injustificado nos meus arquivos.

## TDD

Nenhum bug de comportamento encontrado: todos os achados são de tipagem, estrutura ou higiene, sem mudança de comportamento observável — não há vermelho/verde a observar. As correções strict foram verificadas por tsc (8→0) e os testes existentes confirmam que o comportamento se preservou (1042/1042 antes e depois).

## Estrutura

| Pasta | Antes | Depois |
| --- | --- | --- |
| test/harness/telemetry | 1 arquivo direto + subpasta `telemetry/` com 3 | 4 arquivos diretos, sem subpasta |

Antes: zero violações de estrutura nos meus caminhos além do aninhamento (nenhum arquivo >800 linhas; src/harness com exatamente 7 diretos). Depois: o scan de estrutura não imprime nada para os meus caminhos. `check-path-fragments.py`: 0 STALE nos dois lados.

## Mapa de renomeações

- `packages/durable/test/harness/telemetry/telemetry/events-and-reports.test.ts` -> `packages/durable/test/harness/telemetry/events-and-reports.test.ts`
- `packages/durable/test/harness/telemetry/telemetry/spans-and-traces.test.ts` -> `packages/durable/test/harness/telemetry/spans-and-traces.test.ts`
- `packages/durable/test/harness/telemetry/telemetry/telemetry-test-support.ts` -> `packages/durable/test/harness/telemetry/telemetry-test-support.ts`

Nenhuma menção fora dos arquivos movidos (busca pelo nome do diretório e dos arquivos no repo inteiro, incluindo knip.json, package.json, scripts/, .dependency-cruiser.cjs): zero ripples.

## Tipagem estrita

Erros antes: 8 (6 submissions.ts, 2 testes). Depois: 0 — medido com o comando strict completo filtrado aos meus caminhos. Plain tsc: 0 antes e depois.

| Tipo | Escolha | Razão |
| --- | --- | --- |
| campos do registro de submission (`requestId`, `trace`, `notify`) | espalhamento condicional | objeto persistido/serializado (ADR-0037): nunca se alarga tipo de contrato |
| testes com `undefined` deliberado | `withUndefinedKey` (helper existente de test/support) | o teste existe para o runtime tolerar `undefined` vindo de JS; o tipo continua proibindo no literal |

## Testes

- Baseline (antes de qualquer edição): test/harness inteiro, 86 arquivos, 1042 testes, 0 falhas.
- Depois da última edição: test/harness inteiro, 1042/1042 verdes (15 arquivos e 159 testes nos caminhos próprios, todos verdes).
- Cobertura dos fontes alterados (medida com a suíte test/harness inteira): submissions.ts 100% linhas, agent.ts 100%, transcript.ts 96,2%, provider.ts 92,3% — todos acima de 80%.

## Achados herdados (plano-remediacao-2026-11-27.md)

Nenhum: as 8 linhas do plano que citam packages/durable nomeiam `partial-changes.ts`, `images/fit.ts` e `test/harness-registry-reader.test.ts`, todos fora dos meus caminhos.

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

fast-check resolve a partir de packages/durable. Candidato: `ConversationTranscript` (transcript.ts) — mesclas de janelas aleatórias (entradas com buracos de ID, janelas sobrepostas/ordenadas fora de ordem) nunca produzem gaps sobrepostos nem itens fora de ordem de ID, e `fillGap` repetido converge para zero gaps. Não escrito (escopo e orçamento; a lógica atual é coberta por testes comportamentais dirigidos).

## Linhas de CHANGELOG

Nenhuma: as correções não mudam comportamento observável (tipagem strict, higiene de casts, layout de testes, comentários).

## O que não foi feito

- Nenhuma divisão de arquivo foi necessária (todos abaixo de 800 linhas; src/harness no limite exato de 7 arquivos diretos — qualquer acréscimo futuro exige subpasta).
- Teste de propriedade do ConversationTranscript: candidato registrado, não escrito.
- `harness.usage()` lê cada conversa em seu próprio ponto (documentado no código: "totals only grow"); sem ação.
