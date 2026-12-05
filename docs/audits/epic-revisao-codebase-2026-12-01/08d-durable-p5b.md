# U08-P5b: packages/durable, fontes raiz + definitions + testes raiz/session-documents/support/fixtures/setup + test-workers

Lane P5b. Prefixo dos achados: U08-P5b. O brief autorizou tsc raiz e vitest focado nesta lane (exceção à regra do dono).

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| src/index.ts | 270 | sim | nenhum |
| src/types.ts | 744 | sim | nenhum |
| src/session-types.ts | 386 | sim | nenhum |
| src/truncate.ts | 179 | sim | nenhum |
| src/errors.ts | 83 | sim | nenhum |
| src/timers.ts | 79→80 | sim | U08-P5b-003 |
| src/ids.ts | 36 | sim | nenhum |
| src/definitions/signals.ts | 319 | sim | nenhum |
| src/definitions/documents.ts | 205→208 | sim | U08-P5b-004 |
| src/definitions/document-types.ts | 101 | sim | nenhum |
| src/definitions/entries.ts | 35 | sim | nenhum |
| src/definitions/tasks.ts | 22 | sim | nenhum |
| test/spec-usage.test.ts | 649 | sim | U08-P5b-001, U08-P5b-002 |
| test/types.test.ts | 346 | sim | nenhum |
| test/truncate.test.ts | 116 | sim | nenhum |
| test/session/documents/forks.test.ts | 721 | sim | nenhum |
| test/session/documents/transactions.test.ts | 670 | sim | nenhum |
| test/session/documents/retention.test.ts | 612 | sim | nenhum |
| test/session/documents/checkpoints-migrations/checkpoints-and-snapshots.test.ts | 459 | sim | nenhum |
| test/session/documents/checkpoints-migrations/migrations-and-tracker-cache.test.ts | 420 | sim | nenhum |
| test/session/documents/watches/lifecycle-and-retention.test.ts | 454 | sim | U08-P5b-005 |
| test/session/documents/watches/delivery-and-folding.test.ts | 362 | sim | U08-P5b-005 |
| test/session/documents/definitions.test.ts | 202 | sim | nenhum |
| test/session/documents/watches/watches-test-support.ts | 50→39 | sim | U08-P5b-005 |
| test/session/documents/checkpoints-migrations/checkpoints-migrations-test-support.ts | 10 | sim | nenhum |
| test/support/session-support.ts | 286 | sim | nenhum |
| test/support/harness-support.ts | 163 | sim | nenhum |
| test/support/image-fixtures.ts | 143 | sim | nenhum |
| test/support/task-support.ts | 139 | sim | nenhum |
| test/support/chat-support.ts | 127 | sim | nenhum |
| test/support/live-support.ts | 110 | sim | nenhum |
| test/support/undefined-key.ts | 9 | sim | nenhum |
| test/fixtures/utf8-byte-length-without-buffer.ts | 11 | sim | nenhum |
| test/fixtures/delete-buffer.ts | 2 | sim | nenhum |
| test/setup/pending.ts | 25 | sim | nenhum |
| test/setup/pending-setup.ts | 13 | sim | nenhum |
| test/setup/setup-document-retention.ts | 7 | sim | nenhum |
| test-workers/worker.ts | 157 | sim | nenhum |
| test-workers/wake.test.ts | 106 | sim | nenhum |
| test-workers/images.test.ts | 80 | sim | nenhum |
| test-workers/storage.test.ts | 77 | sim | nenhum |
| test-workers/vitest.config.ts | 51 | sim | nenhum |
| test-workers/cloudflare.d.ts | 46 | sim | nenhum |
| test-workers/wrangler.jsonc | 10 | sim | nenhum (config) |

## Diário

- 2026-12-04: relatório criado; inventário levantado.
- 2026-12-04 (2): lidos INTEGRALMENTE todos os 12 fontes e 28 arquivos de teste/suporte/workers do escopo. Baseline verde: 11 arquivos, 128 testes, 0 falhas. Plain tsc: 0 erros nos meus caminhos. Strict: 2 erros, ambos em spec-usage.test.ts. Herdados: nenhuma linha do plano-remediacao-2026-11-27 nomeia meus arquivos.
- 2026-12-04 (3): corrigidos os 2 erros strict em spec-usage.test.ts (espalhamento condicional e `delete`, com ripples para docs/spec.md manter a sincronia), comentários de prova nos `!` de timers.ts e documents.ts, `deferred` duplicado centralizado em task-support. Verificação: strict 2→0, biome limpo (1 arquivo reformatado pelo --write), testes 128/128 verdes, cobertura documents.ts 97,5% e timers.ts 84%+.

## Achados

| Id | Sev. | Arquivo | Defeito | Estado |
| --- | --- | --- | --- | --- |
| U08-P5b-001 | baixa (tipagem) | test/spec-usage.test.ts:473 | Erro de `exactOptionalPropertyTypes`: `result: { text }` com `text: string \| undefined` num outcome persistido (contrato serializado) | corrigido: espalhamento condicional `...(text === undefined ? {} : { text })` (ADR-0037: objeto persistido/serializado, sem alargar tipo de contrato; JSON.stringify já omitia a chave undefined, então o comportamento é idêntico). Ripple para docs/spec.md, de onde o bloco é copiado |
| U08-P5b-002 | baixa (tipagem) | test/spec-usage.test.ts:640 | Erro de `exactOptionalPropertyTypes`: `escaped!.generation = undefined` atribui undefined a prop opcional que não a admite | corrigido: `delete escaped!.generation` — a asserção testada (qualquer mutação de draft revogado lança) se preserva, pois `delete` é a mesma operação de mutação que o exemplo válido em commit usa. Ripple para docs/spec.md |
| U08-P5b-003 | baixa (prova) | src/timers.ts:69 | `nativeTimer(...)!` sem prova visível (invariante não-local: nativeTimer só declina timers background) | corrigido: comentário de uma linha com a prova |
| U08-P5b-004 | baixa (prova) | src/definitions/documents.ts:158-159,204 | `definition.history!`/`definition.fork!` e `definition.migrate!` sem prova visível | corrigido: comentário de uma linha em cada sítio (a conversão de escopo conversation exige history/fork por DocumentSemantics; checkRecordVersion já lançou para versão mais nova ou migração ausente) |
| U08-P5b-005 | baixa (duplicação) | test/session/documents/watches/watches-test-support.ts | `deferred()` local duplica o `deferred` genérico exportado de test/support/task-support.ts | corrigido: removido do support local; os dois arquivos de teste importam de task-support |

### Falsificados e justificados (sem achado)

- `@ts-expect-error` em test/types.test.ts e test/session/documents/definitions.test.ts: todos dentro de blocos `compileTimeFailures` ou asserções negativas de tipagem, cada um com comentário explicativo na mesma linha — são testes de falha de compilação deliberados (mesmo veredito da lane P4a).
- `definitions.test.ts:103` aceita `kind: ""` sem lançar: comportamento intencional testado — `identityProblem` só recusa vazio para "Request ID" e "Document key" (comentário em ids.ts: uma chave/id vazio colidiria com o `""` de ausente no store do Chord; kind de documento não tem esse papel).
- `documents.ts` `(args[index++] as string)` e `as DocumentCreate`: fronteira da resolução de argumentos sobrecarregados apagados; um não-string de JS lança TypeError em `.toWellFormed()` de qualquer forma.
- `signals.ts:287` `memoOf(memos, name) as ValueMemo`: comentário de prova já presente ("`readyKey()` found a value there").
- `signals.ts` `nonJsonType`: caminhou keywords draft-7/2019+; anotações (`examples`, `default`) documentadas como não percorridas — não carregam schemas tipados.
- `.at(-1)!` e `!` de índice garantido nos testes: invariante local óbvio, mesmo padrão das outras lanes do durable.
- `session-support.ts` `session as unknown as SessionImpl` em `followCommits`: fronteira interna documentada ("every Session and Harness is a SessionImpl").
- `retention.test.ts` `harness as unknown as SessionImpl`: inspeção deliberada de internals para medir o cache; comentário presente.
- `truncateHead("hello\nworld\n", maxBytes: 11)` trunca por "bytes" com 2/2 linhas: a newline final excede o limite de bytes do texto completo; comportamento coberto pelo teste "reports bytes when only a trailing newline exceeds limits at the line cap" — intencional.
- Nenhum `.skip`/`.only`, nenhum relógio real dependente de resultado além dos polls documentados (`eventually` sem prazo próprio, timeout do caso como guarda, utilitário pending.ts nomeia as esperas numa falha), nenhum `any`/`as any`/`@ts-ignore` nos meus arquivos.
- test-workers/worker.ts: `Promise.withResolvers`, alarmes e kv síncrono lidos contra o ciclo de vida do Durable Object; as corridas (alarme armado antes de admitir trabalho, script position persistida antes do uso) estão comentadas e cobertas por wake.test.ts. Não executei a suíte workerd (requer build completo do workspace, fora do orçamento da lane); os arquivos foram revistos estaticamente.

## TDD

Nenhum bug de comportamento encontrado: todos os achados são de tipagem strict, prova ou duplicação, sem mudança de comportamento observável — não há vermelho/verde a observar. As correções strict foram verificadas por tsc (2→0) e os testes existentes confirmam a preservação do comportamento (128/128 antes e depois). Nota sobre U08-P5b-002: a alteração do teste não enfraquece asserção nenhuma — o teste verifica que mutar um draft revogado lança, e `delete` continua lançando pela revogação do proxy; o contrato antigo e o novo são o mesmo (a forma `= undefined` simplesmente não compila sob exactOptionalPropertyTypes).

## Estrutura

Antes: zero violações nos meus caminhos (src/ raiz tem exatamente 7 arquivos diretos; definitions/ 5; test/ raiz 3; test/session/documents 4 diretos + 2 subpastas coesas; test-workers 6; todos abaixo de 800 linhas). Depois: idem — o scan de estrutura não imprime nada para os meus caminhos (a única violação em packages/durable é docs/suspendable/index.html, fora do escopo). `check-path-fragments.py`: 0 STALE nos meus caminhos (2 STALE em src/env/node-shell.ts citando packages/coding-agent/src/utils/shell.ts — fora do escopo desta lane; registrado aqui para o orquestrador).

## Mapa de renomeações

Nenhuma: nenhum arquivo movido ou renomeado.

## Tipagem estrita

Erros antes: 2 (ambos em test/spec-usage.test.ts). Depois: 0 — medido com o comando strict completo filtrado aos meus caminhos. Plain tsc: 0 antes e depois.

| Tipo | Escolha | Razão |
| --- | --- | --- |
| `result: { text }` de outcome persistido | espalhamento condicional | objeto serializado em JSON (ADR-0037): nunca se alarga tipo de contrato; JSON.stringify já omitia undefined |
| `escaped!.generation = undefined` | `delete` | mesma operação de mutação; o teste é sobre revogação, não sobre a forma da mutação |

## Testes

- Baseline (antes de qualquer edição): test/truncate, test/types, test/spec-usage, test/session/documents inteiros — 11 arquivos, 128 testes, 0 falhas.
- Depois da última edição: mesma suíte, 128/128 verdes.
- test-workers (workerd) não executado nesta lane: depende de `npm run build` do workspace inteiro, proibido pelas regras de máquina da lane; revisão estática apenas.
- Cobertura dos fontes alterados: documents.ts 97,5% linhas (suíte test/session/documents + raiz); timers.ts 84,4% linhas com as suítes que o exercitam (reports/sleep/deferred-commits) e ~75% na suíte própria — as linhas descobertas numa são cobertas na outra (restam só os ramos de host que lança, não exercitados em nenhuma suíte medida). Ambas as alterações nesses arquivos foram somente comentários (nenhuma linha executável mudou); spec-usage.test.ts e os testes de watches são testes.

## Achados herdados (plano-remediacao-2026-11-27.md)

Nenhum: as linhas do plano que citam packages/durable nomeiam `partial-changes.ts`, `images/fit.ts` e `test/harness-registry-reader.test.ts`, todos fora dos meus caminhos (verificado com grep por cada nome de arquivo do meu escopo).

## Ripples fora do escopo

Dois, ambos em `packages/durable/docs/spec.md` — o teste spec-usage copia os blocos do spec ("Keep the two in sync"), então a correção strict precisa chegar ao original:

1. `packages/durable/docs/spec.md` | `return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { text } } }), context);` | `return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { ...(text === undefined ? {} : { text }) } } }), context);` | o bloco copiado em spec-usage.test.ts não compila sob exactOptionalPropertyTypes; o outcome é JSON persistido, onde undefined já seria omitido — comportamento idêntico
2. `packages/durable/docs/spec.md` | `escaped!.generation = undefined; // throws: the draft was revoked` | `delete escaped!.generation; // throws: the draft was revoked` | idem: atribuir undefined a prop opcional não compila sob exactOptionalPropertyTypes; `delete` preserva a asserção (draft revogado lança em qualquer mutação)

Até os ripples serem aplicados, spec-usage.test.ts diverge do spec nesses dois blocos — intencional e temporário.

## Candidatos a teste de propriedade

fast-check resolve a partir de packages/durable. Candidatos: `truncateHead`/`truncateHeadOf` (src/truncate.ts) — para texto e limites aleatórios, o output nunca excede maxBytes nem maxLines, nunca corta linha ao meio, e `truncateHeadOf(prefix, totals)` iguala `truncateHead(texto)` quando o prefixo cobre maxLines newlines. Não escrito (orçamento; a lógica é coberta por testes dirigidos incluindo runtime sem Buffer).

## Linhas de CHANGELOG

Nenhuma: as correções não mudam comportamento observável (tipagem strict, comentários de prova, centralização de helper de teste).

## O que não foi feito

- Suíte workerd de test-workers não executada (requer build completo do workspace); revisão estática dos 7 arquivos feita integralmente.
- Teste de propriedade de truncate: candidato registrado, não escrito.
- 2 STALE em src/env/node-shell.ts (fora do escopo) registrados para o orquestrador.
