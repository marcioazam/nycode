# Merge origin/main -> epic/codebase-review-2026-12-01: M1-chord-src

Base: `ca986040f` · Ours (épico): `a33b036f3` · Theirs (main): `ab160f5f3`.

## Inventário

| path | status | resolução | destino |
| --- | --- | --- | --- |
| `packages/chord/docs/design.md` | UU | resolvido (adotado texto da main sobre relay encaminhar bound/state vazios na FIFO) |  |
| `packages/chord/docs/slices.md` | UU | resolvido (caminhos do épico + entradas ERNDL-1177 da main) |  |
| `packages/chord/src/contracts/contract.ts` | UU | resolvido (imports combinados, sem duplicação) |  |
| `packages/chord/src/contracts/declare.ts` | UU | resolvido (imports combinados) |  |
| `packages/chord/src/contracts/index.ts` | UU | resolvido (exports combinados, sem duplicação) |  |
| `packages/chord/src/contracts/internal.ts` | UU | resolvido (exports combinados, sem duplicação) |  |
| `packages/chord/src/contracts/schema/fingerprint.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/contracts/versions/accepts.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/contracts/versions/evolve.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/data/args.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/documents/definition.ts` | UU | resolvido (imports da main: schemaFingerprint) |  |
| `packages/chord/src/host/admission/admission.ts` | UU | resolvido (adotado followState e #allowRoute/#allowObject da main com caminhos do épico) |  |
| `packages/chord/src/host/attempt.ts` | DU | resolvido (delta da main portado para `object/attempt.ts` + 7 colaboradores em `object/attempt/`, sem campos próprios novos; `attempt.ts` antigo removido com rm) | `packages/chord/src/host/object/attempt.ts` |
| `packages/chord/src/host/host.ts` | UU | resolvido (mantida estrutura do épico de 799 linhas + delta da main: `principalKey` no `#staging`, `hold` retornando `Reference<C>`, `route` com `recover`, `rewait(binding, Type, removal)`; deltas de `HostError`/`Host.hold` portados para `host-types.ts` e `rewait` para `hosting/placement.ts`) |  |
| `packages/chord/src/host/index.ts` | UU | resolvido (exports da main com caminhos do épico; removidos Held e RefIn conforme main) |  |
| `packages/chord/src/host/members/adapted.ts` | UU | resolvido (adicionado import lacking) |  |
| `packages/chord/src/host/members/members.ts` | UU | resolvido (imports da main com resolveKeyed/resolveWatchable do caminho do épico) |  |
| `packages/chord/src/host/object.ts` | DU | resolvido (delta da main portado para `object/object.ts` + 7 colaboradores em `object/object/`, mantendo `ObjectInternals` em `#internals`; `object.ts` antigo removido com rm) | `packages/chord/src/host/object/object.ts` |
| `packages/chord/src/host/queries/named-query.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/host/queries/query-reader.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/host/queries/read-declarations.ts` | UU | resolvido (imports da main mantendo LOADING e resolveWatchable do épico) |  |
| `packages/chord/src/host/queries/tiling.ts` | UD | removido com rm (substituído na main por list-window/list-requests/store/window em ERNDL-1177; épico só tinha movido sem mudança semântica) |  |
| `packages/chord/src/host/reference/reference-source.ts` | UU | resolvido (ChordError e openWatch com follow/unfollow da main) |  |
| `packages/chord/src/host/reference/reference.ts` | UU | resolvido (delta da main portado para `reference.ts` + colaboradores; `buildReference`, helpers de `BindingEvents` e helpers de `BindingState` movidos para `member-handles.ts`, `reference-events.ts` e `binding-state.ts` para manter 800 linhas) |  |
| `packages/chord/src/host/reload/staging.ts` | UU | resolvido (imports da main com caminhos do épico + retrySource/Presence) |  |
| `packages/chord/src/link/index.ts` | UU | resolvido (exports combinados: ipcLink + TellingLink) |  |
| `packages/chord/src/node/plugins/index.ts` | UU | resolvido (export esbuildBuild sem duplicar re-exports) |  |
| `packages/chord/src/node/plugins/plugins.ts` | UU | resolvido (imports da main sem duplicação) |  |
| `packages/chord/src/node/plugins/scripts/build.ts` | UU | resolvido (imports combinados: esbuildBuild + discoverPackage/Plugin) |  |
| `packages/chord/src/node/surfaces/serving/current.ts` | UU | resolvido (imports da main com caminho ../../../surfaces/index.ts) |  |
| `packages/chord/src/node/surfaces/serving/published.ts` | UU | resolvido (imports da main com caminho ../../../surfaces/index.ts) |  |
| `packages/chord/src/node/surfaces/surface-build.ts` | UU | resolvido (imports da main) |  |
| `packages/chord/src/node/workers/workers.ts` | UU | resolvido (imports combinados: type Runs) |  |
| `packages/chord/src/remote/consumer/remote-object.ts` | UU | resolvido (imports combinados: NO_ITEMS, Bindings + HostLink, Path, HoldRequest) |  |
| `packages/chord/src/remote/provider/hold.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/remote/provider/provider.ts` | UU | resolvido (semântica da main de encaminhar bound/state vazios e answeredOver; preservado EventWindow + runServed; renomeado ServedSide.answer -> answerCall para não colidir com ProviderSide.answer(hold)) |  |
| `packages/chord/src/store/README.md` | UU | resolvido (caminhos do épico + cache/exemplos da main) |  |
| `packages/chord/src/store/archive/host-data.ts` | UU | resolvido (adicionado import changedKeysOf sem duplicar) |  |
| `packages/chord/src/store/archive/import.ts` | UU | resolvido (removido type Store conforme main) |  |
| `packages/chord/src/store/archive/jsonl.ts` | UU | resolvido (mantido pending: string[] do épico, compatível e O(n) como a main) |  |
| `packages/chord/src/store/columns/column-set.ts` | UU | resolvido (imports da main com caminhos do épico) |  |
| `packages/chord/src/store/expression/sql.ts` | UU | resolvido (adicionado type Scalar sem duplicar) |  |
| `packages/chord/src/store/queries/live-query.ts` | UU | resolvido (imports da main: shared-read) |  |
| `packages/chord/src/store/queries/open-query.ts` | UU | resolvido (imports da main sem duplicação) |  |
| `packages/chord/src/store/reads/read-plan.ts` | UU | resolvido (imports da main sem duplicação) |  |
| `packages/chord/src/store/step.ts` | UU | resolvido (adicionados TableCache e Caches sem duplicação) |  |
| `packages/chord/src/store/store.ts` | UU | resolvido (caches + setOutbox + inLine da main; ORDER + caches + hasOutbox portados para commit-step/commit-writes.ts) |  |
| `packages/chord/src/surfaces/index.ts` | UU | resolvido (exports combinados: MessageData/MessageParam/MessageSchema) |  |
| `packages/chord/src/surfaces/languages/active-language.ts` | UU | resolvido (imports combinados: followValue + PageState/LocaleChoice) |  |
| `packages/chord/src/surfaces/languages/messages.ts` | UU | resolvido (imports da main: MessageData/MessageParam) |  |
| `packages/chord/src/surfaces/preferences/preference.ts` | UU | resolvido (imports da main: defineDocument) |  |
| `packages/chord/CHANGELOG.md` | nota da lane | resolvido (mantida entrada da main ERNDL-1477; removida entrada duplicada do épico) | `packages/chord/CHANGELOG.md` |

## Decisões

- **`packages/chord/src/host/queries/tiling.ts` (UD)**: removido com `rm`. Na `main` (ERNDL-1177), `tiling.ts` foi substituído por `list-window.ts`, `list-requests.ts` e `store/window.ts`; o épico só havia movido o arquivo para `host/queries/` sem mudança semântica, e nada mais o importa.
- **`packages/chord/src/host/reference/reference.ts` (UU, limite de 800 linhas — ADR-0035)**: portar o delta da `main` levou `reference.ts` de 756 para 914 linhas. Extraídos sem alocação adicional de runtime: `buildReference` para `reference/member-handles.ts`, helpers de `BindingEvents` para `reference-events.ts`, e `boundOf`/`refStateOf`/`lastFailureOf`/`createWatchableState`/`projectGrant`/`waitedFailure`/`endBindingSources` para `reference/binding-state.ts`, fechando `reference.ts` em exatas 800 linhas sem adicionar arquivos novos ao diretório nem membros públicos extras.
- **`packages/chord/src/host/attempt.ts` (DU -> `host/object/attempt.ts` + `host/object/attempt/*`, ADR-0038)**: todo o delta da `main` (incluindo `document`, `cache`, `ordered`, `subscribeCommit`, `resolveQuery`/`resolveOrdered`/`resolveCached`, `granted`, `refusalAt`, `memberDemand`, `follow`) foi portado para os colaboradores que mantêm o estado em `#state`; removido campo espúrio `readonly id = generateUuidV7()` deixado pelo run anterior (não existe na `main` e quebraria `encapsulation.test.ts`). Superfície pública e protótipo de `Attempt` coincidem exatamente com `main` e com `ATTEMPT_MEMBERS`.
- **`packages/chord/src/host/object.ts` (DU -> `host/object/object.ts` + `host/object/object/*`, ADR-0038)**: portado integralmente o delta da `main` (`ObjectDocuments`, `ObjectExtras`, `SmallSet<Holder>`, `granted`/`grantedFor`, `hydratedFor`, `memberFollowed`/`memberDemand`, `queriesChanged`, `resolveQuery`/`resolveOrdered`/`resolveCached`, `documentFailed`, `refusal` em `callAs`/`hold`/`failedAttempt`/`disallowObject`, `abandon` antes de encerrar holders em ERNDL-1190, `stackless` errors) mantendo `ChordObject` com `#internals` e as mesmas 10 propriedades próprias e superfície de protótipo da `main`.
- **`packages/chord/src/host/host.ts` (UU) + `host-types.ts` + `hosting/placement.ts`**: os 5 hunks (1636 linhas em conflito) escondiam um delta de 55 linhas da `main` (`Held` removido em favor de `Reference<C>`, `HostError` com `link_closed` e `follow_failed`, `principalKey` em `#staging`, `recover` em `route`, `rewait` recebendo `Removal`). Preservada a estrutura do épico (799 linhas em `host.ts`), portando tipos para `host-types.ts` e `rewait` para `hosting/placement.ts`.
- **Correções adicionais de integridade em `packages/chord/src/`**:
  - `packages/chord/src/host/internal.ts`: re-export de `WAS_LIVE` ajustado de `./reference/reference/target.ts` para `./reference/reference.ts`.
  - `packages/chord/src/host/queries/list.ts`: import de `DecodedRows` ajustado de `../../store/queries/decoded-rows.ts` para `../../store/decoded-rows.ts` (onde a `main` adicionou o módulo).
  - `packages/chord/src/host/member-demand.ts`: após apagar o antigo `host/object.ts`, import de `Holder` ajustado de `./object.ts` para `./object/object/holder.ts`.
  - `packages/chord/src/host/reload/staging.ts`: removido import duplicado `import type { Presence, Presence }` que causava erro de parse no Biome.
  - `packages/chord/src/remote/provider/provider.ts` (lote 4): adotada a semântica da `main` de encaminhar `bound`/`state` vazios na FIFO e `answeredOver`; preservados `EventWindow` e `runServed`, com `ServedSide.answer` renomeado para `answerCall` para não colidir com `ProviderSide.answer(hold)`.
  - `packages/chord/src/store/archive/jsonl.ts` (lote 5): mantido `pending: string[]` do épico, compatível e O(n) como na `main`.
- **Diretórios com arquivos adicionados pela `main`**: `packages/chord/src/host/` e `packages/chord/src/store/` receberam novos arquivos na raiz pela `main` (ex.: `list-window.ts`, `ordered-source.ts`, `member-demand.ts`, `cache.ts`); foram mantidos nos caminhos da `main` conforme já reorganizados pelos especificadores do orquestrador para não quebrar importadores de outras lanes.

## Arquivos apagados com rm

- `packages/chord/src/host/attempt.ts` (DU portado para `packages/chord/src/host/object/attempt.ts` e `packages/chord/src/host/object/attempt/*.ts`)
- `packages/chord/src/host/object.ts` (DU portado para `packages/chord/src/host/object/object.ts` e `packages/chord/src/host/object/object/*.ts`)
- `packages/chord/src/host/queries/tiling.ts` (UD removido na `main` em ERNDL-1177)

## Ripples fora do escopo

| path | exact old text | exact new text | why |
| --- | --- | --- | --- |
| `packages/chord/test/host/object/encapsulation.test.ts` | `\t"remove",\n\t"retry",\n\t"retryOn",` | `\t"remove",\n\t"resolveCached",\n\t"resolveOrdered",\n\t"resolveQuery",\n\t"retry",\n\t"retryOn",` | `ChordObject` na `main` (e na interface `Target`) expõe `resolveCached`, `resolveOrdered` e `resolveQuery` no lugar do antigo `queryMember`; a lane M5a adicionou os três em `ATTEMPT_MEMBERS` e removeu `queryMember` de `OBJECT_MEMBERS`, mas faltou incluir os três em `OBJECT_MEMBERS`. |

## Não resolvido

(nenhum)

## Diário

- 2026-12-04 09:49: Relatório criado com inventário inicial de 51 entradas da TSV + CHANGELOG.md. Próximo: investigar grupos pequenos (docs, contracts, data, documents, link, surfaces, node) e depois store, remote e host.
- 2026-12-04 09:54: Concluídos Lotes 1 (docs + CHANGELOG), 2 (contracts/data/documents/link, 10 arquivos) e 3 (surfaces/node, 11 arquivos). 24/51 da TSV + CHANGELOG resolvidos; fix-merge-specifiers e check-named-imports limpos. Próximo: Lote 4 (remote: remote-object.ts, hold.ts, provider.ts).
- 2026-12-04 10:01: Concluídos Lotes 4 (remote: remote-object, hold, provider + colaboradores events.ts e served-call.ts) e 5 (store: 9 arquivos menores + store.ts + colaborador commit-writes.ts). 37/51 da TSV + CHANGELOG resolvidos; fix-merge-specifiers e check-named-imports limpos em remote/ e store/. Próximo: Lote 6 (host menores + UD tiling.ts).
- 2026-12-04 10:05: Concluído Lote 6 (9 UU menores de host/ + UD tiling.ts removido com rm). 47/51 da TSV + CHANGELOG resolvidos. Próximo: Lote 7 (reference.ts, DU attempt.ts, DU object.ts, host.ts).
- 2026-12-04 10:34: Retomado Lote 7: revisado e fechado `reference.ts` (<=800 linhas, corrigido `WAS_LIVE` em `host/internal.ts` e `decoded-rows.ts` em `queries/list.ts`) e DU `attempt.ts` (removido campo espúrio `id`/`generateUuidV7`, apagado `packages/chord/src/host/attempt.ts` com rm). 49/51 da TSV + CHANGELOG resolvidos. Próximo: DU `object.ts`, depois UU `host.ts`.
- 2026-12-04 10:40: Concluído DU `object.ts` (portado para `object/object.ts` + 7 colaboradores em `object/object/`, superfície pública idêntica à main, `packages/chord/src/host/object.ts` removido com rm; detectado ripple em `encapsulation.test.ts` para `resolveCached`/`resolveOrdered`/`resolveQuery` em `OBJECT_MEMBERS`). 50/51 da TSV + CHANGELOG resolvidos. Próximo: UU `host.ts` (+ `host-types.ts` e `hosting/*`).
- 2026-12-04 10:45: Concluído UU `host.ts` (799 linhas, com deltas portados também para `host-types.ts` e `hosting/placement.ts`). Corrigidos `member-demand.ts` (`Holder` -> `./object/object/holder.ts`) e import duplicado `Presence` em `reload/staging.ts`. Verificações finais sobre todos os caminhos da lane: 0 marcadores de conflito, 0 UNRESOLVED no `fix-merge-specifiers.py`, 0 MISSING no `check-named-imports.py`, 423 arquivos em `packages/chord/src/` limpos no `biome check --write`. Lane 51/51 + CHANGELOG completa.
