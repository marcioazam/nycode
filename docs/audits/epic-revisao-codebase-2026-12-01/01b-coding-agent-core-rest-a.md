# Revisao de codigo — `CORE-REST-A` (`packages/coding-agent` core restantes, metade A)

- **Lane**: `CORE-REST-A`
- **Prefixo de achados**: `U01-RA`
- **Escopo**:
  - `packages/coding-agent/src/core/{plugins,background-sessions,worktree,lifecycle,exec,web,subagent,memory,side-question,lsp}/**` (45 arquivos)
  - `packages/coding-agent/test/core/{plugins,background-sessions,worktree,lifecycle,exec,web,subagent,memory,side-question,lsp}/**` (12 arquivos existentes + 9 arquivos novos de hardening/propriedade = 21 arquivos; nota: `test/core/{subagent,memory,side-question,lsp}` nao existiam antes — testes de integracao desses dominios vivem em `test/extensions/...` fora do escopo da lane, e os novos testes unitarios de regressao foram colocados no espelho `test/core/<dominio>/`)
- **Regra do dono (2026-12-02)**: nenhum comando de execucao (testes, `tsc`, build, cobertura ou `structure.py`) foi rodado; apenas leitura, `rg`, `git status` e formatacao via `biome check --write` nos arquivos modificados/criados.

## Inventario

| Arquivo (`packages/coding-agent/`) | Linhas finais | Lido por inteiro | Achados |
| --- | ---: | :---: | --- |
| `src/core/plugins/cli.ts` | 207 | sim | U01-RA-004 |
| `src/core/plugins/installer.ts` | 329 | sim | U01-RA-004 |
| `src/core/plugins/marketplace.ts` | 300 | sim | U01-RA-002 |
| `src/core/plugins/validator.ts` | 346 | sim | U01-RA-003 |
| `src/core/plugins/zip-extract.ts` | 310 | sim | U01-RA-001 |
| `src/core/background-sessions/client.ts` | 591 | sim | U01-RA-007 |
| `src/core/background-sessions/daemon.ts` | 374 | sim | U01-RA-005 |
| `src/core/background-sessions/protocol.ts` | 109 | sim | — |
| `src/core/background-sessions/store.ts` | 300 | sim | U01-RA-006 |
| `src/core/worktree/git.ts` | 119 | sim | — |
| `src/core/worktree/include.ts` | 166 | sim | U01-RA-010 |
| `src/core/worktree/isolation.ts` | 153 | sim | U01-RA-008 |
| `src/core/worktree/manager.ts` | 412 | sim | U01-RA-010 |
| `src/core/worktree/parent-wip.ts` | 48 | sim | — |
| `src/core/worktree/pr-ref.ts` | 129 | sim | U01-RA-009 |
| `src/core/lifecycle/launch.ts` | 23 | sim | — |
| `src/core/lifecycle/local-env.ts` | 85 | sim | — |
| `src/core/lifecycle/output-guard.ts` | 108 | sim | — |
| `src/core/lifecycle/process-shutdown.ts` | 134 | sim | — |
| `src/core/lifecycle/request.ts` | 160 | sim | U01-RA-011 |
| `src/core/lifecycle/supervisor.ts` | 317 | sim | U01-RA-012 |
| `src/core/lifecycle/timings.ts` | 57 | sim | tipagem estrita |
| `src/core/exec/bash-executor.ts` | 189 | sim | tipagem estrita |
| `src/core/exec/child-env.ts` | 24 | sim | — |
| `src/core/exec/exec.ts` | 184 | sim | tipagem estrita |
| `src/core/web/byte-lru-cache.ts` | 104 | sim | U01-RA-013 |
| `src/core/web/extract.ts` | 91 | sim | tipagem estrita |
| `src/core/web/page-cache.ts` | 119 | sim | U01-RA-013 |
| `src/core/web/pdf.ts` | 172 | sim | U01-RA-013 |
| `src/core/subagent/abort-recovery.ts` | 59 | sim | U01-RA-015 |
| `src/core/subagent/ceiling.ts` | 28 | sim | — |
| `src/core/subagent/deadline.ts` | 38 | sim | — |
| `src/core/subagent/max-turns-request.ts` | 12 | sim | — |
| `src/core/subagent/max-turns-summary.ts` | 53 | sim | — |
| `src/core/subagent/scratch.ts` | 150 | sim | U01-RA-015 |
| `src/core/subagent/surfaces.ts` | 109 | sim | U01-RA-014 |
| `src/core/memory/content-scanner.ts` | 116 | sim | — |
| `src/core/memory/fts-index.ts` | 169 | sim | U01-RA-016 |
| `src/core/memory/standing.ts` | 128 | sim | U01-RA-017 |
| `src/core/side-question/overlay.ts` | 171 | sim | U01-RA-018 |
| `src/core/side-question/session.ts` | 185 | sim | tipagem estrita |
| `src/core/lsp/actions.ts` | 290 | sim | U01-RA-019 |
| `src/core/lsp/budget.ts` | 39 | sim | — |
| `src/core/lsp/cascade.ts` | 32 | sim | U01-RA-019 |
| `src/core/lsp/verdict.ts` | 31 | sim | — |
| `test/core/plugins/marketplace-installer.test.ts` | 263 | sim | — |
| `test/core/plugins/plugins-security.test.ts` | 181 | sim | novo (U01-RA-001..004 + fc) |
| `test/core/background-sessions/hardening.test.ts` | 314 | sim | novo (U01-RA-005..007 + fc) |
| `test/core/background-sessions/lifecycle.test.ts` | 238 | sim | tipagem estrita |
| `test/core/worktree/from-pr.test.ts` | 137 | sim | — |
| `test/core/worktree/hardening.test.ts` | 140 | sim | novo (U01-RA-008..010 + fc) |
| `test/core/worktree/worktree.test.ts` | 232 | sim | tipagem estrita |
| `test/core/lifecycle/hardening.test.ts` | 83 | sim | novo (U01-RA-011..012 + fc) |
| `test/core/lifecycle/local-env.test.ts` | 131 | sim | — |
| `test/core/lifecycle/supervisor.test.ts` | 443 | sim | — |
| `test/core/exec/bash-close-hang-windows.test.ts` | 126 | sim | — |
| `test/core/exec/bash-executor-truncation.test.ts` | 60 | sim | tipagem estrita |
| `test/core/exec/exec-runtime-limit.test.ts` | 25 | sim | — |
| `test/core/exec/exec-utf8-chunks.test.ts` | 53 | sim | — |
| `test/core/exec/exec.test.ts` | 164 | sim | — |
| `test/core/web/byte-lru-cache.test.ts` | 53 | sim | — |
| `test/core/web/hardening.test.ts` | 86 | sim | novo (U01-RA-013 + fc) |
| `test/core/subagent/hardening.test.ts` | 85 | sim | novo (U01-RA-014..015) |
| `test/core/memory/hardening.test.ts` | 91 | sim | novo (U01-RA-016..017 + fc) |
| `test/core/side-question/hardening.test.ts` | 67 | sim | novo (U01-RA-018) |
| `test/core/lsp/hardening.test.ts` | 107 | sim | novo (U01-RA-019 + fc) |

## Achados

| ID | Severidade | Arquivo | Descricao | Causa raiz e correcao | Estado |
| --- | --- | --- | --- | --- | --- |
| U01-RA-001 | alta | `src/core/plugins/zip-extract.ts` | Escape via symlink pendente (`dangling symlink`), entrada de arquivo resolvendo na raiz do destino (`.`), diretorios com `\` tratados como arquivo e leitura fora dos limites do diretorio central. | `assertNoSymlinkAncestors` usava `fs.existsSync` (que segue o symlink e retorna `false` para symlink quebrado); trocado para `fs.lstatSync(..., { throwIfNoEntry: false })`. `extractZipSafe` passou a verificar `entryEnd <= cdOffset + cdSize`, tratar `endsWith("\\")` como diretorio e rejeitar arquivo com `targetPath === destRoot`. `crc32` sem indexacao nao checada. | corrigido |
| U01-RA-002 | alta | `src/core/plugins/marketplace.ts` | Injecao de opcoes `git` em `fetchGitSubdir` (`url`/`ref`/`subdir` iniciados por `-`, sem separador `--`) e escape do subdiretorio via symlink dentro do clone. | Rejeitados `url`, `ref` e `subdir` vazios ou iniciados com `-`, adicionado `--` antes dos operandos em `git clone` e `sparse-checkout set`, e verificado `lstatSync` (nao symlink, diretorio) + `realpathSync` contido em `realpathSync(tmpClone)`. | corrigido |
| U01-RA-003 | alta | `src/core/plugins/validator.ts` | Contrabando de codigo via delimitadores de comentario dentro de strings (`"/*"; eval("pwn"); "*/"`), `import "node:fs"` de efeito colateral nao detectado e symlinks no diretorio de plugin silenciosamente ignorados. | `stripComments` reescrito como maquina de estados linear que preserva strings `'...'`/`"..."` e template literals com `${...}`; regex de modulos proibidos passou a cobrir `import "..."`; `walkPluginFiles` coleta symlinks e `validatePluginDirectory` emite erro `rule: "no-symlinks"`. | corrigido |
| U01-RA-004 | media | `src/core/plugins/installer.ts`, `src/core/plugins/cli.ts` | `uninstallPlugin` removia qualquer `installPath` gravado em `installed_plugins.json` sem confinamento ao cache; escrita temporaria `.pid.tmp` nao protegia contra symlink/colisao no mesmo PID; `pruneOrphanedPlugins` quebrava em symlink partido (`statSync`); `runPluginCli` aceitava nome vazio em `@mkt`. | `uninstallPlugin` exige `installPath` estritamente dentro de `<agentDir>/plugins/cache`; `writeInstalledIndex` e `configurePluginSecret` recusam symlinks e usam `atomicWriteFileSync` (`mode: 0o600`); `pruneOrphanedPlugins` usa `readdirSync(..., { withFileTypes: true })` + `isDirectory()`; `cli.ts` valida `pluginName` nao vazio. | corrigido |
| U01-RA-005 | alta | `src/core/background-sessions/daemon.ts` | Buffer de entrada ilimitado em `handleConnection` (DoS de memoria por linha sem `\n`), rejeicao nao tratada em `handleFrame` (`onStopRequested`), lock de sessao vazado quando `server.listen` falha e corte de `backlog` por caracteres JS que partia surrogate pairs/excedia 64 KiB UTF-8. | Adicionado teto `MAX_FRAME_BYTES = 1 MiB` (erro + `socket.destroy()`), `.catch()` em `handleFrame` enviando frame de erro, `try/catch` em `start()` liberando lock e `this.server`, e `trimUtf8Tail` que avanca bytes de continuacao UTF-8. | corrigido |
| U01-RA-006 | media | `src/core/background-sessions/store.ts` | `writeBgMeta` usava `.pid.tmp` e nao recusava `meta.json` symlink; `initBgSessionDir` aceitava token existente vazio ou com permissoes abertas (`0o644`); `readBgMeta` fazia cast de JSON parcial sem validar campos obrigatorios (`socketPath`, `logPath`, `cwd`, `version`, `startedAt`, `status`). | `writeBgMeta` recusa symlink e usa `atomicWriteFileSync(..., { mode: 0o600 })`; `initBgSessionDir` rejeita token vazio ou `(mode & 0o077) !== 0` em POSIX; `readBgMeta` valida todos os campos obrigatorios e `status`. | corrigido |
| U01-RA-007 | alta | `src/core/background-sessions/client.ts` | `readBgLogs` retornava todo o arquivo quando `lines <= 0` (`slice(-0)`) e lia `logPath` symlink; `attachBgSession`/`readBgLogs` ignoravam `AbortSignal` ja abortado; `stopBgSession` travava indefinidamente em daemon travado; `logs -n 2 <id>` tomava `"2"` como alvo; buffer de resposta ilimitado; cast `as never` em `matchesKey`. | `maxLines <= 0` retorna `""`, `lstatSync` exige arquivo regular, `opts.signal?.aborted` tratado de imediato, `stopBgSession` aplica timeout (`timeoutMs ?? 3000`) com fallback de sinal, parser de `logs` consome argumento de `-n`, buffer limitado a 1 MiB e `detachKey?: KeyId` remove `as never`. | corrigido |
| U01-RA-008 | alta | `src/core/worktree/isolation.ts` | Evasao do confinamento de worktree via `cd` sem argumento (`$HOME`), `cd -`, `cd ~`/`~/...`, `cd -P ..`/`cd -- ..`, `git -C<path>` colado e variaveis `GIT_COMMON_DIR`/`GIT_INDEX_FILE`. | Negados `cd` sem destino, `-` e `~*`, processadas flags `-L/-P/-e/-@` e `--` do `cd`, checado `-C<path>` colado em `git` e adicionados `GIT_COMMON_DIR` e `GIT_INDEX_FILE` a verificacao de ambiente. | corrigido |
| U01-RA-009 | media | `src/core/worktree/pr-ref.ts` | `matchesPrRef` comparava URL completa de PR/MR apenas por `provider` + `number` quando a URL diferia, confundindo PR `#42` de `other/beta` com `#42` de `acme/alpha`. | Para consulta com URL completa contendo `owner`/`repo`, `matchesPrRef` exige correspondencia de `owner` e `repo` (case-insensitive) alem de `provider` e `number`, mantendo `#42`/`42` por numero. | corrigido |
| U01-RA-010 | media | `src/core/worktree/manager.ts`, `src/core/worktree/include.ts` | `createWorktree` deixava worktree e branch orfaos quando `sparse-checkout`/`reset` falhava apos `git worktree add` e omitia `--` em `sparse-checkout set`; `copyWorktreeIncludes` e `applySymlinkDirectories` usavam `fs.existsSync`, permitindo passar por cima ou ignorar symlinks quebrados. | `createWorktree` remove worktree e branch no `catch` quando `worktreeAdded` e passa `--` em `sparse-checkout set`; `include.ts` e `applySymlinkDirectories` trocados para `fs.lstatSync(..., { throwIfNoEntry: false })`, recusando destino/manifesto symlink quebrado. | corrigido |
| U01-RA-011 | media | `src/core/lifecycle/request.ts` | `readRequest` fazia cast direto de `JSON.parse(text)` sem verificar se era objeto nao-nulo, lancando `TypeError` nao capturado quando o arquivo continha `null` ou primitivo JSON. | Guardado `typeof json !== "object" \|\| json === null \|\| Array.isArray(json)` retornando `{ kind: "invalid" }`. | corrigido |
| U01-RA-012 | media | `src/core/lifecycle/supervisor.ts` | `waitForChild` nao removia listeners `SIGTERM`/`SIGHUP`/`SIGINT` quando o processo filho emitia `error`; `askOnTerminal` usava `readSync` bloqueante dentro de `setImmediate`, impedindo o timer de 30 s de disparar. | `waitForChild` usa `cleanup()` compartilhado em `close` e `error` com guarda `settled`; `askOnTerminal` trocado para `fs.read` assincrono com `settled` e `timer.unref?.()`. | corrigido |
| U01-RA-013 | media | `src/core/web/byte-lru-cache.ts`, `src/core/web/page-cache.ts`, `src/core/web/pdf.ts` | `ByteLruCache(NaN)` crescia sem limite; `slicePage` com `offset`/`limit` `NaN` produzia resultados corrompidos; `writePage` vazava `.tmp-*` em erro; `trim` falhava se um arquivo desaparecesse; `readPage` nao checava `null`/array; `pdf.ts` estourava pilha em `String.fromCharCode(...units)` e nao aplicava teto `budget` a streams nao comprimidos. | Guardas `Number.isFinite` no cache LRU e `slicePage`; limpeza de `tmp` no `catch` de `writePage`; `lstatSync(..., { throwIfNoEntry: false })` em `trim`; checagem de objeto em `readPage`; loop iterativo em `utf16`, `body.subarray(0, budget)` e `Math.floor(space.length / 2)` em `pdf.ts`. | corrigido |
| U01-RA-014 | alta | `src/core/subagent/surfaces.ts` | `matchesSurface` com `matchBase: true` permitia que `../../outside.ts` casasse com `*.ts`, furando o confinamento de superficies editaveis; `changedFiles` quebrava em registros de rename/copy do `git status --porcelain -z` fatiando 3 bytes do caminho antigo. | `matchesSurface` recusa `rel === ".." \|\| rel.startsWith("../") \|\| path.isAbsolute(rel)`;`changedFiles` pula o segundo registro NUL quando `X`/`Y` e `R` ou `C`. | corrigido |
| U01-RA-015 | media | `src/core/subagent/scratch.ts`, `src/core/subagent/abort-recovery.ts` | `createScratch` e `sweepScratch` nao recusavam raiz/entradas symlink (risco de seguir/apagar diretorio externo); `processStartToken` nao checava `lastIndexOf(")") === -1` nem `fields[19]`; `exit` listener sem `try/catch`; `abortRecoveryInput` usava `messages.slice(lastIndexOf(last) + 1)`, que com `-1` virava `slice(0)` e contava `toolResult` de turnos anteriores. | Validacao de `lstatSync` (diretorio real e dono `uid`) em `createScratch`, `withFileTypes` + `isDirectory()` e `lstatSync` de manifesto em `sweepScratch`, guarda de `closeParen`/`startTicks` em `processStartToken`, `try/catch` no `exit` e `lastIdx < 0 ? 0 : ...` em `abortRecoveryInput`. | corrigido |
| U01-RA-016 | alta | `src/core/memory/fts-index.ts` | `MemoryIndex.open` seguia `.index.sqlite` se fosse symlink; `sync` seguia notas `.md` symlink, fazia `SELECT` N+1 redundante e mutava `notes_fts` fora de transacao (deixando indice inconsistente em erro de leitura); `search` com `limit <= 0` passava limite invalido ao SQLite. | `open()` recusa symlink via `lstatSync`; `sync()` usa `readdirSync(..., { withFileTypes: true })` + `isFile()`, reaproveita mapa `known`, le arquivos antes de mutar e executa atualizacoes em `BEGIN`/`COMMIT`/`ROLLBACK`; `search()` retorna `[]` para `!Number.isFinite(limit) \|\| limit <= 0`. | corrigido |
| U01-RA-017 | media | `src/core/memory/standing.ts` | `parseStanding` atribuia `index: i + 1` antes de filtrar bullets vazios (`"- "`), gerando buracos nos indices que tornavam itens impossiveis de remover via `removeStanding`; importava `atomicWriteFile` pelo re-export de `extensions/_shared`. | Filtragem de linhas vazias movida para antes da numeracao sequencial `1..N`, e import direto de `atomicWriteFileSync` de `../../fs/atomic-write.ts`. | corrigido |
| U01-RA-018 | media | `src/core/side-question/overlay.ts` | `BtwOverlay.render` exibia `"…"` em todas as entradas anteriores sem resposta enquanto outra pergunta estava em streaming; `begin()` sobrescrevia um stream ativo sem abortar o `AbortController` anterior; titulo, aviso de aborto e erro nao eram truncados a largura interna `inner`. | `"…"` restrito ao ultimo item quando `turn.kind === "streaming"`, `begin()` aborta `this.turn.controller` se ja estiver em streaming e `title`/erro/aviso truncados com `truncateToWidth(..., inner)`. | corrigido |
| U01-RA-019 | alta | `src/core/lsp/actions.ts`, `src/core/lsp/cascade.ts` | `planWorkspaceEdit` usava `inside.startsWith("..")` (rejeitando arquivos legitimos como `..config.ts` e permitindo escape via symlink ou symlink quebrado dentro do root) e aceitava elementos `TextEdit` sem validar forma; `formatLocations`/`formatCalls` podiam lancar `TypeError` em payloads malformados do servidor LSP; `withoutExtension` em `cascade.ts` nao delimitava `\`. | Confinamento lexico com `..` + `path.sep` e confinamento por `realpathSync` (com recusa de symlink quebrado e preservacao de roots virtuais inexistentes), validacao estrita de `Position` e `TextEdit` em `planWorkspaceEdit`/`formatLocations`/`formatCalls`, e regex `/\.[^./\\]+$/` em `cascade.ts`. | corrigido |

## TDD

Todos os testes abaixo foram escritos antes da correcao correspondente; como a regra do dono (2026-12-02) proibe executar o runner, registra-se a falha esperada sem a correcao:

| ID | Arquivo de teste | Caso de teste | Falha esperada sem a correcao |
| --- | --- | --- | --- |
| U01-RA-001 | `test/core/plugins/plugins-security.test.ts` | `U01-RA-001: extractZipSafe refuses dangling symlink targets, root file entries, and truncated central directory` | `extractZipSafe` criaria `outside-target.txt` seguindo o symlink quebrado sem lancar `/symlink/i`; `.` falharia com `EISDIR` em vez de rejeitar entrada na raiz; `sub\` falharia ao tentar escrever diretorio como arquivo; `nameLength=5000` nao lancaria erro de diretorio central truncado. |
| U01-RA-002 | `test/core/plugins/plugins-security.test.ts` | `U01-RA-002: fetchGitSubdir rejects option-like url/ref and symlink subdir escaping clone root` | `--upload-pack=sh` e `--orphan` seriam passados ao `git` como opcoes (sem erro `/invalid git-subdir url\|ref/i`);`linked` symlink seria copiado sem erro `/symlink\|escapes/i`. |
| U01-RA-003 | `test/core/plugins/plugins-security.test.ts` | `U01-RA-003: validator catches eval hidden between string comment delimiters, side-effect imports, and symlinks` | `validatePluginSource` retornaria `ok: true` para `smuggled.js` (regex apagava `eval` entre `"/*"` e `"*/"`) e para `import "node:fs"`; `validatePluginDirectory` ignoraria `index.js` symlink retornando `ok: true`. |
| U01-RA-004 | `test/core/plugins/plugins-security.test.ts` | `U01-RA-004: uninstallPlugin refuses paths outside cache, pruneOrphanedPlugins survives broken symlinks, cli rejects empty plugin name` | `uninstallPlugin` apagaria `victim/keep.txt` fora do cache; `pruneOrphanedPlugins` lancaria `ENOENT` em `statSync` do symlink partido; `runPluginCli(["install", "@mkt"])` nao retornaria `exitCode: 1` por nome vazio. |
| U01-RA-005 | `test/core/background-sessions/hardening.test.ts` | `U01-RA-005: daemon rejects oversized frames, survives onStopRequested rejection, preserves UTF-8 backlog, and releases lock on listen failure` | Conexao com 1 MiB+ sem `\n` nao seria encerrada com frame de erro; `backlog` teria `\uFFFD` ou >64 KiB UTF-8; `onStopRequested` causaria `unhandledRejection` sem enviar frame `error`; lock de `s2.jsonl` permaneceria gravado apos falha no `listen`. |
| U01-RA-006 | `test/core/background-sessions/hardening.test.ts` | `U01-RA-006: store rejects symlink meta.json, loose/empty token files, and incomplete meta.json` | `writeBgMeta` substituiria/seguiria symlink sem erro; `readBgMeta` retornaria objeto incompleto em vez de `undefined`; `initBgSessionDir` aceitaria token vazio e token `0o644` sem erro. |
| U01-RA-007 | `test/core/background-sessions/hardening.test.ts` | `U01-RA-007: client enforces lines<=0, rejects symlink logs, honors pre-aborted signal, times out wedged stop, and parses logs -n before target` | `readBgLogs({ lines: 0 })` retornaria todas as linhas; `logs -n 2 bg-c1` buscaria sessao `"2"` retornando exit 1; `attachBgSession` com sinal abortado tentaria conectar retornando `kind: "error"`; `readBgLogs` leria `secret.txt` pelo symlink; `stopBgSession` travaria ate timeout do teste. |
| U01-RA-008 | `test/core/worktree/hardening.test.ts` | `U01-RA-008: checkWorktreeIsolation blocks bare cd, cd -, cd ~, cd -P .., attached git -C<path>, and GIT_COMMON_DIR/GIT_INDEX_FILE` | Todos os 9 comandos retornariam `{ kind: "allow" }` em vez de `"deny"`. |
| U01-RA-009 | `test/core/worktree/hardening.test.ts` | `U01-RA-009: matchesPrRef does not confuse PRs with the same number in different repositories` | `matchesPrRef(candidate, "https://github.com/other/beta/pull/42")` retornaria `true` em vez de `false`. |
| U01-RA-010 | `test/core/worktree/hardening.test.ts` | `U01-RA-010: copyWorktreeIncludes refuses dangling symlinks and createWorktree cleans up on post-add failure` | `.worktreeinclude` symlink quebrado retornaria `rejected: []`; destino symlink quebrado criaria `outside-written.env`; `createWorktree` deixaria worktree extra em `listWorktrees` e diretorio `failed-wt` em disco. |
| U01-RA-011 | `test/core/lifecycle/hardening.test.ts` | `U01-RA-011: readRequest returns invalid (not TypeError) for primitive/null/array JSON payloads` | `readRequest` lancaria `TypeError: Cannot read properties of null (reading 'permission')` para payload `"null"`. |
| U01-RA-012 | `test/core/lifecycle/hardening.test.ts` | `U01-RA-012: supervisor removes SIGTERM/SIGHUP/SIGINT listeners when spawned child emits error` | Contagens de listeners em `process` aumentariam em +1 para `SIGTERM`, `SIGHUP` e `SIGINT` apos o erro de spawn. |
| U01-RA-013 | `test/core/web/hardening.test.ts` | `U01-RA-013: ByteLruCache ...`, `page-cache ...`, `pdfText ...` | `ByteLruCache(NaN)` teria `maxBytes = NaN` e aceitaria entradas ilimitadamente; `slicePage` com `NaN` retornaria `{ slice: "", totalChars: 6 }`; `pdfText` lancaria `RangeError: Maximum call stack size exceeded` em `String.fromCharCode(...units)`. |
| U01-RA-014 | `test/core/subagent/hardening.test.ts` | `U01-RA-014: surfaceRefusal rejects parent-traversal paths even for basename globs and changedFiles parses git renames cleanly` | `surfaceRefusal("edit", "../../outside.ts", cwd, ["*.ts"])` retornaria `undefined` (permitido); `changedFiles` incluiria `"-name.txt"` corrompido. |
| U01-RA-015 | `test/core/subagent/hardening.test.ts` | `U01-RA-015: createScratch refuses symlink scratch root, sweepScratch ignores symlink entries, and abortRecoveryInput guards missing last message` | `createScratch` aceitaria `nycode-scratch` symlink; `sweepScratch` seguiria/removeria entrada symlink; `abortRecoveryInput` retornaria `hasOpenToolCalls: false` por contar `toolResult` de indice 0. |
| U01-RA-016 | `test/core/memory/hardening.test.ts` | `U01-RA-016: MemoryIndex refuses symlinked .index.sqlite, skips symlink notes, and returns [] for limit<=0` | `idx.sync()` abriria `outside.sqlite` sem erro; `cleanIdx.search("confidential_token_xyz")` indexaria `linked.md`; `limit: 0` ou `-5` executaria query/retornaria resultados no SQLite (`LIMIT -5` = sem limite). |
| U01-RA-017 | `test/core/memory/hardening.test.ts` | `U01-RA-017: parseStanding numbers non-empty items sequentially so removeStanding can unpin after blank bullets` | `parseStanding` devolveria `index: 3` e `4`; `removeStanding(dir, "1")` nao removeria o item 1. |
| U01-RA-018 | `test/core/side-question/hardening.test.ts` | `U01-RA-018: BtwOverlay shows ellipsis only on active streaming entry, aborts prior stream on begin, and truncates long title/error within width` | Historico vazio mostraria `"…"` em vez de `"(sem resposta)"`, `firstController.signal.aborted` seria `false` e linhas com titulo/erro longo teriam `visibleWidth > 40`. |
| U01-RA-019 | `test/core/lsp/hardening.test.ts` | `U01-RA-019: planWorkspaceEdit blocks symlink escapes, allows ..prefixed files inside root, validates TextEdit shapes, and formatters survive malformed server payloads` | `symPlan` e `danglingPlan` retornariam `kind: "ok"`; `dotDotPlan` seria recusado; `badEditPlan` retornaria `kind: "ok"`; `formatCalls` lancaria `TypeError` em `range.start.line`. |

## Estrutura

- **Antes**: 0 violacoes (45 arquivos `src/core/**` + 12 arquivos `test/core/**`; max 530 linhas/arquivo; max 7 arquivos/dir em `src/core/lifecycle` e `src/core/subagent`).
- **Depois**: 0 violacoes (45 arquivos `src/core/**` + 21 arquivos `test/core/**`; max 591 linhas/arquivo em `src/core/background-sessions/client.ts`; max 7 arquivos/dir preservado em todos os diretorios).

## Mapa de renomeacoes

Nenhuma renomeacao ou movimentacao de arquivos foi necessaria.

## Tipagem estrita (ADR-0037)

- **Scan estatico (`any`, `as never`, `@ts-ignore`, `@ts-expect-error`, `!`)**: 0 ocorrencias em codigo de producao e testes apos a revisao (removido `as never` em `src/core/background-sessions/client.ts`, `!` em `src/core/plugins/validator.ts`, `src/core/lifecycle/timings.ts`, `src/core/exec/bash-executor.ts` e `test/core/exec/bash-executor-truncation.test.ts`).
- **Decisoes de `exactOptionalPropertyTypes` e `noUncheckedIndexedAccess` por arquivo**:
  - `src/core/plugins/marketplace.ts`, `installer.ts`, `cli.ts`: spread condicional (`...(x !== undefined ? { x } : {})`) em `parsePluginSource`, `readMarketplaceManifest`, `assertMarketplaceAllowed`, `fetchArchivePlugin`, `parseFlag`, `installPluginFromMarketplace`; estreitamento de `args[i]` em `parseFlag`.
  - `src/core/plugins/zip-extract.ts`: iteracao `for (const byte of data)` e checagem de `CRC32_TABLE[...]` em `crc32`.
  - `src/core/background-sessions/daemon.ts`: campos internos `onInput`, `onResize`, `onStopRequested` tipados explicitamente com `| undefined`.
  - `src/core/background-sessions/client.ts`: `AttachBgOptions.detachKey?: KeyId` (importado de `@nycode/tui`) eliminando `as never`; spread condicional em `respawnBgSession({ target })`; estreitamento de `args[i]` em `runBgCliCommand`.
  - `src/core/worktree/isolation.ts`, `pr-ref.ts`, `manager.ts`: estreitamento de `words[i]` e capturas regex (`gh`, `bb`, `bare`, `digits`), spreads condicionais para `owner`/`repo` em `parseGitlabMr` e `branch` em `hookHandlers.remove`.
  - `src/core/exec/bash-executor.ts`, `exec.ts`: spreads condicionais para `signal`, `fullOutputPath` e `env`; remocao de `outputChunks.shift()!`.
  - `src/core/web/byte-lru-cache.ts`, `extract.ts`: remocao de `as K` via `const first = this.map.keys().next(); if (first.done) break;`; fallback `type.split(";")[0] ?? type`.
  - `src/core/memory/fts-index.ts`: estreitamento de `heading?.[1]` removendo `as string`; guarda de `row?.hit_count`.
  - `src/core/side-question/session.ts`: remocao de `as string` em `trimContext`; estreitamento defensivo `unknown` em `textOf`.
  - `src/core/lsp/actions.ts`: opcoes condicionais em `atomicWriteFile` (`expectedIdentity`, `mode`).
  - `test/core/background-sessions/lifecycle.test.ts`, `test/core/worktree/worktree.test.ts`, `test/core/exec/bash-executor-truncation.test.ts`: estreitamento de acessos indexados e campos opcionais.
- **Contagem de erros `tsc`**: nao medida (OWNER RULE — proibido rodar `tsc`).

## Testes

- **Novos arquivos de teste criados (9)**:
  - `test/core/plugins/plugins-security.test.ts` (TDD `U01-RA-001..004` + propriedade `fast-check` para `createZipBuffer`/`extractZipSafe`)
  - `test/core/background-sessions/hardening.test.ts` (TDD `U01-RA-005..007` + propriedade `fast-check` para `encodeBgFrame`/`decodeBgClientFrame`/`decodeBgServerFrame`)
  - `test/core/worktree/hardening.test.ts` (TDD `U01-RA-008..010` + propriedade `fast-check` para `parsePrRef`)
  - `test/core/lifecycle/hardening.test.ts` (TDD `U01-RA-011..012` + propriedade `fast-check` para `readRequest`)
  - `test/core/web/hardening.test.ts` (TDD `U01-RA-013` + propriedade `fast-check` para `slicePage`, `stripDataUris`, `escapeUntrustedFence`)
  - `test/core/subagent/hardening.test.ts` (TDD `U01-RA-014..015`)
  - `test/core/memory/hardening.test.ts` (TDD `U01-RA-016..017` + propriedade `fast-check` para `parseStanding`, `splitSections`, `redactPrivate`, `scanMemoryContent`)
  - `test/core/side-question/hardening.test.ts` (TDD `U01-RA-018`)
  - `test/core/lsp/hardening.test.ts` (TDD `U01-RA-019` + propriedade `fast-check` para `applyTextEdits`)
- **Formatacao e lint estatico**: `biome check --write` rodado com sucesso (0 erros/avisos) em todos os 42 arquivos modificados/criados da lane.

## Achados herdados

| ID | Origem | Arquivo | Reavaliacao | Evidencia |
| --- | --- | --- | --- | --- |
| `S01R0-011` | `docs/audits/plano-remediacao-2026-11-27.md` (linha 533) | `src/core/lifecycle/supervisor.ts:33` | corrigido de fato | `HEADLESS_PREFIXES = ["--mode=", "--export=", "--list-models="]` concorda com `parseArgs` e e coberto por `test/core/lifecycle/supervisor.test.ts:62-71`. |

## Ripples fora do escopo

Nenhum. Todas as assinaturas publicas preservam compatibilidade com os chamadores fora da lane (verificado com `rg`, incluindo `attachBgSession` em `src/main.ts` e `planWorkspaceEdit` com root virtual `"/w"` em `test/extensions/lsp/v2/lsp-v2.test.ts`).

## Candidatos a teste de propriedade

Implementados nesta lane com `fast-check`:
- `createZipBuffer` / `extractZipSafe` (`test/core/plugins/plugins-security.test.ts`)
- `encodeBgFrame` / `decodeBgClientFrame` / `decodeBgServerFrame` (`test/core/background-sessions/hardening.test.ts`)
- `parsePrRef` (`test/core/worktree/hardening.test.ts`)
- `readRequest` (`test/core/lifecycle/hardening.test.ts`)
- `slicePage`, `stripDataUris`, `escapeUntrustedFence` (`test/core/web/hardening.test.ts`)
- `parseStanding`, `splitSections`, `redactPrivate`, `scanMemoryContent` (`test/core/memory/hardening.test.ts`)
- `applyTextEdits` (`test/core/lsp/hardening.test.ts`)

Candidatos remanescentes para rodadas futuras (nao bloqueantes):
- `validatePluginSource` (`stripComments` sobre JS/TS sintetico com strings/templates aninhados)
- `checkWorktreeIsolation` (gerador de comandos compostos `&&`/`||`/`;` com `cd` e env vars)
- `relaunchArgs` (`src/core/lifecycle/request.ts`, invariante de descarte de flags de sessao)

## O que nao foi feito e por que

- Execucao de testes (`vitest`), verificacao de tipos (`tsc --noEmit`), build, cobertura e `structure.py` nao foram rodados por determinacao explicita da regra do dono (2026-12-02) no contrato de lane — serao executados na onda centralizada de verificacao.

## Diario

- 2026-12-04: Leitura integral do contrato de lane, `AGENTS.md`, ADRs 0034..0039, modelo `01b-coding-agent-core-session.md`, `progresso.md` e achado herdado `S01R0-011` (`corrigido de fato`).
- 2026-12-04: Leitura integral de todos os 57 arquivos iniciais da lane (45 `src` + 12 `test`) e revisao das alteracoes do merge de `origin/main`.
- 2026-12-04: Lote 1 (`plugins`, U01-RA-001..004): criado `test/core/plugins/plugins-security.test.ts`, corrigidos `zip-extract.ts`, `marketplace.ts`, `validator.ts`, `installer.ts`, `cli.ts`; `biome check --write` limpo.
- 2026-12-04: Lote 2 (`background-sessions`, U01-RA-005..007): criado `test/core/background-sessions/hardening.test.ts`, corrigidos `daemon.ts`, `store.ts`, `client.ts` e `lifecycle.test.ts`; `biome check --write` limpo.
- 2026-12-04: Lote 3 (`worktree`, U01-RA-008..010): criado `test/core/worktree/hardening.test.ts`, corrigidos `isolation.ts`, `pr-ref.ts`, `manager.ts`, `include.ts` e `worktree.test.ts`; `biome check --write` limpo.
- 2026-12-04: Lotes 4–5 (`lifecycle` U01-RA-011..012 e `exec` tipagem estrita): criado `test/core/lifecycle/hardening.test.ts`, corrigidos `request.ts`, `supervisor.ts`, `timings.ts`, `bash-executor.ts`, `exec.ts` e `bash-executor-truncation.test.ts`; `biome check --write` limpo.
- 2026-12-04: Lote 6 (`web`, U01-RA-013): criado `test/core/web/hardening.test.ts`, corrigidos `byte-lru-cache.ts`, `page-cache.ts`, `pdf.ts` e `extract.ts`; `biome check --write` limpo.
- 2026-12-04: Lote 7 (`subagent`, U01-RA-014..015): criado `test/core/subagent/hardening.test.ts`, corrigidos `surfaces.ts`, `scratch.ts` e `abort-recovery.ts`; `biome check --write` limpo.
- 2026-12-04: Lote 8 (`memory`, U01-RA-016..017): criado `test/core/memory/hardening.test.ts`, corrigidos `fts-index.ts` e `standing.ts`; `biome check --write` limpo.
- 2026-12-04: Lotes 9–10 (`side-question` U01-RA-018 e `lsp` U01-RA-019): criados `test/core/side-question/hardening.test.ts` e `test/core/lsp/hardening.test.ts`, corrigidos `overlay.ts`, `session.ts`, `actions.ts` e `cascade.ts`; `biome check --write` limpo.
- 2026-12-04: Atualizado `packages/coding-agent/CHANGELOG.md` e consolidado relatorio final com 19 achados (`corrigido`), 0 abertos, 0 violacoes estruturais.
