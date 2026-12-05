# Lane L03: packages/env (10c)

Relatório da lane L03 do épico de revisão (contrato: `contrato-de-lane.md`). Prefixo dos achados: U10C.
Base: `6fe7959d5`. Cinco execuções anteriores morreram sem handback; o trabalho delas está commitado (checkpoint 2
`bf03e74c3`, checkpoint 4 `20d4ef2d9`). Esta é a sexta execução, sobre HEAD `0ed4c70f8`.

## Inventário

Gerado de `git ls-files -co --exclude-standard packages/env` no fim desta execução (sem `daemon/Cargo.lock`, gerado pelo cargo; linhas atuais; inclui os dois testes novos). Caminhos relativos a
`packages/env/`. "lido" = lido por inteiro NESTA execução (a sexta); leituras de execuções anteriores não contam.

| arquivo | linhas | lido | achados |
| --- | --- | --- | --- |
| CHANGELOG.md | 83 | sim | U10C-003, U10C-019 |
| README.md | 85 | sim | U10C-018 |
| daemon/Cargo.toml | 32 | sim |  |
| daemon/build.rs | 12 | sim |  |
| daemon/rust-toolchain.toml | 3 | sim |  |
| daemon/src/decode.rs | 83 | sim |  |
| daemon/src/errors.rs | 126 | sim |  |
| daemon/src/files/line_scan.rs | 215 | sim |  |
| daemon/src/files/list.rs | 368 | sim |  |
| daemon/src/files/mod.rs | 5 | sim |  |
| daemon/src/files/operations.rs | 322 | sim | U10C-010 |
| daemon/src/frame.rs | 157 | sim |  |
| daemon/src/main.rs | 581 | sim | U10C-010 |
| daemon/src/output.rs | 139 | sim |  |
| daemon/src/programs/exec.rs | 699 | sim | U10C-002, U10C-011, U10C-012, U10C-014, U10C-016 |
| daemon/src/programs/mod.rs | 7 | sim |  |
| daemon/src/programs/process.rs | 334 | sim | U10C-011 |
| daemon/src/programs/pty.rs | 546 | sim | U10C-014, U10C-015 |
| daemon/src/programs/window.rs | 292 | sim | U10C-002, U10C-013 |
| daemon/src/sys/mod.rs | 100 | sim | U10C-014 |
| daemon/src/sys/unix.rs | 672 | sim | U10C-005, U10C-009, U10C-011, U10C-014 |
| daemon/src/sys/windows/files.rs | 288 | sim |  |
| daemon/src/sys/windows/mod.rs | 43 | sim |  |
| daemon/src/sys/windows/pipes.rs | 214 | sim |  |
| daemon/src/sys/windows/processes.rs | 398 | sim | U10C-004 |
| daemon/src/watch/mod.rs | 158 | sim |  |
| daemon/src/watch/mode.rs | 67 | sim |  |
| daemon/src/watch/native.rs | 222 | sim |  |
| daemon/src/watch/scan.rs | 202 | sim |  |
| daemon/src/watch/snapshot.rs | 92 | sim |  |
| daemon/src/watch/watcher.rs | 122 | sim |  |
| docs/protocol.md | 173 | sim | U10C-004 |
| docs/semantics.md | 68 | sim |  |
| package.json | 54 | sim |  |
| src/connection/connection.ts | 385 | sim |  |
| src/connection/remote-error.ts | 34 | sim |  |
| src/connection/remote-info.ts | 75 | sim | U10C-007 |
| src/connection/remote-text.ts | 23 | sim |  |
| src/connection/wire-frame.ts | 63 | sim |  |
| src/execution-env/file-errors.ts | 34 | sim |  |
| src/execution-env/list-files.ts | 77 | sim |  |
| src/execution-env/local-execution-env.ts | 35 | sim |  |
| src/execution-env/remote-execution-env.ts | 695 | sim |  |
| src/execution-env/remote-file-readers.ts | 338 | sim |  |
| src/execution-env/remote-watcher.ts | 163 | sim |  |
| src/index.ts | 18 | sim |  |
| src/programs/program-request.ts | 69 | sim |  |
| src/programs/remote-process.ts | 88 | sim |  |
| src/programs/remote-terminal.ts | 93 | sim |  |
| src/ssh/daemon-deployment.ts | 119 | sim |  |
| src/ssh/host-keys.ts | 129 | sim | U10C-008 |
| src/ssh/remote-platform.ts | 105 | sim |  |
| src/ssh/remote-shell-quoting.ts | 17 | sim | U10C-001 |
| src/ssh/ssh-command.ts | 159 | sim | U10C-017 |
| src/ssh/ssh-connection.ts | 87 | sim |  |
| test/connection/connection.test.ts | 227 | sim |  |
| test/connection/unresponsive-daemon.test.ts | 102 | sim |  |
| test/connection/wire-frame.test.ts | 32 | sim |  |
| test/daemon/build-daemon.ts | 20 | sim |  |
| test/daemon/daemon-binary.ts | 13 | sim | U10C-018 |
| test/daemon/scripted-daemon-command.ts | 18 | sim |  |
| test/daemon/scripted-daemon.ts | 80 | sim | U10C-006 |
| test/execution-env/conformance-options.ts | 11 | sim |  |
| test/execution-env/conformance.test.ts | 40 | sim |  |
| test/execution-env/differential.test.ts | 374 | sim |  |
| test/execution-env/remote-execution-env.test.ts | 201 | sim |  |
| test/programs/output-collector.ts | 25 | sim |  |
| test/programs/remote-process.test.ts | 358 | sim |  |
| test/programs/remote-terminal.test.ts | 136 | sim |  |
| test/ssh/host-keys.test.ts | 49 | sim |  |
| test/ssh/remote-shell-quoting.test.ts | 34 | sim |  |
| test/ssh/ssh-bootstrap.test.ts | 307 | sim |  |
| test/ssh/ssh-command.test.ts | 41 | sim |  |
| test/ssh/ssh-external.test.ts | 94 | sim |  |
| test/ssh/ssh-fake-host.test.ts | 253 | sim |  |
| tsconfig.build.json | 13 | sim |  |
| vitest.config.ts | 12 | sim |  |

## Trabalho das execuções anteriores (reconstruído do disco)

`git diff --stat 6fe7959d5 HEAD -- packages/env`: 69 arquivos, +3973/-3531. Feito e commitado:

- Fontes TS reagrupadas em `src/{connection,execution-env,programs,ssh}` e testes em
  `test/{connection,daemon,execution-env,programs,ssh}`; daemons de teste inline unificados em
  `test/daemon/scripted-daemon.ts`.
- Daemon Rust dividido em `daemon/src/{files,programs,watch,sys/windows}/` (mapa `layout-maps/L03-daemon.tsv`).
- U10C-001 a U10C-004, U10C-006 a U10C-008 corrigidos (linhas de TDD no Diário e em "TDD" abaixo).
- Não feito: U10C-005 (`cargo fmt`), testes de entrada hostil do daemon e do cliente, o resto do relatório.
- A quinta execução registrou (nota recuperada, não verificada) um candidato U10C-009 (`pollIntervalMs` enorme
  estoura `Instant::now() + d`) que ela mesma falsificou no Linux; esta execução reavalia.

## Achados

| id | sev | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U10C-001 | média | src/ssh/remote-shell-quoting.ts | `quotePowerShell` não dobrava aspas tipográficas U+2018..U+201B, que o PowerShell trata como aspas simples; teste vermelho | dobra as quatro | corrigido |
| U10C-002 | média | daemon/src/programs/exec.rs, window.rs | `Duration::from_secs_f64` entra em pânico com `timeoutMs`/`minIntervalMs` negativo, NaN ou enorme vindo do fio; teste vermelho | `milliseconds()` devolve EINVAL | corrigido |
| U10C-003 | baixa | CHANGELOG.md | afirmava verificação de start time em /proc que não existe | texto corrigido | corrigido |
| U10C-004 | baixa | docs/protocol.md, sys/windows | docs diziam que no Windows o programa roda antes do job (CREATE_SUSPENDED fecha a janela) | docs e comentário corrigidos | corrigido |
| U10C-005 | baixa | daemon/src/sys/unix.rs | `cargo fmt --check` falhava na base (unix.rs:88, :571) | `cargo fmt` já aplicado no checkpoint 4; nesta execução `cargo fmt -- --check` exit 0 (rustfmt 1.11.0) | corrigido |
| U10C-009 | média | daemon/src/sys/unix.rs:619 (teste) | `cargo test` travava (exit 124): `drain_returns_what_the_pipe_holds_while_a_writer_keeps_it_open` escrevia 10 000 bytes num pipe antes de ler, na mesma thread; o Linux dá 2 páginas (8 KiB) a pipes novos quando o usuário passa de `pipe-user-pages-soft` (pipe(7)); medido 864 pipes do usuário (~13 824/16 384 páginas). Repro determinística: pipe reduzido a 8192 com F_SETPIPE_SZ, exit 124 | o teste escreve `libc::PIPE_BUF` bytes (capacidade mínima de todo pipe); defeito do teste, não do código | corrigido |
| U10C-006 | baixa | test/daemon/scripted-daemon.ts | comportamento `invalid-hello` morto | removido (U10C-007 reintroduz `--hello`) | corrigido |
| U10C-007 | média | src/connection/remote-info.ts | hello do daemon convertido com `as unknown as RemoteInfo` sem validação; teste vermelho | `parseRemoteInfo` | corrigido |
| U10C-008 | alta | src/ssh/host-keys.ts | `acceptHostKey` aceitava linha com `\n` embutido (injeta chave de outro alias no known_hosts compartilhado); teste vermelho | recusa CR/LF/controle | corrigido |
| U10C-010 | média | daemon/src/files/operations.rs:265, main.rs (`read_dir`) | `readdir` juntava até `max` entradas sem olhar o tamanho; 30 000 nomes de 245 bytes passam de `MAX_FRAME`, `write_frame` falha e `Output::run` fecha a conexão (todas as requisições caem). Teste vermelho "replies that fit a frame: [false]" | `dir_page` corta a página em ~1 MiB de JSON (`PAGE_BYTES`); o cliente (`RemoteDirReader.next`, `listDir`) já repete enquanto `done:false` | corrigido |
| U10C-011 | média | daemon/src/sys/unix.rs:434; programs/exec.rs:518 | `kill_tree` caía para `kill(pid)` quando o grupo não existia: depois de colhido, o pid pode ser de outro processo (timeout/cancel no período de graça). Teste vermelho "kill_tree killed a process outside the group it names". No Windows o `Child` colhido era solto e o pid podia ser reutilizado antes de sair de `groups` | Unix: só `kill(-pid)` (todo programa lidera o próprio grupo: `setsid` em `configure` e no pty). Windows: `Message::Exit` leva o `Child`, que `exec` segura até o fim (não verificado no Windows) | corrigido |
| U10C-012 | baixa | daemon/src/programs/exec.rs:313 | `running()` fazia `target as u32`: `target` = 2^32+5 do fio cancelava/escrevia na requisição 5. Teste vermelho left None, right Some("EBADF") | `u32::try_from(target)` | corrigido |
| U10C-013 | média | daemon/src/programs/window.rs:11 | `maxBytes`/`maxLines` do fio viravam usize e `max_bytes + 1` / `4 * (...)` estouravam: pânico em debug ("attempt to add with overflow", teste vermelho), embrulho em release (janela errada) | satura em 2^60 (`LARGEST`), que guarda toda a saída do mesmo jeito | corrigido |
| U10C-014 | média | daemon/src/programs/pty.rs:428; sys/mod.rs:21 | `openpty` devolve descritores sem CLOEXEC e `cloexec()` vinha depois: um `exec`/`process` iniciado nessa janela por outra thread herdava mestre e escravo do terminal (o terminal só recebe EOF quando esse programa também fecha). Teste vermelho com atraso injetado: left 2, right 0 | `sys::SPAWNING` (RwLock): leitura em volta de todo `spawn` (exec, pty, `which bash`), escrita de `openpty` até os dois `cloexec`. Não verificado no macOS | corrigido |
| U10C-015 | baixa | daemon/src/programs/pty.rs:203, :220 | `unix::read`, `drain_terminal`, `write_all` e o `poll` próprio duplicavam `sys::read_pipe`/`drain_pipe`/`write_pipe` (uma regra, dois donos) | o pty usa `sys::read_pipe`/`write_pipe`; removidos ~65 linhas e o O_NONBLOCK próprio; a suíte TS de terminais (remote-terminal.test.ts) passa | corrigido |
| U10C-016 | média | daemon/src/programs/exec.rs:466-477 | Windows, `bash.exe` legado do WSL (comando no stdin): o comando era escrito de forma síncrona antes dos leitores; comando maior que o pipe + shell que escreve antes de ler tudo = deadlock que nem cancel nem timeout alcançam | escrita numa thread própria com `sys::write_pipe` (que respeita `stop`), depois dos leitores. Só leitura de código + `cargo check/clippy --target x86_64-pc-windows-gnu`; não verificado no Windows | corrigido |
| U10C-017 | baixa | src/ssh/ssh-command.ts:49 | OpenSSH expande `${VAR}` em `UserKnownHostsFile`/`IdentityFile` mesmo entre aspas, sem escape: `ssh -G` (OpenSSH 10.2) com `"/tmp/a${FOO_X}b/kh"` deu `/tmp/azzb/kh`; variável indefinida faz o ssh sair 255. Teste vermelho "expected [Function] to throw an error" | `configPath` recusa `${` | corrigido |
| U10C-018 | baixa | README.md:31, :82; test/daemon/daemon-binary.ts:5 | afirmavam que o pacote traz os daemons em `bin/` e que o CI testa builds de release com `NYCODE_ENV_DAEMON`; `bin/` é ignorado pelo git, nenhum script ou workflow o preenche, nenhum workflow define `NYCODE_ENV_DAEMON` | texto corrigido; o que falta no release vai em Ripples | corrigido |
| U10C-019 | baixa | CHANGELOG.md `[Unreleased]` | sem linhas para U10C-007, U10C-008 e as correções visíveis desta execução | linhas adicionadas (U10C-007, 008, 010, 011, 013, 014, 016, 017) | corrigido |
| U10C-020 | - | daemon/src/frame.rs:66 (S1) | `9 + json_length` estouraria em usize de 32 bits | o daemon só sai para x86-64 e arm64 (`normalizeArch`, Cargo sem alvo 32 bits) | falsificado |
| U10C-021 | - | daemon/src/frame.rs:52 (S3) | prefixo truncado (1-3 bytes) vira `Ok(None)` | fim limpo e erro de framing encerram `serve` do mesmo jeito; não há resposta a perder | falsificado |
| U10C-022 | - | daemon/src/main.rs (S4) | id repetido sobrescreve o Control | o cliente gera ids únicos e crescentes (`#nextId`); o daemon é falado só por ele | falsificado |
| U10C-023 | - | daemon/src/programs/exec.rs (S7) | `Spill.prefix` em memória até `afterBytes` | o Node guarda o mesmo prefixo em memória (durable node.ts:854); paridade | falsificado |
| U10C-024 | - | programs/process.rs, pty.rs (S12) | entrada em canal sem limite | paridade com `child.stdin.write` do Node, que também enfileira sem limite | falsificado |
| U10C-025 | - | src/connection/connection.ts (S14) | mensagem de erro do daemon sem sanitizar | as mensagens do Node também trazem caminhos crus; paridade | falsificado |
| U10C-026 | - | src/connection/connection.ts (S16) | `#nextId` passa de 2^32 | 4 294 967 295 requisições por Connection: 49,7 dias a 1000 req/s contínuas; ver "O que não foi feito" | falsificado |
| U10C-027 | - | src/execution-env/*.ts | respostas do daemon convertidas sem validação | o daemon é o binário verificado por SHA-256 que o próprio pacote implanta; a fronteira validada é o hello (U10C-007) | falsificado |
| U10C-028 | - | src/execution-env/remote-watcher.ts | abrir um watcher poderia travar | o daemon sempre manda `ready` antes de qualquer evento ou erro | falsificado |
| U10C-029 | - | src/programs/program-request.ts | `startProgram` poderia travar sem `started` | `started` vai na mesma fila de Output antes do resultado | falsificado |
| U10C-030 | - | daemon/src/sys/windows/processes.rs:278 | `SetInformationJobObject` sem checar o retorno | parâmetros constantes e válidos num job recém-criado; a libuv trata a falha como erro fatal de programação, não condição de execução. Não verificado no Windows | falsificado |
| U10C-031 | - | daemon/src/main.rs (S15) | `processWrite`/`ptyWrite`/`ptyResize`/`ptyForeground` rodando no laço de leitura poderiam bloqueá-lo | só enfileiram num canal; resize e foreground são ioctl sem bloqueio | falsificado |

## Suspeitos em aberto (devem zerar)

Nenhum. S1 e S3-S19 viraram U10C-010 a U10C-031 (não houve S2) (corrigidos ou falsificados).

## TDD

Ver o Diário (linhas de 2026-12-01 e 2026-12-02) para U10C-001, 002, 007, 008.

- U10C-009 (defeito de teste). Vermelho, com o pipe reduzido a 2 páginas (8192, o limite do kernel) e o teste
  antigo (10 000 bytes): `test sys::unix::drain_tests::drain_returns_what_the_pipe_holds_while_a_writer_keeps_it_open
  has been running for over 60 seconds`, `timeout 120` exit 124. Verde, com o pipe reduzido a 1 página (4096) e o
  teste novo (`libc::PIPE_BUF` bytes): `test result: ok. 1 passed; 0 failed`. A redução do pipe foi só para a
  prova e saiu do teste (F_SETPIPE_SZ não existe no macOS). Suíte inteira depois: `test result: ok. 21 passed`.
- U10C-010, 011, 012, 013, 014: cinco testes Rust novos. Vermelho (`/tmp/l03-cargo-red2.txt`, exit 101): `0 passed;
  5 failed` com `replies that fit a frame: [false]`, `kill_tree killed a process outside the group it names`,
  `left: None right: Some("EBADF")`, `window.rs:100:29: attempt to add with overflow`, `terminal descriptors a program
  started meanwhile inherited left: 2 right: 0`. Verde (`/tmp/l03-cargo-green2.txt`): `5 passed; 0 failed`.
- U10C-017: `test/ssh/ssh-command.test.ts`. Vermelho: `refuses paths ssh would expand environment variables in`
  `AssertionError: expected [Function] to throw an error`, 1 failed / 3 passed. Verde: 4 passed.
- U10C-015, 016 (refatoração e Windows): sem teste vermelho possível aqui; a 015 é coberta pelos testes de terminal
  existentes (remote-terminal.test.ts verde com o daemon reconstruído), a 016 só por `cargo check`/`clippy` no alvo
  windows-gnu.

## Estrutura

Antes (base): 3 achados, todos no daemon Rust: `daemon/src/watch.rs` (807), `daemon/src/sys/windows.rs` (919),
diretório `daemon/src` com 13 arquivos diretos (limite 7).

Depois: `structure.py` sem nenhum achado em `packages/env`. Maiores arquivos: `src/execution-env/remote-execution-env.ts`
695, `daemon/src/programs/exec.rs` 699, `daemon/src/sys/unix.rs` 672, `daemon/src/main.rs` 581. Diretórios: `daemon/src`
6 arquivos diretos, `test/ssh` 6, `test/connection` 3. `check-ts-relative-imports` exit 0; `check-path-fragments`: 0.

## Mapa de renomeações

Mapa `layout-maps/L03-daemon.tsv` (aplicado pela quarta/quinta execução):

- daemon/src/exec.rs -> daemon/src/programs/exec.rs
- daemon/src/process.rs -> daemon/src/programs/process.rs
- daemon/src/pty.rs -> daemon/src/programs/pty.rs
- daemon/src/window.rs -> daemon/src/programs/window.rs
- daemon/src/fs.rs -> daemon/src/files/operations.rs
- daemon/src/list.rs -> daemon/src/files/list.rs
- daemon/src/scan.rs -> daemon/src/files/line_scan.rs
- daemon/src/watch.rs -> daemon/src/watch/mod.rs (depois dividido em mode, native, scan, snapshot, watcher)
- daemon/src/sys/windows.rs -> daemon/src/sys/windows/mod.rs (depois dividido em files, pipes, processes)

Divisões TS (execuções 1-3, antes dos mapas): ver `git diff --stat -M 6fe7959d5 HEAD -- packages/env`.

## Tipagem estrita

Baseline do orquestrador: 3 erros; no início da quarta execução: 0. Fim desta execução: `tsc --noEmit` 0 erros em
`packages/env`; com `--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride
--noFallthroughCasesInSwitch`, 0. Sem `any`, `in` em união tipada, cast ou `!` novos.

## Testes

- TS antes: 11 arquivos ok + 1 pulado, 137 testes ok + 1 pulado (exit 0). Depois: 13 arquivos ok + 1 pulado, 145 ok +
  1 pulado (exit 0; `ssh-external.test.ts` continua pulado, sem host SSH).
- Rust antes: 21 testes (a base travava, U10C-009). Depois: `cargo test --locked` 28 passed; `cargo fmt -- --check`
  exit 0; `cargo clippy --locked --all-targets -- -D warnings` limpo; `cargo clippy --locked --target
  x86_64-pc-windows-gnu -- -D warnings` limpo.
- Novos testes de entrada hostil (caracterização; nenhum revelou defeito além dos acima): `frame::tests` (tamanho < 9,
  > MAX_FRAME, u32::MAX, JSON além do frame, jsonLength u32::MAX, corpo truncado; JSON ilegível vira Null sem perder o
  framing), `test/connection/wire-frame.test.ts` (`decodeFrameBody` com corpos corrompidos), `connection.test.ts`
  (frame com tamanho abaixo do cabeçalho derruba a conexão com "Corrupt frame from nycode-env"; novo comportamento
  `corrupt-after-hello` do daemon roteirizado), `remote-shell-quoting.test.ts` (`quotePosix` passa por um `sh` real sem
  mudar `'`, `$(id)`, crase, `\n`, `${HOME}`, `*`, Unicode), `ssh-command.test.ts` (campos com `-` inicial, espaço,
  controle; portas fora de 1..65535; `%` literal).
- Não verificado no Windows/macOS: U10C-011 (parte Windows), U10C-014 no macOS (o teste é só Linux/Android, usa
  `/proc/self/fd`), U10C-016.

## Achados herdados

`grep -n 'packages/env' docs/audits/plano-remediacao-2026-11-27.md`: 4 linhas, todas revalidadas no código atual.

- S03R0-003 (HOME remoto vazio ou relativo): segue corrigido; `validateRemoteHome` (src/ssh/remote-platform.ts:61)
  recusa vazio, controle e caminho não absoluto, e `daemonPath` o chama.
- S03R0-004 (cmd.exe com metacaracteres no HOME): segue corrigido; `launchCommand` (src/ssh/ssh-connection.ts:19) lança
  por PowerShell com o caminho em base64.
- S03R0-002 (HOME vazio sem a variável): segue corrigido; `home()` cai para `getpwuid_r` (daemon/src/sys/unix.rs) e o
  teste `home_falls_back_to_passwd_when_home_env_is_unset` passa.
- S03R0-005 (implantações concorrentes apagando o binário uma da outra): segue corrigido; upload para nome temporário
  único (`[guid]`/`mktemp`), verificação de SHA-256 e `mv -f`/`Move-Item` (src/ssh/daemon-deployment.ts:86-114).

## Ripples fora do escopo

Formato: caminho | antes | depois | por quê. Nenhum foi aplicado (fora dos arquivos da lane).

- scripts/preview-packages.mjs:22 | `// Its daemon binaries are cross-compiled only by the release workflow; previews
  would ship without them.` | `// Its daemon binaries are built by no workflow (packages/env/bin is placed by hand
  before publishing); previews would ship without them.` | nenhum workflow compila os daemons (U10C-018).
- .github/workflows (release) | nada preenche `packages/env/bin/` antes do `npm publish` | um job de release que
  compila `nycode-env` para linux/darwin/android/windows x x86_64/arm64 e copia para
  `bin/nycode-env-<platform>-<arch>/` | sem isso o pacote publicado não tem daemon e `packagedDaemon` aponta para nada.
- .github/workflows/ci.yml:118 | só `npm run build:daemon` | também `cargo fmt --manifest-path packages/env/daemon/Cargo.toml
  -- --check` e `cargo clippy --locked --all-targets -- -D warnings` (e `--target x86_64-pc-windows-gnu`) | U10C-005
  (fmt quebrado na base) e o código só-Windows (U10C-016) não têm outra checagem.

## Candidatos a teste de propriedade

`fast-check` está em `node_modules` (dependência de outro pacote; adicionar ao env mudaria `package.json`, proibido).

- `quotePosix`/`quotePowerShell`: para toda string, o shell real devolve a mesma string (hoje uma lista fixa).
- `encodeFrame`/`decodeFrameBody`: ida e volta para todo JSON e payload; todo corpo aleatório dá frame ou `undefined`,
  nunca exceção.
- `Pending` (window.rs): para toda sequência de pushes e takes, bytes e newlines entregues + pulados = empurrados, e o
  texto depois do último pulo prova a exclusão (o teste atual usa uma sequência fixa).
- `test/execution-env/differential.test.ts` já é baseado em propriedade (sequências aleatórias contra o Node).

## O que não foi feito e por quê

- U10C-026 (S16): sem correção; o limite (2^32 requisições por Connection) não se alcança em uso real.
- Windows e macOS: nada executado neles (não verificado no Windows/macOS); só `cargo check`/`clippy` com
  `x86_64-pc-windows-gnu`.
- Ripples (preview-packages, release preenchendo `bin/`, fmt/clippy no CI): fora dos arquivos da lane.
- Testes de propriedade com `fast-check`: exigiriam dependência nova no `package.json` do env.

## Diário

- 2026-12-01 retomada 3: relatório criado; inventário de 55 arquivos de código. Próximo: ler diffs das execuções
  anteriores e registrar.
- 2026-12-02 retomada 4 (a 3 morreu no reboot da máquina; edições dela commitadas em bf03e74c3 e ab68d66dd):
  estado reconstruído de `git diff --stat 6fe7959d5 HEAD -- packages/env` (48 arquivos) e do Diário. Baseline TS
  refeito: 10 arquivos ok + 1 pulado, 132 testes ok + 1 pulado (exit 0). Estrutura em ab68d66dd: watch.rs 807,
  sys/windows.rs 918, daemon/src com 13 arquivos. Novos achados de segurança a confirmar: U10C-007 hello sem
  validação; U10C-008 acceptHostKey aceita linha com `\n` embutido (injeta chave de outro alias no known_hosts
  compartilhado do p2). Próximo: cargo fmt, split do daemon, depois testes hostis e U10C-007/008.
- 2026-12-01 retomada 3: diffs das execuções anteriores lidos (só reorganização: split de connection.ts, ssh.ts, remote-env.ts, list-files.ts em src/{connection,execution-env,programs,ssh}; testes em test/{connection,daemon,execution-env,programs,ssh}; daemons de teste inline unificados em test/daemon/scripted-daemon.ts; correções de strict flags em connection.ts peek/consume). Lido todo src/ TS. Candidatos: quotePowerShell ignora aspas tipográficas (U+2018..U+201B); hello sem validação (`as unknown as RemoteInfo`; comportamento `invalid-hello` do scripted daemon criado e não usado). Próximo: ler testes TS.
- 2026-12-01 retomada 3: baseline. TS (`env -i`, vitest de packages/env inteiro, 27 s): 9 arquivos ok + 1 pulado (ssh-external, sem NYCODE_ENV_SSH_HOST), 128 testes ok + 1 pulado. Daemon: `cargo check --locked` ok; `cargo test --locked` 20 ok; `cargo check --target x86_64-pc-windows-gnu` ok (alvo instalado); `cargo fmt --check` falha em sys/unix.rs:88 e :571 (código de HEAD). Toolchain efetiva 1.100.0 (wrapper build-slice), rust-toolchain.toml fixa 1.96.0 (não instalada; nada instalado). CI roda só `npm run build:daemon` (sem fmt/clippy). Script de testes: ~/.local/state/nycode-epic/l03/run-ts-tests.sh. Próximo: ler o daemon Rust.
- 2026-12-01 retomada 3: lidos main.rs, decode.rs, errors.rs, frame.rs, output.rs, exec.rs, window.rs, process.rs, fs.rs, scan.rs, list.rs, sys/mod.rs, pty.rs. Candidato: `Duration::from_secs_f64` em exec.rs:97-99 (timeoutMs) e window.rs:22-24 (minIntervalMs) entra em pânico com valor negativo ou enorme vindo do fio. Próximo: watch.rs, sys/unix.rs, sys/windows.rs.
- 2026-12-01 retomada 3: lidos watch.rs, sys/unix.rs, sys/windows.rs, docs/protocol.md, CHANGELOG. Todo código lido. Achados confirmados (a corrigir nesta ordem): U10C-001 quotePowerShell (TDD), U10C-002 pânico de Duration (TDD Rust), U10C-003 CHANGELOG afirma verificação de start time em /proc que não existe, U10C-004 docs/comentários dizem que no Windows o programa roda antes do job (CREATE_SUSPENDED já fecha), U10C-005 cargo fmt, U10C-006 comportamento `invalid-hello` morto no scripted daemon. Depois: split Rust (wire/, files/, commands/, watch/, sys/windows/ + server.rs). Script de testes TS em ~/.local/state/nycode-epic/l03/.
- 2026-12-01 retomada 3: U10C-001 corrigido (TDD: test/ssh/remote-shell-quoting.test.ts vermelho "expected 'C:\Users\O‘Brien' to be 'C:\Users\O‘‘Brien'", 1 failed/3 passed; verde 4 passed). U10C-002 corrigido (TDD: exec::tests::refuses_durations_out_of_range_instead_of_panicking vermelho "panicked at core/src/time.rs:1050 ... left: panicked right: EINVAL"; verde 21 passed; o scope systemd sai 137 depois do resultado por matar processos remanescentes do teste `sleep 5 &`, não é falha). U10C-003/004/006 corrigidos (CHANGELOG, docs/protocol.md, windows.rs group(), comentário de remote-process.test.ts, behavior invalid-hello removido). Próximo: cargo fmt e split do daemon.
- 2026-12-02 retomada 4: U10C-008 corrigido (TDD, test/ssh/host-keys.test.ts: vermelho "promise resolved
  \"undefined\" instead of rejecting", 1 failed/2 passed; verde 3 passed). U10C-007 corrigido (TDD,
  connection.test.ts "refuses a malformed hello": vermelho "Error: The start did not fail", 1 failed/15 passed;
  verde 16 passed; `parseRemoteInfo` em remote-info.ts; scripted daemon ganhou `--hello <json>`). tsc estrito: 0 em
  packages/env. Próximo: cargo fmt e split do daemon Rust.
- 2026-12-03 execução 6: estado reconstruído (HEAD 0ed4c70f8, árvore limpa em packages/env); inventário reescrito de git ls-files (75 arquivos); achados 001-008 registrados na tabela. Próximo: diagnosticar o travamento de cargo test.
- 2026-12-03 execução 6: travamento de `cargo test` reproduzido (`timeout 600`, exit 124; 20 testes ok, preso em
  `sys::unix::drain_tests::drain_returns_what_the_pipe_holds_while_a_writer_keeps_it_open`, saída em
  /tmp/l03-cargo-test1.txt). Causa (hipótese forte): o teste escreve 10 000 bytes num pipe novo, na mesma thread,
  antes de qualquer leitura; o pipe(7) limita pipes novos a 2 páginas (8 KiB) quando o usuário passa de
  `pipe-user-pages-soft` (16384 páginas). Medido: 864 pipes do usuário abertos (~13 824 páginas de 16 384) com as
  outras lanes rodando. Defeito do teste, não do código. Próximo: repro determinística e correção do teste.
- 2026-12-03 execução 6: U10C-009 corrigido (teste do dreno; vermelho exit 124 com pipe de 8 KiB, verde 1 passed; suíte cargo 21 passed, exit 0). U10C-005: `cargo fmt -- --check` exit 0 (fmt aplicado no checkpoint 4). Próximo: leitura completa do daemon, fronteira de entrada primeiro (main.rs, frame.rs, decode.rs, errors.rs, output.rs).
- 2026-12-03 execução 6: lidos por inteiro sys/unix.rs, frame.rs, main.rs; suspeitos S1, S3, S4, S5, S15 registrados. Próximo: output.rs, errors.rs, decode.rs.
- 2026-12-03 execução 6: lidos por inteiro output.rs, errors.rs, decode.rs, sys/mod.rs, files/operations.rs, programs/exec.rs; suspeitos S6-S9. Próximo: programs/process.rs, pty.rs, window.rs.
- 2026-12-03 execução 6: lidos por inteiro programs/process.rs e programs/pty.rs; S15 falsificado para processWrite/ptyWrite (só enfileiram num canal; ptyResize/ptyForeground são ioctl sem bloqueio); novos S10-S12. Próximo: programs/window.rs, programs/mod.rs.
- 2026-12-03 execução 6: lidos por inteiro programs/window.rs, programs/mod.rs, files/{list,line_scan,mod}.rs, watch/{mod,watcher,mode,native,scan,snapshot}.rs, Cargo.toml, build.rs, rust-toolchain.toml, package.json, tsconfig.build.json, vitest.config.ts. Falsificado o candidato da 5a execução (`pollIntervalMs` enorme: `Instant + Duration` usa i64 de segundos em Linux/macOS e Duration no Windows; u64::MAX ms = 1,8e16 s cabe). Novo S13. `files` do package.json lista `bin` (o p2 procura `bin/nycode-env-<sistema>/`): conferir quem cria. Próximo: sys/windows/*.
- 2026-12-03 execução 6: lidos por inteiro sys/windows/{mod,files,pipes,processes}.rs. S6 confirmado por rastreio: `bash_config` (processes.rs:90-104) põe `command_on_stdin` para o bash do WSL legado; o pipe anônimo do std no Windows tem 4 KiB. S8 agravado no Windows: o waiter de exec/pty larga o `Child` (fecha o handle) ao colher, o PID pode ser reutilizado logo, e `kill_tree` roda `taskkill /F /T /PID` nele (process.rs já evita isso com `groups` + `Ending`). Daemon inteiro lido. Próximo: ler o cliente TS (src/connection primeiro).
- 2026-12-03 execução 6: lidos por inteiro src/connection/{connection,wire-frame,remote-info,remote-error,remote-text}.ts e src/execution-env/{remote-execution-env,remote-file-readers,file-errors,list-files}.ts. Falsificado: readFile de tamanho desconhecido sem teto (paridade com `readFileHandle` do Node v24, conferido no fonte embutido); recursão do watcher (limitada por PATH_MAX e pilha de 16 MiB); estouro do offset do pread (EINVAL antes). Novos S13, S14, S16. Próximo: src/ssh, src/programs, remote-watcher, local-execution-env, index.
- 2026-12-03 execução 6: lidos por inteiro src/index.ts, src/execution-env/{local-execution-env,remote-watcher}.ts, src/programs/*, src/ssh/*, todos os testes (test/**), README.md, CHANGELOG.md, docs/protocol.md, docs/semantics.md. Novos S17-S19. Falsificados: S7 (Node guarda o mesmo prefixo em memória, node.ts:854), S12 (paridade com `child.stdin.write` do Node, sem limite), casts das respostas do daemon (o daemon é o binário verificado por SHA-256 que o próprio pacote implanta; a fronteira validada é o hello, U10C-007). Baseline TS: 11 arquivos ok + 1 pulado, 137 testes ok + 1 pulado (exit 0, /tmp/l03-ts-before.txt). tsc simples e estrito: 0 erros em packages/env. Próximo: correções TDD no daemon (S5, S8, S9, S13, S11, S10, S6).
- 2026-12-03 execução 6: S5, S8, S9, S11, S13 com TDD Rust: vermelho 5 failed (/tmp/l03-cargo-red2.txt), correções
  (dir_page, kill_tree só no grupo + Child segurado no Windows, try_from, LARGEST, SPAWNING), verde 5 passed. S10 (pty
  usa sys::read_pipe/write_pipe) e S6 (stdin do WSL bash numa thread). `cargo check`, windows-gnu, fmt, clippy
  (unix e windows) limpos; `cargo test` 26 passed; TS completo 137 ok com o daemon reconstruído.
- 2026-12-03 execução 6: S17 com TDD TS (vermelho 1 failed/3 passed, verde 4 passed). Testes de entrada hostil:
  frame.rs (2 testes), wire-frame.test.ts, connection.test.ts (corrupt-after-hello), quotePosix por `sh` real,
  ssh-command.test.ts; todos verdes de primeira (caracterização). README, daemon-binary.ts e CHANGELOG (S18, S19).
- 2026-12-03 execução 6: checagens finais: TS 13 arquivos/145 ok + 1 pulado (exit 0); tsc simples e estrito 0; biome
  limpo; imports relativos exit 0; structure sem achados em packages/env; fragmentos 0; cargo test 28 passed, fmt
  --check 0, clippy unix e windows limpos. Achados herdados revalidados (4). Relatório completo; suspeitos zerados.

## Verificação do orquestrador (2026-12-02, drenagem 6)

Conferido contra o disco, sem lane viva, na árvore do commit `6dbde09b2`:

- Suíte TS do pacote: `Test Files 13 passed | 1 skipped (14)`, `Tests 145 passed | 1 skipped (146)` (também dentro do
  `./test.sh` do checkpoint 5). Daemon: `cargo test --locked` `28 passed`, `cargo fmt -- --check` exit 0,
  `cargo clippy --locked --all-targets -- -D warnings` limpo (alvo do host; o alvo Windows não foi refeito aqui).
- Vermelho reobservado no lugar (`/tmp/epic-inplace-red-check.py`, correção revertida, teste falha, arquivo
  restaurado): U10C-017 (`ssh-command.test.ts`, `1 failed | 3 passed`) e U10C-012 (`cargo test
  finds_no_request_for_a_target_beyond_request_ids`, `0 passed; 1 failed`). Os demais vermelhos ficam com a prova da
  lane (linhas coladas em "TDD").
- Ripples: os três (comentário de `scripts/preview-packages.mjs`, release que não preenche `packages/env/bin/`, CI
  sem `cargo fmt`/`clippy`) mudam release e CI: ficam com o dono (lista de decisões em `progresso.md`).
- Windows e macOS seguem não verificados (só `cargo check`/`clippy` com `x86_64-pc-windows-gnu`, feito pela lane).
