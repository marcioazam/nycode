# Merge origin/main -> epic/codebase-review-2026-12-01 — Lane M4-rest

Base: `ca986040f` · Ours (épico): `a33b036f3` · Theirs (`origin/main`): `ab160f5f3`

## Inventário

| path | status | resolução | destino |
| --- | --- | --- | --- |
| `apps/p3/old/bench/slice-1.ts` | UD | resolvido (descartado com `rm`; `main` removeu `apps/p3/old/`) | - |
| `apps/p3/old/test/build-release.test.ts` | UD | resolvido (descartado com `rm`; `main` removeu `apps/p3/old/`) | - |
| `apps/p3/scripts/build-release.ts` | UU | resolvido (combinado `eagerOutputs`/`EAGER_IMPORTS`/`EAGER_INPUTS` da `main` com `SERVER_PACKAGES` e `SERVER_MODULES` do épico) | `apps/p3/scripts/build-release.ts` |
| `apps/p3/test/build-release.test.ts` | AA | resolvido (mantida suíte de guards da `main` + checagens de `SERVER_MODULES` do épico) | `apps/p3/test/build-release.test.ts` |
| `packages/agent/src/agent-loop.ts` | UU | resolvido (bloco movido removido; comentário `Nycode` portado ao destino) | `packages/agent/src/agent-loop.ts`, `packages/agent/src/provider-request/assistant-response-stream.ts` |
| `packages/codemode/src/runtime/execution.ts` | UU | resolvido (mantido comentário do épico + `void this.channel` da `main`) | `packages/codemode/src/runtime/execution.ts` |
| `packages/codemode/test/sandbox.test.ts` | DU | resolvido (portado teste `it.each` de declarações locais e removido antigo com `rm`) | `packages/codemode/test/sandbox/script-execution.test.ts` |
| `packages/durable/src/images/node-worker.ts` | UU | resolvido (adotada versão da `main` sem imports mortos) | `packages/durable/src/images/node-worker.ts` |
| `packages/durable/src/session/session.ts` | UU | resolvido (bloco `GuardedStorage` removido e `checkReadIdentity` + 4 chamadas portadas ao destino) | `packages/durable/src/session/session.ts`, `packages/durable/src/session/line/guarded-storage.ts` |
| `packages/durable/src/session/transaction.ts` | UU | resolvido (mantido `HEAD`; `checkIdentity("Request ID", create.requestId)` portado ao destino) | `packages/durable/src/session/transaction.ts`, `packages/durable/src/session/transaction/table-staging.ts` |
| `packages/durable/src/storage/store/documents.ts` | UU | resolvido (mantidos `isAliveAt, isCurrentOnly`, removido `encodeIndexed` não usado) | `packages/durable/src/storage/store/documents.ts` |
| `packages/durable/src/tasks.ts` | DU | resolvido (portado `checkIdentity("Task kind", definition.name)` e removido antigo com `rm`) | `packages/durable/src/definitions/tasks.ts` |
| `packages/durable/test/codemode/codemode/execution.test.ts` | UU | resolvido (bloco movido removido; 3 testes de truncamento portados ao destino) | `packages/durable/test/codemode/codemode/execution.test.ts`, `packages/durable/test/codemode/codemode/output-and-tool-search.test.ts` |
| `packages/durable/test/env-node.test.ts` | DU | resolvido (portados `flushDir`, teste bash Windows e remoção de timeouts; antigo removido com `rm`) | `packages/durable/test/env/node/node-test-support.ts`, `packages/durable/test/env/node/filesystem-and-line-reader.test.ts`, `packages/durable/test/env/node/shell.test.ts` |
| `packages/durable/test/harness-ownership.test.ts` | DU | resolvido (removido timeout `60_000` no destino; antigo removido com `rm`) | `packages/durable/test/harness/tasks/ownership/holds.test.ts` |
| `packages/durable/test/jsonl-storage.test.ts` | DU | resolvido (portados `flushedDirs`/`flushDir`, 2 novos testes e asserções de recovery; antigo removido com `rm`) | `packages/durable/test/storage/jsonl/jsonl-test-support.ts`, `packages/durable/test/storage/jsonl/publication-and-failures.test.ts`, `packages/durable/test/storage/jsonl/reclamation-and-validation.test.ts` |
| `packages/durable/test/storage/store/commit.test.ts` | UU | resolvido (removido timeout `30_000` conforme `main`) | `packages/durable/test/storage/store/commit.test.ts` |
| `packages/durable/test/storage/store/storage.test.ts` | UU | resolvido (imports ajustados e `describe("data older versions wrote")` extraído para respeitar 800 linhas) | `packages/durable/test/storage/store/storage.test.ts`, `packages/durable/test/storage/store/older-versions.test.ts` |
| `packages/env/daemon/src/programs/exec.rs` | UU | resolvido (mantidos ambos testes unitários em `mod tests`) | `packages/env/daemon/src/programs/exec.rs` |
| `packages/env/daemon/src/programs/pty.rs` | UU | resolvido (removido bloco legado `crate::exec`, adicionados `Ending, register` em `crate::programs::exec`) | `packages/env/daemon/src/programs/pty.rs` |
| `packages/env/daemon/src/sys/windows.rs` | DU | resolvido (portados `open_directory` e `bash_config`/`env_command_runner`/`is_windows_bash` + teste; antigo removido com `rm`) | `packages/env/daemon/src/sys/windows/files.rs`, `packages/env/daemon/src/sys/windows/processes.rs` |
| `packages/env/src/connection/connection.ts` | UU | resolvido (adotado `startTimer` da `main` e alinhados nomes do épico `REMOTE_TEXT_TAIL_CHARS`/`connectionLost`/`connectionClosed`) | `packages/env/src/connection/connection.ts` |
| `packages/env/src/execution-env/remote-execution-env.ts` | UU | resolvido (bloco movido removido; otimização de `RemoteTextLineReader.readLine` portada ao destino) | `packages/env/src/execution-env/remote-execution-env.ts`, `packages/env/src/execution-env/remote-file-readers.ts` |
| `packages/env/src/index.ts` | UU | resolvido (mantidos exports particionados do épico + adicionados `Transport`, `TransportEvents`, `runDaemon`) | `packages/env/src/index.ts` |
| `packages/env/src/ssh.ts` | DU | resolvido (portados `WINDOWS_ARGUMENT` e `runDaemon`; antigo removido com `rm`) | `packages/env/src/ssh/ssh-connection.ts` |
| `packages/env/test/connection/connection.test.ts` | UU | resolvido (imports combinados) | `packages/env/test/connection/connection.test.ts` |
| `packages/env/test/ssh/ssh-bootstrap.test.ts` | UU | resolvido (imports combinados, removido `type RemotePlatform` sem uso) | `packages/env/test/ssh/ssh-bootstrap.test.ts` |
| `packages/mcp/src/client.ts` | UU | resolvido (4 hunks combinados + divisão em subdiretório `client/` para <=800 linhas e <=7 arquivos em `src/`) | `packages/mcp/src/client.ts`, `packages/mcp/src/client/types.ts`, `packages/mcp/src/client/stateless-helpers.ts`, `packages/mcp/src/client/handshake.ts` |
| `packages/mcp/src/server-config.ts` | UU | resolvido (mantidos ambos imports `STATELESS_PROTOCOL_VERSION` e `isLoopbackHost`) | `packages/mcp/src/server-config.ts` |
| `packages/mcp/src/transports/http/streamable-http.ts` | UU | resolvido (mantido import `standardRequestHeaders` junto aos imports do épico) | `packages/mcp/src/transports/http/streamable-http.ts` |
| `packages/tui/src/autocomplete/autocomplete.ts` | UU | resolvido (bloco movido removido, specifiers `./utils.ts` corrigidos; `.replace(/^\.\//, "")` portado ao destino) | `packages/tui/src/autocomplete/autocomplete.ts`, `packages/tui/src/autocomplete/fd-walker.ts` |
| `packages/tui/src/components/editor.ts` | DU | resolvido (portado `protected confirmAutocomplete()` e removidos checks hardcoded de `shift+backspace`/`shift+delete`; antigo removido com `rm`) | `packages/tui/src/editor/completion/editor-autocomplete.ts`, `packages/tui/src/editor/editor.ts` |
| `packages/tui/src/components/markdown.ts` | DU | resolvido (portados guard de `$` moeda, `applyBlockTextStyle` e `styleContext?.stylePrefix ?? ""`; antigo removido com `rm`) | `packages/tui/src/markdown/latex-tokenizer.ts`, `packages/tui/src/markdown/markdown.ts`, `packages/tui/src/markdown/blocks/markdown-lists.ts` |
| `packages/tui/src/index.ts` | UU | resolvido (specifiers `./latex.ts` corrigidos; adicionados `decodePrintableKey` e exports de `./program-resume.ts`) | `packages/tui/src/index.ts` |
| `packages/tui/src/keys.ts` | DU | resolvido (portado `isControlCodepoint` para Kitty e modifyOtherKeys; antigo removido com `rm`) | `packages/tui/src/keyboard/protocol/kitty-protocol.ts` |
| `packages/tui/src/line-editing/input.ts` | UU | resolvido (adotados `decodePrintableKey` e `setValue` da `main` `#12676`; removido helper morto `graphemeStart`) | `packages/tui/src/line-editing/input.ts` |
| `packages/tui/src/terminal-image.ts` | DU | resolvido (portados `screen` `trueColor`, limite `0x7fffffff` em `allocateImageId` e JSDoc de `MAX_HYPERLINK_URL_LENGTH`; antigo removido com `rm`) | `packages/tui/src/image/terminal-capabilities.ts`, `packages/tui/src/image/image-protocols.ts`, `packages/tui/src/image/image-fallback.ts` |
| `packages/tui/src/tui-alt-screen.ts` | DU | resolvido (portados `RIGHT_CLICK_PASTING_TERMINALS`/`terminalPastesOnRightClick` com `tabby`; antigo removido com `rm`) | `packages/tui/src/alt-screen/tui-alt-screen.ts` |
| `packages/tui/src/tui/tui-main-screen.ts` | UU | resolvido (mantido `fitRenderedLine` do épico com `try/catch` em torno de `crashLogDirectory()` e `writeFileSync`, `#10585`) | `packages/tui/src/tui/tui-main-screen.ts` |
| `packages/tui/test/autocomplete/autocomplete-fd-query.test.ts` | UU | resolvido (imports limpos, blocos duplicados removidos, adicionado `describe("fd @ file invocation arguments")`) | `packages/tui/test/autocomplete/autocomplete-fd-query.test.ts` |
| `packages/tui/test/editor.test.ts` | DU | resolvido (portado teste de `Shift+Backspace`/`Shift+Delete`; antigo removido com `rm`) | `packages/tui/test/editor/editing/editor-undo.test.ts` |
| `packages/tui/test/markdown.test.ts` | DU | resolvido (portados 4 testes novos da `main` para os arquivos particionados; antigo removido com `rm`) | `packages/tui/test/markdown/blocks/lists.test.ts`, `packages/tui/test/markdown/markdown-latex.test.ts`, `packages/tui/test/markdown/blocks/quotes-and-spacing.test.ts`, `packages/tui/test/markdown/inline/links.test.ts` |
| `packages/tui/test/overlay-non-capturing.test.ts` | DU | resolvido (adicionado `void` antes de `Promise.resolve(controller).then(...)`; antigo removido com `rm`) | `packages/tui/test/tui/overlay/non-capturing/overlay-focus-restore.test.ts` |
| `packages/tui/test/selection-lists/settings-list.test.ts` | UU | resolvido (mantidos ambos testes do épico + teste de hints configurados da `main`) | `packages/tui/test/selection-lists/settings-list.test.ts` |
| `packages/tui/test/terminal-image.test.ts` | DU | resolvido (portados testes `#10618` e `#12548`; antigo removido com `rm`) | `packages/tui/test/image/terminal-capabilities.test.ts`, `packages/tui/test/image/terminal-image.test.ts` |
| `packages/tui/test/terminal/stdin-buffer.test.ts` | UU | resolvido (removido bloco movido de paste; teste novo portado para `stdin-buffer-paste.test.ts`) | `packages/tui/test/terminal/stdin-buffer.test.ts`, `packages/tui/test/terminal/stdin-buffer-paste.test.ts` |
| `packages/tui/test/tui-alt-screen.test.ts` | DU | resolvido (adicionado caso `Tabby` e atualizado título do teste; antigo removido com `rm`) | `packages/tui/test/alt-screen/tui-alt-screen/tui-alt-screen-wheel-and-scrollbar.test.ts` |
| `packages/tui/test/tui-render.test.ts` | DU | resolvido (portados teste `#10585`, atualização/adição de testes Kitty `#12548` e `Ctrl+A` em `fake-cursor`; antigo removido com `rm`) | `packages/tui/test/tui/render/render-output.test.ts`, `packages/tui/test/tui/render/kitty-image-cleanup.test.ts`, `packages/tui/test/tui/render/fake-cursor.test.ts` |
| `scripts/ci/lint/residuo/residuo-allow.txt` | UU | resolvido (união das 4 entradas do épico + 18 entradas da `main`) | `scripts/ci/lint/residuo/residuo-allow.txt` |
| `scripts/ci/lint/structure_changed.py` | UU | resolvido (mantido docstring do épico conforme ADR-0035) | `scripts/ci/lint/structure_changed.py` |
| `scripts/fork/seams.txt` | UU | resolvido (mantidos caminhos do épico em ambos hunks) | `scripts/fork/seams.txt` |
| `scripts/harness/ui-gates/nycode-ui-final-gate.sh` | UU | resolvido (mantido comentário do épico; `test/harness` foi dissolvido) | `scripts/harness/ui-gates/nycode-ui-final-gate.sh` |
| `scripts/read-tool-stats.mjs` | UD | resolvido (descartado com `rm`; `main` removeu script obsoleto no PR #508) | - |
| `scripts/repro-5893-wsl-bash.mjs` | UD | resolvido (descartado com `rm`; `main` removeu script obsoleto no PR #508) | - |
| `packages/durable/test/observer-heap-bench.ts` | A (mover) | resolvido (movido para o caminho referenciado em `packages/durable/package.json`, ajustados imports `../src/` -> `../../../src/` e antigo removido com `rm`) | `packages/durable/test/benchmarks/harness/observer-heap-bench.ts` |

## Decisões

1. **Remoções em `apps/p3/old/` e `scripts/{read-tool-stats,repro-5893-wsl-bash}.mjs` (`UD`)**: `origin/main` removeu `apps/p3/old/` por completo (`ab160f5f3`) e removeu os dois scripts obsoletos (`bb78b403d`, PR #508). O épico tinha apenas atualizado imports internos nesses arquivos; nenhum outro arquivo do repositório os referencia. Foram apagados com `rm` (eliminando também os 4 specifiers `UNRESOLVED` de `apps/p3/old/bench/slice-1.ts`).
2. **`scripts/ci/lint/structure_changed.py` e `scripts/fork/seams.txt`**: Mantido o lado `HEAD` (épico) em `structure_changed.py` porque o ADR-0035 estende os limites estruturais a todo código first-party; mantido `HEAD` em `seams.txt` porque os caminhos particionados do épico já refletem as separações de `mode-actions/` / `mode-ui/` e a remoção de `extensions/hooks/index.ts`. Em `residuo-allow.txt`, feita a união de ambos os lados.
3. **Divisão de `packages/mcp/src/client.ts` (<=800 linhas e <=7 arquivos em `packages/mcp/src/`)**: Após mesclar os 4 hunks de `main` (handshake stateless e validação), o arquivo ultrapassou 800 linhas e `packages/mcp/src/` já continha 7 arquivos. Tipos públicos/internos, helpers stateless e helpers de handshake foram extraídos para `packages/mcp/src/client/{types,stateless-helpers,handshake}.ts`, preservando todos os re-exports públicos em `packages/mcp/src/client.ts` (784 linhas) sem criar novos membros públicos/protegidos na classe.
4. **Divisão de `packages/durable/test/storage/store/storage.test.ts`**: Extraído o bloco `describe("data older versions wrote", ...)` para `packages/durable/test/storage/store/older-versions.test.ts` (238 linhas), mantendo `storage.test.ts` com 588 linhas (<=800).
5. **Movimentação de `packages/durable/test/observer-heap-bench.ts`**: Conforme nota da lane, `packages/durable/package.json` já aponta `bench:observer-heap` para `test/benchmarks/harness/observer-heap-bench.ts`. O arquivo foi movido para lá com imports relativos corrigidos (`../../../src/...`). Observação: `test/benchmarks/harness/` passou a ter 8 arquivos `.ts` (ver Ripples).
6. **`packages/tui/src/line-editing/input.ts` e testes `line-editing/`**: Adotado o comportamento intencional da `main` (`#12676`, `setValue` posiciona o cursor em `value.length`, igual a `Editor.setText`). Como consequência:
   - Removido helper morto `graphemeStart` de `packages/tui/src/line-editing/input.ts` (apontado pelo Biome como não usado após o cursor deixar de ser preservado no meio de um grafema).
   - Removido o bloco obsoleto `describe("setValue", ...)` em `packages/tui/test/line-editing/input-hardening.test.ts` que afirmava o comportamento antigo (preservar cursor=1 e recuar para o início do grafema).
   - Dividido `packages/tui/test/line-editing/input.test.ts` (que subiu para 845 linhas após o auto-merge de `#12676` e `#12727`), extraindo `describe("setValue", ...)` para `packages/tui/test/line-editing/input-set-value.test.ts` (69 linhas; `input.test.ts` ficou com 781 linhas).
7. **`packages/tui/src/tui/tui-main-screen.ts` (`#10585`)**: Dentro de `fitRenderedLine`, tanto `this.crashLogDirectory()` (que executa `fs.mkdirSync` e falha com `EEXIST` quando `logDirectory` é um arquivo) quanto `fs.writeFileSync` foram colocados dentro do `try/catch`, mantendo o fallback de caminho `path.join(this.logDirectory ?? os.tmpdir(), "nycode-tui-crash.log")` para a mensagem de erro e garantindo que `this.stop()` sempre execute antes do `throw`.
8. **`packages/tui/src/editor/completion/editor-autocomplete.ts`**: Portado `protected confirmAutocomplete()` da `main` na classe base `EditorAutocomplete`, delegando para `this.acceptAutocompleteSelection()` do épico para manter a sanitização `stripControlCharacters` e a API protegida usada por subclasses em `coding-agent`.
9. **Correção de specifiers em arquivos auto-mesclados/adicionados nos caminhos da lane**: Rodar `fix-merge-specifiers.py --apply` + Biome nos arquivos `.ts` modificados/adicionados sob os diretórios da lane corrigiu imports quebrados em 4 arquivos (`packages/durable/test/support/task-support.ts`, `packages/env/test/agent.test.ts`, `packages/env/test/agent-launchd.test.ts`, `packages/mcp/test/config-schema.test.ts`).

## Arquivos apagados com rm

- `apps/p3/old/bench/slice-1.ts`
- `apps/p3/old/test/build-release.test.ts`
- `packages/codemode/test/sandbox.test.ts`
- `packages/durable/src/tasks.ts`
- `packages/durable/test/env-node.test.ts`
- `packages/durable/test/harness-ownership.test.ts`
- `packages/durable/test/jsonl-storage.test.ts`
- `packages/durable/test/observer-heap-bench.ts`
- `packages/env/daemon/src/sys/windows.rs`
- `packages/env/src/ssh.ts`
- `packages/tui/src/components/editor.ts`
- `packages/tui/src/components/markdown.ts`
- `packages/tui/src/keys.ts`
- `packages/tui/src/terminal-image.ts`
- `packages/tui/src/tui-alt-screen.ts`
- `packages/tui/test/editor.test.ts`
- `packages/tui/test/markdown.test.ts`
- `packages/tui/test/overlay-non-capturing.test.ts`
- `packages/tui/test/terminal-image.test.ts`
- `packages/tui/test/tui-alt-screen.test.ts`
- `packages/tui/test/tui-render.test.ts`
- `scripts/read-tool-stats.mjs`
- `scripts/repro-5893-wsl-bash.mjs`

## Ripples fora do escopo

1. **`packages/durable/test/benchmarks/harness/` com 8 arquivos `.ts`**: O destino `test/benchmarks/harness/observer-heap-bench.ts` é exigido por `packages/durable/package.json` (`bench:observer-heap`, fora do escopo da lane). Se o check estrutural exigir `<= 7` arquivos nesse diretório, será preciso reagrupar os benchmarks ou ajustar o script em `packages/durable/package.json`.
2. **Arquivos >800 linhas fora do TSV de `M4-rest`**: Sob os mesmos diretórios-raiz existem arquivos que não estavam em `M4-rest.tsv` (pré-resolvidos ou adicionados pela `main`) acima de 800 linhas: `packages/durable/src/env/node.ts` (1318), `packages/mcp/test/client/client.test.ts` (984), `apps/p2/plugins/sessions/tui.ts` (1223) e `packages/env/test/agent.test.ts` (977, `A` da `main`, onde apenas os 3 specifiers quebrados foram atualizados).
3. **`check-named-imports.py` em `apps/p4/src/api/v1/{held,sign-out}.ts`**: Relatou 5 `MISSING` (`Contract`, `Host`, `ParamsOf`, `Reference`, `forbidden` vindos de `apps/p4/src/api/v1/index.ts`), em arquivos `A` intactos da `main` (provavelmente limitação do script com `export *` / re-exports de `apps/p4`). Não tocado por esta lane.

## Não resolvido

_(nenhum)_

## Diário

- 2026-12-04 09:49 — Checkpoint inicial criado com o inventário completo de 55 itens (54 do TSV + `observer-heap-bench.ts`). Próximo: inspecionar marcadores e iniciar resolução por pacote.
- 2026-12-04 10:01 — Resolvidos e validados Grupos 1..6 (`apps/p3`, `scripts`, `packages/agent`, `packages/codemode`, `packages/mcp`, `packages/env`, `packages/durable`): 36/55 itens concluídos, todos <=800 linhas (divididos `mcp/src/client.ts` em `client/{types,stateless-helpers,handshake}.ts` e `durable/test/storage/store/storage.test.ts` em `older-versions.test.ts`). Próximo: Grupo 7 (`packages/tui`, 18 itens).
- 2026-12-04 10:13 — Concluído Grupo 7 (`packages/tui/src/` e `packages/tui/test/`, 18 itens), removido teste obsoleto de `setValue` em `input-hardening.test.ts`, dividido `input.test.ts` em `input-set-value.test.ts`, e executada verificação global: 0 marcadores de conflito em todos os 8 diretórios-raiz, todos os 23 arquivos `DU`/`UD`/movido removidos com `rm`, 0 `UNRESOLVED` em arquivos da lane, 0 `MISSING` em arquivos tocados pela lane, Biome com 0 erros/avisos e todos os arquivos tocados/criados pela lane <=800 linhas. Relatório finalizado.
