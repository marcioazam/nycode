# Merge origin/main -> epic (2026-12-04) — Lane M5b-chord-test

Escopo: `packages/chord/test/` EXCETO `{host,documents,registries,contracts,surfaces,jobs}/` e `test/support.ts`.
Base: `ca986040f` · Epic (`ours`): `a33b036f3` · Main (`theirs`): `ab160f5f3`.

## Inventário

| path | status | resolução | destino |
|---|---|---|---|
| `packages/chord/test/bench/store/store.ts` | UU | resolvido (imports de main com caminhos do épico) | `packages/chord/test/bench/store/store.ts` |
| `packages/chord/test/delta-tracker/tracker.test.ts` | DU | resolvido (4 timeouts `, 30_000` removidos nos 3 arquivos divididos; antigo apagado com `rm`) | `packages/chord/test/delta/tracker/tracker/{placements,piece-arrays,randomized-scaling-and-cloning}.test.ts` |
| `packages/chord/test/link/channel.test.ts` | UU | resolvido (imports de `pending.ts`, `support/*` e `./fixtures/*`) | `packages/chord/test/link/channel.test.ts` |
| `packages/chord/test/link/transports/fixtures/socket-link.ts` | UA | resolvido (movido para `test/link/fixtures/socket-link.ts`; cópia UA apagada com `rm`) | `packages/chord/test/link/fixtures/socket-link.ts` |
| `packages/chord/test/link/transports/fixtures/stall.ts` | UA | resolvido (movido para `test/link/fixtures/stall.ts`; cópia UA apagada com `rm`) | `packages/chord/test/link/fixtures/stall.ts` |
| `packages/chord/test/link/transports/websocket.test.ts` | UU | resolvido (imports de `support/hosts.ts` e `support/links.ts` com `assertGranted`, `NOTES_EDITS`) | `packages/chord/test/link/transports/websocket.test.ts` |
| `packages/chord/test/node/app/app.test.ts` | DU | resolvido (divisão atualizada da `main` em `node/app/app/*` com `new URL("../../../../src/...")` em `runStart` e specifiers de `base-inputs.ts`/`data.ts`; antigo apagado com `rm`) | `packages/chord/test/node/app/app/*` |
| `packages/chord/test/node/http/http.test.ts` | DU | resolvido (mantida a correção de corrida `closeTimeout: 100` da `main` em `routes-and-reloads.test.ts`; antigo apagado com `rm`) | `packages/chord/test/node/http/http/routes-and-reloads.test.ts` |
| `packages/chord/test/node/plugins/plugins/installs-and-end-to-end.test.ts` | UU | resolvido (divisão atualizada da `main` em 7 arquivos de `node/plugins/plugins/*` com `vi.mock("../../../../src/node/plugins/scripts/build.ts")` e `vi.mock("node:fs*")` onde usados) | `packages/chord/test/node/plugins/plugins/*` |
| `packages/chord/test/node/workers/workers.test.ts` | DU | resolvido (divisão atualizada da `main` em 5 arquivos de `node/workers/workers/*` com `LOCK_MODULE` apontando para `coordination/lock.ts`; antigo apagado com `rm`) | `packages/chord/test/node/workers/workers/*` |
| `packages/chord/test/remote/consumer.test.ts` | DU | resolvido (delta ticks/granted + teste `abort listener` portado nos 4 arquivos de `consumer/consumer/`; antigo apagado com `rm`) | `packages/chord/test/remote/consumer/consumer/*` |
| `packages/chord/test/remote/hold.test.ts` | DU | resolvido (divisão atualizada da `main` em `provider/hold/*` + novo `follows.test.ts` para ficar ≤800L; antigo apagado com `rm`) | `packages/chord/test/remote/provider/hold/*` |
| `packages/chord/test/remote/host-link.test.ts` | UU | resolvido (imports de `assertGranted` e `grantOf` em `support/links.ts`) | `packages/chord/test/remote/host-link.test.ts` |
| `packages/chord/test/remote/provider.test.ts` | DU | resolvido (divisão atualizada da `main` em `provider/provider/*` + novo `bound-past-window.test.ts` + preservado teste do épico de reuse de id abortado em `holds-calls-and-races.test.ts`; antigo apagado com `rm`) | `packages/chord/test/remote/provider/provider/*` |
| `packages/chord/test/remote/provider/relay/calls-windows-and-drops.test.ts` | UU | resolvido (divisão atualizada da `main` em `provider/relay/*` + novo `answers-past-window.test.ts` para ficar ≤800L) | `packages/chord/test/remote/provider/relay/*` |
| `packages/chord/test/remote/remote-object.test.ts` | DU | resolvido (divisão atualizada da `main` em `consumer/remote-object/*` + novo `follows-and-regrants.test.ts` para ficar ≤800L; antigo apagado com `rm`) | `packages/chord/test/remote/consumer/remote-object/*` |
| `packages/chord/test/store/archive/export.test.ts` | UU | resolvido (imports de `COUNTS_COMPILES` e `compileCountingStore` em `support/stores.ts`) | `packages/chord/test/store/archive/export.test.ts` |
| `packages/chord/test/store/commits/outbox.test.ts` | UU | resolvido (imports de `withAbortSignal`, `COUNTS_COMPILES` e `compileCountingStore`) | `packages/chord/test/store/commits/outbox.test.ts` |
| `packages/chord/test/store/engine.test.ts` | UU | resolvido (imports de `COUNTS_COMPILES` e `compileCountingStore`) | `packages/chord/test/store/engine.test.ts` |
| `packages/chord/test/store/queries/live-query.test.ts` | UU | resolvido (imports de `Read`, `COUNTS_COMPILES`, `loaded`, `compileCountingStore` em `support/stores.ts`) | `packages/chord/test/store/queries/live-query.test.ts` |
| `packages/chord/test/store/reads/skip.test.ts` | UU | resolvido (imports de `read-world.ts` e `support/observation.ts`) | `packages/chord/test/store/reads/skip.test.ts` |
| `packages/chord/test/store/store.test.ts` | DU | resolvido (removidos `as ChordStore` nos 4 arquivos divididos, `describe("a turn in line")` em `group-commit.test.ts`, `encapsulation.test.ts` atualizado com `caches`/`inLine`/`setOutbox`, antigo apagado com `rm`) | `packages/chord/test/store/store/*` |
| `packages/chord/test/store/tables/table-handle.test.ts` | UU | resolvido (imports de `and`/`inArray`, `rowsPage`, `COUNTS_COMPILES`, `*CountingStore`) | `packages/chord/test/store/tables/table-handle.test.ts` |
| `packages/chord/test/store/tables/table-migration.test.ts` | UU | resolvido (imports de `COUNTS_COMPILES` e `compileCountingStore`) | `packages/chord/test/store/tables/table-migration.test.ts` |
| `packages/chord/test/sync/sync/batches-history-and-sessions.test.ts` | UU | resolvido (divisão atualizada da `main` em 3 arquivos de `sync/sync/*`) | `packages/chord/test/sync/sync/*` |
| `packages/chord/test/telemetry.test.ts` | UU | resolvido (imports de `assertGranted`, `NOTES_EDITOR`, `NOTES_EDITS` em `support/links.ts`) | `packages/chord/test/telemetry.test.ts` |
| `packages/chord/test/tui/scope.test.ts` | UU | resolvido (import de `waitFor` de `../wait-for.ts` junto aos `support/*`) | `packages/chord/test/tui/scope.test.ts` |
| `packages/chord/test/state/sources/framed.test.ts` | extra (specifier) | resolvido (`../support.ts` -> `../../support/observation.ts`) | `packages/chord/test/state/sources/framed.test.ts` |
| `packages/chord/test/store/reads/read-plan.test.ts` | extra (named-import) | resolvido (`expectCollected` e `metered` movidos de `support/stores.ts` para `support/observation.ts`) | `packages/chord/test/store/reads/read-plan.test.ts` |
| 19 arquivos `A`/`AM` da `main` no escopo de M5b (`bench/bound-limit.ts`, `context/abort-origin.test.ts`, `link/telling.test.ts`, `lists.test.ts`, `small-set.test.ts`, `state/dependents.test.ts`, `store/{cache-check,cache-commit,cache-ordered,cache-step,cache,outbox.model,ranged,read-index,shared-read,window-rows,window}.test.ts`, `store/{cache-world,read-world}.ts`) | extra (specifier) | resolvido (`support.ts` -> `support/{hosts,observation,stores}.ts` conforme os símbolos importados) | mesmos caminhos |

## Decisões

- **`test/link/transports/fixtures/{socket-link,stall}.ts` (UA) movidos para `test/link/fixtures/`**: a `main` adicionou ambos em `test/link/fixtures/` para uso exclusivo de `test/link/channel.test.ts` (espelhando `src/link/channel.ts`, não `src/link/transports/`). O git os colocou em `test/link/transports/fixtures/` só por detecção de renomeação de diretório de `ipc-echo.ts`. Mantidos em `test/link/fixtures/` e as cópias UA foram removidas com `rm`.
- **`test/store/store/encapsulation.test.ts` atualizado**: a `main` acrescentou o colaborador público `caches` e os métodos `inLine` e `setOutbox` em `ChordStore` (`src/store/store.ts`). O teste de encapsulamento (ADR-0038) foi atualizado para refletir exatamente os membros públicos da `main` sem abrir campos internos.
- **`test/node/http/http/routes-and-reloads.test.ts` mantém a versão da `main`**: tanto o épico quanto a `main` corrigiram a mesma corrida de `close` em `/quick` e `/stuck`; a versão da `main` (ERNDL-1412, `closeTimeout: 100` resolvendo `quickEnds` logo após `close`) é mais rápida e estritamente equivalente, portanto foi mantida.
- **Novos arquivos de divisão para respeitar os limites de ADR-0035 (≤800 linhas por arquivo, ≤7 arquivos por diretório)**:
  - `packages/chord/test/remote/provider/provider/bound-past-window.test.ts` (6 arquivos, máx. 521L) — bloco novo da `main` sobre `Answers go past the window`; `notesHold` promovido para `provider-test-support.ts`; preservado o teste exclusivo do épico em `holds-calls-and-races.test.ts` (`the late result of an aborted call neither answers nor removes a new call that reused its id`) adaptado para a API `state`/`methods` da `main`.
  - `packages/chord/test/remote/provider/hold/follows.test.ts` (7 arquivos, máx. 705L) — blocos novos da `main` sobre `ERNDL-1242` (`followed members`, `a hold's follows`, `fresh starts and the window`, `cost of follows`).
  - `packages/chord/test/remote/consumer/remote-object/follows-and-regrants.test.ts` (7 arquivos, máx. 667L) — blocos novos da `main` sobre `ERNDL-1131`, `D153 Q1` e `ERNDL-1242`.
  - `packages/chord/test/remote/provider/relay/answers-past-window.test.ts` (5 arquivos, máx. 705L) — blocos novos da `main` sobre `answers through a relay` e `a relayed answer after the relay's own state`.
  - `packages/chord/test/node/workers/workers/{stop-and-close,rollout-recovery}.test.ts` (5 arquivos, máx. 536L) — acomodam o crescimento da `main` em `workers.test.ts`; `LOCK_MODULE` atualizado para `../../../../src/node/workers/coordination/lock.ts`.
  - `packages/chord/test/node/plugins/plugins/{sweep-basics,sweep-edge-cases,discovery-and-current-sets,copied-contracts-and-overlaps}.test.ts` (7 arquivos, máx. 586L) — acomodam o crescimento da `main` em `plugins.test.ts`; `vi.mock("../../../../src/node/plugins/scripts/build.ts")` atualizado para o caminho do épico e `vi.mock("node:fs*")` replicado apenas nos 4 arquivos que usam `io`/`reads`.

## Arquivos apagados com rm

- `packages/chord/test/link/transports/fixtures/socket-link.ts`
- `packages/chord/test/link/transports/fixtures/stall.ts`
- `packages/chord/test/delta-tracker/tracker.test.ts`
- `packages/chord/test/store/store.test.ts`
- `packages/chord/test/remote/consumer.test.ts`
- `packages/chord/test/remote/hold.test.ts`
- `packages/chord/test/remote/provider.test.ts`
- `packages/chord/test/remote/remote-object.test.ts`
- `packages/chord/test/node/app/app.test.ts`
- `packages/chord/test/node/http/http.test.ts`
- `packages/chord/test/node/workers/workers.test.ts`

## Ripples fora do escopo

| path | exact old text | exact new text | why |
|---|---|---|---|

## Não resolvido

(nenhum)

## Diário

- 2026-12-04 09:53 — Inventário inicial criado; iniciando inspeção dos arquivos da lane M5b.
- 2026-12-04 09:57 — Grupo 1 concluído (`bench/store/store.ts`, `telemetry.test.ts`, `tui/scope.test.ts`, `state/sources/framed.test.ts`, `link/channel.test.ts`, `link/transports/websocket.test.ts`, UA `link/fixtures/{socket-link,stall}.ts`). Specifier e named-imports limpos.
- 2026-12-04 10:01 — Grupo 2 concluído (`delta-tracker/tracker.test.ts` DU, 7 UU de `store/`, `store/store.test.ts` DU + `encapsulation.test.ts`). Specifier e named-imports limpos.
- 2026-12-04 10:13 — Grupo 3 concluído (`remote/host-link.test.ts` UU, `consumer.test.ts` DU, `provider.test.ts` DU, `hold.test.ts` DU, `remote-object.test.ts` DU, `relay/calls-windows-and-drops.test.ts` UU). Todos os 30 arquivos de `remote/` passaram em specifier, named-imports e Biome com 0 avisos.
- 2026-12-04 10:25 — Grupos 4 (`node/{http,app,workers,plugins}`) e 5 (`sync`) concluídos. Auditoria cruzada nos diretórios divididos moveu `notesHold` para `provider-test-support.ts` e `tagsPlugin` para `rollout-recovery.test.ts`. Varredura final nos 622 arquivos `.ts` do escopo de M5b corrigiu também `read-plan.test.ts` e 19 arquivos `A`/`AM` da `main` que ainda importavam `support.ts`. Resultado final: 0 marcadores de conflito, 0 `UNRESOLVED`, 0 `MISSING` nos 622 arquivos do escopo, e 0 erros/avisos de Biome nos 94 arquivos tocados/criados.
