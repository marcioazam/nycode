# Tuning dos comandos de SO do nycode (frente W2)

Status: COMPLETO (run 2; seções 1-6 escritas). Base: worktree `~/source/nycode-epic-codebase-review`, HEAD `6fe7959d`, 2026-12-02.
Máquina local: Linux, Node v24.22.3, ripgrep 15.1.0, fd 10.3.0. Windows e macOS não são testáveis aqui.

## 1. Estado atual no código

Levantamento por leitura (run 2, HEAD `6fe7959d` com edições de outras lanes em `packages/agent`). Caminhos relativos a
`packages/coding-agent/src` salvo indicação. "Grupo" = `detached: true` fora do Windows, morte via `process.kill(-pid)`;
"taskkill" = `taskkill /F /T /PID`. Busca: 112 arquivos com `child_process|cross-spawn` fora de test/examples.

### 1.1 Shell do agente e execução genérica

| Call site | Comando e shell por plataforma | stdio, buffer, encoding | Timeout, cancelamento, árvore | Observação |
|---|---|---|---|---|
| `process/shell.ts:136-189` `getShellConfig` | Linux/macOS: `/bin/bash -c`, senão `bash` no PATH, senão `sh -c` (:178-188). Windows: Git Bash em `%ProgramFiles%`/`(x86)` (:145-161), senão `bash.exe` no PATH (:164); bash do WSL legado em System32 recebe o comando por stdin (`-s`, :13-28) | n/a | n/a | Resolvido a cada chamada (lambda em `core/tools/shell/bash.ts:308`); no Linux é 1 `access()`. |
| `process/shell.ts:68-127` `findExecutableOnPath` | Busca no PATH em Node, sem `where`/`which`, pulando entradas vazias, relativas e dentro do cwd | n/a | n/a | Defesa contra sequestro de PATH pelo repositório. |
| `process/shell.ts:194-219` `getPowerShellConfig` | Só Windows: `pwsh.exe` no PATH, `%ProgramFiles%\PowerShell\7`, `powershell.exe`, `%SystemRoot%\System32\WindowsPowerShell`; args `-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command` (:191) | n/a | n/a | Usado por `core/tools/shell/powershell.ts:46` e `extensions/run/shell.ts:202`. |
| `process/shell.ts:226-243` `getShellEnv` | Prefixa `getBinDir()` no PATH; `PAGER=cat`, `GIT_PAGER=cat`; filtro de segredos opt-in `NYCODE_SHELL_ENV_FILTER=1` (:234, :247) | n/a | n/a | |
| `core/tools/shell/bash.ts:182-187` (spawn) | `spawn(shell, [-c, cmd])` via `wrapSpawnWithMemoryLimit` | `stdio [ignore\|pipe, pipe, pipe]`, `windowsHide: true` | `detached` fora do Windows; abort/timeout → `killProcessTreeGraceful` (`process/shell.ts:433`: SIGTERM ao grupo, poll 50 ms, SIGKILL após 2 s; Windows: `taskkill /T` e depois `/F /T` após ≤500 ms); PID rastreado com marcador de início (`process/shell.ts:313-361`) | macOS: `SIGSTOP` no grupo antes do `SIGKILL` (:385-397). macOS lê o marcador com `spawnSync ps -o lstart=` por comando (:294-305). |
| `core/exec/exec.ts:63-70` `execCommand` (ExtensionAPI `exec`) | `spawn(cmd, args, {shell:false})` | pipes, `StringDecoder` UTF-8, `maxBuffer` validado (:58-61) | grupo + SIGTERM, SIGKILL depois de `FORCE_KILL_DELAY_MS`; Windows taskkill (:84-106) | Sem cross-spawn: `.cmd` no Windows falha (ver G3). |
| `process/child-process.ts:18-35` `spawnProcess`/`spawnProcessSync` | Windows: `cross-spawn`; outros: `node:child_process` | conforme chamador | n/a | Usado só por `core/resources/package-manager.ts`, `package-manager-cli.ts`, `config.ts`, `fs/paths.ts`. |
| `core/sandbox/runtime.ts:367-368, 506-534` | Mesmo shell; `spawn(prepared.file, prepared.args)` | `windowsHide: true` | grupo; `killProcessTree` (:527, :534) | |
| `extensions/monitor/index.ts:72, 120` | `getShellConfig` + spawn | stdin opcional, `windowsHide` | grupo | |
| `extensions/run/shell.ts:253-296` | Shell do usuário ou PowerShell (:202-203), saída direto num fd de log | `stdio [ignore\|pipe, fd, fd]`, `windowsHide` | Parada em estágios SIGINT → SIGTERM (7,5 s) → SIGKILL (+2,5 s) (:137-158) via `signal()` (:113-125): `process.kill(-pgid)` ou árvore lida de `/proc` (:91-110). **Sem ramo Windows**: `pgid = child.pid` em toda plataforma (:235) | Ver G2. |
| `core/goal/verify.ts:77` | `spawn("sh", ["-c", command])` fixo | pipes, saída cortada em `VERIFY_OUTPUT_CAP` | `detached: true` sempre; kill `process.kill(-pid, SIGKILL)` (:86-90) | Ver G6. |
| `core/auth/resolve-config-value.ts:158-191` | `!cmd` de config: `spawnSync(shell, ...)` (getShellConfig) e `execSync` | `maxBuffer`, `encoding: utf-8` | `timeout: 10000` | Síncrono no event loop. |
| `extensions/claude-hooks/runners.ts:221-255` | Shell form: `/bin/sh` absoluto fora do Windows, Git Bash ou PowerShell no Windows (`_shared/shell/shell-resolve.ts`); exec form: argv sem shell (:235) | pipes, `windowsHide` | `detached: true`; `killProcessTree(child, SIGKILL)` (:112) | |

### 1.2 Busca e travessia de arquivos

| Call site | Motor e flags | Ordem, limites, threads | Erros e saída | Observação |
|---|---|---|---|---|
| `management-http/tools-manager.ts:104-134` `getToolPath` | `rg`/`fd` gerenciados em `TOOLS_DIR` (`existsSync`); senão `commandExists` = `spawnSync(<nome>, ["--version"])` por nome nu (:106), para `fd` e `fdfind` | n/a | n/a | Chamado por `ensureTool` (:405) a **cada** execução de grep (`core/tools/search/grep.ts:229`) e find (`core/tools/search/find.ts:278`); sem cache quando o binário vem do PATH do sistema. Ver G4. |
| `core/tools/search/grep.ts:273-313` | `rg --no-config --color=never --hidden --glob !.git/` + `--json --line-number` (content) ou `--files-with-matches`/`--count`; `--smart-case` no v2; globs de negação de segredos; executa com `cwd` = diretório de busca e caminho `.` (:302-305) | Ordem do rg (paralela, não determinística); paginação por offset (`cursor`) sobre essa ordem (:205-259, :448-459); limite de matches mata o rg (:365-368); 16 MiB de linhas guardadas (:370-372) | `code !== 0 && code !== 1` sem kill → **rejeita tudo**, mesmo com matches (:505-517); retry `-j 1` só com 0 matches e EAGAIN (:506-513) | Sem `windowsHide` (:310-313). Ver G1, G5, G7. |
| `core/tools/search/format.ts:88-120` `gitModifiedFiles` | `execFileSync git rev-parse --show-toplevel` + `git status --porcelain -z --untracked-files=all` | cache 2 s por diretório | timeout 150 ms cada, falha aberta | Síncrono; chamado no grep v2 content (`grep.ts:563-566`). |
| `core/tools/search/find.ts:287-356` | `fd --color=never --hidden --exclude .git` + `--glob --max-results <scanCap>` [+ `--full-path`, `--ignore-case`]; `--no-require-git` fora de repo, detectado subindo diretórios com `pathExists(.git)` (:295-306) | mtime: até `MAX_STAT_CANDIDATES=5000` candidatos e `stat` em lotes de 32 (`find.ts:61-83`), desempate por caminho; sem mtime: ordem do fd + offset | Código ≠ 0 com candidatos = resultado parcial aceito (:408-421); retry `-j 1` em EAGAIN | Windows: padrão de caminho casado em JS com `Minimatch` (:320-327). Sem `windowsHide` (:354-356). |
| `packages/tui/src/autocomplete/autocomplete.ts:196` | `fd` para autocomplete de `@arquivo` | pipes, abort | | Sem `windowsHide`. |
| `core/subagent/surfaces.ts:68` | `execFileSync git status --porcelain -z --untracked-files=all` | | timeout 5000 | Síncrono. |

### 1.3 Processos auxiliares (servidores, árvores, plataforma)

| Call site | Comando | Opções relevantes | Observação |
|---|---|---|---|
| `process/shell.ts:346-355, 371-410` | `taskkill.exe` por caminho absoluto `%SystemRoot%\System32` (:364-366) | `windowsHide`, `detached` (assíncrono) ou `spawnSync` 2 s no shutdown | Implementação 1 de kill de árvore. |
| `extensions/_shared/shell/process-tree.ts:34-76` | `taskkill /pid N /T /F` por caminho absoluto (:53) ou `process.kill(-pid, sig)` | checa start time antes (:40-45) | Implementação 2 (hooks, subagent run/fleet). |
| `packages/mcp/src/transports/stdio.ts:18-32, 112-119` | servidor MCP via `crossSpawn`, `windowsHide`, grupo fora do Windows; kill Windows `spawn("taskkill", ...)` **por nome nu** (:24) | | Implementação 3. Ver G8. |
| `extensions/subagent/core/run.ts:205-213` | filho nycode, `shell:false`, `detached` fora do Windows, `windowsHide` | comentário (:209-212) explica por que não usar `detached` no Windows | Correto. |
| `extensions/subagent/fleet/source.ts:56` | `spawnSync taskkill /T /F` | `windowsHide`, `timeout: KILL_GRACE_MS` | |
| `extensions/lsp/client.ts:177-182` | `spawn(bin, args, {shell:false})`; disponibilidade por `findExecutable` com `PATHEXT` (`lsp/_shared/runner.ts:15-32`) | sem `windowsHide` | Ver G3. `lsp/_shared/runner.ts:51` roda comandos via `nycode.exec` → `core/exec/exec.ts` (sem cross-spawn). |
| `extensions/dap/client.ts:27` | `spawn(command, args)` | sem `windowsHide`, sem shell | Mesmo risco de `.cmd` (G3). |
| `modes/interactive/external-editor.ts:48`, `extensions/memory/index.ts:779` | `spawn(editor, [...editorArgs, file], {shell: win32})` | `stdio: inherit` | Ver G9. |
| `core/tools/read/read-pdf.ts:77` | `pdfinfo`/`pdftotext`/`pdftoppm`, `shell:false`, timeout 10 s | sem `windowsHide` | |
| `core/footer-data-provider.ts:65, 79` | `git` branch (spawnSync e execFile) | `timeout: BRANCH_TIMEOUT_MS`, env limpo | |
| `core/permissions/os-sandbox.ts:91, 110`; `core/sandbox/linux-bwrap.ts:102` | sondas `bwrap ... true` e `sandbox-exec -p ... /usr/bin/true` | `spawnSync`, timeout 2-3 s | Sondas de capacidade. |
| `clipboard/clipboard-command.ts:16`; `extensions/code-blocks/index.ts:282` | `wl-copy`/`xclip`/`pbcopy`/`clip` | `windowsHide`, `cwd: "/"` | |
| `packages/tui/src/image/terminal-image.ts:57` | `execSync("tmux display-message -p ...")` (string com shell) | timeout 250 ms | Só dentro do tmux. |
| `modes/interactive/session-sharing/session-share.ts:79, 183`; `main.ts:632, 1017` | `gh`, `tmux` | `stdio: inherit` | Ações do usuário. |
| `packages/durable/src/env/node.ts:166, 286, 812` | shell do Durable (espelha `process/shell.ts`, ver comentário `process/shell.ts:12`) | `windowsHide`, grupo fora do Windows | |
| `packages/env/src/ssh/ssh-command.ts:115`, `host-keys.ts:34`, `connection/connection.ts:255` | `ssh`, `ssh-keygen`, daemon env | pipes, timeout próprio em ssh-command | |
| `packages/chord/src/node/workers/process.ts:53`, `plugins/sources/install.ts:223`, `tui/sandbox.ts:176` | `fork` de workers (`detached: true`), `git`/`npm` com `signal`, sandbox node | | |
| `apps/p2/plugins/models/config-value.ts:129` | `execSync(command, {shell: process.env.SHELL})` | timeout 10 s | Espelha `resolve-config-value.ts`. |
| `apps/p2/src/hosts/tui-clipboard.ts:139`, `apps/p3/src/bin.ts:145`, `apps/p3/plugins/runner/worker-process.ts:68` | opener, supervisor, workers | `detached` | |
| `scripts/*.mjs` (biome-check, release, profile, smoke) | `git`, `npm`, `bash` | `profile-coding-agent-node.mjs:318` usa `shell: win32` para `npm` | Ferramentas de desenvolvimento, fora do caminho do usuário. |

## 2. SOTA

Fontes primárias baixadas de novo no run 2 (`curl`, HTTP 200) e citadas literalmente a partir do arquivo baixado. Node: `doc/api/*.md`
em `nodejs/node@main` (2026-12-02), que é o texto publicado em nodejs.org/api. Provedor "fetch" = leitura direta da
fonte primária, sem motor de busca. A primeira onda de busca (Perplexity, Exa, Keenable, Brave, You.com, Octen) do run 1
serviu só para achar estas fontes; suas respostas não são evidência.

| id | Afirmação | URL | Citação literal | Provedor | Publicado | Status |
|---|---|---|---|---|---|---|
| S1 | rg sai com 2 em qualquer erro, mesmo havendo match (exceto `-q`) | <https://github.com/BurntSushi/ripgrep/blob/master/crates/core/flags/doc/template.rg.1> (linhas 126-130) | "If an error occurred, then the exit status is always 2 unless ripgrep was run with the -q/--quiet flag and a match was found." | fetch | master, 2026-12-02 | verified (+ reprodução local, Diário) |
| S2 | Ordenar no rg desliga o paralelismo | <https://github.com/BurntSushi/ripgrep/blob/master/crates/core/flags/defs.rs> (linhas 6718-6721) | "Note that sorting results currently always forces ripgrep to abandon parallelism and run in a single thread." | fetch | master | verified |
| S3 | fd com `--quiet` sai 0 se há match, senão 1; ordem determinística só via `-l`/exec-batch | <https://github.com/sharkdp/fd/blob/master/src/cli.rs> (linhas 244-248, 611-612) | "This can be used to see more metadata, to show symlink targets and to achieve a deterministic sort order." | fetch | master | verified (a saída padrão não é ordenada: inferência da frase) |
| S4 | libuv no Windows procura um nome nu primeiro no diretório corrente e só tenta `.com`/`.exe` (ignora PATHEXT) | <https://github.com/libuv/libuv/blob/v1.x/src/win/process.c> (comentário de `search_path`) | "If there's really only a filename, check the current directory for file, then search all path directories." / "this exception that PATHEXT environment variable isn't used. Since CreateProcess can start only .com and .exe files, only those extensions are tried." | fetch | v1.x | verified |
| S5 | Node falha com EINVAL ao passar `.bat`/`.cmd` a `spawn` sem `shell` (CVE-2024-27980) | <https://nodejs.org/en/blog/vulnerability/april-2024-security-releases-2> | "Node.js will now error with EINVAL if a .bat or .cmd file is passed to child_process.spawn and child_process.spawnSync without the shell option set." | fetch | 2024-04-10 | verified |
| S6 | Caminho documentado para `.bat`/`.cmd`: `shell` (não recomendado, DEP0190), `exec`, ou `cmd.exe` com o arquivo como argumento | <https://nodejs.org/api/child_process.html#spawning-bat-and-cmd-files-on-windows> | "using child_process.spawn() with the shell option set (not recommended, see DEP0190)" / "In any case, if the script filename contains spaces, it needs to be quoted." | fetch | main | verified |
| S7 | `args` com `shell: true` não são escapados (DEP0190, runtime desde v24.0.0) | <https://nodejs.org/api/deprecations.html#DEP0190> | "the values are not escaped, only space-separated, which can lead to shell injection." | fetch | v24.0.0 (runtime) | verified |
| S8 | cross-spawn resolve PATHEXT, shebang, espaços e shims `.cmd` no Windows | <https://github.com/moxystudio/node-cross-spawn#why> | "It ignores PATHEXT" / "Has an issue with command shims (files in node_modules/.bin/), where arguments with quotes and parenthesis would result in invalid syntax error" / "All these issues are handled correctly by cross-spawn." | fetch | master | verified |
| S9 | `process.kill` com pid de grupo lança erro no Windows | <https://nodejs.org/api/process.html#processkillpid-signal> | "Windows platforms will throw an error if the pid is used to kill a process group." | fetch | main | verified |
| S10 | `uv_kill` no Windows abre o pid com `OpenProcess`; pid inválido dá `UV_ESRCH`; SIGINT/SIGTERM/SIGKILL/SIGQUIT viram `TerminateProcess` | <https://github.com/libuv/libuv/blob/v1.x/src/win/process.c> (`uv_kill`, `uv__kill`) | "if (err == ERROR_INVALID_PARAMETER) { return UV_ESRCH;" / "case SIGQUIT: case SIGTERM: case SIGKILL: case SIGINT: { ... if (TerminateProcess(process_handle, 1))" | fetch | v1.x | verified |
| S11 | libuv coloca cada filho não-detached num job object próprio que morre com o pai; os netos não são afetados (SILENT_BREAKAWAY_OK) | idem (`uv__job_create`) | "Each process created with uv_spawn that is not spawned with the UV_PROCESS_DETACHED flag is assigned to a job of its own." / "so only the processes that we explicitly add are affected, and *their* subprocesses are not." | fetch | v1.x (versão do libuv embutida em cada Node: não verificado) | verified (código) |
| S12 | `detached` no Windows: console próprio; fora do Windows: líder de novo grupo e sessão | <https://nodejs.org/api/child_process.html#optionsdetached> | "On Windows, setting options.detached to true makes it possible for the child process to continue running after the parent exits. The child process will have its own console window." | fetch | main | verified |
| S13 | `windowsHide` esconde a janela de console, default `false` | <https://nodejs.org/api/child_process.html#child_processspawncommand-args-options> | "windowsHide {boolean} Hide the subprocess console window that would normally be created on Windows systems." | fetch | main | verified |
| S14 | `taskkill /t` mata o processo e os filhos iniciados por ele | <https://learn.microsoft.com/windows-server/administration/windows-commands/taskkill> | "/t \| Ends the specified process and any child processes started by it." | fetch (MicrosoftDocs/windowsserverdocs) | main | verified |
| S15 | Job object gerencia um grupo de processos como unidade, inclusive término conjunto | <https://learn.microsoft.com/windows/win32/procthread/job-objects> | "Examples include enforcing limits such as working set size and process priority or terminating all processes associated with a job." | fetch (MicrosoftDocs/win32) | main | verified |
| S16 | Métodos síncronos de child_process bloqueiam o event loop | <https://nodejs.org/api/child_process.html#synchronous-process-creation> | "...that will block the Node.js event loop." (linhas 89 e 91 do .md) | fetch | main | verified |
| S17 | Threadpool do libuv: 4 threads por padrão, máx. 1024; todo `fs` assíncrono usa o pool | <https://docs.libuv.org/en/v1.x/threadpool.html> ; <https://nodejs.org/api/cli.html#uv_threadpool_sizesize> | "Its default size is 4, but it can be changed at startup time by setting the UV_THREADPOOL_SIZE environment variable to any value (the absolute maximum is 1024)." / "all fs APIs, other than the file watcher APIs and those that are explicitly synchronous" | fetch | v1.x / main | verified |
| S19 | libuv só pula o diretório corrente se `NoDefaultCurrentDirectoryInExePath` existir (chama `NeedCurrentDirectoryForExePathW`); o "diretório corrente" é o `cwd` passado ao spawn | <https://github.com/libuv/libuv/blob/v1.x/src/win/process.c> (linhas 1021-1024, 365-371) ; <https://learn.microsoft.com/windows/win32/api/processenv/nf-processenv-needcurrentdirectoryforexepathw> | código: "if (NeedCurrentDirectoryForExePathW(L"")) { /*The file is really only a name; look in cwd first, then scan path*/"; doc MS: "If it does not contain a backslash, the existence of the NoDefaultCurrentDirectoryInExePath environment variable is checked, and not its value." | fetch | v1.x / docs | verified |
| S20 | Codex CLI: cancelamento SIGTERM ao grupo, 50 ms de graça, depois SIGKILL ao grupo; timeout sai com 124 | <https://github.com/openai/codex/blob/main/codex-rs/core/src/exec.rs> (linhas 74-75, 1005, 1048) | "const CANCELLATION_TERMINATION_GRACE_PERIOD: Duration = Duration::from_millis(50);" / "const EXEC_TIMEOUT_EXIT_CODE: i32 = 124; // conventional timeout exit code" | Perplexity (achado) + fetch | main, 2026-12-02 | verified |
| S21 | Codex no Windows deixa descendentes vivos após timeout (`cmd /c where /r`) | <https://github.com/openai/codex/issues/15868> | "On Windows, a timed-out shell_command that launches recursive where /r searches via cmd /c can leave descendant where.exe processes running after the task has already moved on." | Perplexity + gh api | 2026-03-26, aberta | verified (relato de usuário) |
| S22 | Serviço sem console no Windows abre uma janela visível por programa de console filho | <https://github.com/anomalyco/opencode/issues/60738> | "`cmd.exe /d /s /c "where X"` → creates visible console window with `conhost.exe`" / "User-visible: flashing console windows on every app launch" | Perplexity + gh api | 2026-10-30 | verified (relato de usuário) |
| S23 | `POWERSHELL_TELEMETRY_OPTOUT=1` reduz ~22 ms a partida do pwsh no Windows; issue fechada como not_planned (custo continua) | <https://github.com/PowerShell/PowerShell/issues/28373> | "With POWERSHELL_TELEMETRY_OPTOUT=1, pwsh -NoProfile -NonInteractive -Command exit (7.6.9 x64, i9-10900K, 30 interleaved runs ...) Windows 11 26100 \| -22.3 ms (14.0 to 28.9)" | Brave + gh api | 2026-11-06, fechada 2026-11-30 not_planned | verified (medição autodeclarada) |
| S24 | Partida de shells no Windows: `cmd.exe /d /s /c exit` ~39 ms vs `powershell.exe -NoProfile` ~228 ms (p50) | <https://github.com/openai/codex/issues/49716> | "powershell.exe -NoLogo -NoProfile -NonInteractive -Command exit \| 228 / 247" / "cmd.exe /d /s /c exit \| 39 / 42" | Brave (snippet) | 2026-09-30 | blocked (página não reaberta; números autodeclarados) |
| S18 | libuv usa `posix_spawn` no macOS (bloco `#if defined(__APPLE__)`, `uv__spawn_and_init_child_posix_spawn`) | <https://github.com/libuv/libuv/blob/v1.x/src/unix/process.c> (linhas 472+, 923) | "static int uv__spawn_and_init_child_posix_spawn(" | fetch | v1.x | verified (código; sem citação em prosa) |

## 3. Gaps

Ordem: ganho esperado sobre custo. "Win"/"mac" = não testável nesta máquina (Linux).

| id | Gap | Evidência no código | Fonte | Correção | Custo | Risco | Ganho esperado | Como medir |
|---|---|---|---|---|---|---|---|---|
| G1 | `grep` descarta matches válidos quando um arquivo é ilegível: rg sai com 2 e a ferramenta rejeita a chamada inteira | `core/tools/search/grep.ts:505-517` (`code !== 0 && code !== 1` → `reject`); reprodução local (Diário, run 2): `./a.txt:1:needle` impresso e exit 2 | S1 | Com `matchCount > 0` e código 2: devolver o resultado com aviso "Some paths could not be searched: <1ª linha do stderr>"; com 0 matches manter o erro (regex inválida também sai com 2 sem buscar nada) | ~15 linhas | baixo | Buscas em árvores com 1 arquivo sem permissão (volumes Docker, `/etc`, home) passam de erro para resultado | Teste: diretório com `a.txt` legível e `b.txt` modo 000 → resultado contém `a.txt:1` e aviso (Linux, macOS); Windows: ACL negada via `icacls` (Win) |
| G2 | No Windows, parar um Run não mata nada; no macOS, Run "detectado" mata só a raiz | `extensions/run/shell.ts:113-125` usa `process.kill(-pgid)` e engole o erro; `:235` grava `pgid = child.pid` em toda plataforma; `tree()` lê `/proc` (`:91-110`, só Linux; cabeçalho `:4` admite) | S9, S14 | Ramo `win32` em `signal()`: `killProcessTree(pid)` de `process/shell.ts:371` (taskkill absoluto `/T /F`) nos estágios SIGTERM/SIGKILL; macOS: descendentes por `ps -A -o pid=,ppid=` assíncrono só no `stopRun` | ~25 linhas | médio | Corrige parada que hoje falha em silêncio (processo fica vivo e o log continua) | Teste unitário com plataforma injetada (verifica taskkill chamado); e2e Win: `run` de `ping -t localhost`, stop, `tasklist` sem o pid (Win) |
| G3 | Comandos de extensão, LSP e DAP não iniciam shims `.cmd` no Windows (servidores npm, `npx`) | `core/exec/exec.ts:63` `spawn(command, args, {shell:false})`; `extensions/lsp/client.ts:177`; `extensions/dap/client.ts:27`; o pré-check `lsp/_shared/runner.ts:15-32` aceita `.CMD` via PATHEXT, mas o spawn não | S4 (só `.com`/`.exe`), S5 (EINVAL), S6, S8 | Trocar por `spawnProcess` de `process/child-process.ts:18-25` (cross-spawn só no win32, já dependência); matar a árvore no Windows (cross-spawn passa por `cmd.exe`, ver comentário `packages/mcp/src/transports/stdio.ts:22-23`): `lsp/process.ts:10-12` hoje mata só o filho direto | ~20 linhas | médio | LSP/DAP/`nycode.exec` com binários npm passam a funcionar no Windows | Teste unitário com `platform` e spawn injetados; e2e Win: LSP `typescript-language-server` instalado via npm inicia (Win) |
| G4 | Binário plantado no repositório: `rg`/`fd`/`git` são iniciados por nome nu com `cwd` dentro do projeto, e no Windows o libuv procura no `cwd` antes do PATH. Junto: `getToolPath` faz `spawnSync(<tool> --version)` síncrono a cada grep/find | `management-http/tools-manager.ts:104-134` devolve o nome nu (`:126`) após `spawnSync` (`:106`); `core/tools/search/grep.ts:310-311` com `cwd: searchPath`; `core/tools/search/format.ts:93,100` (`git`, `cwd`); `core/footer-data-provider.ts:65,79`; `core/subagent/surfaces.ts:68`. Medição local mínima: `spawnSync("rg",["--version"])` = 1,84 ms/chamada vs 0,096 ms de `access()` no PATH (Linux, 50 repetições) | S4, S19, S16; o próprio repo já sabe (`extensions/_shared/shell/shell-resolve.ts:41-48`) | `getToolPath` resolve com `findExecutableOnPath` (`process/shell.ts:68`, pula entradas relativas e dentro do cwd), devolve caminho absoluto e memoiza por processo (invalida em ENOENT); mesmo helper memoizado para `git` nos 3 call sites | ~30 linhas | alto (segurança; muda resolução de binário) | Fecha execução de `rg.exe`/`git.exe` do repositório no Windows; tira 1 spawn síncrono do event loop por chamada de grep/find | Teste: PATH com dir dentro do cwd contendo `rg` falso → ignorado; contador de `spawnSync` em `getToolPath` = 0 após a 1ª chamada; Win: `rg.exe` falso no diretório buscado não roda (Win) |
| G5 | Paginação do grep v2 por offset sobre ordem não determinística: a página 2 pode repetir ou pular matches | `core/tools/search/grep.ts:205-259` (cursor = offset), `:448-459` (pula os primeiros N matches da execução nova); rg roda multi-thread sem `--sort` (`:273-305`) | S2 (ordenar força 1 thread), S3 | Opção medida: `--sort=path` só em buscas v2 paginadas, decidida pela medição; alternativa sem custo de thread: cursor guarda a chave do último (arquivo, linha) e a busca seguinte filtra `>` chave (ainda exige ordem total) | ~20-40 linhas | médio (latência) | Páginas corretas; custo: busca de 1 thread | Microbench: `rg --json PAT` vs `rg --json --sort=path PAT` no repo nycode e num repo grande (tempo de parede, 10 rodadas); teste de corretude: união das páginas = conjunto da busca sem limite, sem duplicatas |
| G6 | `/goal verify` não funciona direito no Windows: `sh` fixo, `detached: true` abre console próprio, kill por grupo lança erro | `core/goal/verify.ts:77` `spawn("sh", ["-c", command], {detached: true})`; kill `:86-90` `process.kill(-child.pid, "SIGKILL")` | S9, S12 | `getShellConfig()` (`process/shell.ts:136`), `detached: platform !== "win32"`, `windowsHide: true`, kill por `killProcessTree` de `process/shell.ts:371` | ~10 linhas | baixo | Verificação de meta funciona e respeita timeout no Windows | Teste com plataforma injetada; e2e Win: verify com `sleep 999` respeita timeout e não deixa processo (Win) |
| G7 | Janelas de console piscando no Windows quando o nycode roda sem console (`--bg`) | `core/background-sessions/client.ts:407-409` e `daemon.ts:337-341` iniciam `nycode --bg` com `detached: true` (no Windows: sem console); filhos sem `windowsHide`: `core/tools/search/grep.ts:310`, `core/tools/search/find.ts:354`, `core/tools/read/read-pdf.ts:77`, `core/tools/search/format.ts:93,100`, `core/subagent/surfaces.ts:68`, `core/footer-data-provider.ts:65,79`, `extensions/lsp/client.ts:177`, `extensions/dap/client.ts:27` | S12, S13, S22; mesma análise no código do repo (`extensions/subagent/core/run.ts:209-212`) | `windowsHide: true` em cada um | 1 linha por site | baixo | Sem janelas piscando em sessões de fundo | Métrica contada: nº de spawns em `packages/coding-agent/src` sem `windowsHide` (rg) → 0 nos sites listados; e2e Win: sessão `--bg` roda grep/find sem `conhost` visível (Win) |
| G8 | MCP mata a árvore no Windows com `taskkill` por nome nu | `packages/mcp/src/transports/stdio.ts:24` `spawn("taskkill", ...)`, enquanto `process/shell.ts:364-366` e `_shared/shell/process-tree.ts:53` usam `%SystemRoot%\System32\taskkill.exe` | S4, S19 | Caminho absoluto, como os outros dois | 2 linhas | baixo | Fecha plantação de `taskkill.exe` no cwd/PATH | Teste unitário do caminho montado; Win: `taskkill.exe` falso no cwd não roda (Win) |
| G9 | Editor externo no Windows: `shell: true` com array de args (DEP0190, aviso em runtime no Node ≥ 24) e caminho do arquivo sem aspas | `modes/interactive/external-editor.ts:48`, `extensions/memory/index.ts:779` | S6, S7 | `spawnProcess` (cross-spawn) sem `shell` | ~4 linhas | baixo | Editor abre arquivos em caminhos com espaços (`C:\Users\Nome Sobrenome\...`); some o DeprecationWarning | Teste unitário (spawn injetado); Win: `$EDITOR=code --wait` com caminho com espaço (Win) |
| G10 | macOS: um `spawnSync ps` síncrono (timeout 1 s) por comando do bash, só para gravar o marcador de início | `process/shell.ts:294-305`, chamado por `trackDetachedChildPid` (`:320-322`) a cada spawn do bash (`core/tools/shell/bash.ts:195`) | S16 | Ler o marcador com `spawn` assíncrono e guardar a promessa; o shutdown (`:335`) aguarda-a | ~15 linhas | baixo | Tira 1 processo síncrono do event loop por comando no macOS | Contador de `spawnSync` por comando = 0 no macOS (teste com plataforma injetada); tempo de `bash` tool vazio antes/depois (mac) |
| G11 | PowerShell do agente paga ~22 ms de telemetria por partida no Windows | `process/shell.ts:191` (args) e `core/tools/shell/powershell.ts:46` (env sem `POWERSHELL_TELEMETRY_OPTOUT`) | S23 (autodeclarado) | `POWERSHELL_TELEMETRY_OPTOUT=1` só no env do pwsh do agente, se o dono aprovar (muda telemetria do usuário) | 1 linha | baixo | ~22 ms por comando PowerShell (autodeclarado) | Microbench Win: `pwsh -NoProfile -NonInteractive -Command exit` 30 rodadas com/sem a variável (Win) |

## 4. Unidades de implementação

Arquivos disjuntos entre unidades; quando um arquivo tem dois gaps, ele fica numa só unidade (nota na coluna). Testes
em `packages/coding-agent/test/` salvo indicação.

| id | Objetivo | Arquivos (donos) | Aceite (um item) | Testes a escrever | Risco | Depende de |
|---|---|---|---|---|---|---|
| U1 | G1 + `windowsHide` do grep (G7) | `core/tools/search/grep.ts` | Busca num diretório com um arquivo legível com match e um modo 000 devolve o match e um aviso, sem erro | `grep` com fixture `chmod 000` (pula como root); regressão: regex inválida continua erro | médio | — |
| U2 | G4 + `windowsHide` de `format.ts`, `surfaces.ts`, footer (G7) | `management-http/tools-manager.ts`, `core/tools/search/format.ts`, `core/subagent/surfaces.ts`, `core/footer-data-provider.ts` | `getToolPath("rg")` devolve caminho absoluto fora do cwd e não chama `spawnSync` na 2ª chamada | PATH com `./bin/rg` falso dentro do cwd → ignorado; contador de spawn = 0 na 2ª chamada; ENOENT invalida o cache | alto (segurança) | — |
| U3 | G2 | `extensions/run/shell.ts` | No win32 (plataforma injetada) `stopRun` chama `taskkill /F /T /PID <pid>` por caminho absoluto | teste do `signal()` com plataforma e kill injetados (win32, darwin, linux) | médio | — |
| U4 | G3 + `windowsHide` de LSP/DAP (G7) | `core/exec/exec.ts`, `extensions/lsp/client.ts`, `extensions/lsp/process.ts`, `extensions/dap/client.ts` | No win32 os quatro iniciam via `spawnProcess` (cross-spawn) e o encerramento do LSP mata a árvore | spawn injetado registra a função usada por plataforma; kill de árvore chamado no win32 | médio | — |
| U5 | G7 restante | `core/tools/search/find.ts`, `core/tools/read/read-pdf.ts` | `rg -n "spawn\("` nesses dois arquivos só mostra chamadas com `windowsHide: true` | nenhum novo (opção sem efeito fora do Windows); rodar os testes existentes de find e read-pdf | baixo | — |
| U6 | G6 | `core/goal/verify.ts` | Com plataforma win32 injetada, verify usa o shell de `getShellConfig`, `detached: false`, `windowsHide: true` e mata por `killProcessTree` | teste com plataforma e spawn injetados; timeout mata o grupo (Linux real) | baixo | — |
| U7 | G9 | `modes/interactive/external-editor.ts`, `extensions/memory/index.ts` | No win32 o editor é iniciado sem `shell` e o caminho com espaço chega como um argumento | spawn injetado recebe `[...editorArgs, "C:\\a b\\f.md"]` sem `shell` | baixo | — |
| U8 | G8 | `packages/mcp/src/transports/stdio.ts` | No win32 o kill usa `%SystemRoot%\System32\taskkill.exe` | teste do caminho montado com `SystemRoot` controlado | baixo | — |
| U9 | G10 | `process/shell.ts` | No darwin (injetado) `trackDetachedChildPid` não chama `spawnSync` | leitor de marcador assíncrono injetado; shutdown aguarda e compara | baixo | — |
| U10 | G5 (decisão por medição) | `core/tools/search/grep.ts` | União das páginas v2 = resultado sem limite, sem duplicatas, num fixture com ≥ 3 páginas | teste de paginação; microbench `--sort=path` registrado em `/docs` antes de decidir | médio | U1 (mesmo arquivo) |
| U11 | G11 (só com aprovação do dono) | `core/tools/shell/powershell.ts` | O env do pwsh do agente contém `POWERSHELL_TELEMETRY_OPTOUT=1` | teste do env montado | baixo | decisão do dono |

Nota U2: o helper de `git` fica em `management-http/tools-manager.ts` (mesma responsabilidade: resolver binários externos) para
não tocar `process/shell.ts`, que pertence a U9. Ordem sugerida: U1, U2, U3, U4, U6, U8, U5, U7, U9, U10, U11.

## 5. O que já está bom

- Resolução do shell sem `where`/`which`, ignorando PATH relativo e dentro do cwd (`process/shell.ts:64-127`): é a defesa
  que S4/S19 pedem; G4 só estende o mesmo helper para `rg`/`fd`/`git`.
- `taskkill` por caminho absoluto de System32 (`process/shell.ts:364-366`, `_shared/shell/process-tree.ts:53`) e `/T /F`
  (S14).
- Bash tool: `detached` só fora do Windows, `windowsHide`, kill de grupo com SIGTERM → SIGKILL após 2 s, e no Windows
  taskkill síncrono na saída porque o job object do libuv mata só o shell (comentário `process/shell.ts:347-349`, coerente
  com S11). Codex usa 50 ms de graça (S20); os 2 s do nycode são escolha deliberada (flush, locks) e não são gap.
- macOS: `SIGSTOP` no grupo antes do `SIGKILL` (`process/shell.ts:385-397`), com a razão documentada.
- Subagente sem `detached` no Windows com a explicação do console (`extensions/subagent/core/run.ts:205-213`, S12).
- MCP stdio com cross-spawn e grupo de processos (`packages/mcp/src/transports/stdio.ts:112-119`, S8).
- grep: `--no-config`, streaming `--json` com kill ao atingir o limite, exit 1 = sem match (S1), retry `-j 1` só em
  EAGAIN, guarda de 16 MiB; find: `stat` de mtime em lotes de 32 (`core/tools/search/find.ts:61-83`), concorrência limitada e
  coerente com o pool de 4 threads do libuv (S17): não há ganho em mexer em `UV_THREADPOOL_SIZE`.
- `core/exec/exec.ts`: `StringDecoder` entre chunks e `maxBuffer` validado; `gitModifiedFiles` com cache de 2 s e timeout de
  150 ms, falha aberta.
- PowerShell com `-NoProfile -NonInteractive` (`process/shell.ts:191`): o perfil é o maior custo de partida citado nas
  fontes (S24 e issues vizinhas).

## 6. Lacunas da pesquisa

- Windows e macOS não foram executados: todo item marcado (Win)/(mac) na seção 3 precisa de CI ou máquina real.
- Job Objects com kill-on-close como substituto de `taskkill /T` (que segue só vínculos pai-filho, S14, e perde órfãos,
  como em S21): exige código nativo (Node não expõe a API). Perplexity afirma que o opencode migrou para isso em
  `packages/process-daemon/src/service/pipe/windows.rs`; fonte não aberta, logo não é evidência. Fica como estudo
  futuro, não unidade.
- S24 (tempos de partida cmd vs PowerShell) ficou só no snippet do Brave.
- Claude Code: página de settings sem resposta via firecrawl no run 1; nada citado dele.
- Não verificado: `core/auth/resolve-config-value.ts:158-191` (`!cmd` síncrono até 10 s) tem cache? `fd` (`find.ts`) também
  pagina por offset sobre ordem não determinística quando não ordena por mtime (mesma classe de G5, sem fonte de ordem
  do fd além de S3); versão do libuv embutida em cada Node suportado.
- Medição de G4 (1,84 ms) é de uma máquina Linux; o custo de criar processo no Windows é maior, mas sem número verificado.
- Fora do escopo lido: `apps/p2`, `apps/p3`, `packages/chord`, `packages/env` (só inventariados na 1.3, sem gaps
  abertos); `apps/p2/plugins/models/config-value.ts:129` espelha `resolve-config-value.ts`.

## Diário

- 2026-12-02 06:56 feito: li contrato-de-pesquisa.md, AGENTS.md, agent-contract.md, ref/research-and-tools.md; esqueleto criado. Próximo: inventário de processos filhos (rg em packages/, apps/, scripts/).
- Nota de método: a ferramenta `subagent` desta lane só expõe `gate-runner` e `Explore` (sem `perplexity-scout`, `web-scout`, `research-scout`). Pela regra do contrato, a busca na web é feita por mim com os MCPs (tool_search) em paralelo e `web_fetch` nas fontes primárias.
- 2026-12-02 07:10 feito: leitura integral de process/shell.ts, process/child-process.ts, core/exec/exec.ts, core/tools/{bash,grep,find}.ts, management-http/tools-manager.ts, extensions/run/shell.ts, _shared/shell/process-tree.ts, mcp/src/transports/stdio.ts; trechos de monitor, hooks/runners, lsp/client, subagent/core/run, sandbox/runtime, os-sandbox, footer-data-provider. Explore em background (bg-9ca0c250) inventaria apps/p2, apps/p3, chord, durable, env, codemode, evals, scripts. Candidatos a gap anotados: (a) tools-manager.ts:104-134 `spawnSync(<tool> --version)` a cada grep/find sem cache; (b) shell.ts:296 `spawnSync ps` por comando no macOS; (c) grep.ts:310 e find.ts:354 sem windowsHide; (d) grep.ts trata exit 2 do rg como erro total mesmo com matches; (e) paginação por offset sobre ordem não determinística do rg/fd; (f) run/shell.ts `signal()` usa process.kill(-pgid) também no Windows. Próximo: cgroup-memory, lsp runner, restante dos call sites, depois pesquisa web.
- 2026-12-02 07:25 feito: Explore devolveu inventário de apps/p2, apps/p3, chord, durable, env (TS + daemon Rust), codemode, evals, scripts (tabelas guardadas para a seção 1). Primeira onda web (6 provedores em paralelo: Perplexity, Exa, Keenable, Brave, You.com, Octen) feita; faltam abrir as fontes primárias e confirmar as citações. Meio-feito: checagens de código restantes (lsp no Windows, plugins/installer npm, footer git sync, run/shell stop no Windows, cache de resolve-config-value). Próximo: web_fetch das fontes primárias (Node child_process, libuv process.c, ripgrep FAQ/man, fd, MS taskkill/Job Objects, PowerShell #6443, Codex/opencode/Claude Code).
- 2026-12-02 07:45 feito: fontes primárias abertas e citações confirmadas (Node child_process/process/fs/cli v26.13.1, libuv win/process.c e unix/process.c, ripgrep FAQ + defs.rs + man EXIT STATUS, fd cli.rs, MS taskkill + process creation flags, PowerShell #6443, Node security release abr/2024, cross-spawn README, libuv threadpool, kill(2), pidfd_open(2), codex exec.rs). Reprodução local mínima (sem benchmark): `rg` sai com código 2 mesmo com matches quando 1 arquivo é ilegível, com e sem --no-messages. Bloqueado: página settings do Claude Code via firecrawl (resposta vazia). Próximo: última onda (opencode ripgrep, env vars do Claude Code, custo de spawn vs RSS), depois escrever seções 1-6.
- 2026-12-02 (retomada, run 2) feito: o run 1 morreu (limite de uso); tabelas e citações estavam só na memória e se perderam. Retomo: rg de `child_process|cross-spawn` fora de test/examples dá 112 arquivos (lista em /tmp/w2-cp-files.txt, efêmera). Próximo: reconstruir a seção 1 com file:line, depois reabrir as fontes primárias para as citações literais.
- 2026-12-02 (run 2) feito: seção 1 escrita (1.1 shell, 1.2 busca, 1.3 auxiliares). Reprodução refeita: `rg --no-config -n needle .` com `b.txt` em modo 000 imprime `./a.txt:1:needle` e sai com 2, com e sem `--no-messages` (ripgrep 15.1.0); `grep.ts:505-517` rejeita nesse caso. Achados novos por leitura: `extensions/run/shell.ts:113-125` sem ramo Windows; `lsp/client.ts:177` sem cross-spawn; `core/goal/verify.ts:77` com `sh` fixo; `external-editor.ts:48` com `shell: win32` e argumentos; `mcp/src/transports/stdio.ts:24` com `taskkill` por nome nu. Próximo: reabrir fontes primárias (seção 2).
- 2026-12-02 (run 2) feito: seção 2 com S1-S18, citações copiadas dos arquivos baixados por `curl` (cópias temporárias em /tmp/w2src). Próximo: uma onda web curta (Codex/Claude Code/opencode: como rodam shell e busca; custo de partida do pwsh), depois seções 3-5.
- 2026-12-02 (run 2) feito: onda web em paralelo (Perplexity ask, Octen, Brave LLM context); confirmados por `gh api`/`curl` Codex exec.rs, codex#15868, opencode#60738, PowerShell#28373/#28372, libuv `search_path` + `NeedCurrentDirectoryForExePathW` (S19-S23). Achado novo de segurança: nome nu + `cwd` no projeto no Windows (G4). Medição mínima local: `spawnSync rg --version` 1,84 ms vs `access()` 0,096 ms. Seções 3 (G1-G11), 4 (U1-U11), 5 e 6 escritas. Próximo: nenhum; handback ao líder.

## Implementação (2026-12-05)

### U1, U2, U5 (lane de grep/find/tools-manager)

Worktree `~/source/nycode-epic-codebase-review`. TDD executado de fato nesta lane (o brief manda observar vermelho e
verde; regra do dono de não rodar testes não se aplicou). Testes rodados com
`node ../../node_modules/vitest/dist/cli.js --run <arquivos>` em `packages/coding-agent`.

#### U1 (G1 + windowsHide do grep)

- Mudança: `core/tools/search/grep.ts` — no `close` do rg, código 2 com `matchCount > 0` devolve os matches com o aviso
  `Some paths could not be searched: <1ª linha não vazia do stderr>` no bloco de notices; com 0 matches mantém o erro
  (regex inválida). Código ≠ 2 com matches continua erro. `windowsHide: true` no spawn do rg.
- Testes novos: `test/core/tools/search/grep-partial-errors.test.ts` (4 testes): fake-rg com match + stderr + exit 2;
  regressão exit 2 sem match (regex inválida) continua erro; regressão exit 3 com matches continua erro; fixture real
  `chmod 000` com rg real (pula como root/sem rg).
- Vermelho (antes da correção): `Tests 2 failed | 2 passed (4)` — os dois testes positivos falhavam com
  `Error: b.txt: Permission denied (os error 13)` rejeitado em `grep.ts:525`, exatamente a asserção esperada; os dois
  de regressão já passavam.
- Verde (depois): `Tests 4 passed (4)`.

#### U2 (G4 + windowsHide de format.ts, surfaces.ts, footer)

- Mudança: `management-http/tools-manager.ts` — `commandExists` (sonda `spawnSync(<tool> --version)`) removida;
  `getToolPath` resolve nomes do sistema com `findExecutableOnPath` (`process/shell.ts`, que já pulava entradas vazias,
  relativas e dentro do cwd), devolve caminho absoluto e memoiza por processo; a entrada memoizada é revalidada com
  `accessSync(X_OK)` e re-resolvida quando some (ENOENT invalida). Novo `gitCommand()` exportado (mesmo resolvedor;
  cai para o nome nu `"git"` quando não acha — os chamadores já falham aberto) e `resetResolvedBinaryCache()` para
  testes. `core/tools/search/format.ts` (2× `execFileSync git`), `core/subagent/surfaces.ts` (`execFileSync git`) e
  `core/footer-data-provider.ts` (`spawnSync` + `execFile` git) passam a usar `gitCommand()` e ganham
  `windowsHide: true`.
- Contrato velho → novo (testes reescritos): antes "sonda com timeout devolve o nome nu quando a sonda passa"; agora
  "nunca há sonda com spawnSync; o caminho absoluto resolvido no PATH é devolvido e memoizado". Os dois testes de
  sonda em `test/management-http/tools-manager.test.ts` foram substituídos por 6 testes do contrato novo.
- Testes: `test/management-http/tools-manager.test.ts` — não acha fora do PATH e `spawnSync` nunca é chamado; resolve
  caminho absoluto e memoiza (0 spawns na 2ª chamada); **segurança**: `rg` falso executável em `<cwd>/bin` com PATH só
  com essa entrada → ignorado (`null`); com PATH `<cwd>/bin:<dir externo>` → resolve o externo; ENOENT invalida o
  cache e re-resolve; `gitCommand` absoluto e fallback `"git"`. PATH do arquivo de teste isolada num diretório vazio
  (o rg/fd reais da máquina vazavam nos testes de download). `test/core/footer-data-provider.test.ts`: asserção do
  spawn agora espera `gitCommand()` em vez de `"git"` (mudança de contrato intencional).
- Vermelho (antes da correção): `Tests 18 failed (18)` — o arquivo inteiro falhava porque `gitCommand` e
  `resetResolvedBinaryCache` não existiam (imports), e os testes novos falhariam também pela asserção (`getToolPath`
  devolvia o nome nu `"rg"` e sondava com spawnSync).
- Verde (depois): `Tests 18 passed (18)`; footer `Tests 9 passed (9)`.

#### U5 (G7 restante)

- Mudança: `windowsHide: true` no spawn do fd (`core/tools/search/find.ts`) e no spawn do poppler
  (`core/tools/read/read-pdf.ts`). Aceite conferido: `rg -n "spawn\("` nos dois arquivos só mostra chamadas com
  `windowsHide`. Sem testes novos (opção sem efeito fora do Windows); os testes existentes de find e read-pdf rodaram.
- Verde: lote final `test/core/tools/search/`, `pdf-and-binary`, `footer-data-provider`, `subagent/hardening`,
  `tools-manager`, `grep-secrets`: `Test Files 11 passed (11)`, `Tests 103 passed (103)`; lote extra
  (`tree-limits`, regressões de find, `grep-find-and-ls`, `cwd-switch`): `Test Files 9 passed (9)`,
  `Tests 105 passed | 1 skipped`.

#### Checagens da lane

- biome nos 10 arquivos tocados: limpo, sem correções.
- `npx tsc --noEmit -p tsconfig.json` na raiz: 0 erros nos caminhos desta lane (os 2 erros restantes são de
  `test/extensions/diagnostics/`, de outra lane em voo).

#### U3/U4/U6 (outra lane, mesmo dia)

- **U3 (G2)** `extensions/run/shell.ts`: ramo win32 em `signal()` — os estágios SIGTERM/SIGKILL chamam
  `killProcessTree(pid)` (taskkill `/F /T /PID` por caminho absoluto de System32) em vez de `process.kill(-pgid)`,
  que lança erro no Windows e fazia a parada não matar nada; o estágio SIGINT sinaliza o pid direto. macOS:
  `stopRun` de um processo detectado coleta os descendentes com `ps -A -o pid=,ppid=` assíncrono
  (`scanDarwinTree`/`treeFromPsOutput`, novos) porque `tree()` lê `/proc`, que não existe lá — antes só a raiz
  era sinalizada. Testes: `test/extensions/run/shell-stop-platform.test.ts` (5 casos: win32 taskkill absoluto e
  sem pid negativo, SIGINT sem grupo, linux grupo negativo, darwin descendentes do ps no SIGTERM, parser
  `treeFromPsOutput` transitivo).
- **U4 (G3+G7)** `core/exec/exec.ts`, `extensions/lsp/client.ts`, `extensions/dap/client.ts`: os três passam a
  iniciar por `spawnProcess` de `process/child-process.ts` (cross-spawn no win32, então shims `.cmd` de servidores
  npm iniciam; EINVAL sem shell desde CVE-2024-27980), com `windowsHide: true` no LSP e no DAP (o exec já tinha).
  `extensions/lsp/process.ts`: `terminateChild` no win32 mata a árvore com `killProcessTree` porque o cross-spawn
  passa por cmd.exe e matar só o shim deixaria o servidor vivo; fora do Windows o SIGTERM→SIGKILL ficou igual.
  `process/child-process.ts` (arquivo fora da lista de donos, sem outra lane): uma sobrecarga de `spawnProcess`
  para o trio stdio pipe/pipe/pipe, exigida pela tipagem dos clientes LSP/DAP. Testes:
  `test/process/windows-spawn-platform.test.ts` (5 casos: execCommand win32 usa cross-spawn/linux usa node spawn,
  DapClient e LspClient com cross-spawn + windowsHide — o LSP completa o handshake initialize num filho falso,
  terminateChild chama taskkill no win32 e mantém SIGTERM→SIGKILL no linux).
- **U6 (G6)** `core/goal/verify.ts`: o verify usa `getShellConfig()` (argv/stdin/env transport) em vez de `sh`
  fixo, `detached` só fora do win32, `windowsHide: true`, e o kill de timeout/abort é `killProcessTree` (SIGKILL
  de grupo fora do Windows, como antes; taskkill `/F /T` no Windows). Falha de resolução do shell vira outcome
  `failed` em vez de exceção. Testes: `test/core/goal/verify-shell-platform.test.ts` (4 casos: win32 shell do
  getShellConfig não-detached com windowsHide e comando no transporte env; win32 timeout chama taskkill
  `/F /T /PID` sem grupo; linux comando confiado passa no shell real; linux timeout mata o grupo e o neto não
  escreve o marcador).
- Vermelho (antes da correção, os 3 arquivos de teste): `Tests 10 failed | 4 passed (14)` — falhas pretendidas:
  "expected [ [ -4321, 'SIGINT' ] ] to deeply equal [ [ 4321, 'SIGINT' ] ]" (win32 sinalizava grupo),
  "expected [ 100, 100, 100 ] to include 200" (darwin sem descendentes), "treeFromPsOutput is not a function",
  cross-spawn nunca chamado por execCommand/DapClient/LspClient, taskkill nunca chamado por terminateChild,
  verify com `sh` fixo/detached (spawn chamado 0 vezes com o shell do win32). Os 4 que já passavam são os
  guardas de regressão linux (comportamento já correto fora do Windows). Dois ajustes de teste depois do primeiro
  vermelho, ambos artefatos da injeção de plataforma em Linux e não enfraquecimento: a regex do caminho do
  taskkill aceita `/` porque `path.join` em Linux mistura separadores (em Windows real são `\`), e o bash falso
  do win32 passou a ser escrito no caminho literal com `\` que `getShellConfig` monta (`<pf>\Git\bin\bash.exe` é
  um único componente de nome em Linux); os imports errados de `../../../src` em test/process (um nível a menos)
  viraram `../../src` quando o tsc apontou — o vitest resolvia mesmo assim.
- Verde (depois): `Tests 14 passed (14)` nos 3 arquivos. Regressões: `test/extensions/run`,
  `test/extensions/dap`, `test/core/exec`, `test/core/goal` → `Tests 114 passed | 2 skipped`;
  `test/extensions/lsp` → `Tests 82 passed (82)`; `test/core/lsp` + `test/extensions/goal` → `Tests 60 passed (60)`.
- Checagens da lane: biome limpo nos 10 arquivos; `npx tsc --noEmit -p tsconfig.json` na raiz exit 0.

#### U7-U11 (lane final, mesmo dia)

- **U7 (G9) implementada.** `modes/interactive/external-editor.ts` e `extensions/memory/index.ts` agora usam
  `spawnProcess` (cross-spawn no win32) sem `shell`; o arquivo é passado como argv cru, sem aspas manuais. A remoção do
  shell tornou necessário preservar o agrupamento de aspas do próprio comando do editor: antes os fragmentos eram
  reemendados pelo shell. O editor interativo POSIX continua em `shlexSplit` e `/memory edit` preserva seu split
  simples fora do Windows; no Windows ambos usam `editorCommandWords`, cujo parser de whitespace honra aspas duplas
  sem tratar backslash como escape, porque POSIX shlex comeria as barras invertidas de um caminho não quoted
  (`C:\Tools\code.cmd`). `/memory edit` reusa o export de `modes/interactive/external-editor.ts` para não duplicar a
  regra nem estourar 800 linhas; `extensions/_shared` seria o dono arquitetural ideal, mas ficou fora do escopo.
  `editorFileArgument` saiu porque só existia para o shell. Contrato velho → novo do teste removido:
  "Windows recebe o caminho entre aspas para o shell redividir" → "Windows recebe o caminho como um único argv, sem shell".
  Testes novos: `test/modes/interactive/external-editor-windows-spawn.test.ts` (argv com espaço inteiro, sem `shell`,
  executável quoted continua uma palavra e backslashes não quoted sobrevivem) e
  `test/extensions/memory/memory-edit-windows-spawn.test.ts` (`/memory edit` passa `<agentDir com espaço>/AGENTS.md`
  inteiro por cross-spawn e preserva `C:\Tools\code.cmd`).
- Vermelho U7 (antes): no lote `Tests 4 failed (4)` — cross-spawn chamado 0 vezes por `/memory edit`; o editor externo
  falhou com `Failed to launch external editor` e o comando quoted virou `["\"C:\\Apps\\Visual", "Studio", ...]`.
  Depois da primeira correção, um vermelho de regressão intencional mostrou `C:Toolscode.cmd` no lugar de
  `C:\Tools\code.cmd` com shlex POSIX, o que motivou o parser Windows. Verde U7: `Tests 3 passed (3)` no lote novo;
  regressões `external-editor`, memória nova e `search-v2`: `Tests 36 passed (36)`.
- **U8 (G8) implementada.** `packages/mcp/src/transports/stdio.ts` monta o taskkill com
  `win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe")` e mantém `windowsHide: true`.
  Teste novo: `packages/mcp/test/transports/stdio-taskkill-windows.test.ts`, com `SystemRoot` controlado e plataforma
  injetada. Vermelho: `expected 'taskkill' to be 'D:\WinRoot\System32\taskkill.exe'`. Verde: o arquivo novo e a
  regressão `stdio.test.ts` deram `Tests 5 passed (5)`.
- **U9 (G10) rejeitada nesta wave.** A especificação exige que o shutdown aguarde a leitura assíncrona do marcador e
  compare o resultado. Isso obriga `killTrackedDetachedChildren` a virar assíncrono e todos os pontos de shutdown a
  aguardá-lo (`modes/print-mode.ts`, `modes/interactive/mode-actions/lifecycle.ts`, `modes/rpc/rpc-mode.ts`), fora dos
  arquivos da unidade e proibidos pelo brief. Trocar o retorno sem editar esses chamadores deixaria o shutdown sem
  await e enfraqueceria a limpeza de processos. Custo/benefício: o ganho é tirar um `spawnSync ps` de até 1 s de
  timeout do event loop por comando somente no macOS; o custo correto é um redesenho cross-cutting da sequência de
  shutdown. Fica registrado como trabalho futuro com os chamadores incluídos no escopo.
- **U10 (G5) implementada.** Medição exigida antes da decisão, comando próximo ao da ferramenta (`rg --no-config
  --color=never --hidden --glob '!.git/' --json --line-number -- 'export function' .`, saída em `/dev/null`):
  no worktree nycode, 7 rodadas alternadas depois de aquecer cache, mediana 22,5 ms sem ordenação contra 119,1 ms com
  `--sort=path` (5,3×); na floresta `~/source`, primeira série de 5 rodadas, mediana 599,7 ms contra 3.451,0 ms (5,8×;
  série não alternada, então serve como ordem de grandeza). Apesar do custo, a alternativa registrada na pesquisa
  (cursor por chave) também exige ordem total; sem ordenação não há paginação correta. Por isso `--sort=path` entra
  em toda busca `searchV2`, escopo experimental onde o cursor existe; v1 não muda. Teste novo:
  `test/core/tools/search/grep-v2-pagination-order.test.ts`, com rg falso que alterna a ordem a cada varredura quando
  `--sort=path` falta, nos três modos (`content`, `files_with_matches`, `count`). Vermelho pretendido: esperado
  `[a,b,c,d,e]`, recebido `[e,d,c,d,a]` (d duplicado, b/e perdidos); ao estender o mesmo teste para os modos não
  JSON antes da correção final eles repetiram a falha, porque a primeira versão ordenava só `content`. Verde:
  `Tests 36 passed (36)` no lote de regressões de grep/searchV2.
- **U11 (G11) rejeitada.** A própria tabela condiciona a mudança a aprovação explícita do dono porque
  `POWERSHELL_TELEMETRY_OPTOUT=1` altera a telemetria do PowerShell do usuário; essa aprovação não consta do brief.
  O benefício (~22 ms por partida) é autodeclarado em PowerShell/PowerShell#28373 e só vale no Windows; custo/risco de
  decidir uma preferência de telemetria sem consentimento não se justifica nesta lane.
- Checagens da lane: biome limpo nos arquivos tocados; `node_modules/.bin/tsc --noEmit -p
  tsconfig.json` na raiz sem erros. A varredura estrita (`noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`) terminou sem erros nos caminhos da
  lane; duas violações preexistentes de indexação em `extensions/memory/index.ts` receberam narrowing sem mudança de
  comportamento (`match[1] ?? ""` e leitura de `lines[0]` por variável) para chegar a zero. Não houve execução em
  Windows/macOS.
