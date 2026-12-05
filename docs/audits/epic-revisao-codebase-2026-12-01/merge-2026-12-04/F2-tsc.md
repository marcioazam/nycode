# Lane F2 — Correção de erros tsc (chord tests: documents/transactions e host/admission)

## Inventário

| Arquivo | Erros | Causa | Correção |
| --- | --- | --- | --- |
| `packages/chord/test/documents/transactions/transaction.test.ts` | 43 | Cinco imports perdidos na resolução do merge (`Self`, `inArray`, `query`, `StagedWrite as StoreStaged`, `ChordStore`), causando erros `TS2304`/`TS2552`, `TS7006`/`TS7031` em cascata e `TS18048` em `kept` | Restaurados os cinco imports apontando para os caminhos do épico (`../../../src/host/index.ts`, `../../../src/store/expression/expression.ts`, `../../../src/store/queries/query.ts`, `../../../src/store/step.ts`, `../../../src/store/store.ts`) |
| `packages/chord/test/host/admission/admission/admission-test-support.ts` | 14 | `TS4023` em `DocV2` (1 erro): `evolve(...e.admission(...))` passa o schema por `NonNullable<E["~admission"]>`, expandindo `Schema<T>` e vazando o símbolo não exportado `STATIC` de `packages/schema/src/builders/builders.ts` na emissão de `.d.ts`. `TS4094` em `reading()` (13 erros): retorno inferido expunha subclasse anônima de `Source` com campos `#private`/`protected` | Anotado `DocV2: Contract` (interface já importada; único consumidor externo `reload.test.ts` apenas repassa a `docFacet`). Anotado retorno explícito de `reading()` como `{ readonly decision: Decision; readonly source: { next: unknown } }` (todos os chamadores usam apenas `decision` e `source.next`) |
| `packages/chord/test/host/admission/admission/decision-values.test.ts` | 14 | Casos portados de `main` referenciavam símbolos ausentes nos imports do arquivo dividido (`ChordError`, `defineDocument`, `HostError`, `tickLabel`, `rejection`, `Access`, `decisions`), causando também `TS7006` em `draft` (linha 180) | Adicionados os imports correspondentes a partir de `src/data/index.ts`, `src/documents/index.ts`, `src/host/index.ts`, `test/support/links.ts`, `test/support/observation.ts` e `./admission-test-support.ts` |
| `packages/chord/test/host/admission/admission/decisions.test.ts` | 5 | Casos portados de `main` usavam `settledHeap` (4 ocorrências) e `reading` (1 ocorrência) sem importá-los | Adicionados os imports de `settledHeap` (`../../../support/observation.ts`) e `reading` (`./admission-test-support.ts`) |
| `packages/chord/test/host/admission/admission/queries-and-commits.test.ts` | 21 | Casos portados de `main` usavam `map`, `currentVersion`, `MessageData`, `FacetHost`, `linked`, `expectCollected` e `objects` sem importá-los, causando 10 `TS7006`/`TS7031` em cascata | Adicionados os imports correspondentes a partir de `src/contracts/index.ts`, `src/contracts/internal.ts`, `src/data/index.ts`, `src/host/index.ts`, `test/support/links.ts`, `test/support/observation.ts` e `./admission-test-support.ts` |

Total: 97/97 erros endereçados em 5 arquivos (todos <= 800 linhas; ambos os diretórios <= 7 arquivos de código).

## Decisões

1. **`DocV2: Contract` em `admission-test-support.ts`**: o erro `TS4023` ocorre porque `Evolved` em `packages/chord/src/contracts/versions/evolve.ts` usa `NonNullable<E["~admission"]>`, o que expande o alias `Schema<T>` e expõe o símbolo privado `STATIC` de `@nycode/schema` quando um contrato evoluído com `.admission(...)` é exportado com tipo inferido. Como `evolve.ts` está fora do escopo da lane F2 e `DocV2` só é passado a `docFacet` (que apenas encaminha o contrato a `facet.serve`), anotar `export const DocV2: Contract` elimina o `TS4023` sem `any`, sem cast e sem perder segurança de tipos.
2. **Tipo de retorno explícito de `reading()` em `admission-test-support.ts`**: `reading()` criava e retornava uma subclasse anônima de `Source`, disparando 13 erros `TS4094` por causa dos membros `#private`/`protected` de `Source`. Como todos os chamadores (`decision-values.test.ts` e `decisions.test.ts`) acessam somente `decision` (`Decision`) e `source.next`, o retorno explícito `{ readonly decision: Decision; readonly source: { next: unknown } }` resolve os 13 erros mantendo a subclasse interna intacta.
3. **Sem alterações de lógica ou enfraquecimento de testes**: nenhuma asserção, caso de teste ou comportamento foi removido; nenhum `any`, `as unknown as`, `!` novo ou comentário `@ts-*` foi introduzido.

## Ripples fora do escopo

| Path | Exact old | Exact new | Why |
| --- | --- | --- | --- |

Nenhum ripple necessário fora do escopo da lane F2.

## Não resolvido

Nenhum.

## Diário

- 2026-12-04 11:17 — Iniciada análise da Lane F2 (97 erros em `documents/transactions` e `host/admission`). Relatório criado.
- 2026-12-04 11:19 — Concluída análise de `transaction.test.ts` (43 erros: 5 imports faltantes) e `admission-test-support.ts` (14 erros: `TS4023` em `DocV2` e 13 `TS4094` em `reading()`).
- 2026-12-04 11:24 — Concluída análise de `decision-values.test.ts` (14 erros), `decisions.test.ts` (5 erros) e `queries-and-commits.test.ts` (21 erros): todos por imports ausentes após o split/merge.
- 2026-12-04 11:26 — Aplicadas todas as correções nos 5 arquivos, formatados com `biome check --write` (0 erros/avisos), verificados com `check-named-imports.py` (0 MISSING), `fix-merge-specifiers.py` (0 UNRESOLVED) e busca por marcadores de conflito (0 ocorrências). Relatório finalizado.
