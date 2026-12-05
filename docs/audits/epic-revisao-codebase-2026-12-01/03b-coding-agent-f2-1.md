# 03b F2-1: coding-agent cli, management-http, self-update, terminal, browser

Lane F2-1. Prefixo dos achados: U03-F21. Caminhos: `packages/coding-agent/src/{cli,management-http,self-update,terminal,browser}` e o espelho em `test/`.
OWNER RULE: nada foi executado (sem testes, tsc, build, estrutura). Só leitura, `rg`, `git diff` e `biome check --write` (formatação). Toda afirmação de "vermelho/verde" abaixo é a falha ESPERADA, a observar pelo orquestrador no gate final.

## Inventário

Todos os 33 arquivos de `src` foram lidos por inteiro. Dos testes, foram lidos por inteiro os que a lane editou ou criou; os demais foram lidos por busca dirigida (`!`, `as any`, índices) e conferidos contra a linha de base estrita.

| Arquivo | Linhas | Lido | Achados |
|---|---|---|---|
| src/cli/args/args.ts | 894 -> 653 | sim | U03-F21-007, estrito (`at()`) |
| src/cli/args/help.ts (novo) | 258 | sim | extraído de args.ts |
| src/cli/args/bare-mode.ts | 12 | sim | proposta de mover para `core` |
| src/cli/auth/auth-check.ts | 77 | sim | estrito |
| src/cli/auth/auth-command.ts | 155 | sim | estrito, marca no texto de ajuda |
| src/cli/auth/auth-login.ts | 277 | sim | nenhum (índices só em expressões tolerantes a undefined) |
| src/cli/auth/auth-logout.ts | 72 | sim | nenhum |
| src/cli/auth/auth-terminal.ts | 78 | sim | nenhum |
| src/cli/auth/credential-print.ts | 95 | sim | estrito (`!`, `[0]`, `signal`) |
| src/cli/file-processor.ts | 172 | sim | U03-F21-001, estrito |
| src/cli/governance-commands.ts | 289 | sim | U03-F21-004, estrito |
| src/cli/initial-message.ts | 69 | sim | U03-F21-002, estrito |
| src/cli/list-models.ts | 115 | sim | U03-F21-005, estrito |
| src/cli/run.ts | 9 | sim | nenhum |
| src/cli/setup.ts | 52 | sim | nenhum |
| src/cli/startup-tui/* (4) | 441 | sim | nenhum |
| src/management-http/fetch-with-retry.ts | 78 | sim | nenhum |
| src/management-http/nycode-user-agent.ts | 6 | sim | nenhum |
| src/management-http/offline-mode.ts (novo) | 9 | sim | U03-F21-003 |
| src/management-http/tools-manager.ts | 466 | sim | U03-F21-006 |
| src/management-http/version-check.ts | 132 | sim | U03-F21-003 |
| src/self-update/changelog.ts | 205 | sim | estrito, doc de `compareVersions` |
| src/self-update/windows-self-update.ts | 84 | sim | nenhum (ver "não feito") |
| src/terminal/* (2) | 51 | sim | nenhum |
| src/browser/* (2) | 47 | sim | nenhum (sem teste antes: criado) |

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| U03-F21-001 | medium | src/cli/file-processor.ts (ramo de `assertSafeLocalFilePath`) | caminho inseguro (`/dev/null`, `/proc/...`) chamava `process.exit(1)` e ignorava `onError`; quem passa `onError` (modos não interativos, testes) não recebia o erro | passa por `return fail(...)`, como os demais erros do arquivo | corrigido |
| U03-F21-002 | medium | src/cli/initial-message.ts `decodeStdinBytes` | stdin UTF-16BE de tamanho ímpar: `Buffer.swap16` lança `RangeError ERR_INVALID_BUFFER_SIZE` e derruba o CLI | descarta o byte final solto antes do `swap16` | corrigido |
| U03-F21-003 | medium | src/management-http/version-check.ts:57 | `process.env.NYCODE_OFFLINE` por truthiness: `NYCODE_OFFLINE=0` desligava a checagem de versão; `tools-manager` já lia `1/true/yes` | `offline-mode.ts` com `isOfflineModeEnabled()` (1, true, yes) usado por ambos; cópia privada do tools-manager removida | corrigido |
| U03-F21-004 | medium | src/cli/governance-commands.ts `runPurgeCommand` | confirmação via `readline.question`: Ctrl+D/EOF deixa a promessa pendente e o processo pendurado | `confirmPurge()` sobre `questionTerminal` (já trata Ctrl+C e EOF): aborta = "não" | corrigido |
| U03-F21-005 | low | src/cli/list-models.ts | ids de provedor e modelo vindos de catálogo de servidor eram impressos crus (sequências ESC chegam ao terminal) | `replaceControlCharacters` de `@nycode/tui` antes de calcular larguras e imprimir | corrigido |
| U03-F21-006 | low | src/management-http/tools-manager.ts (download) | `response.body as any` | `Readable.fromWeb(response.body)`; undici-types `fetch.d.ts` usa `ReadableStream` de `stream/web` (linhas 7 e 31) | corrigido |
| U03-F21-007 | medium | src/cli/args/args.ts | 894 linhas (limite 800) | `printHelp` movido para `help.ts` (258); `args.ts` 653 | corrigido |
| U03-F21-008 | low | src/cli/auth/auth-command.ts (texto de ajuda) | 5 linhas com `nycode auth` literal enquanto o resto do arquivo usa `APP_NAME` | `${APP_NAME} auth ...` | corrigido |
| U03-F21-009 | low | src/self-update/changelog.ts `compareVersions` | doc dizia "-1 / 0 / 1"; `semver`-style retorna negativo/zero/positivo | doc corrigida; callback do `replace` tipado | corrigido |
| U03-F21-010 | low | src/cli/**, test/** (linha de base estrita) | ~67 erros em `src/cli`, 3 em changelog, 7 em auth-login.test, 4 em tools-manager.test, 1 em output-schema.test, 1 em governance test | ver "Tipagem estrita" | corrigido (não medido) |

Suspeitos: nenhum restante. Itens que li e **não** mudei por decisão estão em "O que não foi feito".

## TDD

Teste escrito antes da correção; a falha esperada é a observada com a correção revertida.

| teste | falha esperada sem a correção |
|---|---|
| `test/cli/file-processor.test.ts` "reports an unsafe device path through onError instead of exiting the process" | `process.exit` é chamado: rejeita com "EXIT" em vez de `/ONERROR: Refusing to read device or process path/`; `expect(exit).not.toHaveBeenCalled()` também falha |
| `test/cli/initial-message.test.ts` "drops the dangling byte of UTF-16BE input cut inside a code unit instead of throwing" | `RangeError [ERR_INVALID_BUFFER_SIZE]` em `swap16` |
| `test/management-http/version-check.test.ts` "reads NYCODE_OFFLINE as 1, true or yes only: 0 and false leave the check on" | com `"0"` resolve `undefined` em vez de `"1.2.4"` (e `fetch` não é chamado) |
| `test/management-http/offline-mode.test.ts` (2 testes) | módulo inexistente: falha de import |
| `test/cli/governance-commands.test.ts` "answers no on EOF (Ctrl+D) instead of leaving the prompt pending" | a promessa de `runPurgeCommand` fica pendente: timeout do teste; "Aborted." nunca é escrito |
| `test/cli/governance-commands.test.ts` "purges after a y answer and keeps the files after any other answer" | caracterização: com o código antigo também passa (cobre `confirmPurge`) |
| `test/cli/list-models.test.ts` "replaces terminal control characters in provider and model ids from a server catalog" | a saída contém ESC (0x1b) e `\n` dentro da linha |
| `test/self-update/changelog.test.ts` "collects one entry per versioned heading and leaves out [Unreleased]" | caracterização (sem bug): fixa o contrato de `parseChangelog` |
| `test/browser/web-url.test.ts` (novo, 5 testes) | caracterização: o módulo não tinha teste; `javascript:`/`file:` devem dar `undefined`, controles não podem sobreviver |
| `test/cli/stdin-and-duration.property.test.ts` (2 propriedades, fast-check) | `decodeStdinBytes` lançaria para UTF-16BE de tamanho ímpar (reproduz U03-F21-002 por propriedade) |

## Estrutura

Antes: `src/cli/args/args.ts` 894 linhas (>800). Depois: `args.ts` 653 + `help.ts` 258. Diretórios: `src/cli/args` 3 arquivos, `src/management-http` 5, `src/cli` 5 arquivos (+ 3 subdiretórios), `test/cli` 5 arquivos de teste (+ 3 subdiretórios), `test/browser` 1. Todos abaixo de 7. Nenhum arquivo de teste passa de 800 linhas (maior: `auth-login.test.ts` ~500). Não medido por scan (OWNER RULE).

`args.ts` mantém `export { printHelp } from "./help.ts";` com o comentário `// epic-integration: importers move to ./help.ts, then this re-export goes`, pois importam de fora da lane `src/main.ts` e `test/core/settings/settings-env.test.ts`. O marcador `nycode: K3` (scripts/fork/seams.txt) continua em `args.ts`.

## Mapa de renomeações

Nenhuma (nenhum arquivo movido; `help.ts` e `offline-mode.ts` são extrações novas).

## Tipagem estrita

Antes: linha de base `~/.local/state/nycode-epic/tsc-strict-3.txt` (layout antigo): 67 erros em `src/cli/*`, 3 em `changelog`, 4 em `tools-manager.test`, 7 em `auth-login.test`, 1 em `output-schema.test`, 1 em teste de governança. Depois: não medido (OWNER RULE); todos os pontos da linha de base foram tratados e `rg` não acha `!`, `as any` nem `: any` nos caminhos da lane.

Escolhas por tipo (ADR-0037):

| tipo / ponto | escolha |
|---|---|
| `InitialMessageInput` | alargado para `?: T \| undefined` (o único leitor, `buildInitialMessage`, usa `??`/`=== undefined`; `main.ts` passa valores possivelmente undefined) |
| `InitialMessageResult`, `Args` | mantidos `?: T`; spreads condicionais na construção (objetos são inspecionados/espalhados) |
| `parseArgs` | acessor local `at(index)` que lança erro interno se o índice sair do intervalo; `--list-models` usa `args[i+1]` com checagem de undefined |
| `validateAuthCommandArgs` -> `{provider?, model?}` | spread condicional; contrato público mantido |
| `parseAuthCommand`, `runPurgeCommand` | fila `args.slice(n)` + `shift()` em vez de índice |
| `parseDurationMs`, `MIN_EXPIRY_UNIT_MS` | desestruturação com checagem de undefined; mapa de unidades em vez de cadeia de ternários |
| chamadas a `listCredentials`, `getAuth`, `getAvailable`, `resolveCliModel` | spread condicional no ponto de chamada (não depender de outras lanes alargarem tipos de `core`/`ai`) |
| `list-models` | parâmetro `Pick<ModelRuntime, "getAvailable" \| "getError">` (testes sem cast) |
| `file-processor` | `fifoTimeoutMs` por spread condicional; `!` removidos; ternário morto de `trimIncompleteTrailingUtf8` removido |
| testes | `!` e índices trocados por desestruturação com `throw`; `bothMethods` de auth-login dividido em `oauthMethod`/`apiKeyMethod` (corrige TS2379) |

## Testes

Não executados (OWNER RULE). Criados: `test/cli/file-processor.test.ts`, `test/cli/list-models.test.ts`, `test/cli/stdin-and-duration.property.test.ts`, `test/management-http/offline-mode.test.ts`, `test/browser/web-url.test.ts`. Editados: `initial-message`, `version-check`, `governance-commands`, `tools-manager`, `changelog`, `output-schema`, `auth-login`, `flush-stdout`. Cobertura: não medida (`help.ts` coberto por `args`; `offline-mode.ts` por `offline-mode.test`; `file-processor.ts` e `list-models.ts` ganharam testes diretos).

## Achados herdados

Linhas 514-873 de `docs/audits/plano-remediacao-2026-11-27.md` que citam arquivos da lane (4 linhas; os demais hits são de outros pacotes).

| id | marca | veredito | evidência |
|---|---|---|---|
| S01R0-001 | FIXED f5cdf8387 | corrigido de fato | `args.ts` decide boolean por `extensionFlags` registrado ou `BUILTIN_BOOLEAN_EXTENSION_FLAGS`; `test/cli/args/tools-messages-and-modes.test.ts` "does not let built-in boolean extension flags swallow a following positional prompt" e "preserves positional prompt after custom boolean extension flags..." |
| S01R0-016 | FIXED f5cdf8387 | corrigido de fato | `auth-command.ts` regex com flag `i` e `unitText.toLowerCase()` (`MIN_EXPIRY_UNIT_MS`); `test/cli/auth/credential-print.test.ts` "normalizes uppercase and mixed-case --min-expiry duration units" (`500MS` = 500, `250Ms` = 250) |
| S01R0-005 | FIXED 49b11cf02 | corrigido de fato (caminho mudou: `utils/tools-manager.ts` -> `management-http/tools-manager.ts`) | caminho temporário único e serialização por ferramenta; `test/management-http/tools-manager.test.ts` "serializes concurrent installs of the same tool and uses a unique temp archive path" |
| S01R1-1 | FIXED 49b11cf02 | corrigido de fato | `initial-message.ts` `appendPart` insere `\n` quando falta; testes "inserts a newline separator..." e "keeps a line break between trimmed stdin and the prompt" |

## Ripples fora do escopo

Formato: `caminho | texto antigo | texto novo | por quê`.

1. `packages/coding-agent/src/main.ts` | `printHelp` importado de `./cli/args/args.ts` | importar de `./cli/args/help.ts` | `printHelp` mudou de arquivo; depois some o re-export em `args.ts`.
2. `packages/coding-agent/test/core/settings/settings-env.test.ts` | `printHelp` importado de `.../cli/args/args.ts` | importar de `.../cli/args/help.ts` | idem.
3. `packages/coding-agent/src/core/resources/package-manager.ts:91` | cópia própria da leitura de `NYCODE_OFFLINE` | usar `isOfflineModeEnabled` de `management-http/offline-mode.ts` | uma regra, um dono.
4. `packages/coding-agent/src/main.ts` | `isTruthyEnvFlag(process.env.NYCODE_OFFLINE)` (ou equivalente) | `isOfflineModeEnabled()` | idem.
5. `packages/coding-agent/src/modes/interactive/mode-ui/startup-info.ts:37`, `.../interactive-mode.ts:539` e `.../session-sharing/bug-report.ts:56` | `process.env.NYCODE_OFFLINE` por truthiness (`"0"` conta como offline) | `isOfflineModeEnabled()` | mesmo defeito de U03-F21-003.
6. Proposta (não obrigatória): `src/cli/args/bare-mode.ts` e `src/management-http/tools-manager.ts` pertencem a `core` (`core/tools/` para o segundo); mover pela ferramenta de mover, em lote do orquestrador.

Total: 5 ripples (mais a proposta 6).

## Linhas de CHANGELOG

Proposta para `packages/coding-agent/CHANGELOG.md`, em `## [Unreleased]` / `### Fixed` (arquivo fora da lane):

- `processFileArguments` agora reporta caminhos de dispositivo ou `/proc` pelo `onError` em vez de encerrar o processo.
- stdin UTF-16BE de tamanho ímpar não derruba mais o CLI.
- `NYCODE_OFFLINE=0` (ou `false`) não desliga mais a checagem de versão.
- `nycode purge` responde "não" quando o prompt de confirmação recebe EOF (Ctrl+D) em vez de travar.
- `--list-models` remove caracteres de controle de ids de provedor e modelo.

## Candidatos a teste de propriedade

`fast-check` resolve a partir do pacote (`node_modules` da raiz; `package.json` do pacote declara `4.11.0`). Feitos em `test/cli/stdin-and-duration.property.test.ts`: `decodeStdinBytes` nunca lança; `parseDurationMs` = quantidade x unidade. Candidatos restantes: `parseArgs` (nunca lança; posicionais preservados), `webUrl` (saída sem caracteres de controle, só `http(s)`), `list-models` (colunas alinhadas com ids arbitrários).

## O que não foi feito e por quê

- Nada foi executado (OWNER RULE): contagem de erros estritos, cobertura, estrutura e os testes novos estão **não verificados**; não existem números "depois".
- `parseArgs` (cadeia `if` de ~430 linhas) não foi decomposta: mudar a ordem dos ramos pode alterar a semântica pública do parser e nada pôde ser executado para provar equivalência. Só `printHelp` saiu, o que basta para o limite de 800 linhas.
- `loadOutputSchema` ainda usa `(error as Error).message`: cast sobre `unknown` em catch, comportamento mantido.
- Decisões mantidas para o dono: `commandExists` sem timeout; cache negativo de 20 h para falha de consulta de release; `downloadFile` sem limite de tamanho; `windows-self-update` sem rollback se `copyFileSync` falhar; caminho no `<file name="...">` não escapado; falha de `access` rotulada "File not found"; `doctorChecks().slice(0, 5)` com acoplamento por índice; `isSafeWorktreeNameArg` é só um lookahead (a validação real de `..` está em `core/worktree/manager.ts` via `sanitizeWorktreeName`); guardas duplicadas em `project-trust.ts`.
- Ajuda: `--permission-prompts [none|auto]` omite o valor aceito `host`; `-y` do `purge` e `-na` não estão documentados. Alterar texto de ajuda muda contrato visível: relatado ao dono.
- Sem testes novos para `open-browser` (mock de `spawn` por plataforma) e `windows-self-update` (mock de `process.report.getReport`).
- `as unknown as` em mocks de teste (`process.stdin`) permanecem: são stubs sem seam tipada barata.

## Diário

- 2026-12-03: relatório criado; inventário de contagens.
- 2026-12-03: lidos todos os 33 arquivos de src; candidatos levantados e linha de base estrita identificada.
- 2026-12-03: feitos args.ts/help.ts, file-processor, initial-message, offline-mode, governance, auth-*, list-models, changelog e os testes correspondentes.
- 2026-12-03: fechamento: auth-login.test (`oauthMethod`/`apiKeyMethod`), output-schema.test, flush-stdout.test sem `!`, `test/browser/web-url.test.ts`, teste de propriedade, `biome check --write` limpo; achados herdados revalidados; relatório completo.

## Integração pelo orquestrador (2026-12-03)

- Ripples 1 e 2 aplicados (`printHelp` de `cli/args/help.ts` em `main.ts` e `settings-env.test.ts`); o re-export
  temporário de `args.ts` saiu.
- Ripples 3 a 5 aplicados, e mais: a regra de `NYCODE_OFFLINE` tinha cinco cópias. Dono único:
  `management-http/offline-mode.ts` (área de nível baixo, que `core`, `extensions` e `modes` podem importar). A cópia
  exportada de `core/resources/package-manager.ts` saiu (importadores: `package-manager-cli.ts`,
  `core/models/model-runtime.ts`, `extensions/devin/provider.ts`); `main.ts` (`isTruthyEnvFlag`),
  `extensions/web/index.ts` (regex) e as leituras por truthiness de `mode-ui/startup-info.ts`, `interactive-mode.ts` e
  `session-sharing/bug-report.ts` usam a função; `extensions/web/search-providers.ts` e `core/auth/auth-storage.ts`
  liam só `"1"` e passam a aceitar `true`/`yes` como o `--help` documenta. O parâmetro `env` da função aceita
  `Readonly<Record<string, string | undefined>>`.
- Defeito confirmado (U03-F21-003b, médio): `main.ts` só normaliza o ambiente para `"1"` quando o modo offline está
  ligado, então `NYCODE_OFFLINE=0` ficava no ambiente e as três checagens por truthiness do modo interativo o liam como
  offline (sem checagem de atualizações de pacotes, sem checagem de versão no início, upload do `/bug` recusado).
- TDD (vermelho esperado sem a correção):
  `test/modes/interactive/mode-ui/startup-info.test.ts` "still checks for updates when NYCODE_OFFLINE=0" e "=false":
  `expected [] to deeply equal [ 'npm:example' ]`;
  `test/extensions/web/web-fast-and-search.test.ts` "respects NYCODE_OFFLINE=1 and ...": o novo
  `NYCODE_OFFLINE: "true"` falha em `toBeUndefined()` (o provedor Tavily volta).
- Ficam para uma lane de continuação (F2-1b), não para o dono, porque são defeitos e não mudanças de contrato:
  `commandExists` sem timeout, `downloadFile` sem limite de tamanho, `windows-self-update` sem rollback, o caminho em
  `<file name="...">` sem escape, a ajuda que omite valores aceitos (`--permission-prompts host`, `purge -y`, `-na`:
  documentar o que o parser já aceita não muda o contrato) e testes de `open-browser` e `windows-self-update`.
  Decisão do dono só para o cache negativo de 20 h da consulta de release (política, não defeito).
