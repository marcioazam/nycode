# Merge `origin/main` -> `epic/codebase-review-2026-12-01` — Lane M5a-chord-test (2026-12-04)

Base: `ca986040f` · Ours (épico): `a33b036f3` · Theirs (`origin/main`): `ab160f5f3`

Escopo: `packages/chord/test/{host,documents,registries,contracts,surfaces,jobs}/` e `packages/chord/test/support.ts` (`packages/chord/test/support/`).

## Inventário

| path | status | resolução | destino |
| --- | --- | --- | --- |
| `packages/chord/test/support.ts` | DU | resolvido (delta portado para `support/{observation,stores,links,test-contracts}.ts`; antigo apagado com `rm`) | `packages/chord/test/support/*` |
| `packages/chord/test/contracts/contract.test.ts` | UU | resolvido (imports) | `packages/chord/test/contracts/contract.test.ts` |
| `packages/chord/test/contracts/versions/evolve.test.ts` | UU | resolvido (imports) | `packages/chord/test/contracts/versions/evolve.test.ts` |
| `packages/chord/test/documents/keyed/keyed-slot/cold-loads-and-eviction.test.ts` | UU | resolvido (`defineState`->`defineDocument` e `.state(`->`.document(` nos 3 arquivos do diretório) | `packages/chord/test/documents/keyed/keyed-slot/*` |
| `packages/chord/test/documents/transactions/transaction.test.ts` | UU | resolvido (imports) | `packages/chord/test/documents/transactions/transaction.test.ts` |
| `packages/chord/test/host/adapted.test.ts` | DU | resolvido (delta portado nos 6 arquivos de `host/members/adapted/*` + novo `removed-and-granted.test.ts`; antigo apagado com `rm`) | `packages/chord/test/host/members/adapted/*` |
| `packages/chord/test/host/admission.test.ts` | DU | resolvido (delta portado nos 7 arquivos de `host/admission/admission/*`, incluindo `DecisionOwner.version` em `decision-values.test.ts`; antigo apagado com `rm`) | `packages/chord/test/host/admission/admission/*` |
| `packages/chord/test/host/admission/revocation.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/admission/revocation.test.ts` |
| `packages/chord/test/host/admission/route-admission.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/admission/route-admission.test.ts` |
| `packages/chord/test/host/attempt.test.ts` | DU | resolvido (delta portado nos 5 arquivos de `host/object/attempt/*` + novo `followed-members.test.ts` para ERNDL-1242; antigo apagado com `rm`) | `packages/chord/test/host/object/attempt/*` |
| `packages/chord/test/host/host.test.ts` | DU | resolvido (delta portado em `host/host/*`; antigo apagado com `rm`) | `packages/chord/test/host/host/*` |
| `packages/chord/test/host/members/events.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/members/events.test.ts` |
| `packages/chord/test/host/members/members.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/members/members.test.ts` |
| `packages/chord/test/host/object.test.ts` | DU | resolvido (delta portado em `host/object/object/*` e `reload/*` + novos `reload/versions-and-grants.test.ts` e `reload/version-refusals.test.ts`; antigo apagado com `rm`) | `packages/chord/test/host/object/object/*` |
| `packages/chord/test/host/object/dependencies.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/object/dependencies.test.ts` |
| `packages/chord/test/host/object/follow.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/object/follow.test.ts` |
| `packages/chord/test/host/queries/list.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/queries/list.test.ts` |
| `packages/chord/test/host/queries/named-query/reloads.test.ts` | UU | resolvido (delta em `reloads` e `joins-projection-and-staging`; 1445 linhas novas de fachada divididas em 3 arquivos <= 800 linhas) | `packages/chord/test/host/queries/named-query/*` |
| `packages/chord/test/host/queries/query-reader.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/queries/query-reader.test.ts` |
| `packages/chord/test/host/queries/tiling.test.ts` | UD | removido com `rm` (`main` removeu `tiling` em ERNDL-1177; épico só atualizou imports) | (removido) |
| `packages/chord/test/host/reference/ref-state.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/reference/ref-state.test.ts` |
| `packages/chord/test/host/reference/reference-keys.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/reference/reference-keys.test.ts` |
| `packages/chord/test/host/reference/reference-source.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/reference/reference-source.test.ts` |
| `packages/chord/test/host/reference/reference.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/reference/reference.test.ts` |
| `packages/chord/test/host/reload/staging.test.ts` | UU | resolvido (imports) | `packages/chord/test/host/reload/staging.test.ts` |
| `packages/chord/test/host/routines/routines/on.test.ts` | UU | resolvido (`recorded()`, `defineDocument`, ticks/grants, `waitFor` nos 3 arquivos do diretório) | `packages/chord/test/host/routines/routines/*` |
| `packages/chord/test/jobs/job.test.ts` | DU | resolvido (delta portado em `jobs/job/*`; antigo apagado com `rm`) | `packages/chord/test/jobs/job/*` |
| `packages/chord/test/jobs/persisted.test.ts` | DU | resolvido (delta portado em `jobs/persistence/persisted/*`, incluindo timeout `60_000` no teste de overflow; antigo apagado com `rm`) | `packages/chord/test/jobs/persistence/persisted/*` |
| `packages/chord/test/registries/record/contributions-and-reloads.test.ts` | UU | resolvido (`defineDocument` nos 2 arquivos + 3 blocos `describe` ERNDL-1191 de `main`, 753 linhas) | `packages/chord/test/registries/record/*` |
| `packages/chord/test/surfaces/variant.test.ts` | UD | removido com `rm` (`main` removeu `surfaces/variant` em D149; épico só atualizou import de `support`) | (removido) |
| `packages/chord/test/contracts/schema/fingerprint.test.ts` | extra (specifier) | resolvido (`../support.ts` -> `../../support/*`) | `packages/chord/test/contracts/schema/fingerprint.test.ts` |
| `packages/chord/test/surfaces/preferences/preference.test.ts` | extra (specifier) | resolvido (`../support.ts` -> `../../support/*`) | `packages/chord/test/surfaces/preferences/preference.test.ts` |
| 21 arquivos `AM` no escopo (`contracts/{cached,declare,images,ticks}`, `host/{cached-member,cached-table,list-cost,list-model,member-reads,ordered-list,ordered-member,ordered-projected,ordered-source,ordered-window,retained}`, `host/fixtures/{followed,ordered,records}`, `host/grantable-model/{plugins,runner}`, `surfaces/live`) | extra (specifier) | resolvido (`../support.ts` / `../../support.ts` -> `support/{hosts,links,observation,stores,test-contracts}.ts`, e `src/host/object.ts` -> `src/host/object/object.ts` em `retained.test.ts`, `cached-member.test.ts` e `grantable-model/runner.ts`) | mesmos caminhos |
| `packages/chord/test/host/object/encapsulation.test.ts` | extra (API `main`) | atualizado `ATTEMPT_MEMBERS` e `OBJECT_MEMBERS` para refletir a API pública de `Attempt` e `ChordObject` na `main` (removidos `queryMember`/`state`/`variant`/`hydrated`; adicionados `cache`/`demand`/`document`/`granted`/`ordered`/`refusalAt`/`resolve*`/`subscribeCommit`/`documentFailed`/`grantedFor`/`hydratedFor`/`memberDemand`/`memberFollowed`/`queriesChanged`) | `packages/chord/test/host/object/encapsulation.test.ts` |

## Decisões

- **`packages/chord/test/support/*` preserva a divisão do épico**: todo o delta de `main` em `support.ts` (incluindo `settledHeap`, `Equal`, `following`, `collectedWithin`, `compileCountingStore`/`listCountingStore`/`visitCountingStore` via `../sqlite/fake-durable-object-storage.ts`, `archiveStore(options?, on?)`, helpers de ticks/grants em `links.ts`, e `defineDocument`/`Desk`/`Match` em `test-contracts.ts`) foi distribuído nos 4 módulos existentes (`observation.ts`, `stores.ts`, `links.ts`, `test-contracts.ts`); `hosts.ts` permaneceu inalterado. Exportações comparadas 1:1 com `ab160f5f3:packages/chord/test/support.ts` (0 faltantes, 0 sobras).
- **Novos arquivos criados em diretórios divididos para manter limite de 800 linhas e <= 7 arquivos/diretório (ADR-0035)**:
  - `packages/chord/test/host/queries/named-query/{facade-test-support.ts,facade-reads-and-moves.test.ts,facade-lifecycle-and-gaps.test.ts}` (6 arquivos no diretório, máx. 632L).
  - `packages/chord/test/host/members/adapted/removed-and-granted.test.ts` (7 arquivos no diretório, máx. 546L).
  - `packages/chord/test/host/object/attempt/followed-members.test.ts` (6 arquivos no diretório, máx. 593L).
  - `packages/chord/test/host/object/object/reload/{versions-and-grants.test.ts,version-refusals.test.ts}` (5 arquivos em `reload/`, máx. 582L; `object/` permanece com 7 arquivos, máx. 218L).
  - Em `packages/chord/test/host/admission/admission/`, os novos blocos couberam nos 7 arquivos existentes (máx. 572L), preservando o teto de 7 arquivos sem criar subdiretório.
- **`packages/chord/test/host/object/encapsulation.test.ts` (ADR-0038)**: atualizado conforme a superfície pública de `Attempt` e `ChordObject` em `ab160f5f3` (`68` membros de protótipo cada, `10` campos próprios em `ChordObject`), sem abrir campos internos. Depende de M1 manter a mesma superfície pública ao concluir os DUs `src/host/attempt.ts` e `src/host/object.ts`.
- **Arquivos novos/expandidos pela `main` acima de 800 linhas (não divididos pelo épico)**: 13 arquivos adicionados pela `main` ou expandidos em `UU` 1:1 (`list.test.ts`, `follow.test.ts`, `ordered-list.test.ts`, `ordered-source.test.ts`, `route.test.ts`, `reference.test.ts`, `route-admission.test.ts`, `cached-table.test.ts`, `query-reader.test.ts`, `grantable-model/runner.ts`, `list-model.test.ts`, `declare.test.ts`, `ordered-window.test.ts`) ficaram acima de 800 linhas e não foram refatorados neste merge para não ampliar o escopo além da resolução de conflitos e imports.

## Arquivos apagados com rm

- `packages/chord/test/support.ts`
- `packages/chord/test/host/adapted.test.ts`
- `packages/chord/test/host/admission.test.ts`
- `packages/chord/test/host/attempt.test.ts`
- `packages/chord/test/host/host.test.ts`
- `packages/chord/test/host/object.test.ts`
- `packages/chord/test/host/queries/tiling.test.ts`
- `packages/chord/test/jobs/job.test.ts`
- `packages/chord/test/jobs/persisted.test.ts`
- `packages/chord/test/surfaces/variant.test.ts`

## Ripples fora do escopo

| path | exact old text | exact new text | why |
| --- | --- | --- | --- |

(Nenhum: todas as referências de `src/` usadas pelos 182 arquivos sob o escopo de M5a passaram com 0 `UNRESOLVED` e 0 `MISSING` em `check-named-imports.py` e `fix-merge-specifiers.py`.)

## Não resolvido

(nenhum)

## Diário

- 2026-12-04 09:53: checkpoint inicial criado com os 30 itens da lista `M5a-chord-test.tsv`.
- 2026-12-04 10:00: resolvidos `support.ts` (DU -> `support/*`), `tiling.test.ts` (UD -> `rm`), `variant.test.ts` (UD -> `rm`), os 16 `UU` só de imports e 2 arquivos auto-mesclados com `../support.ts` (`fingerprint.test.ts`, `preference.test.ts`).
- 2026-12-04 10:06: resolvidos os 4 `UU` com split (`keyed-slot`, `registries/record`, `host/routines`, `host/queries/named-query` com 3 arquivos novos de fachada).
- 2026-12-04 10:11: portados 5 dos 7 `DU` restantes (`jobs/job`, `jobs/persisted`, `host/host`, `host/adapted` + `removed-and-granted.test.ts`, `host/attempt` + `followed-members.test.ts`) e antigos removidos com `rm`.
- 2026-12-04 10:17: concluídos `host/object.test.ts` (DU -> `host/object/object/*` + `reload/{versions-and-grants,version-refusals}.test.ts`) e `host/admission.test.ts` (DU -> `host/admission/admission/*`, incluindo `DecisionOwner.version`), ambos antigos removidos com `rm`.
- 2026-12-04 10:21: varredura completa nos 182 arquivos `.ts` do escopo: corrigidos 21 imports residuais de `../support.ts` / `../../support.ts` e 3 de `src/host/object.ts`; atualizado `host/object/encapsulation.test.ts` para a API pública da `main`; corrigida importação duplicada em `registries/record/contributions-and-reloads.test.ts` e imports não usados. `biome check --write`, `check-named-imports.py` e `fix-merge-specifiers.py` concluídos com saída `0` nos 182 arquivos e 0 marcadores de conflito.
