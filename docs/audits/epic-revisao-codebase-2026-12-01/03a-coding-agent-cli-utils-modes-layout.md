# L03A: layout de `cli/`, `utils/` e `modes/` do coding-agent (fase 1)

Lane de layout (só mover e renomear). Caminhos próprios: `packages/coding-agent/src/cli/**`,
`packages/coding-agent/src/utils/**`, `packages/coding-agent/src/modes/**`. Contratos: `contrato-de-layout.md`,
`contrato-de-lane.md`. Mapas: `layout-maps/L03A-<lote>.tsv`.

## Inventário inicial

| Diretório | Arquivos de código diretos | Situação |
|---|---|---|
| `src/cli` | 17 | over-7 |
| `src/utils` | 48 | over-7 (e nome catch-all proibido) |
| `src/modes` | 5 | ok |
| `src/modes/acp` | 3 | ok |
| `src/modes/rpc` | 7 | ok |
| `src/modes/interactive` | 9 | over-7 |
| `src/modes/interactive/components` | 48 | over-7 |
| `src/modes/interactive/avisos` | 7 | ok (nome pt-BR) |
| `src/modes/interactive/mode` | 7 | ok (nome vago) |
| `src/modes/interactive/mode-actions` | 7 | ok |
| `src/modes/interactive/retomada` | 1 | ok (nome pt-BR) |
| `src/modes/interactive/send-now` | 2 | ok |
| `src/modes/interactive/theme` | 6 (+7 JSON) | ok |
| `src/modes/interactive/ui-controls` | 2 | ok (nome vago) |

## Restrições verificadas antes do plano

- `import.meta`/`__dirname` nos caminhos próprios: só `utils/image-resize.ts` (`new URL("./image-resize-worker.ts",
  import.meta.url)` e, sob Bun, a string `"./src/utils/image-resize-worker.ts"`, relativa à raiz do pacote) e
  `utils/photon.ts` (`createRequire(import.meta.url)`, resolve um pacote npm: independe da profundidade). Decisão:
  `image-resize.ts`, `image-resize-core.ts` e `image-resize-worker.ts` vão juntos para `src/image/resize/` (a URL
  relativa não muda); a string do Bun é corrigida no mesmo lote e o `package.json` (`build:binary`),
  `scripts/build-binaries.sh`, `scripts/build-coding-agent-bundle.mjs`, `scripts/create-source-archive.sh` e
  `knip.json` viram ripples. Se a string do Bun errar, o código cai na URL relativa e depois no processamento em
  processo (`image-resize.ts:100-110`): degrada, não quebra.
- Contratos públicos: `package.json` `exports`/`bin` apontam para `dist/index.js`, `dist/bundle/cli.js` e
  `dist/bundle/rpc-entry.js` (fontes `src/index.ts`, `src/cli.ts`, `src/rpc-entry.ts`, fora dos caminhos próprios);
  `tsconfig.json` raiz não tem `paths` do coding-agent; `examples/tsconfig.json` mapeia `@nycode/coding-agent/*` para
  `src/*` (nenhum import `@nycode/coding-agent/{utils,cli,modes}/` no repositório, `rg` vazio) e
  `@nycode/coding-agent` para `src/index.ts`. Nenhum arquivo próprio é ponto de entrada.
- `config.ts` calcula `src|dist/modes/interactive/theme` e `.../assets` (`config.ts:435-530`): `theme/` e `assets/`
  ficam onde estão, com seus JSON e PNG.
- `cli/run.ts` é carregado por `import("../../cli/run.ts")` em `core/lifecycle/launch.ts:16` e fica no lugar.

## Árvore alvo

```text
packages/coding-agent/src/
  cli/                       comandos da CLI que rodam antes da sessão: @file, doctor/purge, mensagem inicial,
                             list-models, run e setup do processo (6 arquivos)
    args/                    flags da CLI e o reflexo de --bare no ambiente (args.ts, bare-mode.ts)
    auth/                    subcomandos `nycode auth ...` e impressão de credencial (6)
    startup-tui/             telas TUI fora da sessão: primeira configuração, confiança no projeto, --resume,
                             `nycode config` (4)
  image/                     imagens: conversão para PNG, processamento, EXIF, carga do Photon, imagens em
                             resultado de ferramenta (5)
    resize/                  redimensionamento em worker, com o núcleo e o worker no mesmo diretório (3)
  clipboard/                 área de transferência: texto, caminhos, imagem, comando nativo, detecção de WSL (4)
  git/                       URL e ambiente seguro de git (3)
  process/                   spawn, shell, limite de memória por cgroup, limpeza de diretórios por PID (4)
  fs/                        sistema de arquivos: escrita atômica, E/S local protegida, watch, arquivos de saída,
                             caminhos, tipo de arquivo, zip (7)
  text/                      texto: ANSI, BOM, caracteres invisíveis, comentários em JSON, frontmatter, segredos (6)
  syntax-highlight/          realce de sintaxe (highlight.js, declarações e entidades HTML da saída) (3)
  terminal/                  E/S direta no terminal: flush do stdout, pergunta por readline (2)
  browser/                   abrir URL no navegador e validar URL web (2)
  async/                     sinais de aborto e sleep abortável (2)
  management-http/           HTTP de gestão do nycode (não de modelo): fetch com retry, user agent, checagem de
                             versão, download de fd/rg (4)
  self-update/               atualização: changelog das versões novas, quarentena do self-update no Windows (2)
  modes/                     (inalterado na raiz: 5)
    acp/  rpc/               (inalterados)
    interactive/             modo interativo: classe, viewport, editor externo, catálogo/busca de modelos, status
                             do programa, renderer (7)
      session-sharing/       /share e /bug (exportar e enviar a sessão) (2)
      notices/               avisos pt-BR K17 (era `avisos/`) (7)
      resume-divider/        divisor de sessão retomada K20 (era `retomada/`) (1)
      mode-ui/               métodos da InteractiveMode de UI: chrome e diálogos de extensão, entrada, recursos,
                             cabeçalho de startup, tipos (era `mode/`) (7)
      mode-actions/  send-now/  theme/  assets/  ui-controls/   (inalterados)
      components/            só o barrel `index.ts`
        messages/            mensagens do transcript (7)
        tool-output/         execução de bash e ferramentas, diff, truncamento visual (4)
        markdown/            transformações de markdown e mermaid (2)
        session-selectors/   seletores de sessão, árvore e mensagem (4)
        model-selectors/     seletores de modelo, modelos com escopo, thinking (3)
        login/               diálogo de login, seletores OAuth/Radius, marca do provedor, URL de auth (5)
        settings/            /settings e submenus, imagens, tema, `nycode config` (5)
        extension-dialogs/   editor, input e seletor pedidos por extensões (3)
        widgets/             peças básicas: texto com tema, bordas, loader, dicas de tecla, contagem regressiva (5)
        input-area/          editor, indicador de status e rodapé (3)
        easter-eggs/         armin, armin 3D, anúncio Earendil (comandos ocultos) (4)
        startup-dialogs/     primeira configuração e confiança no projeto (2)
```

Decisões de nome contra `01-nomes.md`:
- `mode/` -> `mode-ui/`, não `mode-display/`: `input.ts` (autocomplete, teclas) e `extension-dialogs.ts` são UI mas
  não exibição; `mode-ui` x `mode-actions` separa interface de ações.
- `ui-controls/` fica: o diretório tem `/focus` e também `/color` (`ui-controls/index.ts:1-2`, seam K19); `focus-view`
  perderia `/color`.
- `utils/` some inteiro, mas não exatamente como 3.2 propôs: `html.ts` vai com o realce (único consumidor),
  `mime.ts` e `zip.ts` em `fs/`, e os soltos (`abort`, `sleep`, `flush-stdout`, `terminal-question`, `open-browser`,
  `web-url`, `management-http`, `nycode-user-agent`, `version-check`, `tools-manager`, `changelog`,
  `windows-self-update`, `bare-mode`) ganham diretórios de responsabilidade; o dono natural de alguns é `core`
  (ver "O que não foi feito").
- Renomeações de arquivo (nome mais preciso): `text.ts` -> `bom.ts` (só BOM), `json.ts` -> `json-comments.ts` (só
  `stripJsonComments`), `html.ts` -> `html-entities.ts`, `management-http.ts` -> `fetch-with-retry.ts` (exporta
  `fetchWithRetry`), `avisos/{caixa,causas,compactacao,erro,recarga}.ts` -> `notices/{boxes,causes,compaction,errors,
  reload}.ts`. Os demais mantêm o nome (os testes seguem o nome atual).
- `mode-ui/helpers.ts` mantém o nome: é um catch-all de verdade (tipos, componentes e formatadores) e a fase 2 o
  divide; renomear sem dividir não melhora.

## Mapa de movimentos e renomeações

Completo em `layout-maps/L03A-utils.tsv`, `L03A-cli.tsv`, `L03A-interactive.tsv`, `L03A-components.tsv` (123
linhas `old<TAB>new`).

## Testes (amostra representativa, mesmos arquivos antes e depois)

`test/image-resize-worker-teardown.test.ts`, `test/image-resize-callers.test.ts`, `test/clipboard-image.test.ts`,
`test/internal-git-hardening.test.ts`, `test/safe-file-io.test.ts`, `test/syntax-highlight.test.ts`,
`test/auth-login.test.ts`, `test/config-selector.test.ts`, `test/harness/modes/avisos/hooks.test.ts`,
`test/bug-report.test.ts`.

- Antes: 10 arquivos, 100 testes, 100 passaram. tsc plano: 0 erros (repositório inteiro). `check-ts-relative-imports`: ok.
- Depois (antes das ripples): 9 arquivos passam; `test/image-resize-callers.test.ts` falha em 4 testes (96/100).
  Causa: `vi.mock("../src/utils/image-resize.js", ...)` (linha 7) não é reescrito pela ferramenta (o especificador
  `.js` não resolve para arquivo existente, só o `.ts`), então o mock deixa de valer. Ripple R1. O mesmo defeito
  afeta `test/rpc-prompt-response-semantics.test.ts:35` (1 falha) e
  `test/suite/regressions/tools/bash/9068-user-bash-fail-closed.test.ts:26` (3 falhas), rodados só como reprodução
  (ripples R2, R3). Com R1-R3 aplicadas o esperado é 100/100; não verificado aqui (os testes não são meus).
- tsc plano depois: 0 erros (repositório inteiro). `node scripts/check-ts-relative-imports.mjs`: ok.
  `biome check --write` nos caminhos próprios e nos diretórios novos: limpo (31 arquivos com imports reordenados).

## Estrutura

- Antes (over-7): `src/cli` 17, `src/utils` 48, `src/modes/interactive` 9, `src/modes/interactive/components` 48.
- Depois: nenhuma linha `over-7-code-files` nos caminhos próprios nem nos diretórios novos.
- Acima de 800 linhas (entrada da fase 2, inalterados): `cli/args/args.ts` 894,
  `modes/interactive/components/easter-eggs/easter-egg-3d.ts` 1294,
  `modes/interactive/components/session-selectors/session-selector.ts` 1072,
  `modes/interactive/components/session-selectors/tree-selector.ts` 1443,
  `modes/interactive/components/settings/config-selector.ts` 962,
  `modes/interactive/components/settings/settings-selector.ts` 1010, `modes/interactive/theme/theme.ts` 1112,
  `modes/rpc/rpc-client.ts` 843, `modes/rpc/rpc-mode.ts` 982.

## Ripples fora do escopo

Formato `path | texto antigo | texto novo | por quê`. P = `packages/coding-agent`.

Obrigatórias (teste, gate ou build quebram sem elas):

| # | path | antigo | novo | por quê |
|---|---|---|---|---|
| R1 | `P/test/image-resize-callers.test.ts:7` | `vi.mock("../src/utils/image-resize.js"` | `vi.mock("../src/image/resize/image-resize.js"` | mock deixou de valer: 4 testes falham |
| R2 | `P/test/rpc-prompt-response-semantics.test.ts:35` | `vi.mock("../src/utils/shell.js"` | `vi.mock("../src/process/shell.js"` | idem: 1 teste falha |
| R3 | `P/test/suite/regressions/tools/bash/9068-user-bash-fail-closed.test.ts:26` | `"../../../src/modes/interactive/components/bash-execution.js"` | `"../../../src/modes/interactive/components/tool-output/bash-execution.js"` | idem: 3 testes falham |
| R4 | `scripts/fork/seams.txt:10` | `packages/coding-agent/src/cli/args.ts` | `packages/coding-agent/src/cli/args/args.ts` | seam K3 (o marcador foi junto) |
| R5 | `scripts/fork/seams.txt:24` | `packages/coding-agent/src/modes/interactive/components/status-indicator.ts`, `.../components/assistant-message.ts`, `.../components/compaction-summary-message.ts` | `.../components/input-area/status-indicator.ts`, `.../components/messages/assistant-message.ts`, `.../components/messages/compaction-summary-message.ts` | seam K17 |
| R6 | `scripts/ci/lint/structure-upstream.txt:36-40` | `.../components/config-selector.ts`, `easter-egg-3d.ts`, `session-selector.ts`, `settings-selector.ts`, `tree-selector.ts` | `.../components/settings/config-selector.ts`, `.../components/easter-eggs/easter-egg-3d.ts`, `.../components/session-selectors/session-selector.ts`, `.../components/settings/settings-selector.ts`, `.../components/session-selectors/tree-selector.ts` | lista de upstream acima de 800 linhas |
| R7 | `scripts/check-empty-catch.baseline.json:21,23` | `packages/coding-agent/src/modes/interactive/avisos/erro.ts`; `packages/coding-agent/src/utils/image-resize.ts` | `packages/coding-agent/src/modes/interactive/notices/errors.ts`; `packages/coding-agent/src/image/resize/image-resize.ts` | baseline por caminho (reordenar se o gate exigir chaves ordenadas) |
| R8 | `scripts/ci/lint/residuo/residuo-allow.txt:32` | `packages/coding-agent/src/utils/changelog.ts` | `packages/coding-agent/src/self-update/changelog.ts` | allowlist por caminho |
| R9 | `packages/evals/tsconfig.json:17` | `"../coding-agent/src/utils/highlight-js.d.ts"` | `"../coding-agent/src/syntax-highlight/highlight-js.d.ts"` | declarações do highlight.js no type check do evals |
| R10 | `P/package.json:36` (`build:binary`) | `./src/utils/image-resize-worker.ts` | `./src/image/resize/image-resize-worker.ts` | entrada do `bun build --compile`; casa com a string em `image/resize/image-resize.ts:102` |
| R11 | `scripts/build-binaries.sh:166,169` | `./src/utils/image-resize-worker.ts` | `./src/image/resize/image-resize-worker.ts` | idem |
| R12 | `scripts/build-coding-agent-bundle.mjs:144,185` | `join(codingAgentDistDir, "utils", "image-resize-worker.js")` | `join(codingAgentDistDir, "image", "resize", "image-resize-worker.js")` | NÃO é menção simples (componentes de `join`) |
| R13 | `scripts/build-coding-agent-bundle.mjs:172` | `"packages/coding-agent/dist/utils/image-resize.js"` | `"packages/coding-agent/dist/image/resize/image-resize.js"` | saída do bundle |
| R14 | `scripts/create-source-archive.sh:135` | `packages/coding-agent/src/utils/image-resize-worker.ts` | `packages/coding-agent/src/image/resize/image-resize-worker.ts` | arquivo do pacote-fonte |
| R15 | `knip.json:89` | `"src/utils/image-resize-worker.ts"` | `"src/image/resize/image-resize-worker.ts"` | entrada do knip |
| R16 | `scripts/fork/post.sh:5` | `packages/coding-agent/src/utils/changelog.ts` | `packages/coding-agent/src/self-update/changelog.ts` | alvo do `sed` pós-sync |
| R17 | `docs/bench/coverage-map.json:15` | `packages/coding-agent/src/cli/args.ts` | `packages/coding-agent/src/cli/args/args.ts` | lido por `bench/run.py:729` |
| R18 | `scripts/ci/lint/boundaries/layer_boundaries.py:6,229-231` | `src/{core,utils}`; `if src_area == "utils" and dst_area in ("extensions", "modes"):`; `` f"{rel}: `src/utils/` cannot import upward ..." `` | `src/{core,<áreas baixas>}`; `if src_area in LOW_LEVEL_AREAS and dst_area in ("extensions", "modes"):` com `LOW_LEVEL_AREAS = frozenset({"image", "clipboard", "git", "process", "fs", "text", "syntax-highlight", "terminal", "browser", "async", "management-http", "self-update"})`; `` f"{rel}: `src/{src_area}/` cannot import upward ..." `` | NÃO é menção simples: sem isso a regra de camada deixa de cobrir o antigo `utils` (hoje nenhum desses diretórios importa `modes/` ou `extensions/`, `rg` vazio) |
| R19 | `scripts/ci/lint/boundaries/test_layer_boundaries.py:82,90` | `"packages/coding-agent/src/utils/bad-util.ts"`; `` "`src/utils/` cannot import upward" `` | `"packages/coding-agent/src/text/bad-util.ts"`; `` "`src/text/` cannot import upward" `` | teste de R18 |
| R20 | `.dependency-cruiser.cjs:131-135` | `coding-agent-utils-not-to-extensions-or-modes`; `"src/utils cannot import upward ..."`; ``from: { path: `${CODING_AGENT}/utils/` }`` | `coding-agent-low-level-not-to-extensions-or-modes`; comentário com as áreas; ``from: { path: `${CODING_AGENT}/(image\|clipboard\|git\|process\|fs\|text\|syntax-highlight\|terminal\|browser\|async\|management-http\|self-update)/` }`` | NÃO é menção simples (regex de prefixo) |
| R21 | arquivos fora dos meus caminhos tocados pela ferramenta | ordem de imports | `biome check --write` | `assist/source/organizeImports` muda com os caminhos novos (ex.: `P/src/config.ts`, `P/src/core/bug-report.ts`) |

Menções simples (comentários e docs; nada quebra):

| path | antigo | novo |
|---|---|---|
| `.nycode/skills/add-llm-provider.md:50` | `src/cli/args.ts` | `src/cli/args/args.ts` |
| `packages/ai/README.md:1984` | `src/cli/args.ts` | `src/cli/args/args.ts` |
| `P/docs/extensions.md:2535` | URL `.../modes/interactive/components/tool-execution.ts` | `.../components/tool-output/tool-execution.ts` (só vale depois do merge em main) |
| `P/src/extensions/_shared/util/atomic-write.ts:3` | `src/utils/atomic-write.ts` | `src/fs/atomic-write.ts` |
| `P/src/extensions/claude-compat/lifecycle/restart.ts:59` | `cli/args.js` | `cli/args/args.js` |
| `P/src/extensions/notify/turno.ts:41` | `modes/interactive/avisos/causas.ts` | `modes/interactive/notices/causes.ts` |
| `P/src/core/permissions/rules/tool-target.ts:17` | `dist/utils/paths` | `dist/fs/paths` |
| `packages/durable/src/env/node.ts:208` | `packages/coding-agent/src/utils/shell.ts` | `packages/coding-agent/src/process/shell.ts` |
| `apps/p2/plugins/status/tui.ts:1`, `apps/p2/plugins/sessions/tui.ts:1`, `apps/p2/src/tui/components/{user-message-selector,tool-execution,diff,tree-selector,mermaid,skill-invocation,visual-truncate,bash-execution}.ts:1`, `apps/p2/src/runtime/tui-context.ts:28` | `interactive/components/<nome>.ts` | o subdiretório novo do mapa (proveniência de cópia) |
| `docs/migration/nycode-core/{00,02,03,06,08}*.md`, `docs/migration/nycode-core/anexos/B-mapa-core-nycode.md`, `apps/p2/docs/{p2-tui-port,tree}.md`, `docs/research/2026-12-02-tuning-comandos-so.md:58`, `docs/harness/auditoria-core-vs-harness-2026-11-23.md:116,152` | caminhos antigos | caminhos do mapa (registros históricos: o orquestrador decide) |

Não mudar: `P/src/extensions/footer/index.ts:10` cita `dist/modes/interactive/components/footer.js` do upstream 1.5.2
(caminho do pacote upstream, não deste repo). `bench/classify/affects.py:50` (`.../modes/interactive/*`) continua
cobrindo os arquivos movidos (o `*` do fnmatch atravessa `/`). `P/test/fixtures/*.jsonl` citam caminhos dentro de
sessões gravadas: dados, não referências.

## Partição proposta para a fase 2

Linhas de fonte (os testes de cada área vão com ela).

| Grupo | Diretórios | Linhas | Acima de 800 |
|---|---|---|---|
| F2-1 | `cli/**`, `management-http/`, `self-update/`, `terminal/`, `browser/` | 3 863 | `cli/args/args.ts` |
| F2-2 | `image/**`, `clipboard/`, `git/`, `process/`, `fs/`, `text/`, `syntax-highlight/`, `async/` | 4 661 | — |
| F2-3 | `modes/` (raiz), `modes/acp/`, `modes/rpc/` | 5 015 | `rpc-client.ts`, `rpc-mode.ts` |
| F2-4 | `modes/interactive/` (raiz), `mode-ui/`, `mode-actions/` | 8 807 | — (e `mode-ui/helpers.ts` a dividir) |
| F2-5 | `modes/interactive/{session-sharing,notices,resume-divider,send-now,ui-controls,theme}/` | 5 087 | `theme/theme.ts` |
| F2-6 | `components/index.ts`, `components/{session-selectors,settings,startup-dialogs,model-selectors,login}/` | 7 460 | `session-selector.ts`, `tree-selector.ts`, `config-selector.ts`, `settings-selector.ts` |
| F2-7 | `components/{easter-eggs,extension-dialogs,input-area,markdown,messages,tool-output,widgets}/` | 4 853 | `easter-egg-3d.ts` |

## O que não foi feito e por quê

- Testes não se moveram (regra do brief); o espelho `test/<área>/` da árvore nova fica para a lane de testes.
- Donos naturais fora do meu escopo (propostas para o orquestrador, não movidas porque `core`/`extensions` não são
  meus): `management-http/tools-manager.ts` -> `core/tools/` (consumidores `grep`/`find`);
  `process/tree-cleanup.ts` -> `extensions/subagent/` (único consumidor); `cli/args/bare-mode.ts` -> `core/` (política
  de descoberta de recursos, lida por `main.ts` e 3 extensões); `fs/zip.ts` -> junto de `core/bug-report.ts` (único
  consumidor).
- Duplicações vistas, para a fase 2: `fs/atomic-write.ts` x `extensions/_shared/util/atomic-write.ts` (e o de
  `core/tools/`, se ainda existir); `git/git-safe.ts` x `git/safe-git.ts` (dois helpers de git endurecido com nomes
  quase iguais); `text/ansi.ts` tem `isSafePromptPath`, que não é ANSI; `mode-ui/helpers.ts` é catch-all.
- Arquivos acima de 800 linhas ficaram como estavam (fase 2).
- A string do Bun em `image/resize/image-resize.ts:102` e as ripples R10-R15 não foram provadas com um binário
  (sem `npm run build`/`bun build` nesta lane); se divergirem, o código cai na URL relativa e depois no
  processamento em processo.

## Diário

- 2026-12-02: relatório criado (primeira execução morreu sem escrever nada); inventário de contagens feito. Próximo:
  leitura das cabeças dos arquivos, `import.meta`/`__dirname`, contratos de `package.json`/`tsconfig`, baseline.
- 2026-12-02: plano, árvore alvo e 4 mapas escritos; baseline (tsc 0, 100/100 testes) registrado. Próximo: lote utils.
- 2026-12-02: lote utils aplicado (48 movimentos, 369 literais em 232 arquivos); string do Bun em image-resize.ts corrigida; tsc 0 erros. Achado: a ferramenta não reescreve `vi.mock("…/x.js")` de arquivo .ts (test/rpc-prompt-response-semantics.test.ts:35, test/image-resize-callers.test.ts:7): ripples obrigatórias. Próximo: lote cli.
- 2026-12-02: lote cli aplicado (11 movimentos, 92 literais em 38 arquivos); tsc 0 erros. Próximo: lote interactive (session-sharing, notices, resume-divider, mode-ui).
- 2026-12-02: lote interactive aplicado (17 movimentos, 64 literais em 25 arquivos); comentários 'mode/' corrigidos em interactive-mode.ts:673 e mode-ui/method-types.ts:2; tsc 0. Próximo: lote components.
- 2026-12-02: lote components aplicado (47 movimentos, 383 literais em 147 arquivos); tsc 0. Ripples levantadas por rg dos caminhos antigos. Próximo: biome, relative imports, structure, testes finais.
- 2026-12-02: biome limpo nos caminhos próprios; check-ts-relative-imports ok; structure sem over-7; tsc final 0; testes 96/100 (4 falhas de R1, mock .js não reescrito). Ripples R1-R21 e partição F2-1..F2-7 escritas. Lane concluída; pendente só a aplicação das ripples pelo orquestrador.
