# 05e - Layout dos testes de packages/coding-agent: modes, cli, demais diretórios, entry points (lane L05E)

Lane de mover e renomear, sem mudança de lógica. Brief: `~/.local/state/nycode-epic/briefs/coding-agent-test-layout.md`
(parte COMMON e seção "LANE L05E"). Lista: `~/.local/state/nycode-epic/briefs/coding-agent-test-layout-L05E.txt` (186 caminhos: 145 na raiz de `test/`, 3 em
`test/modes/`, 5 em `test/harness/modes/**`, 1 em `test/harness/acp/`, 5 em `test/harness/statusline/`, 1 em `test/utils/`, 26 em
`test/fixtures/`). Mapas: `layout-maps/L05E-<lote>.tsv` (mapa completo, uma linha
`old<TAB>new` por arquivo). Regra: o teste de `src/<caminho>/<arquivo>.ts` fica em
`test/<caminho>/<arquivo>.test.ts`, ou em subdiretório nomeado pelo comportamento quando o diretório passaria de 7 arquivos.

## Diário

- 2026-12-02 19:50 primeira execução. Relatório criado. Nada da lista tinha sido movido.
- 2026-12-02 baseline Vitest feito (ver "Testes"): 186 arquivos, 1164 passaram, 0 falharam, 32 pulados; 147 arquivos
  `passed`, 39 `not-run` (26 fixtures, 8 arquivos de suporte, 5 `.mjs` do `node --test`).
- 2026-12-02 plano completo escrito (árvore alvo abaixo; mapas `L05E-*.tsv` gerados e validados: 139 movidos em 8 lotes + 10
  do lote de suporte, 11 arquivos de outra lane, 26 fixtures que ficam; nenhum diretório alvo passa de 7 arquivos).
- 2026-12-02 LOTE 1 `support` aplicado (10 movimentos, 117 literais em 72 arquivos reescritos pela ferramenta; 26 MENTIONS, todas em
  docs históricos ou dados). tsc do pacote limpo; `faux-session-harness`, `vitest-proxy-scrub` e `agent-session-queued-images`
  passam (21 testes). Caminhos calculados à mão nos probes corrigidos (`__dirname`).
- PRÓXIMO: lote 2 `entry-config`, depois `cli`, `modes-rpc-acp`, `modes-interactive-mode`, `modes-theme-components`,
  `low-level-dirs`, `examples`, `statusline` (com as duas strings de config), depois o `after` e o `compare`.
- 2026-12-02 LOTE 2 `entry-config` aplicado (18 movimentos, 40 literais em 18 arquivos): tsc limpo, 18 arquivos/52 testes passam. A ferramenta reescreveu por engano `startsWith("../")` em `docs/documentation.test.ts` (revertido à mão) e não viu caminhos com `..` em segmento (cli-brand cwd, template de generate-references: corrigidos à mão). Script `/tmp/l05e-diff.sh` compara linhas não-import de cada lote.
- 2026-12-02 LOTE 3 `cli` aplicado (10 movimentos): tsc limpo, 10 arquivos/179 testes passam. LOTE 4 `modes-rpc-acp` aplicado (11 movimentos; `structured-output-and-verbatim` já estava no lugar certo): segmentos de `join(__dirname, ...)` ajustados à mão em 3 arquivos (incluindo caminhos dos suportes movidos no lote 1 em `bidirectional-protocol.test.ts`); tsc limpo, 11 arquivos passam (44 testes, 18 pulados como no baseline).
- 2026-12-02 LOTE 5 `modes-interactive-mode` aplicado (28 movimentos, 64 literais em 23 arquivos; 61 MENTIONS, docs de migração e `scripts/fork/seams.txt` K10/K17/K19/K20/K22/K23 com caminho completo): URL do fixture de `external-editor` reescrita pela ferramenta; tsc limpo, 28 arquivos/203 testes passam.
- 2026-12-02 LOTE 6 `modes-theme-components` aplicado (28 movimentos, 112 literais em 28 arquivos): template `theme/${base}.json` de `theme-style` corrigido à mão; tsc limpo, 28 arquivos/152 testes passam.
- 2026-12-02 LOTE 7 `low-level-dirs` aplicado (34 movimentos, 52 literais em 32 arquivos; 3 MENTIONS em `.leak-allow` com caminho completo): `.js` do `vi.mock` de image-resize-callers foi reescrito pela ferramenta; tsc limpo, 34 arquivos/265 testes passam (1 pulado).
- 2026-12-02 LOTE 8 `examples` aplicado (4 movimentos): tsc limpo, 4 arquivos/119 testes passam. LOTE 9 `statusline` aplicado (5 movimentos para `test/resources/statusline/`; mesma profundidade, os imports relativos não mudam): strings de `package.json` (scripts.test) e `vitest.config.ts` (exclude) e os 4 comentários `// Run:` atualizados. `node --test` antes: 64 pass/0 fail; depois: 64 pass/0 fail. Faltam: `after`+`compare`, verificações finais (biome, check-ts-relative-imports, check-path-fragments, estrutura), relatório final.
- 2026-12-02 FIM: `after` rodado (186 arquivos, 1164 passaram, 0 falharam, 32 pulados) e `compare`: 0 differences. tsc, check-ts-relative-imports, biome e check-path-fragments limpos; `node --test` 64/64 antes e depois. Relatório completo; status complete, sobram só os 11 arquivos de outra lane.

## Árvore alvo (diretórios criados por esta lane)

Para as outras lanes: estes são os destinos dos arquivos de `src/modes`, `src/cli`, dos diretórios de baixo nível e dos entry points.
Diretórios que não estão aqui (`core/`, `extensions/`, `suite/`) não são desta lane.

```text
test/
  session-builders/            suporte: monta AgentSession, registro de modelos em memória e harness faux (4)
  vitest-environment/          suporte: controle do ambiente offline do Vitest (allowNetwork) e teste do scrub de proxy (2)
  manual-probes/               scripts de execução manual (não são testes, nenhum teste os usa) (4)
  config/                      src/config.ts: caminhos, marca, versão, worker do codemode (4)
  migrations/                  src/migrations.ts: migrações de config e de keybindings na inicialização (2)
  entry-points/                módulos da raiz de src/ que não são config nem migrations: main.ts, index.ts, bin (2)
    spawned-cli/               testes que iniciam src/cli.ts como processo filho (7)
  cli/                         src/cli/
    args/                      flags da CLI (2)
    auth/                      subcomandos `nycode auth ...` (4)
    startup-tui/               telas TUI antes da sessão (3)
  modes/                       src/modes/ (print-mode, structured-output; json-event)
    acp/                       modo ACP (1)
    rpc/                       modo RPC: jsonl, frame-limit, warm-client
      rpc-client/              RpcClient (6)
    interactive/               modo interativo (chat-viewport, editor externo, catálogo/busca de modelos, tui)
      interactive-mode/        a classe InteractiveMode, agrupada por comportamento
        sessions/              troca de sessão: clone, import, retomar, árvore
        input/                 entrada: colar, clipboard, suspender, primeira entrada
        status-and-notices/    avisos e diagnósticos mostrados ao usuário
        runtime-events/        eventos de execução: compactação, diálogos de extensão, bash concorrente
      mode-actions/  notices/  resume-divider/  send-now/  session-sharing/  ui-controls/  (espelham src)
      theme/                   tema (7)
      components/              messages/ tool-output/ widgets/ input-area/ extension-dialogs/ login/ model-selectors/
                               settings/ startup-dialogs/ easter-eggs/ (espelham src/modes/interactive/components/)
  text/  clipboard/  image/ (+ resize/)  syntax-highlight/  process/  fs/  git/  bun/  terminal/  management-http/
  self-update/                 espelham os diretórios de src/ de mesmo nome
  scripts/                     testes de packages/coding-agent/scripts/ (2)
  docs/                        teste de packages/coding-agent/docs/ (1)
  examples/                    testes de packages/coding-agent/examples/ (espelha extensions/<grupo>/ e a raiz)
  resources/statusline/        testes `node --test` de resources/statusline/*.mjs (5)
  fixtures/                    dados e scripts carregados por caminho pelos testes das três lanes: NÃO se mexe nesta unidade
```

Decisões de nome (por quê):

- `session-builders/`: os três arquivos montam o que um teste de sessão precisa (sessão, registro de modelos em memória,
  harness com provedor faux). O harness faux antigo (`test-harness.ts`) fica ao lado: só o usa o próprio autoteste e
  `agent-session-queued-images.test.ts`; o harness novo continua em `suite/harness.ts`.
- `vitest-environment/`: `allowNetwork()` desfaz o `NYCODE_OFFLINE=1` que `vitest.config.ts` impõe; o teste de
  `scrubAmbientTestProxyEnv` (de `vitest.base.ts`) é o outro dono desse mesmo ambiente.
- Entry points: `config.ts` e `migrations.ts` ganharam diretório próprio com o nome do módulo; `main.ts`, `index.ts` e o `bin`
  do pacote vão em `entry-points/`; os cinco testes que iniciam `src/cli.ts` como processo filho (o ponto de entrada que
  chamam) ficam em `entry-points/spawned-cli/`, nem em `cli/` (que espelha `src/cli/`) nem em `modes/rpc/` (a entrada deles
  é o binário). `deleted-cwd` e `credential-print` (que chamam `main()` em processo) seguem o módulo que afirmam.
- `modes/interactive/interactive-mode/`: o arquivo `interactive-mode.ts` tem 23 testes; o diretório leva o nome do arquivo e
  os 4 subdiretórios, o comportamento. O prefixo `interactive-mode-` sai dos nomes (o diretório já diz).
- `manual-probes/`: scripts que ninguém importa (ver "Achados").

## Arquivos de outra lane

`arquivo (atual) | destino proposto | por quê`. Todos continuam na raiz de `test/` até a orquestração.

| arquivo | destino proposto | por quê |
|---|---|---|
| `agent-session-queued-images.test.ts` | `test/core/agent-session/` | testa `AgentSession` (imports só do harness faux) |
| `agent-session-tree-navigation.test.ts` | `test/core/agent-session/` | testa `AgentSession` |
| `branch-summary-extensions.test.ts` | `test/core/compaction/` (resumo de ramo) | hooks de extensão do resumo de ramo, via `suite/harness.ts` |
| `session-flush-run-end.test.ts` | `test/core/agent-session/` ou `core/session/` | flush de sessão no fim da execução (K02) |
| `export-html-cost.test.ts` | `test/core/export-html/` | avalia `src/core/export-html/template.js` |
| `model-catalog-protocol.test.ts` | `test/core/models/` | roda `ModelRuntime` contra `scripts/model-catalog-protocol.ts` |
| `remote-catalog-provider.test.ts` | `test/core/providers/` | testa `core/providers/remote-catalog-provider.ts` |
| `prompt-templates.test.ts` | `test/core/prompts/` | testa `core/prompts/prompt-templates.ts` |
| `output-accumulator.test.ts` | `test/core/tools/shell/` | testa `core/tools/shell/output-accumulator.ts` |
| `powershell-tool.test.ts` | `test/core/tools/shell/` | testa `core/tools/shell/powershell.ts` |
| `codemode-renderer.test.ts` | `test/extensions/codemode/` | testa `extensions/codemode/renderer.ts` |

Previsão para arquivos que NÃO estão na minha lista mas cujo destino é desta lane (a lane dona os relata; estes são os
diretórios existentes ou previstos): `interactive-mode-{bash-concurrency,extension-changelog,import-command,
import-missing-cwd,resume-missing-cwd,status}.test.ts` -> `modes/interactive/interactive-mode/{runtime-events,
status-and-notices,sessions}/` (sem o prefixo); `program-status-reporter.test.ts` -> `modes/interactive/`;
`session-selector-*.test.ts`, `tree-selector.test.ts` -> `modes/interactive/components/session-selectors/`;
`config-selector.test.ts` -> `modes/interactive/components/settings/`; `custom-editor-keybindings.test.ts`,
`footer-*.test.ts` -> `modes/interactive/components/input-area/`; `tool-execution-component.test.ts` ->
`modes/interactive/components/tool-output/`; `mermaid.test.ts` -> `modes/interactive/components/markdown/` (ou `core/mermaid`,
conforme o import); `rpc-prompt-response-semantics.test.ts` -> `modes/rpc/`; `main-startup-model-fallback.test.ts` ->
`entry-points/`; `cli-governance.test.ts` -> `cli/`; `test/cli/from-pr.test.ts` -> `cli/`; `examples-*.test.ts`,
`input-transform-streaming-example.test.ts`, `jev-router-example.test.ts`, `tool-renderer-examples.test.ts`,
`compaction-extensions-example.test.ts` -> `examples/extensions/<grupo>/`.

## Achados

- Manuais sem uso: `rpc-example.ts` (cliente RPC interativo; `node test/manual-probes/rpc-example.ts`),
  `sdk-codex-cache-probe-tool-loop.ts` (sonda manual de cache do Codex pelo SDK; `node test/manual-probes/...`),
  `streaming-render-debug.ts` e `test-theme-colors.ts` (renomeado `theme-colors-cli.ts`; ambos com
  `node --import ./src/experimental/source-resolver.ts test/manual-probes/<arquivo>`). Nenhum teste importa nenhum deles. Foram
  para `manual-probes/` em vez de ficar ao lado do código que exercitam porque não são testes. Achado para a fase 2: `rpc-example.ts`
  carrega `dist/cli.js`, que o `package.json` não declara (o bin é `dist/bundle/cli.js`): provavelmente quebrado.
- `utilities.ts` (agora `session-builders/session-builders.ts`) mistura credenciais de provedor real (`API_KEY`,
  `resolveApiKey`, `hasAuthForProvider`, `getRealAuthStorage`) com construtores de sessão e mensagens: a fase 2 divide.
- `truncate-to-width.test.ts` testa `truncateToWidth`/`visibleWidth` de `@nycode/tui`, não código deste pacote. Foi para
  `test/text/` só para sair da raiz; o lugar certo é `packages/tui/test` (fora do escopo desta unidade).

## Ripples fora do escopo

Formato `path | texto antigo | texto novo | por quê`. P = `packages/coding-agent`. A: ripples com texto exato (padrão, nome ou
comando). B: menções por caminho completo (a ferramenta do orquestrador reescreve; só contadas).

A:

| path | antigo | novo | por quê |
|---|---|---|---|
| `AGENTS.md:62` | `` `test/test-network-env.ts` `` | `` `test/vitest-environment/allow-network.ts` `` | frase da regra de testes offline (`allowNetwork()`) |
| `AGENTS.md:69` | `` `test/harness/statusline/*.test.mjs` `` | `` `test/resources/statusline/*.test.mjs` `` | testes `node:test` fora do Vitest |
| `P/test/suite/README.md:10` | `` `test/test-harness.ts` `` | `` `test/session-builders/faux-session-harness.ts` `` | aviso sobre o harness legado (arquivo da lane da suíte) |
| `knip.json:97` | `"test/harness/statusline/*.test.mjs",` | `"test/resources/statusline/*.test.mjs",` | entrada do knip do workspace `packages/coding-agent` (glob) |
| `scripts/fork/post.sh:4` | `packages/coding-agent/test/config.test.ts` | `packages/coding-agent/test/config/config.test.ts` | alvo de um `sed -i` pós-sync: com o caminho velho o `sed` falha por arquivo inexistente (não é só texto) |
| `scripts/fork/post.sh:8` | `packages/coding-agent/test/changelog.test.ts` | `packages/coding-agent/test/self-update/changelog.test.ts` | idem, segundo `sed -i` |
| `P/resources/statusline/claude-hud-nycode-transcript.mjs:4` | `test/harness/statusline/claude-hud-nycode-transcript.test.mjs` | `test/resources/statusline/claude-hud-nycode-transcript.test.mjs` | comentário de código fora da minha subárvore |
| `scripts/ci/lint/structure_changed.py:31` | `"packages/coding-agent/test/harness/",` em `OWN_PREFIXES` | acrescentar os diretórios novos de testes criados pelo nycode, a critério do orquestrador (`test/modes/`, `test/cli/`, `test/entry-points/`, `test/session-builders/`, `test/vitest-environment/`, `test/resources/`...) | a lista de "arquivos criados pelo nycode" perde os testes que saíram de `test/harness/` (acp, modes, statusline) |

B (caminho completo, só contadas): `scripts/fork/seams.txt` 5 linhas (21 K14 `cli-brand`; 24 K17 `harness/modes/avisos/hooks`; 26 K19
`ui-controls`; 27 K20 `retomada`; 29 K22 `send-now`), `.leak-allow` 3 linhas (118 `changelog`, 127 `paths`, 129 `version-check`),
`docs/perf/render-leveza-2026-11-24.md` 3 linhas e `docs/harness/pi-terminal-sota-2026-11-13.md:86` (nomes de teste em prosa).
Sem hits em `.gitleaks.toml`, `residuo-allow.txt`, `criterio2-allow.txt`, `docs/bench/coverage-map.json`, `bench/classify/affects.py`
(`packages/*/test/*` com `*` atravessando `/`: continua cobrindo). MENTIONS por lote (contagem impressa pela ferramenta; docs
históricos, `docs/audits`, `docs/migration`, `.leak-allow`, `seams.txt` e `large-session.jsonl`, que é dado): support 26, entry-config 23, cli 17,
modes-rpc-acp 17, modes-interactive-mode 61, modes-theme-components 54, low-level-dirs 61, examples 1, statusline 11.

Para os arquivos de outras lanes que importam os suportes: a ferramenta já reescreveu os imports (117 literais em 72 arquivos no
lote `support`). Cada lane roda `biome check --write` na sua subárvore para reordenar imports; arquivos que ainda estão na raiz de
`test/` serão formatados por quem os mover.

## Testes

- Baseline (`~/.local/state/nycode-epic/test-layout/L05E-before.tsv`, antes do primeiro movimento) e depois (`L05E-after.tsv`):
  - `L05E-before.tsv: 186 files, tests passed 1164, failed 0, skipped 32` / `files by status {'passed': 147, 'not-run': 39}`
  - `L05E-after.tsv: 186 files, tests passed 1164, failed 0, skipped 32` / `files by status {'passed': 147, 'not-run': 39}`
  - `vitest-file-results.py compare L05E-before.tsv L05E-after.tsv`: **0 differences** (exit 0).
- Falhas que já existiam: nenhuma (0 arquivos com falha no baseline).
- Testes instáveis: nenhum observado (o `after` repetiu as contagens de cada arquivo do `before`).
- `node --test` dos 5 `.mjs` de statusline (`node --test "test/harness/statusline/*.test.mjs"` antes, `"test/resources/statusline/*.test.mjs"`
  depois, ambiente limpo): antes `tests 64, pass 64, fail 0`; depois `tests 64, pass 64, fail 0`. `vitest --run test/resources` depois:
  "No test files found" (o `exclude` novo funciona).
- Os 39 `not-run`: 26 fixtures, 8 arquivos de suporte e probes, 5 `.mjs` do `node --test`.
- tsc plano (do raiz, filtrado a `packages/coding-agent/`) depois de cada lote e no fim: nenhuma linha. `node scripts/check-ts-relative-imports.mjs`:
  exit 0. `biome check` nos diretórios novos e em `vitest.config.ts`: limpo (145 arquivos). `check-path-fragments.py` nos mesmos
  diretórios: `0 path fragments named something at a base tree and name nothing now`.

## Estrutura

- Antes: a raiz de `test/` tinha 362 arquivos de código (limite 7); desta lane, 145 na raiz (incluindo os 8 suportes), mais `modes/` (3),
  `harness/modes|acp|statusline` (11), `utils/` (1).
- Depois, nesta subárvore: nenhum diretório com mais de 7 arquivos diretos (maiores: `modes/interactive/theme` 7 e
  `entry-points/spawned-cli` 7); `harness/acp`, `harness/modes`, `harness/statusline` e `utils` não existem mais. A raiz de `test/`
  ainda tem 118 arquivos de código: são das lanes L05C/L05D (mais os 11 de "Arquivos de outra lane" que a orquestração coloca); desta lane
  não resta nenhum arquivo na raiz fora desses 11. `structure.py`: única linha `over-7-code-files` com `packages/coding-agent/test` é a raiz (118).
- Acima de 800 linhas nesta subárvore (entrada da fase 2): `cli/args/args.test.ts` 875.

## Mapa de movimentos e renomeações

Completo e legível por máquina em `layout-maps/L05E-<lote>.tsv` (148 movimentos em 9 lotes; os mesmos estão abaixo, caminhos relativos a `packages/coding-agent/test/`). Ficam onde estão: as 26 fixtures (`test/fixtures/**`, tarefa explícita do brief), `modes/structured-output-and-verbatim.test.ts` (já no destino) e os 11 arquivos de "Arquivos de outra lane".

```text
# lote support
utilities.ts -> session-builders/session-builders.ts
model-runtime-test-utils.ts -> session-builders/in-memory-model-registry.ts
test-harness.ts -> session-builders/faux-session-harness.ts
test-harness.test.ts -> session-builders/faux-session-harness.test.ts
test-network-env.ts -> vitest-environment/allow-network.ts
vitest-proxy-scrub.test.ts -> vitest-environment/vitest-proxy-scrub.test.ts
rpc-example.ts -> manual-probes/rpc-example.ts
sdk-codex-cache-probe-tool-loop.ts -> manual-probes/sdk-codex-cache-probe-tool-loop.ts
streaming-render-debug.ts -> manual-probes/streaming-render-debug.ts
test-theme-colors.ts -> manual-probes/theme-colors-cli.ts
# lote entry-config
config.test.ts -> config/config.test.ts
app-title.test.ts -> config/app-title.test.ts
codemode-worker-config.test.ts -> config/codemode-worker-config.test.ts
agent-dir-isolation.test.ts -> config/agent-dir-isolation.test.ts
config-value-migration.test.ts -> migrations/config-value-migration.test.ts
keybindings-migration.test.ts -> migrations/keybindings-migration.test.ts
deleted-cwd.test.ts -> entry-points/deleted-cwd.test.ts
package-distribution.test.ts -> entry-points/package-distribution.test.ts
cli-brand.test.ts -> entry-points/spawned-cli/cli-brand.test.ts
model-fallback-diagnostic.test.ts -> entry-points/spawned-cli/model-fallback-diagnostic.test.ts
model-scope-session-replacement.test.ts -> entry-points/spawned-cli/model-scope-session-replacement.test.ts
rpc-replacement-diagnostics.test.ts -> entry-points/spawned-cli/rpc-replacement-diagnostics.test.ts
session-file-invalid.test.ts -> entry-points/spawned-cli/session-file-invalid.test.ts
startup-session-name.test.ts -> entry-points/spawned-cli/startup-session-name.test.ts
stdout-cleanliness.test.ts -> entry-points/spawned-cli/stdout-cleanliness.test.ts
references.test.ts -> scripts/generate-references.test.ts
migrate-sessions-script.test.ts -> scripts/migrate-sessions.test.ts
documentation.test.ts -> docs/documentation.test.ts
# lote cli
args.test.ts -> cli/args/args.test.ts
max-thinking.test.ts -> cli/args/max-thinking.test.ts
auth-check.test.ts -> cli/auth/auth-check.test.ts
auth-login.test.ts -> cli/auth/auth-login.test.ts
auth-terminal.test.ts -> cli/auth/auth-terminal.test.ts
credential-print.test.ts -> cli/auth/credential-print.test.ts
first-time-setup.test.ts -> cli/startup-tui/first-time-setup.test.ts
first-time-setup-fork.test.ts -> cli/startup-tui/first-time-setup-fork.test.ts
config-selector-keybindings.test.ts -> cli/startup-tui/config-selector-keybindings.test.ts
initial-message.test.ts -> cli/initial-message.test.ts
# lote modes-rpc-acp
modes/rpc-bidirectional.test.ts -> modes/rpc/rpc-client/bidirectional-protocol.test.ts
modes/rpc-warm-client.test.ts -> modes/rpc/warm-client.test.ts
rpc-client-clear-queue.test.ts -> modes/rpc/rpc-client/clear-queue.test.ts
rpc-client-clone.test.ts -> modes/rpc/rpc-client/clone.test.ts
rpc-client-process-exit.test.ts -> modes/rpc/rpc-client/process-exit.test.ts
rpc-client-prompt-and-wait.test.ts -> modes/rpc/rpc-client/prompt-and-wait.test.ts
rpc.test.ts -> modes/rpc/rpc-client/rewind-files.test.ts
rpc-frame-limit.test.ts -> modes/rpc/frame-limit.test.ts
rpc-jsonl.test.ts -> modes/rpc/jsonl.test.ts
print-mode.test.ts -> modes/print-mode.test.ts
harness/acp/acp-permissions.test.ts -> modes/acp/acp-permissions.test.ts
# lote modes-interactive-mode
interactive-mode-clone-command.test.ts -> modes/interactive/interactive-mode/sessions/clone-command.test.ts
format-resume-command.test.ts -> modes/interactive/interactive-mode/sessions/format-resume-command.test.ts
interactive-mode-tree-navigation.test.ts -> modes/interactive/interactive-mode/sessions/tree-navigation.test.ts
interactive-mode-paste.test.ts -> modes/interactive/interactive-mode/input/paste.test.ts
clipboard-paste-file-paths.test.ts -> modes/interactive/interactive-mode/input/clipboard-paste-file-paths.test.ts
clipboard-image-native-errors.test.ts -> modes/interactive/interactive-mode/input/clipboard-image-native-errors.test.ts
tui-input-hygiene.test.ts -> modes/interactive/interactive-mode/input/tui-input-hygiene.test.ts
interactive-mode-suspend.test.ts -> modes/interactive/interactive-mode/input/suspend.test.ts
interactive-mode-startup-input.test.ts -> modes/interactive/interactive-mode/input/startup-input.test.ts
interactive-mode-anthropic-warning.test.ts -> modes/interactive/interactive-mode/status-and-notices/anthropic-warning.test.ts
interactive-mode-bug-report-hint.test.ts -> modes/interactive/interactive-mode/status-and-notices/bug-report-hint.test.ts
interactive-mode-model-scope.test.ts -> modes/interactive/interactive-mode/status-and-notices/model-scope.test.ts
interactive-mode-assistant-diagnostics.test.ts -> modes/interactive/interactive-mode/status-and-notices/assistant-diagnostics.test.ts
interactive-mode-retry-escape.test.ts -> modes/interactive/interactive-mode/status-and-notices/retry-escape.test.ts
interactive-mode-compaction.test.ts -> modes/interactive/interactive-mode/runtime-events/compaction-events.test.ts
interactive-mode-extension-dialogs.test.ts -> modes/interactive/interactive-mode/runtime-events/extension-dialogs.test.ts
interactive-tui.test.ts -> modes/interactive/interactive-tui.test.ts
chat-viewport.test.ts -> modes/interactive/chat-viewport.test.ts
external-editor.test.ts -> modes/interactive/external-editor.test.ts
model-catalog-refresh.test.ts -> modes/interactive/model-catalog-refresh.test.ts
model-search.test.ts -> modes/interactive/model-search.test.ts
idle-gc.test.ts -> modes/interactive/mode-actions/idle-gc.test.ts
session-share.test.ts -> modes/interactive/session-sharing/session-share.test.ts
harness/modes/avisos/hooks.test.ts -> modes/interactive/notices/hooks.test.ts
harness/modes/avisos/runtime.test.ts -> modes/interactive/notices/runtime.test.ts
harness/modes/retomada/index.test.ts -> modes/interactive/resume-divider/index.test.ts
harness/modes/send-now/index.test.ts -> modes/interactive/send-now/index.test.ts
harness/modes/ui-controls/index.test.ts -> modes/interactive/ui-controls/index.test.ts
# lote modes-theme-components
scrollbar-theme.test.ts -> modes/interactive/theme/scrollbar-theme.test.ts
system-theme.test.ts -> modes/interactive/theme/system-theme.test.ts
theme-controller.test.ts -> modes/interactive/theme/theme-controller.test.ts
theme-detection.test.ts -> modes/interactive/theme/theme-detection.test.ts
theme-export.test.ts -> modes/interactive/theme/theme-export.test.ts
theme-picker.test.ts -> modes/interactive/theme/theme-picker.test.ts
theme-style.test.ts -> modes/interactive/theme/theme-style.test.ts
assistant-message.test.ts -> modes/interactive/components/messages/assistant-message.test.ts
user-message.test.ts -> modes/interactive/components/messages/user-message.test.ts
collapsible-message-components.test.ts -> modes/interactive/components/messages/collapsible-message-components.test.ts
bash-execution-width.test.ts -> modes/interactive/components/tool-output/bash-execution-width.test.ts
diff.test.ts -> modes/interactive/components/tool-output/diff.test.ts
output-pad.test.ts -> modes/interactive/components/tool-output/output-pad.test.ts
code-highlighter.test.ts -> modes/interactive/components/tool-output/code-highlighter.test.ts
themed-text.test.ts -> modes/interactive/components/widgets/themed-text.test.ts
status-indicator.test.ts -> modes/interactive/components/input-area/status-indicator.test.ts
extension-selector.test.ts -> modes/interactive/components/extension-dialogs/extension-selector.test.ts
login-dialog-device-code.test.ts -> modes/interactive/components/login/login-dialog-device-code.test.ts
oauth-selector.test.ts -> modes/interactive/components/login/oauth-selector.test.ts
auth-url-copy.test.ts -> modes/interactive/components/login/auth-url-copy.test.ts
model-selector.test.ts -> modes/interactive/components/model-selectors/model-selector.test.ts
scoped-models-selector.test.ts -> modes/interactive/components/model-selectors/scoped-models-selector.test.ts
thinking-selector.test.ts -> modes/interactive/components/model-selectors/thinking-selector.test.ts
settings-selector.test.ts -> modes/interactive/components/settings/settings-selector.test.ts
settings-submenu.test.ts -> modes/interactive/components/settings/settings-submenu.test.ts
trust-selector.test.ts -> modes/interactive/components/startup-dialogs/trust-selector.test.ts
armin.test.ts -> modes/interactive/components/easter-eggs/armin.test.ts
earendil-announcement.test.ts -> modes/interactive/components/easter-eggs/earendil-announcement.test.ts
# lote low-level-dirs
ansi-utils.test.ts -> text/ansi.test.ts
frontmatter.test.ts -> text/frontmatter.test.ts
sanitize-invisible.test.ts -> text/sanitize-invisible.test.ts
truncate-to-width.test.ts -> text/truncate-to-width.test.ts
clipboard-command.test.ts -> clipboard/clipboard-command.test.ts
clipboard-image-bmp-conversion.test.ts -> clipboard/clipboard-image-bmp-conversion.test.ts
clipboard-image.test.ts -> clipboard/clipboard-image.test.ts
clipboard.test.ts -> clipboard/clipboard.test.ts
exif-orientation.test.ts -> image/exif-orientation.test.ts
image-pixel-limit.test.ts -> image/image-pixel-limit.test.ts
image-process.test.ts -> image/image-process.test.ts
image-processing.test.ts -> image/convert-to-png-and-resize.test.ts
tool-result-images.test.ts -> image/tool-result-images.test.ts
image-resize-callers.test.ts -> image/resize/image-resize-callers.test.ts
image-resize-worker-teardown.test.ts -> image/resize/image-resize-worker-teardown.test.ts
syntax-highlight.test.ts -> syntax-highlight/syntax-highlight.test.ts
syntax-highlight-on-demand.test.ts -> syntax-highlight/syntax-highlight-on-demand.test.ts
highlight-limits.test.ts -> syntax-highlight/highlight-limits.test.ts
shell-env-filter.test.ts -> process/shell-env-filter.test.ts
shell-kill-process-tree.test.ts -> process/shell-kill-process-tree.test.ts
shell-path-exists.test.ts -> process/shell-path-exists.test.ts
powershell-config.test.ts -> process/powershell-config.test.ts
windows-shell-config.test.ts -> process/windows-shell-config.test.ts
utils/cgroup-memory.test.ts -> process/cgroup-memory.test.ts
paths.test.ts -> fs/paths.test.ts
git-ssh-url.test.ts -> git/git-ssh-url.test.ts
restore-sandbox-env.test.ts -> bun/restore-sandbox-env.test.ts
flush-stdout.test.ts -> terminal/flush-stdout.test.ts
terminal-question.test.ts -> terminal/terminal-question.test.ts
management-http.test.ts -> management-http/fetch-with-retry.test.ts
nycode-user-agent.test.ts -> management-http/nycode-user-agent.test.ts
version-check.test.ts -> management-http/version-check.test.ts
tools-manager.test.ts -> management-http/tools-manager.test.ts
changelog.test.ts -> self-update/changelog.test.ts
# lote examples
plan-mode-utils.test.ts -> examples/extensions/agent-workflows/plan-mode/utils.test.ts
examples-plan-mode-utils.test.ts -> examples/extensions/agent-workflows/plan-mode/utils-hardening.test.ts
examples-sanitize.test.ts -> examples/extensions/terminal-sanitization.test.ts
examples-rpc-extension-ui.test.ts -> examples/rpc-extension-ui.test.ts
# lote statusline
harness/statusline/calm-statusline.test.mjs -> resources/statusline/calm-statusline.test.mjs
harness/statusline/claude-hud-nycode-transcript.test.mjs -> resources/statusline/claude-hud-nycode-transcript.test.mjs
harness/statusline/claude-hud-provider.test.mjs -> resources/statusline/claude-hud-provider.test.mjs
harness/statusline/claude-hud-statusline.test.mjs -> resources/statusline/claude-hud-statusline.test.mjs
harness/statusline/claude-hud-usage.test.mjs -> resources/statusline/claude-hud-usage.test.mjs
```

Renomeações (36, além de mudar de diretório; as demais movem sem trocar o nome):

| de | para | por quê |
|---|---|---|
| `utilities.ts` | `session-builders/session-builders.ts` | o nome antigo era catch-all; o arquivo constrói sessões e mensagens de teste |
| `model-runtime-test-utils.ts` | `session-builders/in-memory-model-registry.ts` | diz o que cria (registro de modelos em memória) |
| `test-harness.ts` | `session-builders/faux-session-harness.ts` | distingue do `suite/harness.ts` (o harness novo) |
| `test-harness.test.ts` | `session-builders/faux-session-harness.test.ts` | segue o arquivo testado |
| `test-network-env.ts` | `vitest-environment/allow-network.ts` | nome da função que exporta (`allowNetwork`) |
| `test-theme-colors.ts` | `manual-probes/theme-colors-cli.ts` | é um CLI manual, não um teste |
| `references.test.ts` | `scripts/generate-references.test.ts` | espelha `scripts/generate-references.ts` |
| `migrate-sessions-script.test.ts` | `scripts/migrate-sessions.test.ts` | espelha `scripts/migrate-sessions.sh` |
| `modes/rpc-bidirectional.test.ts` | `modes/rpc/rpc-client/bidirectional-protocol.test.ts` | vai para o diretório do `RpcClient` |
| `modes/rpc-warm-client.test.ts` | `modes/rpc/warm-client.test.ts` | o prefixo `rpc-` sai (o diretório `modes/rpc/` diz) |
| `rpc-client-clear-queue.test.ts` | `modes/rpc/rpc-client/clear-queue.test.ts` | o prefixo `rpc-client-` sai (o diretório `rpc-client/` diz) |
| `rpc-client-clone.test.ts` | `modes/rpc/rpc-client/clone.test.ts` | o prefixo `rpc-client-` sai (o diretório `rpc-client/` diz) |
| `rpc-client-process-exit.test.ts` | `modes/rpc/rpc-client/process-exit.test.ts` | o prefixo `rpc-client-` sai (o diretório `rpc-client/` diz) |
| `rpc-client-prompt-and-wait.test.ts` | `modes/rpc/rpc-client/prompt-and-wait.test.ts` | o prefixo `rpc-client-` sai (o diretório `rpc-client/` diz) |
| `rpc.test.ts` | `modes/rpc/rpc-client/rewind-files.test.ts` | afirma só `rewind_files` do `RpcClient` |
| `rpc-frame-limit.test.ts` | `modes/rpc/frame-limit.test.ts` | prefixo `rpc-` sai (diretório `modes/rpc/`) |
| `rpc-jsonl.test.ts` | `modes/rpc/jsonl.test.ts` | prefixo `rpc-` sai (diretório `modes/rpc/`) |
| `interactive-mode-clone-command.test.ts` | `modes/interactive/interactive-mode/sessions/clone-command.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-tree-navigation.test.ts` | `modes/interactive/interactive-mode/sessions/tree-navigation.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-paste.test.ts` | `modes/interactive/interactive-mode/input/paste.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-suspend.test.ts` | `modes/interactive/interactive-mode/input/suspend.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-startup-input.test.ts` | `modes/interactive/interactive-mode/input/startup-input.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-anthropic-warning.test.ts` | `modes/interactive/interactive-mode/status-and-notices/anthropic-warning.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-bug-report-hint.test.ts` | `modes/interactive/interactive-mode/status-and-notices/bug-report-hint.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-model-scope.test.ts` | `modes/interactive/interactive-mode/status-and-notices/model-scope.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-assistant-diagnostics.test.ts` | `modes/interactive/interactive-mode/status-and-notices/assistant-diagnostics.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-retry-escape.test.ts` | `modes/interactive/interactive-mode/status-and-notices/retry-escape.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `interactive-mode-compaction.test.ts` | `modes/interactive/interactive-mode/runtime-events/compaction-events.test.ts` | o prefixo sai (o diretório diz); `-events` diz o que afirma |
| `interactive-mode-extension-dialogs.test.ts` | `modes/interactive/interactive-mode/runtime-events/extension-dialogs.test.ts` | o prefixo `interactive-mode-` sai (o diretório `interactive-mode/` diz) |
| `ansi-utils.test.ts` | `text/ansi.test.ts` | espelha `src/text/ansi.ts` (o sufixo `-utils` era vago) |
| `image-processing.test.ts` | `image/convert-to-png-and-resize.test.ts` | o nome colidia com `image-process.test.ts`; testa `convertToPng` e `resizeImage` |
| `management-http.test.ts` | `management-http/fetch-with-retry.test.ts` | espelha `management-http/fetch-with-retry.ts` (renomeado pela L03A) |
| `plan-mode-utils.test.ts` | `examples/extensions/agent-workflows/plan-mode/utils.test.ts` | espelha `examples/.../plan-mode/utils.ts` |
| `examples-plan-mode-utils.test.ts` | `examples/extensions/agent-workflows/plan-mode/utils-hardening.test.ts` | segundo teste do mesmo arquivo; nomeado pelo que afirma (endurecimento de `isSafeCommand`) |
| `examples-sanitize.test.ts` | `examples/extensions/terminal-sanitization.test.ts` | afirma a sanitização de terminal dos exemplos de extensão, não um exemplo só |
| `examples-rpc-extension-ui.test.ts` | `examples/rpc-extension-ui.test.ts` | espelha `examples/rpc-extension-ui.ts` |

## O que não foi feito e por quê

- Os 11 arquivos de "Arquivos de outra lane" continuam na raiz de `test/`: o destino está em `core/` ou `extensions/`, fora da minha subárvore.
- As fixtures (`test/fixtures/**`) não mudam, como manda o brief; `flush-stdout-exit.ts`, `fake-external-editor.mjs` e `subagent-child.mjs`
  são fixtures de código mas o brief as mantém no lugar (os testes das três lanes as carregam por caminho).
- `truncate-to-width.test.ts` testa `@nycode/tui` (ver Achados): movido só para sair da raiz.
- Os ripples da seção própria não foram aplicados (fora da minha posse); `scripts/fork/post.sh:4,8` é o único que quebra comportamento
  (`sed -i` sobre arquivo inexistente) se o orquestrador não o aplicar.
- Nenhum teste foi dividido, renomeado em título ou alterado em asserção: as únicas edições de conteúdo foram especificadores de import
  (ferramenta), caminhos calculados a partir do arquivo (`__dirname`, `import.meta`, segmentos `".."`, template com `${...}`) e os comentários
  `// Run:`/`Usage:` que citam o caminho do próprio arquivo.
- A ferramenta reescreveu por engano um literal que não era caminho (`startsWith("../")` em `docs/documentation.test.ts`): revertido; o
  diff de cada lote contra o conteúdo antigo foi conferido linha a linha (`/tmp/l05e-diff.sh`).
