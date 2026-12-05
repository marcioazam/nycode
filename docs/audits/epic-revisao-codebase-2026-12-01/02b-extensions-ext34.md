# Revisão — `extensions` célula `EXT34` (`subagent` raiz, `fleet`, `fleet-ui`, `detach`)

- **Célula**: `EXT34`
- **Prefixo de achados**: `U02-EXT34`
- **Worktree**: `~/source/nycode-epic-codebase-review` (branch `epic/codebase-review-2026-12-01`, HEAD `fe5e1035f`, `./test.sh` verde em `eecf17bb4`)
- **Escopo**:
  - `packages/coding-agent/src/extensions/subagent/{README.md,delegation.ts,dispatch.ts,index.ts,session-notices.ts,tool-description.ts}`
  - `packages/coding-agent/src/extensions/subagent/fleet/**`
  - `packages/coding-agent/src/extensions/subagent/fleet-ui/**`
  - Espelhos em `packages/coding-agent/test/extensions/subagent/{delegation-e2e.test.ts,delegation-unit.test.ts,register.test.ts,detach/**,fleet/**,fleet-ui/**}`
- **Revisão de `H-044` (`TF-EXT-B`)**: revisada em `fleet/background.ts` e `test/extensions/subagent/fleet/background-hardening.test.ts`; correção validada sem refazer, apenas alinhada a tipagem estrita (`exactOptionalPropertyTypes` / `noUncheckedIndexedAccess`).

## Inventário

43 arquivos no total (41 originais + 2 novos: `src/extensions/subagent/dispatch.ts` e `test/extensions/subagent/delegation-unit.test.ts`; 13.281 linhas). Todos os 41 arquivos originais foram lidos integralmente antes das edições.

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `packages/coding-agent/src/extensions/subagent/README.md` | 195 | sim | atualizado com `dispatch.ts` e `delegation.ts` |
| `packages/coding-agent/src/extensions/subagent/delegation.ts` | 215 | sim | `U02-EXT34-007` |
| `packages/coding-agent/src/extensions/subagent/dispatch.ts` | 178 | sim (novo) | split de `index.ts`, tagged union `DetachRaceResult` |
| `packages/coding-agent/src/extensions/subagent/index.ts` | 654 | sim | split de 800 -> 654 linhas, `sharedSlot`, tipagem estrita |
| `packages/coding-agent/src/extensions/subagent/session-notices.ts` | 26 | sim | — |
| `packages/coding-agent/src/extensions/subagent/tool-description.ts` | 29 | sim | — |
| `packages/coding-agent/src/extensions/subagent/fleet/background.ts` | 791 | sim | `U02-EXT34-001`, `U02-EXT34-002`, `U02-EXT34-006`, revisão `H-044` |
| `packages/coding-agent/src/extensions/subagent/fleet/detach.ts` | 181 | sim | tagged union `DetachRaceResult`, `WeakMap` + `sharedSlot` |
| `packages/coding-agent/src/extensions/subagent/fleet/inbox.ts` | 89 | sim | `sharedSlot` |
| `packages/coding-agent/src/extensions/subagent/fleet/source.ts` | 375 | sim | `U02-EXT34-005`, `sharedSlot`, remoção de cast `undefined as unknown` |
| `packages/coding-agent/src/extensions/subagent/fleet/store.ts` | 310 | sim | `U02-EXT34-006`, `sharedSlot`, fronteira Node error sem cast |
| `packages/coding-agent/src/extensions/subagent/fleet/tracker.ts` | 410 | sim | `U02-EXT34-004`, eliminação de `Record<string, any>` |
| `packages/coding-agent/src/extensions/subagent/fleet/types.ts` | 228 | sim | mantida opcionalidade exata em `BackgroundRun` |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/index.ts` | 235 | sim | `U02-EXT34-008`, tipagem estrita |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/panel.ts` | 616 | sim | `U02-EXT34-003`, remoção de `!`, tupla de 3 variantes |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/section.ts` | 38 | sim | reutilizado `editorOwnsFocus` em `fleet-ui/index.ts` |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/view-model.ts` | 243 | sim | remoção de `!`, tipagem estrita |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/viewer.ts` | 502 | sim | `selectedId` condicional para `exactOptionalPropertyTypes` |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/style/chrome.ts` | 315 | sim | remoção de 5 `!` |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/style/palette.ts` | 84 | sim | remoção de cast `as` e `!` em `parseColors` |
| `packages/coding-agent/src/extensions/subagent/fleet-ui/style/runtime-label.ts` | 44 | sim | — |
| `packages/coding-agent/test/extensions/subagent/delegation-e2e.test.ts` | 208 | sim | tagged union `Reply`, remoção de `!` |
| `packages/coding-agent/test/extensions/subagent/delegation-unit.test.ts` | 185 | sim (novo) | TDD `U02-EXT34-007` + 4 propriedades `fast-check` |
| `packages/coding-agent/test/extensions/subagent/register.test.ts` | 81 | sim | — |
| `packages/coding-agent/test/extensions/subagent/detach/async-default-routing.test.ts` | 158 | sim | tagged union `raceDetach`, remoção de `any` |
| `packages/coding-agent/test/extensions/subagent/detach/detach-capacity.test.ts` | 68 | sim | tagged union `raceDetach`, remoção de `any` e `!` |
| `packages/coding-agent/test/extensions/subagent/fleet/background-hardening.test.ts` | 604 | sim | TDD `U02-EXT34-001`, `002`, `004`, `005`, `006` + 2 propriedades `fast-check` |
| `packages/coding-agent/test/extensions/subagent/fleet/fleet-entry.test.ts` | 467 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet/fleet-faults.test.ts` | 348 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet/fleet-lifecycle.test.ts` | 420 | sim | tagged union `raceDetach` |
| `packages/coding-agent/test/extensions/subagent/fleet/fleet-spawn.test.ts` | 633 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet/fleet.test.ts` | 555 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet/tracker.test.ts` | 301 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet/sync/fleet-sync.test.ts` | 175 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet/sync/reload.test.ts` | 196 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet/sync/send.test.ts` | 592 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet-ui/assembled-display.test.ts` | 242 | sim | remoção de todos os `any` |
| `packages/coding-agent/test/extensions/subagent/fleet-ui/display-polish.test.ts` | 505 | sim | remoção de todos os `any`, `PanelView` e `FleetSource` tipados |
| `packages/coding-agent/test/extensions/subagent/fleet-ui/fleet-ui-layout.test.ts` | 349 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet-ui/fleet-ui.test.ts` | 712 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet-ui/fleet-viewer.test.ts` | 210 | sim | — |
| `packages/coding-agent/test/extensions/subagent/fleet-ui/sanitize.test.ts` | 352 | sim | TDD `U02-EXT34-003`, `008` + 3 propriedades `fast-check` |
| `packages/coding-agent/test/extensions/subagent/fleet-ui/viewer.test.ts` | 162 | sim | — |

## Achados

### `U02-EXT34-001` — Buffer `trackerBuffer` sem limite em `driveRun` contornava o teto de 1 MiB em stdout (ALTO)

- **Arquivo**: `packages/coding-agent/src/extensions/subagent/fleet/background.ts`
- **Problema**: `createJsonlOutputParser` descartava linhas acima de 1 MiB (`MAX_STDOUT_LINE_BYTES`), mas `driveRun` mantinha um segundo acumulador paralelo (`trackerBuffer`) sem teto algum para alimentar `tracker.onLine(line)`. Um subagente em background emitindo uma linha gigante sem `\n` (ou um evento JSONL > 1 MiB) crescia `trackerBuffer` sem limite até OOM, reabrindo parcialmente o achado herdado `S02R0-S01-F`.
- **Correção**: adicionado callback opcional `onLine?: (line: string) => void` a `createJsonlOutputParser`, chamado dentro de `takeLine` somente após a verificação `raw.length > MAX_STDOUT_LINE_BYTES`; `trackerBuffer` foi removido de `driveRun`, passando `tracker ? (line) => tracker.onLine(line) : undefined` ao parser.

### `U02-EXT34-002` — `copySessionTranscript` gravava em caminho previsível em `os.tmpdir()` seguindo symlink (ALTO)

- **Arquivo**: `packages/coding-agent/src/extensions/subagent/fleet/background.ts`
- **Problema**: ao encerrar uma execução em background atingida por `maxTurns`, `copySessionTranscript` fazia `fs.copyFileSync(src, path.join(os.tmpdir(), \`nycode-subagent-capped-${run.id}.jsonl\`))` sem `COPYFILE_EXCL` e só aplicava `chmodSync(..., 0o600)` depois da cópia. Em `/tmp` compartilhado, um symlink pré-plantado nesse nome previsível permitia sobrescrever arquivo arbitrário do usuário, além de expor janela pré-chmod.
- **Correção**: validado `validRunId(run.id)`, criado diretório privado `0o700` via `fs.mkdtempSync(path.join(os.tmpdir(), "nycode-subagent-capped-"))` + `fs.chmodSync(dir, 0o700)`, copiado com `fs.constants.COPYFILE_EXCL` para `${dir}/${run.id}.jsonl` + `fs.chmodSync(dest, 0o600)`, removendo `dir` no `catch`.

### `U02-EXT34-003` — `descendantCount` sem detecção de ciclo causava estouro de pilha (MÉDIO)

- **Arquivo**: `packages/coding-agent/src/extensions/subagent/fleet-ui/panel.ts`
- **Problema**: `descendantCount(records, id)` fazia recursão cega sobre `records.filter((r) => r.parentId === id)`. Um registro corrompido ou adulterado em disco com auto-referência (`a -> a`) ou ciclo (`a -> b -> a`) disparava `RangeError: Maximum call stack size exceeded` ao renderizar ou confirmar parada no painel.
- **Correção**: adicionado conjunto `seen = new Set<string>([id])` propagado na recursão, ignorando nós já visitados.

### `U02-EXT34-004` — `Tracker` aceitava `NaN`/`Infinity` em custo/tokens e persistia `toolName` sem sanitização (MÉDIO)

- **Arquivo**: `packages/coding-agent/src/extensions/subagent/fleet/tracker.ts`
- **Problema**: `onMessageEnd` fazia `Number(u.cost?.total) > 0` (que é `true` para `"Infinity"` e contamina `rec.cost` com `Infinity`) e aceitava valores negativos ou não-finitos em contadores de tokens (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`). Além disso, `ev.toolName` era gravado cru em `TranscriptItem.tool` em `tool_execution_start`/`tool_execution_end`, sem passar por `cleanMeta`.
- **Correção**: substituído `type Json = Record<string, any>` por `Record<string, unknown>` com helpers `asRecord`, `finiteNumber` e `finiteCount` (`Number.isFinite(n) && n > 0`), e aplicado `cleanMeta(ev.toolName)` antes de gravar `TranscriptItem.tool`.

### `U02-EXT34-005` — `fs.watch` em `fleet/source.ts` não chamava `unref()` (MÉDIO)

- **Arquivo**: `packages/coding-agent/src/extensions/subagent/fleet/source.ts`
- **Problema**: `ticker` e `debounce` chamavam `.unref()`, mas `const w = fs.watch(dir, fire)` em `tryWatch` permanecia referenciado, mantendo o event loop do Node vivo se um consumidor não desinscrevesse o listener antes do término do processo.
- **Correção**: adicionado `w.unref?.()` imediatamente após `fs.watch(dir, fire)`.

### `U02-EXT34-006` — Vazamento de `rebuiltPromptDir` em retomadas repetidas e de `transcriptBytes` em `removeFleetDir` (MÉDIO)

- **Arquivos**: `packages/coding-agent/src/extensions/subagent/fleet/background.ts`, `packages/coding-agent/src/extensions/subagent/fleet/store.ts`
- **Problema**: em `background.ts`, retomadas consecutivas de uma execução em background sobrescreviam `run.rebuiltPromptDir` sem remover o diretório temporário anterior; em `store.ts`, `removeFleetDir()` removia o diretório do disco mas nunca limpava as entradas de `transcriptBytes` com prefixo `${dir}${path.sep}`, acumulando chaves em memória entre sessões/reloads.
- **Correção**: `writeResumePromptFile` remove o `run.rebuiltPromptDir` anterior antes de registrar o novo; `removeFleetDir()` exclui de `transcriptBytes` toda chave iniciada por `${dir}${path.sep}`.

### `U02-EXT34-007` — `structured_output` passava `undefined` a `fs.writeFileSync` quando o resultado vinha ausente (BAIXO)

- **Arquivo**: `packages/coding-agent/src/extensions/subagent/delegation.ts`
- **Problema**: com schema não-objeto (`wrapped: true`), uma chamada de ferramenta sem a chave `result` produzia `JSON.stringify(undefined) === undefined`, que caía direto em `fs.writeFileSync(file, undefined, ...)` lançando `TypeError [ERR_INVALID_ARG_TYPE]` em vez de erro claro de ferramenta.
- **Correção**: verificado `if (serialized === undefined) throw new Error("structured_output received an undefined result.")` antes de gravar.

### `U02-EXT34-008` — Duplicação de `editorOwnsFocus` e retenção de `main.ctx` após `session_shutdown` em `fleet-ui/index.ts` (BAIXO)

- **Arquivo**: `packages/coding-agent/src/extensions/subagent/fleet-ui/index.ts`
- **Problema**: `editorOwnsFocus` estava copiada literalmente de `fleet-ui/section.ts`, e `session_shutdown` executava `cleanup()` sem limpar `main.ctx` nem o cache `usage`, retendo referência ao `ExtensionContext` da sessão encerrada.
- **Correção**: removida a cópia local e importado `editorOwnsFocus` de `./section.ts`; adicionado `delete main.ctx; dropUsage();` no handler de `session_shutdown`.

### Hipóteses descartadas (falsificadas na leitura)

- **Timers em `ViewerComponent` / `TasksComponent`**: falsificada — `showExtensionCustom` invoca `target?.dispose?.()` no fechamento.
- **Limpar `active` em `stopInboxWatcher()`**: descartada — `test/extensions/subagent/fleet/sync/send.test.ts:173-175` exige que `session_shutdown` drene `active` após `stopInboxWatcher()`.
- **Limpar marcador `.stop` em `ESRCH`**: descartada — `test/extensions/subagent/fleet/fleet-faults.test.ts:65` exige que `stopOrigin` permaneça `"user"` após `ESRCH`.

## TDD

Pela regra do dono (2026-12-02), a lane não executa `vitest`/`tsc`/`./test.sh`; a tabela registra o teste de regressão escrito, a falha RED esperada antes da correção e o comportamento GREEN após a correção.

| Achado | Teste | RED esperado (antes do fix) | GREEN (após o fix) |
| --- | --- | --- | --- |
| `U02-EXT34-001` | `test/extensions/subagent/fleet/background-hardening.test.ts` — `drops stdout lines larger than 1 MiB before forwarding to onLine...` | `createJsonlOutputParser` não aceitava 3º argumento `onLine`; `driveRun` acumulava `trackerBuffer` sem limite | Linha > 1 MiB descartada antes de `onLine`; linha válida seguinte chega ao parser e a `onLine` |
| `U02-EXT34-002` | `test/extensions/subagent/fleet/background-hardening.test.ts` — `writes capped background transcripts into a private 0o700 dir...` | Symlink em `tmpdir()/nycode-subagent-capped-<id>.jsonl` era seguido e sobrescrevia `victim` | `victim` permanece `"untouched"`; destino fica em dir `0o700` com modo `0o600` e citado em `partialSummary` |
| `U02-EXT34-003` | `test/extensions/subagent/fleet-ui/sanitize.test.ts` — `U02-EXT34-003: panel.descendantCount handles self-parent...` | `RangeError: Maximum call stack size exceeded` em `a -> a` e `a -> b -> a` | Retorna `0`, `1` e `2` em tempo finito para ciclos de 1, 2 e 3 nós |
| `U02-EXT34-004` | `test/extensions/subagent/fleet/background-hardening.test.ts` — `guards non-finite cost/tokens and sanitizes toolName...` | `rec.cost` virava `Infinity` e `item.tool` preservava ESC/OSC 52 | `rec.cost === 0`, contadores negativos/não-finitos ignorados e `item.tool === "bash"` |
| `U02-EXT34-005` | `test/extensions/subagent/fleet/background-hardening.test.ts` — `unrefs the fleet directory fs.watch handle on subscribe` | `process.getActiveResourcesInfo()` aumentava em +1 handle `fs.watch` referenciado | Contagem de handles referenciados permanece igual antes e depois de `onChange` |
| `U02-EXT34-006` | `test/extensions/subagent/fleet/background-hardening.test.ts` — `cleans up previous rebuiltPromptDir on repeated raw resumes...` | `fs.existsSync(firstPromptDir)` permanecia `true` após segunda retomada | `firstPromptDir` removido na segunda retomada e `removeFleetDir()` reinicia estado de `transcriptBytes` |
| `U02-EXT34-007` | `test/extensions/subagent/delegation-unit.test.ts` — `rejects wrapped structured_output calls with missing result...` | Lançava `ERR_INVALID_ARG_TYPE` de `fs.writeFileSync` | Rejeita com `/undefined result/` e não cria arquivo de saída |
| `U02-EXT34-008` | `test/extensions/subagent/fleet-ui/sanitize.test.ts` — `U02-EXT34-008: editorOwnsFocus... and session_shutdown drops stale main context` | `ctx.getContextUsage()` continuava sendo chamado após `session_shutdown` + `message_end` | `usageCalls` não cresce após `session_shutdown` |

## Estrutura

- **Split de `src/extensions/subagent/index.ts`**: estava no teto exato de 800 linhas. Os helpers puros de despacho de modos (`backgroundRegistryResult`, `invalidModeResult`, `requestedModes`, `gateModeOf`, `runForegroundMode`, `runDetachableForeground`, `CompletionSink`) foram extraídos para `src/extensions/subagent/dispatch.ts` (178 linhas), reduzindo `index.ts` para 654 linhas com todas as re-exportações públicas intactas.
- **Limites de arquivo e diretório**:
  - Maior arquivo em `src/`: `fleet/background.ts` (791 <= 800 linhas).
  - Maior arquivo em `test/`: `fleet-ui/fleet-ui.test.ts` (712 <= 800 linhas).
  - Contagens por diretório (limite <= 7 arquivos de código):
    - `src/extensions/subagent/`: 5/7
    - `src/extensions/subagent/fleet/`: 7/7
    - `src/extensions/subagent/fleet-ui/`: 5/7
    - `src/extensions/subagent/fleet-ui/style/`: 3/7
    - `test/extensions/subagent/`: 3/7
    - `test/extensions/subagent/detach/`: 2/7
    - `test/extensions/subagent/fleet/`: 7/7
    - `test/extensions/subagent/fleet/sync/`: 3/7
    - `test/extensions/subagent/fleet-ui/`: 7/7

## Mapa de renomeações

Nenhum arquivo existente foi movido ou renomeado (apenas split de `index.ts` -> novo `dispatch.ts` e novo teste `delegation-unit.test.ts`). `check-path-fragments.py` executado sobre todos os caminhos de `EXT34`: `EXIT: 0` (`0 path fragments named something at a base tree and name nothing now`).

## Tipagem estrita (ADR-0037)

- **Tagged union em `fleet/detach.ts`**: `raceDetach<T>` agora retorna `DetachRaceResult<T> = { kind: "done"; done: T } | { kind: "detached"; detached: Promise<T> }`, eliminando o uso de `"detached" in out` em `dispatch.ts` e nos testes (`async-default-routing.test.ts`, `detach-capacity.test.ts`, `fleet-lifecycle.test.ts`). `Reply` em `delegation-e2e.test.ts` também virou união discriminada por `kind`.
- **Estado interno sem cast em `fleet/detach.ts` e `sharedSlot`**: `call as CallInternal` foi substituído por `internals: WeakMap<ForegroundCall, CallInternal>` dentro de `DetachState` (seguro para `/reload`); os slots globais de `detach.ts`, `inbox.ts`, `store.ts`, `source.ts` e `index.ts` migraram para `sharedSlot(...)`.
- **`BackgroundRun` mantido com opcionalidade exata (`exactOptionalPropertyTypes`)**: em vez de alargar os campos opcionais de `BackgroundRun` com `| undefined` (o que quebraria chamadores em `registry/registry-text.ts` e `core/modes.ts`), `fleet/background.ts` usa `delete run.<prop>` e spreads condicionais. O mesmo padrão foi aplicado em `fleet/tracker.ts`, `delegation.ts`, `index.ts`, `fleet-ui/{index,panel,view-model,viewer}.ts`.
- **Zero `any`, zero `!`, zero `@ts-ignore`/`@ts-expect-error` em todo o `src/` da célula**: eliminados `Record<string, any>` em `tracker.ts`, `undefined as unknown as FleetSource` em `source.ts`, `as NodeJS.ErrnoException` em `store.ts`, `as Array<...>` em `fleet-ui/index.ts`, 5 `!` em `style/chrome.ts`, `!` e `as` em `style/palette.ts`, `!` em `panel.ts` (com `statVariants` como tupla de 3 elementos) e `view-model.ts`, e todos os `any` nos testes próprios (`assembled-display.test.ts`, `display-polish.test.ts`, `async-default-routing.test.ts`, `detach-capacity.test.ts`).
- **Tradução de comentários para inglês**: comentários em português nos arquivos `src/` tocados (`delegation.ts`, `fleet-ui/{index,panel,view-model}.ts`) foram traduzidos para inglês preservando todas as strings de UI testadas.

## Testes

- **Regra do dono (2026-12-02)**: nenhum comando de execução de testes, `tsc`, `npm run check`, `npm run build`, `./test.sh`, cobertura ou `structure.py` foi rodado por esta lane; a verificação e a execução completa ficam para o gate da onda.
- **Formatação / Biome**: `biome check --write` rodado nos 24 arquivos `.ts` criados/modificados pela célula — `EXIT: 0`, zero erros, zero avisos, zero infos.
- **Verificações estáticas permitidas**: contagem de linhas (`<= 800`), arquivos por diretório (`<= 7`), varredura de `any`/`!`/`@ts-`/`.js` relativo/`import()`, e `check-path-fragments.py` (`EXIT: 0`) — todos limpos.

## Achados herdados

Revalidação dos 9 achados de `plano-remediacao-2026-11-27.md` no escopo de `EXT34` + `H-044`:

| ID | Status | Evidência / Ação |
| --- | --- | --- |
| `S02R0-S01-F` | **parcialmente presente -> corrigido** | `createJsonlOutputParser` já limitava linhas a 1 MiB, mas `trackerBuffer` em `fleet/background.ts` não tinha teto. Fechado em `U02-EXT34-001`. |
| `S02G2R3-001` | **corrigido de fato** | Sanitização de CSI/OSC/DCS/C1/C0 ativa em `tracker.ts`, `view-model.ts`, `panel.ts`, `viewer.ts` (coberta por `fleet-ui/sanitize.test.ts`). Complementada com `cleanMeta(ev.toolName)` em `U02-EXT34-004`. |
| `S02R2-12` | **corrigido de fato** | `fleet/store.ts` (`checkRootSafe`, modo `0o700`/`0o600`, `validRunId`) e `fleet/source.ts` (`pidOwnsRun`) validam posse e limites (cobertos por `fleet-lifecycle.test.ts` e `fleet-faults.test.ts`). |
| `S02G3R3-002` | **corrigido de fato** | `fleet/background.ts:740-743` mapeia `code === null` (morte por sinal externo) para `state = "failed"` e `exitCode = 1` (coberto por `background-hardening.test.ts`). |
| `S02R1-5` | **corrigido de fato** | `fleet/background.ts` trata falha síncrona de spawn e erro em `mkdtempSync` sem vazar slot (coberto por `background-hardening.test.ts`). |
| `S02G2R1-S1-F` | **corrigido de fato** | `fleet/detach.ts` e `fleet/background.ts` compartilham teto de 8 slots (`activeBackgroundRuns() + activeAutoBatchSlots() >= MAX_BACKGROUND_RUNS`, coberto por `detach-capacity.test.ts` e `background-hardening.test.ts`). |
| `S02G3R3-001` | **corrigido de fato** | `SubagentStart` hooks e isolamento de `sessionDir` ativos em `background.ts` e `background-hardening.test.ts`. |
| `S02G3R3-003` | **corrigido de fato** | `fleet/background.ts:718,722` protege `stdout`/`stderr` com listener `error` (evitando crash em pipe quebrado). |
| `T01R6-3` | **corrigido de fato** | `fleet/store.ts` usa escrita atômica via tmp + rename com `0o600` e `0o700`. |
| `H-044` (`TF-EXT-B`) | **corrigido de fato (revisado)** | `resumeBackgroundRun` em `fleet/background.ts` reavalia overrides e política em `rebuildManagedResumeSpawn`/`rebuildRawResumeSpawn` (coberto por `background-hardening.test.ts`). Mantido intacto, apenas alinhado a `exactOptionalPropertyTypes` e limpeza de `rebuiltPromptDir` (`U02-EXT34-006`). |

## Ripples fora do escopo

1. `packages/coding-agent/src/extensions/subagent/core/run.ts` (`EXT33`): `spawnChild` retorna união sem discriminador `{ proc } | { error }`, obrigando `if ("error" in spawned)` em `fleet/background.ts:643`. Converter para união com `kind` elimina esse último `in` interno.
2. `packages/coding-agent/src/extensions/footer/index.ts:73` (outra célula): comentário ainda cita `fleet-ui/chrome.ts` (movido para `fleet-ui/style/chrome.ts`).
3. Nota sobre `packages/coding-agent/src/extensions/subagent/handback/result-notes.ts:44` (`EXT33`): `writeCappedTranscript` já foi endurecido pela célula `EXT33` com `flag: "wx"`, `mode: 0o600` e fallback com UUID; não requer nova ação.

## Candidatos a teste de propriedade

### Implementados nesta revisão (`fast-check`)

- `test/extensions/subagent/delegation-unit.test.ts`:
  - `completedTurnPrefix`: prefixo válido, nunca termina em `user`, nenhum `toolCall` sem `toolResult`.
  - `withForkModel`: remove todo par `--model`/`--thinking` e termina com `["--model", model]`.
  - `outputSchemaError`: rejeita não-objetos e objetos > 32 KiB; aceita objetos planos pequenos.
  - `toolSchemaFor`: embrulha não-objetos em `result` e preserva objetos.
- `test/extensions/subagent/fleet/background-hardening.test.ts`:
  - `createJsonlOutputParser`: invariância a cortes arbitrários de chunks (`text`, `turns`, `cost`, `actions`, `onLine`).
  - `configuredRuntime`: nunca lança em `argv` arbitrário e só emite `effort` válido.
- `test/extensions/subagent/fleet-ui/sanitize.test.ts`:
  - `palette.parseColors`: nunca lança em texto arbitrário e só retorna triplas inteiras `[0..255]`.
  - `panel.descendantCount`: termina em `[0, n - 1]` em grafos arbitrários (incluindo ciclos).
  - `vm.buildRows` + `panel.renderRow`: zero bytes de controle crus e `visibleWidth <= width`.

### Candidatos restantes (fora da prioridade desta rodada)

- `fleet-ui/style/chrome.ts` (`layoutStatus`, `tabBar`): invariância de `visibleWidth <= width` para rótulos Unicode/CJK arbitrários em larguras pequenas (`[10..200]`).
- `fleet/store.ts` (`readJsonl` com offset arbitrário e linhas parciais UTF-8): preservação de fronteira de offset sem corromper caracteres multibyte.

## O que não foi feito e por quê

- Execução de `vitest`, `tsc`, `npm run check`, `npm run build`, `./test.sh`, cobertura e `structure.py`: proibida na lane pela regra do dono (2026-12-02); delegada ao gate da onda.
- Alterações em `core/run.ts` (`spawnChild`) e `footer/index.ts`: fora da partição `EXT34`; registradas em **Ripples fora do escopo**.
- Remoção do último `as never` em `delegation.ts:144` (`parameters: schema as never`): o tipo `TSchema` do TypeBox não aceita `Record<string, unknown>` dinâmico vindo de JSON Schema de ambiente sem cast na fronteira de registro de ferramenta.

## Diário

- 2026-12-04: Leitura integral do brief `extensions-review.md`, partição `EXT34`, `contrato-de-lane.md`, `AGENTS.md`, ADRs `0034..0039`, `TF-EXT-B.md` (H-044) e dos 41 arquivos originais da célula.
- 2026-12-04: Revalidação dos 9 achados herdados + `H-044`; descoberta da lacuna residual de `S02R0-S01-F` (`trackerBuffer` sem teto) e dos achados `U02-EXT34-001`..`008`.
- 2026-12-04: Aplicadas correções em 3 lotes de produção (A: `fleet/*`, B: `dispatch.ts` + `index.ts` + `delegation.ts` + `README.md`, C: `fleet-ui/**`) com split de `index.ts` (800 -> 654 linhas) e alinhamento integral à tipagem estrita (ADR-0037).
- 2026-12-04: Lote D concluído — atualizados 6 arquivos de teste existentes (tagged union `raceDetach`, remoção de `any` e `!`) e adicionados testes de regressão TDD para `U02-EXT34-001`..`008` + 9 propriedades `fast-check` em `delegation-unit.test.ts`, `background-hardening.test.ts` e `fleet-ui/sanitize.test.ts`.
- 2026-12-04: `biome check --write` limpo (`EXIT: 0`) em todos os 24 `.ts` tocados; `check-path-fragments.py` (`EXIT: 0`); `CHANGELOG.md` e relatório final `02b-extensions-ext34.md` atualizados.
