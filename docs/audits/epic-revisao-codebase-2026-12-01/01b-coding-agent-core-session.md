# 01b - packages/coding-agent core: session, trust, cwd-switch (lane CORE-SESS, prefixo U01-SESS)

Escopo: `packages/coding-agent/src/core/{session,trust,cwd-switch}/**` e `packages/coding-agent/test/core/{session,trust,cwd-switch}/**`.
Regra do dono (OWNER RULE): so codigo e testes; nada foi executado.

## Inventario

Todos lidos inteiros, exceto `store/conformance.ts` (so amostra: contrato exportado, sem achado).

| Arquivo | Linhas (antes -> depois) | Lido | Achados |
|---|---|---|---|
| session/session-manager.ts | 3079 -> 795 (fachada) | sim | 001-005, 015, 016 |
| session/messages.ts, session-cwd.ts | 196, 73 | sim | - |
| session/session-export.ts, usage-totals.ts | 45, 120 | sim | - (import re-apontado) |
| session/session-search.ts | 181 | sim | 006 |
| session/store/{file-store 283, memory-store 157, mirror-batcher 265, summary 130, types 85} | 920 | sim | 010-013, 015 |
| session/store/conformance.ts | 431 | amostra | - |
| trust/project-trust.ts, trust-manager.ts | 103, 441 | sim | 007-009 |
| cwd-switch/finders.ts, transaction.ts, transition.ts | 232, 243, 187 | sim | 014 |

## Diario

- Inicio: contrato, brief, ADR-0037/0024 lidos; relatorio criado.
- Lidos inteiros: session-manager.ts, cwd-switch/*, trust/*, session-search, session-export, session-cwd, messages, usage-totals, store/{file,memory}-store, summary, types, mirror-batcher. conformance.ts so por amostra (contrato exportado, sem achado).
- Feitos (codigo + teste, nada executado): trust (U01-SESS-007/008/009), session-search (006), file-store (010..013), finders (014). Falta: a divisao de session-manager.ts (entries/, file/, listing/) com os achados 001..005, 015.
- Divisao concluida (codigo): session-manager.ts 3079 -> 795 linhas; modulos novos em entries/, tree/, file/, listing/, store/session-mirror.ts; achados 001-005 e 016 corrigidos nela; testes novos em test/core/session/session-manager/integrity-hardening.test.ts; testes de reparo-na-leitura reescritos; CHANGELOG atualizado. NADA foi compilado nem executado (regra do dono).
- Plano da divisao (cumprido): SessionManager vira fachada; modulos puros em session/entries/*, I/O em session/file/*, listagem em session/listing/*, travas em file/write-lock.ts (SessionLockHandle, estado em campo #). Campos privados `cwd` e `fileEntries` continuam na classe (cwd-switch/transaction.ts os le).

## Achados

| id | severidade | arquivo:linha | evidencia | correcao | status |
|---|---|---|---|---|---|
| U01-SESS-006 | medium | session/session-search.ts `entryText`/`refresh` | uma linha `null` (ou bloco de conteudo `null`) num .jsonl lanca TypeError dentro da transacao do indice: ROLLBACK e toda busca do diretorio falha para sempre | `entryText(entry: unknown)` valida a forma; `refresh` le o JSON como `unknown` | corrigido |
| U01-SESS-007 | medium | trust/trust-manager.ts `writeTrustFile`/`writeTrustDigestFile` | `writeFileAtomicSync` mantem o modo de um arquivo existente: trust.json deixado 0666 por versao antiga continua legivel/gravavel por outros | `atomicWriteFileSync(path, data, { mode: 0o600 })` em toda gravacao; diretorio criado com 0o700 | corrigido |
| U01-SESS-008 | high | trust/trust-manager.ts `readTrustDigestFile` | digest store corrompido era lido como `{}`; `getEntry` religa todo `true` salvo a configuracao ATUAL do projeto (migracao de "sem digest"), anulando a invalidacao por mudanca de config | arquivo corrompido, nao-objeto ou digest nao-string lanca erro (como `readTrustFile`); ausente continua `{}` | corrigido |
| U01-SESS-009 | low | trust/trust-manager.ts `collectDigestFiles` | parametro `rootDir` recebido e repassado, nunca lido | removido | corrigido |
| U01-SESS-010 | medium | session/store/file-store.ts `parseJsonlEntries` | uma linha corrompida (append interrompido) faz `load` e `listSessionSummaries` lancarem: a sessao inteira e todas as outras do projeto somem da listagem; SessionManager ja ignora linhas ruins | `parseSessionEntries` (ignora linhas invalidas, valida a forma) | corrigido |
| U01-SESS-011 | medium | session/store/file-store.ts `append` | cauda sem `\n` (crash) engole a proxima entrada: as duas viram uma linha invalida | `endsOnLineBoundary`: o lote comeca em linha nova | corrigido |
| U01-SESS-012 | medium | session/store/file-store.ts `readSummarySidecar` | sidecar `{..."data":null}` passava na checagem `in` e `foldSessionSummary` lancava TypeError em todo `append` seguinte | `isSummaryRecord` valida tipos; forma errada = ausente | corrigido |
| U01-SESS-013 | low | session/store/file-store.ts `append` | sidecar perdido com transcricao existente: o resumo passava a contar so o lote novo (messageCount/firstMessage errados, sem backfill depois) | sem sidecar e com conteudo anterior: dobra a transcricao inteira | corrigido |
| U01-SESS-014 | low | cwd-switch/finders.ts `scanForCwd` | cwd do cabecalho comparado com `!==` de strings: no Windows (sem distincao de caixa) a sessao some, enquanto `SessionManager.list` usa `pathsEqual` | `pathsEqual` | corrigido |
| U01-SESS-001 | high | session-manager.ts `_getRawBranch` (era ~637) | `parentId` ciclico: o laco `while (current)` nao tinha `visited`; `evictColdPayloads` e `appendContextEdit` travavam (getBranch ja tinha) | `tree/entry-tree.ts walkToRoot` (conjunto `visited`) usado por `_getRawBranch` e `getBranch` | corrigido |
| U01-SESS-002 | high | session-manager.ts `_loadEntries`/`loadEntriesFromFile` | linha JSON que nao e objeto (`123`, `[]`, `null`) ou entrada sem `id` entrava em `fileEntries`: indice com `undefined`, folha errada, TypeError | `parseSessionEntryLine` exige objeto com `type` string; `retainIdentifiedEntries` apos a migracao; `migrateV1ToV2` registra os ids gerados | corrigido |
| U01-SESS-003 | high | `loadEntriesFromFile` | carregar escrevia no arquivo (newline final) mesmo com `readOnly: true` e sem a trava | leitura pura (`missingFinalNewline`); `SessionFileSync.adopt` repara so quando persiste, apos a trava | corrigido (contrato mudou, ver Testes) |
| U01-SESS-004 | medium | gravacao de sessao | arquivos e diretorios nasciam com o umask do processo (0644/0755): transcricoes legiveis por outros | arquivos 0o600 (`entry-file-writer`), diretorios 0o700 (`session-dirs`) | corrigido |
| U01-SESS-005 | medium | `rehydrateEntry` | fatia por offset lida sem checar o id: arquivo alterado por fora devolvia o payload de OUTRA entrada | `PayloadCache.rehydrate` mantem o stub se `parsed.id !== id` | corrigido |
| U01-SESS-015 | low | store/mirror-batcher.ts `.finally` | corrida entre o fim do dreno e novo `enqueue` | nao reproduzivel de forma deterministica sem executar | nao feito (ver o fim) |
| U01-SESS-016 | medium | `forkFrom` de arquivo v1/v2 | gravava cabecalho v3 sobre entradas nao migradas (sem `id`/`parentId`): a copia perdia a arvore | `writeForkedSession` migra as entradas de origem antes de gravar | corrigido |

## TDD

| id | teste | falha esperada sem a correcao |
|---|---|---|
| 006 | test/core/session/session-search.test.ts > indexes the other sessions when one file holds null lines... | TypeError `Cannot read properties of null (reading 'type')` em `refresh` |
| 007 | test/core/trust/trust-store-integrity.test.ts > tightens a trust store left world-readable | `expected 438 to be 384` (0o666 em vez de 0o600) |
| 008 | trust-store-integrity > refuses a corrupt digest store... / non-string digest | `store.get` devolve `true` (nao lanca) e reescreve o arquivo |
| 010 | test/core/session/store/file-store-recovery.test.ts > loads the intact entries around a corrupt line | `load` lanca SyntaxError |
| 011 | file-store-recovery > starts the next batch on a fresh line after a torn last line | `load` lanca / perde a entrada `b` |
| 012 | file-store-recovery > treats a sidecar of the wrong shape as absent | `append` lanca TypeError (`prev.data.cwd`) |
| 013 | file-store-recovery > rebuilds the summary from the whole transcript | messageCount 1 em vez de 3 |
| 014 | test/core/cwd-switch/finders-path-comparison.test.ts > matches paths that differ only by case on Windows | lista vazia em vez de `["s1"]` |
| 001 | session-manager/integrity-hardening.test.ts > terminates evictColdPayloads and appendContextEdit on a cyclic parent chain | trava (timeout do vitest) |
| 002 | integrity-hardening > drops lines that parse but are not entries | TypeError ao indexar, ou `getEntries()` com entradas sem id |
| 003 | integrity-hardening > leaves the bytes of a read-only open untouched; persistence/file-operations > does not write when reading..., never writes when the session opens read-only | bytes ganham `\n` |
| 004 | integrity-hardening > creates the session directory 0700 and the first file 0600; creates a forked session file 0600 | modo 0o644 / 0o755 |
| 005 | integrity-hardening > keeps the stub when the tracked slice holds another entry | devolve o payload da outra entrada |
| 016 | integrity-hardening > migrates a legacy source before forking it | entradas sem id / `parentId` nulo nas duas |

## Estrutura

Antes: `session/session-manager.ts` com 3079 linhas e todas as responsabilidades. Depois (ADR-0038, composicao, mesmos membros publicos de `SessionManager`):

| Diretorio / arquivo | Arquivos | Responsabilidade |
|---|---|---|
| session/session-manager.ts (795) | 1 | so a classe `SessionManager`: estado em memoria e superficie publica; termina com `installCwdFinders` (K23) |
| session/session-api.ts (66) | 1 | reexporta tudo que `session-manager.ts` exportava (tipos, funcoes, erros) |
| session/entries/ | 7 | tipos, ids, titulo, parse e migracao, construtores de entrada, consultas, payloads frios (puros) |
| session/tree/ | 2 | `context-projection`, `entry-tree` (`walkToRoot`, `indexEntries`, arvore, rotulos) |
| session/file/ | 7 | `write-lock` (`SessionLockHandle`), `entry-file` (leitura pura), `entry-file-writer`, `session-dirs`, `session-open`, `payload-cache`, `session-file-sync` |
| session/listing/ | 2 | `session-info`, `session-listing` |
| session/store/session-mirror.ts | +1 (7 no diretorio) | estado do espelho para `TranscriptMirrorBatcher` |

Diretorios com no maximo 7 arquivos de codigo (`session/` 7, `entries/` 7, `file/` 7, `store/` 7). A classe esta em 795 de 800 linhas: qualquer linha nova na classe exige extrair mais um modulo.

Decisao: `cwd` e `fileEntries` continuam `private` na classe (nao `#`), pois `cwd-switch/transaction.ts` os le e grava estruturalmente; os colaboradores novos ficam em campos `#` (`#file`, `#mirror`, `#payloads`). `_persist` publico foi mantido.

## Mapa de renomeacoes

Nenhum simbolo publico foi renomeado. Movimentos (todos continuam importaveis por `session/session-manager.ts` via `export * from "./session-api.ts"`): tipos de entrada -> `entries/entry-types.ts`; `parseSessionEntries`, `migrateSessionEntries` -> `entries/entry-parsing.ts`; `loadEntriesFromFile`, `findMostRecentSession` -> `file/entry-file.ts`; `SessionLockError`, `removeStaleSessionLock` -> `file/write-lock.ts`; `getDefaultSessionDir(Path)` -> `file/session-dirs.ts`; `SessionListProgress` -> `listing/session-listing.ts`; `buildSessionContext`, `buildContextEntries`, `buildSessionProjection` -> `tree/context-projection.ts`; `sanitizeSessionTitle`, `SESSION_TITLE_MAX_BYTES` -> `entries/session-title.ts`.

## Tipagem estrita

| Tipo | Escolha | Motivo |
|---|---|---|
| `NewSessionOptions`, `SessionOpenOptions`, `ResolveProjectTrustedOptions` (e opcoes do trust) | `x?: T \| undefined` (ADR-0037) | todos os leitores tratam `undefined` como ausente |
| `SessionHeader` (`parentSession`, `prRef`), entradas | `x?: T` + espalhamento condicional (`sessionHeader()`, builders) | tipos serializados em JSONL; a ordem das chaves persiste e nao muda |
| indexacao (`noUncheckedIndexedAccess`) | iteracao por valores, `toReversed`/`slice`, guarda explicita (`mirror-batcher.takeNextBatch`, `if (!next) break`) | sem `as`/`!` |

Nao alterados: casts de fronteira de confianca (`value as Record<string, unknown>` sobre JSON de disco em `file-store`, `conformance`, `finders`, `transaction`, rows do `node:sqlite` em `session-search`). Testes: 54 `any` em `cwd-switch/transition-and-finders.test.ts` (arquivo em 786 linhas, nao pode crescer), 6 em `persistence/migration.test.ts`, 21 em `tree/build-context.test.ts`, 4 em `tree/tree-traversal.test.ts` seguem como estao (avisos do biome, nao erros; trocar sem executar os testes arrisca regredir).

## Testes

Novos: `test/core/trust/trust-store-integrity.test.ts`, `test/core/session/session-search.test.ts`, `test/core/session/store/file-store-recovery.test.ts`, `test/core/cwd-switch/finders-path-comparison.test.ts`, `test/core/session/session-manager/integrity-hardening.test.ts`.

Contrato alterado (U01-SESS-003), em `persistence/file-operations.test.ts`:
- Antigo: `loadEntriesFromFile` acrescentava `\n` a uma ultima linha sem terminador ("adds a newline after an unterminated valid record" / "...malformed final fragment").
- Novo: `loadEntriesFromFile` nunca escreve; `SessionManager.open` (gravavel) termina a linha sob a trava; `open(..., { readOnly: true })` nunca escreve. Os dois testes antigos viraram "does not write when reading ..." e ganharam dois testes de `open` (gravavel e somente leitura). Razao: ler nao pode ter efeito colateral, e o reparo sem trava corria contra outro escritor. "does not modify an unterminated non-session file" permanece.

## Achados herdados

| id do plano | linha do plano | situacao revalidada |
|---|---|---|
| S01B0-003 (pai ciclico) | 16-plano-remediacao.md:193 | `getBranch` e agora `_getRawBranch` usam `walkToRoot` com `visited`; `cyclic-parent.test.ts` cobre `getBranch`/arvore e `integrity-hardening.test.ts` cobre evict e context edit (001) |
| S01G2REC-002 (rollback do cwd) | :199 | `cwd-switch/transaction.ts` nao foi alterado; `undo-after-append.test.ts` segue valido; a classe manteve `cwd`/`fileEntries` estruturais |
| S09R0-9 (codificacao do diretorio) | :509 | `encodeSessionDirName`/`encodeLegacySessionDirName` seguem em `cwd-switch/finders.ts`, usados por `file/session-dirs.ts`; sem mudanca |

## Ripples fora do escopo

Dois reexports temporarios (comentario `epic-integration`): `session/session-manager.ts` (`export * from "./session-api.ts"`) e `session/session-api.ts`. Ha 201 arquivos fora de `core/session/` que importam de `session/session-manager.ts` (verificado: todo nome importado existe em `session-api.ts`); a integracao os move para os modulos de definicao e remove o reexport.

Importadores por diretorio (`rg -l "session/session-manager" packages scripts docs/bench`): agent-session, compaction, modes/interactive (mode-actions, session-selectors, tree-selector), extensions, scripts/context-cost-stats.ts, scripts/session-transcripts.ts, e testes de core/session, agent-session, compaction, export-html, audit-regressions, suite. Padrao de cada ripple: `<arquivo> | from ".../session/session-manager.ts" | from ".../session/<entries|file|tree|listing>/<modulo>.ts" | o reexport sai`.

Outros:
- `docs/bench/coverage-map.json:67` | `"packages/coding-agent/src/core/session/session-manager.ts",` | acrescentar `"packages/coding-agent/src/core/session/{entries,file,tree,listing}/**"` na lista `sessions_resume` | os modulos novos saem do mapa de cobertura
- `scripts/fork/seams.txt:30` (K23) | `packages/coding-agent/src/core/session/session-manager.ts` | sem mudanca: a chamada `installCwdFinders` continua nesse arquivo
- `packages/coding-agent/docs/{compaction,session-format}.md` | links para `session-manager.ts` | apontar para `entries/entry-types.ts` onde falam de tipos de entrada | os tipos moveram
- `docs/ADR.md` | (nova entrada) | registrar "SessionManager por composicao (ADR-0038) e leitura de sessao sem escrita" | contrato de U01-SESS-003

## Candidatos a teste de propriedade

- `sanitizeSessionTitle`: idempotente e `<= SESSION_TITLE_MAX_BYTES` bytes UTF-8 para qualquer string.
- `parseSessionEntries(serialize(entries))` devolve as mesmas entradas; qualquer lixo intercalado nunca lanca.
- `walkToRoot` termina e nao repete ids para qualquer mapa de `parentId` (inclusive ciclos).
- `migrate(migrate(x)) == migrate(x)` (idempotencia da migracao).

## O que nao foi feito e por que

- Nada foi executado (regra do dono): sem tsc, vitest, build, cobertura nem scan de estrutura. Verificado so com biome (`check --write`, `noUndeclaredVariables`, `noUnusedImports`) e leitura.
- U01-SESS-015 (corrida do `.finally` do mirror-batcher): sem reproducao deterministica sem executar; sem teste, sem correcao.
- Entrada `{"type":"message"}` com id mas sem `message` ainda pode derrubar `hasConversation` e a montagem de contexto (a validacao exige objeto com `type`, nao a forma completa por tipo).
- `store/conformance.ts` lido so por amostra.
- Os `any` dos testes listados em "Tipagem estrita" e a cobertura de 80% por arquivo nos modulos novos ficam para o gate do orquestrador.
- Testes de propriedade (fast-check) nao escritos; candidatos acima.
