# 07c: layout dos diretórios de domínio do Chord (fase 1, só mover)

Lane L07C. Donos: packages/chord/src/{contracts,data,documents,jobs,link,remote,state,surfaces,sync,tui} e os testes espelho, mais test/state-{draft,fuzz,value}.test.ts.
Mapas de movimento (fonte da verdade, formato `old<TAB>new`): `layout-maps/L07C-<área>.tsv` (contracts, data, documents, jobs, link, remote, state, surfaces, sync, tui).

## Diário

- 2026-12-01 início: inventário e baseline feitos (77 arquivos de teste, 1531 testes passando, 0 falhas). Plano e mapas escritos, dry-run valida todos. Próximo: aplicar os mapas um a um (contracts, data, documents, jobs, link, remote, state, surfaces, sync, tui), tsc filtrado após cada um.

## Estrutura antes (over-7-code-files, arquivos de código diretos)

src: contracts=13, data=8, documents=13, jobs=10, link=12, remote=10, state=8, surfaces=18, sync=8, tui=8. test: contracts=10, documents=11, link=8, remote=9, surfaces=14.

## Árvore alvo (index.ts e internal.ts ficam na raiz de cada área: entradas/barris, importados por todo o pacote)

Regra: o teste de src/<área>/<sub>/<arq>.ts fica em test/<área>/<sub>/<arq>.test.ts.
- contracts/: declarações de tipos de objeto (raiz: index, internal, contract, declare, host-kind, names, params)
  - versions/: evolução de versões (accepts, evolve, history)
  - schema/: schema do app e forma normal (constructors [era schema.ts], snapshot, fingerprint)
- data/: checagens por chamada e principals (raiz: index, internal, args, params, principal, validator)
  - errors/: tipos de erro e causas de falha (chord-error [era errors.ts], failure)
- documents/: documentos do objeto (raiz: index, internal, definition, documents, handles, slot, persistence)
  - keyed/: documentos com chave (keyed-slot, residency, address-source)
  - transactions/: transações e sua fila serial (transaction, line, fence)
- jobs/: jobs (raiz: index, internal, definition, job)
  - runs/: execuções em memória (records, run, running)
  - persistence/: registros persistidos de execução (persisted, stored, run-states)
- link/: links entre hosts (raiz: index, internal, link, channel)
  - protocol/: o que viaja no fio (message, part, values, errors)
  - codecs/: bytes da mensagem (binary, text)
  - transports/: IPC e WebSocket (ipc, websocket); testes: fixtures/ipc-echo.ts junto do teste de ipc
- remote/: objetos remotos sobre links (raiz: internal, host-link, path)
  - provider/: lado que serve holds (provider, hold, relay, calls)
  - consumer/: lado que detém referências remotas (consumer, remote-object, replica)
- state/: watchables, derives, batch (raiz: index, internal, batch, derive, writable)
  - sources/: fontes observáveis (framed, native-source, watchable)
- surfaces/: parte portátil das superfícies de cliente (raiz: index, client, connection, page-state, variant)
  - languages/ (language, messages, translations, format, active-language); themes/ (themes, active-theme);
    preferences/ (preference, locale-choice, theme-choice); plugin-scripts/ (scripts, registered, loaded)
- sync/: sync de sessão (raiz: index, batch, client, lines, remote); directory-backed/: sync sobre diretório (files, filesystem, state)
- tui/: lado sandbox do terminal (raiz: index, runtime, scope, terminal, theme); launcher-link/: ponte com o launcher (bridge, channel, frames)
- Testes soltos `test/state-{draft,fuzz,value}.test.ts` -> `test/state/` (por decisão do brief). OBSERVAÇÃO: os três testam `track()`/`applyImmutable` de `src/delta`, não `src/state`; o lugar correto pelo espelho seria o dos testes do delta (lane L07D/dono de delta). Sugestão ao orquestrador: mover para a pasta dos testes de delta.
- Entradas públicas (exports/tsconfig paths) dentro das áreas: `src/tui/index.ts` e `src/sync/index.ts`; não se movem.

## Renomeações (além de mover)

- data/errors.ts -> data/errors/chord-error.ts (evita errors/errors.ts)
- contracts/schema.ts -> contracts/schema/constructors.ts (evita schema/schema.ts; os testes seguem)
- 2026-12-01 aplicados: contracts, data, documents, jobs (tsc ainda não checado). Próximo: link, remote, state, surfaces, sync, tui.
- 2026-12-01 aplicados todos os mapas (tui precisou de retry por index.lock alheio). Próximo: tsc filtrado, biome, README dos dirs, ripples, estrutura, testes finais.
