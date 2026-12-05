# Lane F3 — Correção de erros tsc (merge 2026-12-04)

## Inventário

| Arquivo | Erros | Causa | Correção |
| --- | --- | --- | --- |
| `packages/chord/src/host/object/attempt.ts` | 1 | `resolveOrdered` portado da `main` sem importar `ResolvedOrdered` | Adicionado `import type { ResolvedOrdered } from "../ordered-member.ts"` |
| `packages/chord/test/host/members/adapted/removed-and-granted.test.ts` | 16 | Testes portados de `adapted.test.ts` sem imports de `nul`, `TestPrincipal`, `metered` e `waitLive` (cascata: `ctx` implícito `any` e `@ts-expect-error` não usado em `ClockV2`) | Importados `nul` (`src/contracts/index.ts`), `type TestPrincipal` (`support/hosts.ts`), `metered` (`support/observation.ts`) e `waitLive` (`support/test-contracts.ts`) |
| `packages/chord/test/host/object/attempt/parked-and-spans.test.ts` | 6 | Testes de turnos portados de `attempt.test.ts` sem imports de `remote`, `Server`, `allow` e `spawnSync` (cascata: `id` implícito `any` em `Admitted`) | Importados `spawnSync` (`node:child_process`), `remote` (`src/contracts/index.ts`), `allow` (`src/host/index.ts`) e `Server` (`support/hosts.ts`) |
| `packages/chord/test/host/object/object/reload/version-refusals.test.ts` | 19 | Testes portados de `object.test.ts` sem imports de helpers/tipos usados nos novos blocos (cascata: `h` implícito `any` por falta de `testCodec` e `tx` implícito `any` por falta de `StoreSelf`) | Importados `Ctx`, `HostError`, `StoreSelf` (`src/host/index.ts`), `ChordObject` (`src/host/object/object.ts`), `memoryLinkPair` (`src/link/index.ts`), `defineTable`, `query` (`src/store/index.ts`), `SERVER_ADDRESS` (`support/hosts.ts`), `RawPeer`, `testCodec`, `transported` (`support/links.ts`), `expectCollected`, `instancesOf` (`support/observation.ts`) e `memoryStore` (`support/stores.ts`) |
| `packages/chord/test/host/object/object/reload/versions-and-grants.test.ts` | 2 | Uso de `instancesOf(ChordObject, "hold")` portado sem imports | Importados `ChordObject` (`src/host/object/object.ts`) e `instancesOf` (`support/observation.ts`) |
| `packages/chord/test/host/reference/reference/instance-followers.test.ts` | 5 | Teste criado no épico para a assinatura antiga `follow(cb: () => void, instance): () => void`; no merge `InstanceFollowers` passou a receber `QueryFollower` e remover via `unfollow(follower)` | Atualizados os 4 casos para passar `QueryFollower` (`{ queriesChanged: moved }` com `vi.fn<(change: QueriesChange) => void>()`) e usar `followers.unfollow(follower)` no caso de liberação |
| `packages/chord/test/host/routines/routines/on-live-end-and-spans.test.ts` | 3 | Testes portados usando `recorded` sem importá-lo de `./routines-test-support.ts` | Importado `recorded` de `./routines-test-support.ts` |
| `packages/chord/test/host/routines/routines/on.test.ts` | 1 | Teste portado usando `waitFor` sem importá-lo | Importado `waitFor` de `../../../wait-for.ts` |
| `packages/chord/test/remote/provider/provider/provider-test-support.ts` (arquivo auxiliar no mesmo diretório) | 0 | `Grid` e `serveGrid` já existiam no arquivo de suporte, porém privados | Exportados `Grid` e `serveGrid` (com doc comment de uma linha conforme regra do Chord v2) |
| `packages/chord/test/remote/provider/provider/bound-past-window.test.ts` | 1 | Uso de `serveGrid` sem import | Importado `serveGrid` de `./provider-test-support.ts` |
| `packages/chord/test/remote/provider/provider/windows-and-origins.test.ts` | 2 | Uso de `Grid` sem import | Importado `Grid` de `./provider-test-support.ts` |

## Decisões

- **`instance-followers.test.ts`**: A `main` evoluiu `InstanceFollowers` (via `QueryFollower` / `QueriesChange` e `unfollow`) mantendo o módulo `packages/chord/src/host/reference/reference/instance-followers.ts` do épico. Os 4 testes unitários do épico foram atualizados para a nova assinatura sem remover casos nem enfraquecer asserções, usando `vi.fn<(change: QueriesChange) => void>()` (sem `any`).
- **`provider-test-support.ts`**: Em vez de duplicar `Grid` e `serveGrid` nos dois arquivos de teste irmãos (`bound-past-window.test.ts` e `windows-and-origins.test.ts`), eles foram exportados diretamente do arquivo de suporte do mesmo diretório, mantendo a estrutura do split do épico.

## Ripples fora do escopo

| Caminho | Antigo exato | Novo exato | Motivo |
| --- | --- | --- | --- |

Nenhum ripple fora do escopo.

## Não resolvido

Nenhum. Todos os 56 erros listados em `F3-errors.txt` foram endereçados.

## Diário

- 2026-12-04: Relatório inicial criado com os 10 arquivos e 56 erros listados em `F3-errors.txt`.
- 2026-12-04: `packages/chord/src/host/object/attempt.ts`: adicionado `import type { ResolvedOrdered } from "../ordered-member.ts"` (1/1 erro corrigido).
- 2026-12-04: `packages/chord/test/host/members/adapted/removed-and-granted.test.ts`: importados `nul`, `TestPrincipal`, `metered` e `waitLive` (16/16 erros corrigidos, incluindo cascata em `ctx` e `@ts-expect-error`).
- 2026-12-04: `packages/chord/test/host/object/attempt/parked-and-spans.test.ts`: importados `spawnSync`, `remote`, `allow` e `Server` (6/6 erros corrigidos, incluindo cascata em `id`).
- 2026-12-04: `packages/chord/test/host/object/object/reload/version-refusals.test.ts`: importados `Ctx`, `HostError`, `StoreSelf`, `ChordObject`, `memoryLinkPair`, `defineTable`, `query`, `SERVER_ADDRESS`, `RawPeer`, `testCodec`, `transported`, `expectCollected`, `instancesOf` e `memoryStore` (19/19 erros corrigidos, incluindo cascata em `h` e `tx`).
- 2026-12-04: `packages/chord/test/host/object/object/reload/versions-and-grants.test.ts`: importados `ChordObject` e `instancesOf` (2/2 erros corrigidos).
- 2026-12-04: `packages/chord/test/host/reference/reference/instance-followers.test.ts`: atualizado para a assinatura atual de `InstanceFollowers.follow(follower: QueryFollower, instance)` e `unfollow(follower)` (5/5 erros corrigidos).
- 2026-12-04: `packages/chord/test/host/routines/routines/on-live-end-and-spans.test.ts`: importado `recorded` de `./routines-test-support.ts` (3/3 erros corrigidos).
- 2026-12-04: `packages/chord/test/host/routines/routines/on.test.ts`: importado `waitFor` de `../../../wait-for.ts` (1/1 erro corrigido).
- 2026-12-04: `packages/chord/test/remote/provider/provider/provider-test-support.ts` (arquivo auxiliar no mesmo diretório): exportados `Grid` e `serveGrid`.
- 2026-12-04: `packages/chord/test/remote/provider/provider/bound-past-window.test.ts`: importado `serveGrid` de `./provider-test-support.ts` (1/1 erro corrigido).
- 2026-12-04: `packages/chord/test/remote/provider/provider/windows-and-origins.test.ts`: importado `Grid` de `./provider-test-support.ts` (2/2 erros corrigidos).
- 2026-12-04: Verificações concluídas (`fix-merge-specifiers.py`: 0 UNRESOLVED; `check-named-imports.py`: 0 MISSING; `biome check --write`: 11 arquivos limpos; marcadores de conflito: 0; todos os arquivos <= 800 linhas). Lane F3 concluída.
