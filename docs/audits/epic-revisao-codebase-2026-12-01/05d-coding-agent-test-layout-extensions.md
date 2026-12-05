# L05D: layout dos testes de `packages/coding-agent/src/extensions` (só movimento)

Lane L05D do épico de revisão. Brief: `~/.local/state/nycode-epic/briefs/coding-agent-test-layout.md` (seção LANE L05D) mais os contratos `contrato-de-layout.md` e `contrato-de-lane.md`.
Lista: `~/.local/state/nycode-epic/briefs/coding-agent-test-layout-L05D.txt` (405 caminhos). Subárvore: `packages/coding-agent/test/extensions/**`.
Mapas de movimento (um por lote): `layout-maps/L05D-<lote>.tsv`. Prefixo do relatório: sem achados (lane de movimento).

## Estado atual

Completo. 12 lotes aplicados (403 movimentos; 2 arquivos ficaram para a L05E). Prova final: 0 differences; gates da subárvore limpos; ripples e partição da fase 2 no relatório.

## Diário

- 2026-12-02 (início): primeira execução, nada da lista tinha sido movido. Relatório criado.
- 2026-12-02: baseline do Vitest gravada (405 arquivos, 3768 passaram, 0 falharam, 2 pulados; 370 `passed`, 35 `not-run`).
- 2026-12-02: inventário lido (imports e títulos de cada arquivo), árvore alvo e mapa completo escritos (403 movimentos em 12 lotes, 2 arquivos para outra lane). Próximo passo: gerar o TSV do lote `01-shared`, `--dry-run`, aplicar, `tsc` filtrado, Vitest dos arquivos movidos.
- 2026-12-02: lote 01-shared aplicado (18 movimentos; MENTIONS 28, todos fora da subárvore). tsc do pacote: 0 erros; Vitest dos 18 arquivos movidos: 18 passaram, 97 testes. Nota: a ferramenta reescreve `vi.mock` e `new URL("../src/...", import.meta.url)` quando o alvo existe; caminhos para alvos que ela não vê (`dist/bundle/cli.js`) ficam para mim.
- 2026-12-02: lote 02-small-extensions aplicado (64 movimentos; MENTIONS 55). Corrigido à mão: `image-open/image-open.test.ts:162` (`../../../../dist/bundle/cli.js` -> `../../../dist/bundle/cli.js`). tsc: 0 erros; Vitest: 61 arquivos / 655 testes passaram. Próximo: lote 03-diagnostics.
- 2026-12-02: lote 03-diagnostics aplicado (12 movimentos; MENTIONS 2). tsc 0 erros; Vitest 12 arquivos / 172 testes passaram.
- 2026-12-02: lote 04-claude-compat aplicado (35 movimentos; MENTIONS 40). Corrigido à mão: `claude-compat/clear.test.ts:202` (`new URL("../../../../../../docs/claude-code-compat.md")` -> 5 níveis; a ferramenta não reescreve caminho para fora de `packages/`). tsc 0 erros; Vitest 33 arquivos / 408 testes passaram.
- 2026-12-02: lote 05-transcript-rendering aplicado (33 movimentos; MENTIONS 0). 5 comentários que citavam `base.ts` passaram a citar `tool-render-fixtures.ts`. tsc 0 erros; Vitest 32 arquivos: 319 testes passaram, 1 pulado (`theme-contrast`, como no baseline).
- 2026-12-02: lote 06-ui aplicado (11 movimentos; MENTIONS 17). tsc 0 erros; Vitest 11 arquivos / 279 testes passaram.
- 2026-12-02: lote 07-devin aplicado (24 movimentos, incluindo 3 JSON; MENTIONS 20). Os caminhos de fixtures (`fixtures/...`, `../fixtures/...`) seguem válidos porque os dados moveram junto. tsc 0 erros; Vitest 20 arquivos / 250 testes passaram.
- 2026-12-02: lote 08-claude-hooks-skills aplicado (32 movimentos, incluindo 9 dados de `claude-hooks/fixtures/`; MENTIONS 1). `internal/core-notes.test.ts` lê `../fixtures` por `import.meta.dirname`: segue válido, os dados moveram junto. tsc 0 erros; Vitest 23 arquivos / 146 testes passaram.
- 2026-12-02: lote 09-plan-todo-goal-question aplicado (40 movimentos; MENTIONS 52). tsc 0 erros; Vitest 37 arquivos / 358 testes passaram.
- 2026-12-02: lote 10-subagent aplicado (69 movimentos; MENTIONS 72 pelo cabeçalho da ferramenta). Corrigido à mão: `subagent/section-nav/native/native-harness.ts:14` (`dist/bundle/cli.js`, 4 -> 5 níveis). tsc 0 erros; Vitest 63 arquivos: 529 testes passaram, 1 pulado (`fleet.test.ts`, como no baseline). Os 2 `fleet-env.ts` homônimos foram separados (`fleet-fixtures/fleet-env.ts` e `fleet-fixtures/fleet-env-restoring-tmpdir.ts`).
- 2026-12-02: lote 11-mcp-codemode-web aplicado (27 movimentos, incluindo `mcp-conformance/` -> `mcp/conformance/`; MENTIONS 30). Corrigido à mão: texto de uso de `conformance/run.ts:276` e 2 linhas do `conformance/README.md` (novo caminho completo). RIPPLE crítico: `package.json` da raiz (script `test:mcp-conformance`) ainda aponta o caminho antigo (a ferramenta não reescreveu). tsc 0 erros; Vitest 23 arquivos / 209 testes passaram; `node .../conformance/run.ts --help` imprime o uso.
- 2026-12-02: lote 12-rest aplicado (38 movimentos, incluindo `lsp/fixtures/fake-server.mjs`; MENTIONS 33). Os caminhos `fixtures/fake-server.mjs` seguem válidos (dados moveram junto). tsc 0 erros; Vitest 35 arquivos / 329 testes passaram (uma linha `fatal: not a git repository` vem de um teste que roda git fora de repositório, inofensiva). Todos os 12 lotes aplicados. Próximo: prova final (run + compare), estrutura, biome, check-ts-relative-imports, check-path-fragments, ripples.
- 2026-12-02: prova final. `vitest-file-results.py run` + `compare`: 405 arquivos, 3768 passaram, 0 falharam, 2 pulados, `0 differences` (duas rodadas: antes e depois do biome e dos comentários). tsc do pacote 0 erros; `check-ts-relative-imports` saída 0; biome limpo; `check-path-fragments`: 3 STALE corrigidos, 0 restantes. Estrutura: 0 `over-7-code-files` na subárvore, 2 `over-800-lines` (pré-existentes). Ripples: 31 entradas na tabela; 379 menções com caminho completo em `docs/` só contadas. Relatório completo.
- 2026-12-02: aviso do orquestrador sobre a ferramenta de movimento. `audit-path-literal-rewrites.py --all --prefix packages/coding-agent/test/extensions`: `2 CHANGED bare; 5 CHANGED anchored; 0 NEW bare; 0 NEW anchored`; li as 7 linhas (todas caminho relativo ao arquivo, alvos existem); nenhuma restaurada. Conferência independente contra o HEAD (inclui os `new URL(...)` que a auditoria não lista): sem literal de dado ou de checagem alterado. Seção 'Literais fora de posição de import' adicionada.

## Regra aplicada

- O teste de `src/extensions/<nome>/<arquivo>.ts` vive em `test/extensions/<nome>/<arquivo>.test.ts`. Um nome de arquivo bom é mantido; renomeio só nome português, número de rodada, metade de arquivo dividido (`-2`, `-core`) e apoio chamado `helpers`/`base`/`support`.
- `test/harness/extensions/<nome>/**` e `test/harness/<recurso>/**` (recurso = uma extensão) vão para `test/extensions/<nome>/**` mantendo a estrutura interna, exceto onde o diretório passaria de 7 arquivos de código ou o nome do diretório era português ou não espelhava a fonte.
- `test/devin/**` vira `test/extensions/devin/**`; `test/mcp-conformance/` vira `test/extensions/mcp/conformance/` (suíte de conformidade, não é Vitest: roda por `npm run test:mcp-conformance`); os 15 arquivos soltos da raiz vão para a extensão que testam.
- Testes de `src/extensions/_shared/**` espelham a árvore de `_shared` em `test/extensions/_shared/<subdiretório>/`.
- Dados que os testes carregam por caminho (`claude-hooks/fixtures/**`, `devin/**/fixtures/**`, `lsp/fixtures/`, `mcp/conformance/baseline.json`) movem junto com os testes.
- Diretórios de suporte já existentes mantêm o papel; `support/` virou `fleet-fixtures/` (nome pelo que fornece). Diretórios que eram agrupamentos vagos (`extended/`, `hardening/`, `roster/`, `ui-display/`, `obs/`) foram dissolvidos por assunto.

## Árvore alvo

Contagem = arquivos de código diretos (limite 7). Dados e README não contam.

- `test/extensions/` (1 arquivos de código diretos): raiz: só o teste do registro de extensões embutidas (`src/extensions/index.ts`)
- `test/extensions/_shared/` (0 arquivos de código diretos): testes de `src/extensions/_shared/`
- `test/extensions/_shared/goal/` (1 arquivos de código diretos): testes de `src/extensions/_shared/goal/`
- `test/extensions/_shared/model/` (2 arquivos de código diretos): testes de `src/extensions/_shared/model/`
- `test/extensions/_shared/patch/` (1 arquivos de código diretos): testes de `src/extensions/_shared/patch/`
- `test/extensions/_shared/project/` (2 arquivos de código diretos): testes de `src/extensions/_shared/project/`
- `test/extensions/_shared/rules/` (1 arquivos de código diretos): testes de `src/extensions/_shared/rules/`
- `test/extensions/_shared/settings/` (7 arquivos de código diretos): testes de `src/extensions/_shared/settings/`
- `test/extensions/_shared/ui/` (2 arquivos de código diretos): testes de `src/extensions/_shared/ui/`
- `test/extensions/_shared/util/` (1 arquivos de código diretos): testes de `src/extensions/_shared/util/`
- `test/extensions/apply-patch/` (3 arquivos de código diretos): testes de `src/extensions/apply-patch/`
- `test/extensions/auto-resume/` (1 arquivos de código diretos): testes de `src/extensions/auto-resume/`
- `test/extensions/bash-main-guard/` (1 arquivos de código diretos): testes de `src/extensions/bash-main-guard/`
- `test/extensions/chat-margin/` (2 arquivos de código diretos): testes de `src/extensions/chat-margin/`
- `test/extensions/claude-commands/` (4 arquivos de código diretos): testes de `src/extensions/claude-commands/`
- `test/extensions/claude-compat/` (4 arquivos de código diretos): testes de `src/extensions/claude-compat/`
- `test/extensions/claude-compat/commands/` (6 arquivos de código diretos): testes de `src/extensions/claude-compat/commands/`
- `test/extensions/claude-compat/directory/` (2 arquivos de código diretos): testes de `src/extensions/claude-compat/directory/`
- `test/extensions/claude-compat/interface/` (4 arquivos de código diretos): testes de `src/extensions/claude-compat/interface/`
- `test/extensions/claude-compat/lifecycle/` (4 arquivos de código diretos): testes de `src/extensions/claude-compat/lifecycle/`
- `test/extensions/claude-compat/permissions/` (3 arquivos de código diretos): testes de `src/extensions/claude-compat/permissions/`
- `test/extensions/claude-compat/runbooks/` (1 arquivos de código diretos): testes de `src/extensions/claude-compat/runbooks/`
- `test/extensions/claude-compat/vim/` (4 arquivos de código diretos): testes de `src/extensions/claude-compat/vim/`
- `test/extensions/claude-hooks/` (7 arquivos de código diretos): testes de `src/extensions/claude-hooks/`
- `test/extensions/claude-hooks/bridge/` (3 arquivos de código diretos): testes de `src/extensions/claude-hooks/bridge/`
- `test/extensions/claude-hooks/defaults/` (1 arquivos de código diretos): hooks padrão registrados pela extensão
- `test/extensions/claude-hooks/fixtures/` (0 arquivos de código diretos): dados: payloads de exemplo de cada evento de hook (carregados pelos testes de hooks)
- `test/extensions/claude-hooks/internal/` (2 arquivos de código diretos): testes de `src/extensions/claude-hooks/internal/`
- `test/extensions/claude-hooks/output/` (1 arquivos de código diretos): saída e decisão de stop dos hooks
- `test/extensions/claude-rules/` (3 arquivos de código diretos): testes de `src/extensions/claude-rules/`
- `test/extensions/claude-skills/` (5 arquivos de código diretos): testes de `src/extensions/claude-skills/`
- `test/extensions/claude-skills/plugins/` (3 arquivos de código diretos): skills vindas de plugins (listagem, comando, abort)
- `test/extensions/code-blocks/` (4 arquivos de código diretos): testes de `src/extensions/code-blocks/`
- `test/extensions/codemode/` (5 arquivos de código diretos): testes de `src/extensions/codemode/`
- `test/extensions/command-palette/` (6 arquivos de código diretos): testes de `src/extensions/command-palette/`
- `test/extensions/commit/` (1 arquivos de código diretos): testes de `src/extensions/commit/`
- `test/extensions/compaction-controls/` (1 arquivos de código diretos): testes de `src/extensions/compaction-controls/`
- `test/extensions/completion-gate/` (1 arquivos de código diretos): testes de `src/extensions/completion-gate/`
- `test/extensions/context-file-imports/` (1 arquivos de código diretos): testes de `src/extensions/context-file-imports/`
- `test/extensions/context-usage/` (1 arquivos de código diretos): testes de `src/extensions/context-usage/`
- `test/extensions/cross-session/` (1 arquivos de código diretos): testes de `src/extensions/cross-session/`
- `test/extensions/dap/` (2 arquivos de código diretos): testes de `src/extensions/dap/`
- `test/extensions/dev-commands/` (2 arquivos de código diretos): testes de `src/extensions/dev-commands/`
- `test/extensions/devin/` (2 arquivos de código diretos): testes de `src/extensions/devin/`
- `test/extensions/devin/auth/` (2 arquivos de código diretos): testes de `src/extensions/devin/auth/`
- `test/extensions/devin/catalog/` (4 arquivos de código diretos): testes de `src/extensions/devin/catalog/`
- `test/extensions/devin/catalog/fixtures/` (0 arquivos de código diretos): dados: catálogos gravados do CLI e do RPC do Devin
- `test/extensions/devin/context/` (1 arquivos de código diretos): testes de `src/extensions/devin/context/`
- `test/extensions/devin/errors/` (1 arquivos de código diretos): testes de `src/extensions/devin/errors/`
- `test/extensions/devin/fixtures/` (0 arquivos de código diretos): dados: contrato do núcleo do Devin
- `test/extensions/devin/fuzz/` (4 arquivos de código diretos): testes de fuzz do decodificador, dos quadros, do parser e do protobuf
- `test/extensions/devin/transport/` (2 arquivos de código diretos): testes de `src/extensions/devin/transport/`
- `test/extensions/devin/wire/` (5 arquivos de código diretos): testes de `src/extensions/devin/wire/`
- `test/extensions/diagnostics/` (7 arquivos de código diretos): testes de `src/extensions/diagnostics/`
- `test/extensions/diagnostics/observability/` (5 arquivos de código diretos): testes de `src/extensions/diagnostics/observability/`
- `test/extensions/docs-pointer/` (1 arquivos de código diretos): testes de `src/extensions/docs-pointer/`
- `test/extensions/effort-sandwich/` (1 arquivos de código diretos): testes de `src/extensions/effort-sandwich/`
- `test/extensions/env-settings/` (3 arquivos de código diretos): testes de `src/extensions/env-settings/`
- `test/extensions/footer/` (1 arquivos de código diretos): testes de `src/extensions/footer/`
- `test/extensions/git-checkpoint/` (7 arquivos de código diretos): testes de `src/extensions/git-checkpoint/`
- `test/extensions/git-checkpoint/rewind/` (2 arquivos de código diretos): rewind de checkpoints sobre árvore e repositório sombra reais
- `test/extensions/goal/` (5 arquivos de código diretos): testes de `src/extensions/goal/`
- `test/extensions/gpt-base-prompt/` (1 arquivos de código diretos): testes de `src/extensions/gpt-base-prompt/`
- `test/extensions/hashline-edit/` (1 arquivos de código diretos): testes de `src/extensions/hashline-edit/`
- `test/extensions/headless-lean/` (1 arquivos de código diretos): testes de `src/extensions/headless-lean/`
- `test/extensions/hook-message-view/` (1 arquivos de código diretos): testes de `src/extensions/hook-message-view/`
- `test/extensions/image-open/` (3 arquivos de código diretos): testes de `src/extensions/image-open/`
- `test/extensions/init/` (1 arquivos de código diretos): testes de `src/extensions/init/`
- `test/extensions/llama/` (1 arquivos de código diretos): testes de `src/extensions/llama/`
- `test/extensions/lsp/` (7 arquivos de código diretos): testes de `src/extensions/lsp/`
- `test/extensions/lsp/fixtures/` (1 arquivos de código diretos): servidor LSP falso (stdio) usado pelos testes
- `test/extensions/lsp/reactive/` (1 arquivos de código diretos): diagnósticos reativos
- `test/extensions/lsp/v2/` (1 arquivos de código diretos): pedidos LSP v2 (rename, code action, hierarquia de chamadas)
- `test/extensions/mcp/` (7 arquivos de código diretos): testes de `src/extensions/mcp/`
- `test/extensions/mcp/cli/` (2 arquivos de código diretos): testes de `src/extensions/mcp/cli/`
- `test/extensions/mcp/conformance/` (2 arquivos de código diretos): suíte de conformidade MCP (script `test:mcp-conformance`, não é Vitest) e seu baseline
- `test/extensions/mcp/runtime/` (4 arquivos de código diretos): testes de `src/extensions/mcp/runtime/`
- `test/extensions/memory/` (5 arquivos de código diretos): testes de `src/extensions/memory/`
- `test/extensions/model-identity/` (1 arquivos de código diretos): testes de `src/extensions/model-identity/`
- `test/extensions/model-lock/` (1 arquivos de código diretos): testes de `src/extensions/model-lock/`
- `test/extensions/monitor/` (1 arquivos de código diretos): testes de `src/extensions/monitor/`
- `test/extensions/notify/` (7 arquivos de código diretos): testes de `src/extensions/notify/`
- `test/extensions/output-styles/` (1 arquivos de código diretos): testes de `src/extensions/output-styles/`
- `test/extensions/plan-gate/` (2 arquivos de código diretos): testes de `src/extensions/plan-gate/`
- `test/extensions/plan-mode/` (2 arquivos de código diretos): testes de `src/extensions/plan-mode/`
- `test/extensions/plan-mode/actions/` (1 arquivos de código diretos): testes de `src/extensions/plan-mode/actions/`
- `test/extensions/plan-mode/framing/` (1 arquivos de código diretos): enquadramento do plano na mensagem ao modelo
- `test/extensions/plan-mode/rules/` (7 arquivos de código diretos): regras do modo plano (estado, cache, interrupção, SOTA)
- `test/extensions/plan-mode/section/` (3 arquivos de código diretos): seção Plan do display (PlanSection) com o painel de subagentes
- `test/extensions/plan-mode/view/` (7 arquivos de código diretos): visões do plano (modal, pronto, abertura, widget de todo)
- `test/extensions/ponytail/` (2 arquivos de código diretos): testes de `src/extensions/ponytail/`
- `test/extensions/prefix-cache-1h/` (1 arquivos de código diretos): testes de `src/extensions/prefix-cache-1h/`
- `test/extensions/process-tree/` (1 arquivos de código diretos): testes de `src/extensions/process-tree/`
- `test/extensions/question/` (6 arquivos de código diretos): testes de `src/extensions/question/`
- `test/extensions/queued-messages/` (1 arquivos de código diretos): testes de `src/extensions/queued-messages/`
- `test/extensions/run/` (3 arquivos de código diretos): testes de `src/extensions/run/`
- `test/extensions/session-title/` (2 arquivos de código diretos): testes de `src/extensions/session-title/`
- `test/extensions/settings-flags/` (1 arquivos de código diretos): testes de `src/extensions/settings-flags/`
- `test/extensions/sheet-dialogs/` (4 arquivos de código diretos): testes de `src/extensions/sheet-dialogs/`
- `test/extensions/status-line/` (4 arquivos de código diretos): testes de `src/extensions/status-line/`
- `test/extensions/sticky-prompt/` (2 arquivos de código diretos): testes de `src/extensions/sticky-prompt/`
- `test/extensions/subagent/` (2 arquivos de código diretos): testes de `src/extensions/subagent/`
- `test/extensions/subagent/core/` (4 arquivos de código diretos): testes de `src/extensions/subagent/core/`
- `test/extensions/subagent/detach/` (2 arquivos de código diretos): envio de runs ao segundo plano
- `test/extensions/subagent/env/` (3 arquivos de código diretos): testes de `src/extensions/subagent/env/`
- `test/extensions/subagent/fleet/` (7 arquivos de código diretos): testes de `src/extensions/subagent/fleet/`
- `test/extensions/subagent/fleet-fixtures/` (4 arquivos de código diretos): suporte dos testes de frota: ambiente temporário, registros e fixtures de UI
- `test/extensions/subagent/fleet-ui/` (7 arquivos de código diretos): testes de `src/extensions/subagent/fleet-ui/`
- `test/extensions/subagent/fleet/sync/` (3 arquivos de código diretos): sincronização, recarga e envio de mensagens da frota
- `test/extensions/subagent/fork/` (1 arquivos de código diretos): testes de `src/extensions/subagent/fork/`
- `test/extensions/subagent/handback/` (2 arquivos de código diretos): testes de `src/extensions/subagent/handback/`
- `test/extensions/subagent/nesting/` (4 arquivos de código diretos): testes de `src/extensions/subagent/nesting/`
- `test/extensions/subagent/notices/` (2 arquivos de código diretos): avisos de sessão sobre runs e fork
- `test/extensions/subagent/registry/` (6 arquivos de código diretos): testes de `src/extensions/subagent/registry/`
- `test/extensions/subagent/routing/` (5 arquivos de código diretos): testes de `src/extensions/subagent/routing/`
- `test/extensions/subagent/section-nav/` (1 arquivos de código diretos): testes de `src/extensions/subagent/section-nav/`
- `test/extensions/subagent/section-nav/native/` (4 arquivos de código diretos): testes nativos em tmux das abas Status/Agentes/Plan com o CLI construído
- `test/extensions/subagent/settle/` (1 arquivos de código diretos): testes de `src/extensions/subagent/settle/`
- `test/extensions/subagent/stall/` (1 arquivos de código diretos): testes de `src/extensions/subagent/stall/`
- `test/extensions/subagent/team/` (4 arquivos de código diretos): testes de `src/extensions/subagent/team/`
- `test/extensions/subagent/todo-sync/` (2 arquivos de código diretos): sincronização de todo entre pai e subagente
- `test/extensions/subagent/transcript/` (4 arquivos de código diretos): testes de `src/extensions/subagent/transcript/`
- `test/extensions/syntax-check/` (1 arquivos de código diretos): testes de `src/extensions/syntax-check/`
- `test/extensions/todo/` (5 arquivos de código diretos): testes de `src/extensions/todo/`
- `test/extensions/todo/plan/` (3 arquivos de código diretos): todo ligado ao plano (link, sincronização, progresso)
- `test/extensions/tool-guards/` (1 arquivos de código diretos): testes de `src/extensions/tool-guards/`
- `test/extensions/tool-search/` (1 arquivos de código diretos): testes de `src/extensions/tool-search/`
- `test/extensions/transcript-rendering/` (5 arquivos de código diretos): testes de `src/extensions/transcript-rendering/`
- `test/extensions/transcript-rendering/header/` (2 arquivos de código diretos): cabeçalho (`header.ts`)
- `test/extensions/transcript-rendering/icons/` (3 arquivos de código diretos): conjuntos de ícones, preferências Nerd Font/ASCII e a ligação delas no registro
- `test/extensions/transcript-rendering/motion/` (5 arquivos de código diretos): testes de `src/extensions/transcript-rendering/motion/`
- `test/extensions/transcript-rendering/plan/` (2 arquivos de código diretos): testes de `src/extensions/transcript-rendering/plan/`
- `test/extensions/transcript-rendering/tools/` (5 arquivos de código diretos): testes de `src/extensions/transcript-rendering/tools/`
- `test/extensions/transcript-rendering/tools/calls/` (4 arquivos de código diretos): renderCall das ferramentas: estado e hora, cartão do shell e do subagente
- `test/extensions/transcript-rendering/tools/cards/` (7 arquivos de código diretos): um teste por cartão de ferramenta (`run`, mcp, memory, frame, question, plan, subagent)
- `test/extensions/ui/` (5 arquivos de código diretos): testes de `src/extensions/ui/`
- `test/extensions/ui/editor/` (5 arquivos de código diretos): editor (`editor.ts`): teclado, vim, autocomplete de alias
- `test/extensions/ui/side-question/` (1 arquivos de código diretos): testes de `src/extensions/ui/side-question/`
- `test/extensions/web/` (4 arquivos de código diretos): testes de `src/extensions/web/`
- `test/extensions/workflows/` (1 arquivos de código diretos): testes de `src/extensions/workflows/`

## Arquivos de outra lane

`file | proposed target | why`

| arquivo | destino proposto | por quê |
|---|---|---|
| `packages/coding-agent/test/harness/ui-display/native/native-cli-e2e.test.ts` | `packages/coding-agent/test/modes/interactive/send-now/native-cli-e2e.test.ts` (subárvore da L05E; sugestão de nome: `send-now-native-cli.test.ts`) | E2E do CLI construído em tmux sobre o envio imediato (`src/modes/interactive/send-now/`, Ctrl+Enter e Ctrl+X Ctrl+S, K22); não importa nada de `src/extensions`. Quem o mover deve ajustar `new URL("../../../../dist/bundle/cli.js", import.meta.url)` à profundidade nova. Fica no lugar até lá, o que mantém `test/harness/ui-display/native/` vivo. |
| `packages/coding-agent/test/internal-git-hardening.test.ts` | `packages/coding-agent/test/git/internal-git-hardening.test.ts` (subárvore da L05E) | Descreve `scrubRepoLocalGitEnv` e `GIT_OPTIONAL_LOCKS`: comportamento de `src/git/git.ts`; `subagent/core/worktree.ts` e `ui/diff.ts` só aparecem como consumidores. |

## Renomeações e motivo

| antigo | novo | motivo |
|---|---|---|
| `devin/helpers.ts` | `extensions/devin/devin-fixtures.ts` | `helpers` não diz o que fornece: binário `devin` falso, construtores de fio e stub de fetch |
| `harness/extensions/claude-compat/commands/helpers.ts` | `extensions/claude-compat/commands/command-fixtures.ts` | `helpers` não diz o que fornece: contexto falso dos comandos e openers de arquivo |
| `harness/extensions/claude-compat/runbooks/commands.test.ts` | `extensions/claude-commands/runbook-commands.test.ts` | testa `claude-commands/expand.ts` (comandos de runbook), não `claude-compat`; `commands.test.ts` não diz de quê |
| `harness/extensions/claude-compat/vim/cases.ts` | `extensions/claude-compat/vim/vim-behavior-cases.ts` | `cases` não diz de quê: tabela de comportamento Vim usada pelo motor e pelo editor |
| `harness/extensions/command-palette/base.ts` | `extensions/command-palette/keybinding-fixtures.ts` | `base` não diz o que fornece: KeybindingsManager real, tema liso e teclas do usuário |
| `harness/extensions/diagnostics/obs/correlacao.test.ts` | `extensions/diagnostics/observability/trace-correlation.test.ts` | português: correlação registro/trilha por trace_id/span_id |
| `harness/extensions/diagnostics/obs/integracao.test.ts` | `extensions/diagnostics/observability/observability-integration.test.ts` | português: eventos viram spans, fio, hooks (`integração`) |
| `harness/extensions/image-open/native-fixture.ts` | `extensions/image-open/native-click-fixture.ts` | `native-fixture` não diz que é do teste de clique: renderer de mensagem com uma Image |
| `harness/extensions/todo-turn-check/index.test.ts` | `extensions/todo/turn-check.test.ts` | não existe `src/extensions/todo-turn-check`: testa `todo/turn-check.ts`; `index.test.ts` enganava |
| `harness/extensions/transcript-rendering/header/header-core.test.ts` | `extensions/transcript-rendering/header/header-visibility.test.ts` | `-core` não diz nada: sem UI, em subagente ou com NO_COLOR não há cabeçalho |
| `harness/extensions/transcript-rendering/icons-core.test.ts` | `extensions/transcript-rendering/icons/icon-preferences.test.ts` | `-core` não diz nada: detecção Nerd Font/ASCII e paridade dos conjuntos de ícones |
| `harness/extensions/transcript-rendering/index-core.test.ts` | `extensions/transcript-rendering/icons/index-icon-settings.test.ts` | `-core` não diz nada: `session_start` aplica `terminal.nerdFont/asciiIcons` aos ícones |
| `harness/extensions/transcript-rendering/plan/plano.test.ts` | `extensions/transcript-rendering/plan/plan-message-and-progress.test.ts` | português (`plano`): mensagem `[plan-mode-execute]`, estado e bloco de progresso |
| `harness/extensions/transcript-rendering/tools/base.ts` | `extensions/transcript-rendering/tools/tool-render-fixtures.ts` | `base` não diz o que fornece: terminal neutro, tema falso e funções de texto plano para os renderers |
| `harness/extensions/transcript-rendering/tools/cartao/banda.test.ts` | `extensions/transcript-rendering/tools/cards/run-strip.test.ts` | português (`banda`); espelha `run/run-strip.ts` |
| `harness/extensions/transcript-rendering/tools/cartao/mcp.test.ts` | `extensions/transcript-rendering/tools/cards/mcp-line.test.ts` | espelha `mcp/mcp-line.ts` (`mcp` sozinho não diz de quê) |
| `harness/extensions/transcript-rendering/tools/cartao/memoria.test.ts` | `extensions/transcript-rendering/tools/cards/memory-line.test.ts` | português (`memoria`); espelha `memory/memory-line.ts` |
| `harness/extensions/transcript-rendering/tools/cartao/moldura.test.ts` | `extensions/transcript-rendering/tools/cards/result-frame.test.ts` | português (`moldura`); espelha `frame/result-frame.ts` |
| `harness/extensions/transcript-rendering/tools/cartao/pergunta.test.ts` | `extensions/transcript-rendering/tools/cards/answer-block.test.ts` | português (`pergunta`); espelha `question/answer-block.ts` |
| `harness/extensions/transcript-rendering/tools/cartao/pronto.test.ts` | `extensions/transcript-rendering/tools/cards/plan-complete.test.ts` | português (`pronto`); espelha `plan/plan-complete.ts` |
| `harness/extensions/transcript-rendering/tools/cartao/subagente.test.ts` | `extensions/transcript-rendering/tools/cards/subagent-card.test.ts` | português (`subagente`); espelha `subagents/subagent-card.ts` |
| `harness/extensions/transcript-rendering/tools/chamadas/estado-2.test.ts` | `extensions/transcript-rendering/tools/calls/call-subagent-and-question.test.ts` | `estado-2` é a segunda metade de um arquivo dividido: cartões de subagente e `question` |
| `harness/extensions/transcript-rendering/tools/chamadas/estado.test.ts` | `extensions/transcript-rendering/tools/calls/call-status-and-time.test.ts` | português (`estado`): estado, hora e resumo de run/memory/Task/question nas chamadas |
| `harness/extensions/transcript-rendering/tools/chamadas/shell-2.test.ts` | `extensions/transcript-rendering/tools/calls/shell-card-background-and-dissolve.test.ts` | `shell-2` é a segunda metade: respiro, fundo, cache e animação de dissolver do cartão do shell |
| `harness/extensions/transcript-rendering/tools/chamadas/shell.test.ts` | `extensions/transcript-rendering/tools/calls/shell-card-layout.test.ts` | `shell` não distingue da outra metade: título, hora, prévia, rodapé e largura do cartão do shell |
| `harness/extensions/transcript-rendering/tools/leitura.test.ts` | `extensions/transcript-rendering/tools/read-chips.test.ts` | português (`leitura`); testa o Read em pílulas (`tool-headers/read-chips.ts`) |
| `harness/extensions/transcript-rendering/tools/marcas.test.ts` | `extensions/transcript-rendering/motion/text-marks.test.ts` | português (`marcas`); testa `motion/text-marks.ts` e vive em `motion/` |
| `harness/extensions/ui/alias/autocomplete.test.ts` | `extensions/ui/editor/alias-autocomplete.test.ts` | `autocomplete` solto não diz que é do alias no editor |
| `harness/extensions/ui/index-core.test.ts` | `extensions/ui/index-parts-registration.test.ts` | `-core` não diz nada: o registro de `ui` liga as cinco partes |
| `harness/extensions/ui/sanitizar.test.ts` | `extensions/_shared/ui/a11y-sanitize.test.ts` | português (`sanitizar`); testa `_shared/ui/a11y.ts` |
| `harness/git-checkpoint/session-helper.ts` | `extensions/git-checkpoint/checkpoint-session-driver.ts` | `session-helper` não diz o que faz: conduz a extensão sobre árvore e repositório sombra reais |
| `harness/plan-mode/support.ts` | `extensions/plan-mode/fake-nycode-api.ts` | `support` não diz o que fornece: ExtensionAPI falsa dos testes do modo plano |
| `harness/question/support.ts` | `extensions/question/question-fixtures.ts` | `support` não diz o que fornece: temas, overlay e editor falsos |
| `harness/subagent/fleet-env.ts` | `extensions/subagent/fleet-fixtures/fleet-env-restoring-tmpdir.ts` | tinha o mesmo nome de `support/fleet-env.ts` com comportamento diferente: este restaura TMPDIR no `afterAll` |
| `harness/subagent/routing/round3.test.ts` | `extensions/subagent/routing/policy-persistence-and-inheritance.test.ts` | `round3` é um número de rodada: política de roteamento (salvar, remover, parse, herança) |
| `harness/ui-display/assembled.test.ts` | `extensions/subagent/fleet-ui/assembled-display.test.ts` | `assembled` solto: display montado com o `registerFleetUi` e o status-line reais |
| `harness/ui-display/display.test.ts` | `extensions/subagent/fleet-ui/display-polish.test.ts` | `display` solto: acabamento do display da frota |
| `harness/ui-display/plan-section-support.ts` | `extensions/plan-mode/section/plan-section-fixtures.ts` | `support` não diz o que fornece: fixtures da seção Plan |
| `harness/ui-display/plan-table.test.ts` | `extensions/plan-mode/table.test.ts` | espelha `plan-mode/table.ts` (`plan-table` repetia o diretório de origem `ui-display`) |
| `subagent-delegation-e2e.test.ts` | `extensions/subagent/delegation-e2e.test.ts` | o prefixo `subagent-` repetia o diretório; espelha `subagent/delegation.ts` |
| `subagent-worktree-team-hardening.test.ts` | `extensions/subagent/team/worktree-team-hardening.test.ts` | o prefixo `subagent-` repetia o diretório |

## Mapa de movimentos (old -> new, relativo a `packages/coding-agent/test/`)

403 movimentos em 12 lotes (`layout-maps/L05D-<lote>.tsv`); 2 arquivos ficam com outra lane. Formato: `lote | antigo -> novo`.

```text
01-shared | harness/_shared/config-dir.test.ts -> extensions/_shared/settings/config-dir.test.ts
01-shared | harness/_shared/local-marketplace.test.ts -> extensions/_shared/settings/local-marketplace.test.ts
01-shared | harness/_shared/project-approval.test.ts -> extensions/_shared/project/project-approval.test.ts
01-shared | harness/_shared/project-root.test.ts -> extensions/_shared/project/project-root.test.ts
01-shared | harness/_shared/settings-watch.test.ts -> extensions/_shared/settings/settings-watch.test.ts
01-shared | harness/_shared/settings/cli-settings-mcp-proto.test.ts -> extensions/_shared/settings/cli-settings-mcp-proto.test.ts
01-shared | harness/_shared/settings/plugins-managed-cache.test.ts -> extensions/_shared/settings/plugins-managed-cache.test.ts
01-shared | harness/_shared/settings/plugins-precedence-and-versions.test.ts -> extensions/_shared/settings/plugins-precedence-and-versions.test.ts
01-shared | harness/_shared/system-reminder.test.ts -> extensions/_shared/util/system-reminder.test.ts
01-shared | harness/_shared/user-config-scope.test.ts -> extensions/_shared/settings/user-config-scope.test.ts
01-shared | harness/extensions/apply-patch/parser.test.ts -> extensions/_shared/patch/parser.test.ts
01-shared | harness/extensions/model-lock/model-lock-policy.test.ts -> extensions/_shared/model/model-lock-policy.test.ts
01-shared | harness/extensions/registry/builtin-extensions.test.ts -> extensions/builtin-extensions.test.ts
01-shared | harness/extensions/ui/a11y.test.ts -> extensions/_shared/ui/a11y.test.ts
01-shared | harness/extensions/ui/sanitizar.test.ts -> extensions/_shared/ui/a11y-sanitize.test.ts
01-shared | harness/goal/goal.test.ts -> extensions/_shared/goal/goal.test.ts
01-shared | model-complete.test.ts -> extensions/_shared/model/model-complete.test.ts
01-shared | path-rules.test.ts -> extensions/_shared/rules/path-rules.test.ts
02-small-extensions | harness/extensions/apply-patch/apply-patch.test.ts -> extensions/apply-patch/apply-patch.test.ts
02-small-extensions | harness/extensions/apply-patch/hooks.test.ts -> extensions/apply-patch/hooks.test.ts
02-small-extensions | harness/extensions/apply-patch/tool-swap.test.ts -> extensions/apply-patch/tool-swap.test.ts
02-small-extensions | harness/extensions/auto-resume/index.test.ts -> extensions/auto-resume/index.test.ts
02-small-extensions | harness/extensions/bash-main-guard/index.test.ts -> extensions/bash-main-guard/index.test.ts
02-small-extensions | harness/extensions/chat-margin/index.test.ts -> extensions/chat-margin/index.test.ts
02-small-extensions | harness/extensions/chat-margin/inset.test.ts -> extensions/chat-margin/inset.test.ts
02-small-extensions | harness/extensions/code-blocks/blocks.test.ts -> extensions/code-blocks/blocks.test.ts
02-small-extensions | harness/extensions/code-blocks/index.test.ts -> extensions/code-blocks/index.test.ts
02-small-extensions | harness/extensions/code-blocks/mermaid.test.ts -> extensions/code-blocks/mermaid.test.ts
02-small-extensions | harness/extensions/code-blocks/syntax.test.ts -> extensions/code-blocks/syntax.test.ts
02-small-extensions | harness/extensions/command-palette/base.ts -> extensions/command-palette/keybinding-fixtures.ts
02-small-extensions | harness/extensions/command-palette/catalog.test.ts -> extensions/command-palette/catalog.test.ts
02-small-extensions | harness/extensions/command-palette/index.test.ts -> extensions/command-palette/index.test.ts
02-small-extensions | harness/extensions/command-palette/key-help-panel.test.ts -> extensions/command-palette/key-help-panel.test.ts
02-small-extensions | harness/extensions/command-palette/keybindings-editor.test.ts -> extensions/command-palette/keybindings-editor.test.ts
02-small-extensions | harness/extensions/command-palette/palette-provider.test.ts -> extensions/command-palette/palette-provider.test.ts
02-small-extensions | harness/extensions/commit/commit.test.ts -> extensions/commit/commit.test.ts
02-small-extensions | harness/extensions/compaction-controls/index.test.ts -> extensions/compaction-controls/index.test.ts
02-small-extensions | harness/extensions/completion-gate/index.test.ts -> extensions/completion-gate/index.test.ts
02-small-extensions | harness/extensions/context-usage/context-view.test.ts -> extensions/context-usage/context-view.test.ts
02-small-extensions | harness/extensions/cross-session/security-and-uds.test.ts -> extensions/cross-session/security-and-uds.test.ts
02-small-extensions | harness/extensions/dap/dap.test.ts -> extensions/dap/dap.test.ts
02-small-extensions | harness/extensions/dap/fake-adapter.mjs -> extensions/dap/fake-adapter.mjs
02-small-extensions | harness/extensions/dev-commands/copy-code.test.ts -> extensions/dev-commands/copy-code.test.ts
02-small-extensions | harness/extensions/dev-commands/keybindings.test.ts -> extensions/dev-commands/keybindings.test.ts
02-small-extensions | harness/extensions/docs-pointer/index.test.ts -> extensions/docs-pointer/index.test.ts
02-small-extensions | harness/extensions/effort-sandwich/index.test.ts -> extensions/effort-sandwich/index.test.ts
02-small-extensions | harness/extensions/footer/index.test.ts -> extensions/footer/index.test.ts
02-small-extensions | harness/extensions/hashline-edit/hashline-edit.test.ts -> extensions/hashline-edit/hashline-edit.test.ts
02-small-extensions | harness/extensions/headless-lean/index.test.ts -> extensions/headless-lean/index.test.ts
02-small-extensions | harness/extensions/hook-message-view/index.test.ts -> extensions/hook-message-view/index.test.ts
02-small-extensions | harness/extensions/image-open/image-background.test.ts -> extensions/image-open/image-background.test.ts
02-small-extensions | harness/extensions/image-open/image-open.test.ts -> extensions/image-open/image-open.test.ts
02-small-extensions | harness/extensions/image-open/native-fixture.ts -> extensions/image-open/native-click-fixture.ts
02-small-extensions | harness/extensions/model-lock/index.test.ts -> extensions/model-lock/index.test.ts
02-small-extensions | harness/extensions/notify/causa.test.ts -> extensions/notify/causa.test.ts
02-small-extensions | harness/extensions/notify/config.test.ts -> extensions/notify/config.test.ts
02-small-extensions | harness/extensions/notify/index.test.ts -> extensions/notify/index.test.ts
02-small-extensions | harness/extensions/notify/notifications-panel.test.ts -> extensions/notify/notifications-panel.test.ts
02-small-extensions | harness/extensions/notify/sound.test.ts -> extensions/notify/sound.test.ts
02-small-extensions | harness/extensions/notify/tab-progress.test.ts -> extensions/notify/tab-progress.test.ts
02-small-extensions | harness/extensions/notify/turn-notification.test.ts -> extensions/notify/turn-notification.test.ts
02-small-extensions | harness/extensions/plan-gate/bash-mutation.test.ts -> extensions/plan-gate/bash-mutation.test.ts
02-small-extensions | harness/extensions/plan-gate/index.test.ts -> extensions/plan-gate/index.test.ts
02-small-extensions | harness/extensions/ponytail/helpers.test.ts -> extensions/ponytail/helpers.test.ts
02-small-extensions | harness/extensions/ponytail/index.test.ts -> extensions/ponytail/index.test.ts
02-small-extensions | harness/extensions/prefix-cache-1h/index.test.ts -> extensions/prefix-cache-1h/index.test.ts
02-small-extensions | harness/extensions/process-tree/tree.test.ts -> extensions/process-tree/tree.test.ts
02-small-extensions | harness/extensions/queued-messages/index.test.ts -> extensions/queued-messages/index.test.ts
02-small-extensions | harness/extensions/run/log-cap-and-wait.test.ts -> extensions/run/log-cap-and-wait.test.ts
02-small-extensions | harness/extensions/session-title/clean-title.test.ts -> extensions/session-title/clean-title.test.ts
02-small-extensions | harness/extensions/session-title/fast-model.test.ts -> extensions/session-title/fast-model.test.ts
02-small-extensions | harness/extensions/sheet-dialogs/confirm.test.ts -> extensions/sheet-dialogs/confirm.test.ts
02-small-extensions | harness/extensions/sheet-dialogs/info.test.ts -> extensions/sheet-dialogs/info.test.ts
02-small-extensions | harness/extensions/sheet-dialogs/overview-panel.test.ts -> extensions/sheet-dialogs/overview-panel.test.ts
02-small-extensions | harness/extensions/sheet-dialogs/sheet.test.ts -> extensions/sheet-dialogs/sheet.test.ts
02-small-extensions | harness/extensions/sticky-prompt/index.test.ts -> extensions/sticky-prompt/index.test.ts
02-small-extensions | harness/extensions/sticky-prompt/sticky.test.ts -> extensions/sticky-prompt/sticky.test.ts
02-small-extensions | harness/extensions/syntax-check/index.test.ts -> extensions/syntax-check/index.test.ts
02-small-extensions | harness/extensions/tool-guards/tool-guards.test.ts -> extensions/tool-guards/tool-guards.test.ts
02-small-extensions | harness/extensions/workflows/workflow-runner.test.ts -> extensions/workflows/workflow-runner.test.ts
02-small-extensions | harness/run/run-section.test.ts -> extensions/run/run-section.test.ts
02-small-extensions | harness/run/start-shell-log-error.test.ts -> extensions/run/start-shell-log-error.test.ts
03-diagnostics | harness/extensions/diagnostics/diagnostic-context.test.ts -> extensions/diagnostics/diagnostic-context.test.ts
03-diagnostics | harness/extensions/diagnostics/index.test.ts -> extensions/diagnostics/index.test.ts
03-diagnostics | harness/extensions/diagnostics/issue-log.test.ts -> extensions/diagnostics/issue-log.test.ts
03-diagnostics | harness/extensions/diagnostics/modal.test.ts -> extensions/diagnostics/modal.test.ts
03-diagnostics | harness/extensions/diagnostics/obs/correlacao.test.ts -> extensions/diagnostics/observability/trace-correlation.test.ts
03-diagnostics | harness/extensions/diagnostics/obs/detector.test.ts -> extensions/diagnostics/observability/detector.test.ts
03-diagnostics | harness/extensions/diagnostics/obs/doctor.test.ts -> extensions/diagnostics/doctor.test.ts
03-diagnostics | harness/extensions/diagnostics/obs/integracao.test.ts -> extensions/diagnostics/observability/observability-integration.test.ts
03-diagnostics | harness/extensions/diagnostics/obs/otlp-export.test.ts -> extensions/diagnostics/observability/otlp-export.test.ts
03-diagnostics | harness/extensions/diagnostics/obs/span-trail.test.ts -> extensions/diagnostics/observability/span-trail.test.ts
03-diagnostics | harness/extensions/diagnostics/otlp-and-bodies.test.ts -> extensions/diagnostics/otlp-and-bodies.test.ts
03-diagnostics | harness/extensions/diagnostics/panel.test.ts -> extensions/diagnostics/panel.test.ts
04-claude-compat | harness/claude-commands/commands-override-restore.test.ts -> extensions/claude-commands/commands-override-restore.test.ts
04-claude-compat | harness/claude-commands/commands-print.test.ts -> extensions/claude-commands/commands-print.test.ts
04-claude-compat | harness/claude-rules/rearm-after-compaction.test.ts -> extensions/claude-rules/rearm-after-compaction.test.ts
04-claude-compat | harness/claude-rules/rules-notice.test.ts -> extensions/claude-rules/rules-notice.test.ts
04-claude-compat | harness/extensions/claude-compat/aliases.test.ts -> extensions/claude-compat/aliases.test.ts
04-claude-compat | harness/extensions/claude-compat/clear.test.ts -> extensions/claude-compat/clear.test.ts
04-claude-compat | harness/extensions/claude-compat/commands/agents.test.ts -> extensions/claude-compat/commands/agents.test.ts
04-claude-compat | harness/extensions/claude-compat/commands/helpers.ts -> extensions/claude-compat/commands/command-fixtures.ts
04-claude-compat | harness/extensions/claude-compat/commands/project-dir.test.ts -> extensions/claude-commands/project-dir.test.ts
04-claude-compat | harness/extensions/claude-compat/commands/session.test.ts -> extensions/claude-compat/commands/session.test.ts
04-claude-compat | harness/extensions/claude-compat/commands/settings.test.ts -> extensions/claude-compat/commands/settings.test.ts
04-claude-compat | harness/extensions/claude-compat/commands/skills.test.ts -> extensions/claude-compat/commands/skills.test.ts
04-claude-compat | harness/extensions/claude-compat/commands/wiring.test.ts -> extensions/claude-compat/commands/wiring.test.ts
04-claude-compat | harness/extensions/claude-compat/directory/cd.test.ts -> extensions/claude-compat/directory/cd.test.ts
04-claude-compat | harness/extensions/claude-compat/directory/path.test.ts -> extensions/claude-compat/directory/path.test.ts
04-claude-compat | harness/extensions/claude-compat/fleet.test.ts -> extensions/claude-compat/fleet.test.ts
04-claude-compat | harness/extensions/claude-compat/interface/color.test.ts -> extensions/claude-compat/interface/color.test.ts
04-claude-compat | harness/extensions/claude-compat/interface/focus.test.ts -> extensions/claude-compat/interface/focus.test.ts
04-claude-compat | harness/extensions/claude-compat/interface/transcript.test.ts -> extensions/claude-compat/interface/transcript.test.ts
04-claude-compat | harness/extensions/claude-compat/interface/tui-mode.test.ts -> extensions/claude-compat/interface/tui-mode.test.ts
04-claude-compat | harness/extensions/claude-compat/lifecycle/jsonc.test.ts -> extensions/claude-compat/lifecycle/jsonc.test.ts
04-claude-compat | harness/extensions/claude-compat/lifecycle/restart.test.ts -> extensions/claude-compat/lifecycle/restart.test.ts
04-claude-compat | harness/extensions/claude-compat/lifecycle/terminal-setup.test.ts -> extensions/claude-compat/lifecycle/terminal-setup.test.ts
04-claude-compat | harness/extensions/claude-compat/lifecycle/watchdog.test.ts -> extensions/claude-compat/lifecycle/watchdog.test.ts
04-claude-compat | harness/extensions/claude-compat/permissions/controller.test.ts -> extensions/claude-compat/permissions/controller.test.ts
04-claude-compat | harness/extensions/claude-compat/permissions/rules-command.test.ts -> extensions/claude-compat/permissions/rules-command.test.ts
04-claude-compat | harness/extensions/claude-compat/permissions/slot.test.ts -> extensions/claude-compat/permissions/slot.test.ts
04-claude-compat | harness/extensions/claude-compat/runbooks/commands.test.ts -> extensions/claude-commands/runbook-commands.test.ts
04-claude-compat | harness/extensions/claude-compat/runbooks/usage.test.ts -> extensions/claude-compat/runbooks/usage.test.ts
04-claude-compat | harness/extensions/claude-compat/vim/cases.ts -> extensions/claude-compat/vim/vim-behavior-cases.ts
04-claude-compat | harness/extensions/claude-compat/vim/engine.test.ts -> extensions/claude-compat/vim/engine.test.ts
04-claude-compat | harness/extensions/claude-compat/vim/host.test.ts -> extensions/claude-compat/vim/host.test.ts
04-claude-compat | harness/extensions/claude-compat/vim/render.test.ts -> extensions/claude-compat/vim/render.test.ts
04-claude-compat | harness/extensions/claude-rules/context-files.test.ts -> extensions/claude-rules/context-files.test.ts
04-claude-compat | keybindings-fresh-install.test.ts -> extensions/claude-compat/keybindings-fresh-install.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/compact.test.ts -> extensions/transcript-rendering/compact.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/diff.test.ts -> extensions/transcript-rendering/diff.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/estado/theme-contrast.test.ts -> extensions/transcript-rendering/theme-contrast.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/estado/working.test.ts -> extensions/transcript-rendering/working.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/header/header-core.test.ts -> extensions/transcript-rendering/header/header-visibility.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/header/header.test.ts -> extensions/transcript-rendering/header/header.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/icons-core.test.ts -> extensions/transcript-rendering/icons/icon-preferences.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/icons.test.ts -> extensions/transcript-rendering/icons/icons.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/index-core.test.ts -> extensions/transcript-rendering/icons/index-icon-settings.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/index.test.ts -> extensions/transcript-rendering/index.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/motion/chrome.test.ts -> extensions/transcript-rendering/motion/chrome.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/motion/motion.test.ts -> extensions/transcript-rendering/motion/motion.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/motion/shell.test.ts -> extensions/transcript-rendering/motion/shell.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/motion/streaming-text.test.ts -> extensions/transcript-rendering/motion/streaming-text.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/plan/index.test.ts -> extensions/transcript-rendering/plan/index.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/plan/plano.test.ts -> extensions/transcript-rendering/plan/plan-message-and-progress.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/base.ts -> extensions/transcript-rendering/tools/tool-render-fixtures.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cache.test.ts -> extensions/transcript-rendering/tools/cache.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cartao/banda.test.ts -> extensions/transcript-rendering/tools/cards/run-strip.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cartao/mcp.test.ts -> extensions/transcript-rendering/tools/cards/mcp-line.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cartao/memoria.test.ts -> extensions/transcript-rendering/tools/cards/memory-line.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cartao/moldura.test.ts -> extensions/transcript-rendering/tools/cards/result-frame.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cartao/pergunta.test.ts -> extensions/transcript-rendering/tools/cards/answer-block.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cartao/pronto.test.ts -> extensions/transcript-rendering/tools/cards/plan-complete.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/cartao/subagente.test.ts -> extensions/transcript-rendering/tools/cards/subagent-card.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/chamadas/estado-2.test.ts -> extensions/transcript-rendering/tools/calls/call-subagent-and-question.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/chamadas/estado.test.ts -> extensions/transcript-rendering/tools/calls/call-status-and-time.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/chamadas/shell-2.test.ts -> extensions/transcript-rendering/tools/calls/shell-card-background-and-dissolve.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/chamadas/shell.test.ts -> extensions/transcript-rendering/tools/calls/shell-card-layout.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/leitura.test.ts -> extensions/transcript-rendering/tools/read-chips.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/marcas.test.ts -> extensions/transcript-rendering/motion/text-marks.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/resolver.test.ts -> extensions/transcript-rendering/tools/resolver.test.ts
05-transcript-rendering | harness/extensions/transcript-rendering/tools/tools.test.ts -> extensions/transcript-rendering/tools/tools.test.ts
06-ui | harness/extensions/ui/alias/autocomplete.test.ts -> extensions/ui/editor/alias-autocomplete.test.ts
06-ui | harness/extensions/ui/commands/btw.test.ts -> extensions/ui/side-question/btw.test.ts
06-ui | harness/extensions/ui/commands/diff.test.ts -> extensions/ui/diff.test.ts
06-ui | harness/extensions/ui/editor/editor-extra.test.ts -> extensions/ui/editor/editor-extra.test.ts
06-ui | harness/extensions/ui/editor/editor.test.ts -> extensions/ui/editor/editor.test.ts
06-ui | harness/extensions/ui/editor/sweep.test.ts -> extensions/ui/editor/sweep.test.ts
06-ui | harness/extensions/ui/history.test.ts -> extensions/ui/history.test.ts
06-ui | harness/extensions/ui/index-core.test.ts -> extensions/ui/index-parts-registration.test.ts
06-ui | harness/extensions/ui/index.test.ts -> extensions/ui/index.test.ts
06-ui | harness/extensions/ui/terminal.test.ts -> extensions/ui/terminal.test.ts
06-ui | harness/extensions/ui/vim/editor-vim.test.ts -> extensions/ui/editor/editor-vim.test.ts
07-devin | devin/auth/auth.test.ts -> extensions/devin/auth/auth.test.ts
07-devin | devin/auth/login.test.ts -> extensions/devin/auth/login.test.ts
07-devin | devin/catalog/catalog-rpc.test.ts -> extensions/devin/catalog/catalog-rpc.test.ts
07-devin | devin/catalog/catalog-sources.test.ts -> extensions/devin/catalog/catalog-sources.test.ts
07-devin | devin/catalog/catalog.test.ts -> extensions/devin/catalog/catalog.test.ts
07-devin | devin/catalog/fixtures/cli-catalog-2026-11-26.json -> extensions/devin/catalog/fixtures/cli-catalog-2026-11-26.json
07-devin | devin/catalog/fixtures/rpc-models-2026-11-26.json -> extensions/devin/catalog/fixtures/rpc-models-2026-11-26.json
07-devin | devin/catalog/levels.test.ts -> extensions/devin/catalog/levels.test.ts
07-devin | devin/context/context-map.test.ts -> extensions/devin/context/context-map.test.ts
07-devin | devin/errors/errors.test.ts -> extensions/devin/errors/errors.test.ts
07-devin | devin/extension.test.ts -> extensions/devin/extension.test.ts
07-devin | devin/fixtures/devin-core-contract.json -> extensions/devin/fixtures/devin-core-contract.json
07-devin | devin/fuzz/decode.fuzz.test.ts -> extensions/devin/fuzz/decode.fuzz.test.ts
07-devin | devin/fuzz/frames.fuzz.test.ts -> extensions/devin/fuzz/frames.fuzz.test.ts
07-devin | devin/fuzz/parse.fuzz.test.ts -> extensions/devin/fuzz/parse.fuzz.test.ts
07-devin | devin/fuzz/proto.fuzz.test.ts -> extensions/devin/fuzz/proto.fuzz.test.ts
07-devin | devin/helpers.ts -> extensions/devin/devin-fixtures.ts
07-devin | devin/transport/bounded-body.test.ts -> extensions/devin/transport/bounded-body.test.ts
07-devin | devin/transport/chat-call.test.ts -> extensions/devin/transport/chat-call.test.ts
07-devin | devin/wire/assistant-tool-args.test.ts -> extensions/devin/wire/assistant-tool-args.test.ts
07-devin | devin/wire/request.test.ts -> extensions/devin/wire/request.test.ts
07-devin | devin/wire/response.test.ts -> extensions/devin/wire/response.test.ts
07-devin | devin/wire/stream.test.ts -> extensions/devin/wire/stream.test.ts
07-devin | devin/wire/wire.test.ts -> extensions/devin/wire/wire.test.ts
08-claude-hooks-skills | harness/claude-hooks/bridge/hook-rewrite-recheck.test.ts -> extensions/claude-hooks/bridge/hook-rewrite-recheck.test.ts
08-claude-hooks-skills | harness/claude-hooks/defaults/default-hooks.test.ts -> extensions/claude-hooks/defaults/default-hooks.test.ts
08-claude-hooks-skills | harness/claude-hooks/extended/defer-and-semaphore.test.ts -> extensions/claude-hooks/defer-and-semaphore.test.ts
08-claude-hooks-skills | harness/claude-hooks/extended/events-and-env-file.test.ts -> extensions/claude-hooks/bridge/events-and-env-file.test.ts
08-claude-hooks-skills | harness/claude-hooks/fixtures/PostToolUse-Agent.json -> extensions/claude-hooks/fixtures/PostToolUse-Agent.json
08-claude-hooks-skills | harness/claude-hooks/fixtures/PostToolUse-Bash.json -> extensions/claude-hooks/fixtures/PostToolUse-Bash.json
08-claude-hooks-skills | harness/claude-hooks/fixtures/PostToolUse-Edit.json -> extensions/claude-hooks/fixtures/PostToolUse-Edit.json
08-claude-hooks-skills | harness/claude-hooks/fixtures/PostToolUse-Read-skill.json -> extensions/claude-hooks/fixtures/PostToolUse-Read-skill.json
08-claude-hooks-skills | harness/claude-hooks/fixtures/PostToolUse-Write.json -> extensions/claude-hooks/fixtures/PostToolUse-Write.json
08-claude-hooks-skills | harness/claude-hooks/fixtures/PostToolUse-mcp.json -> extensions/claude-hooks/fixtures/PostToolUse-mcp.json
08-claude-hooks-skills | harness/claude-hooks/fixtures/PostToolUseFailure-Bash.json -> extensions/claude-hooks/fixtures/PostToolUseFailure-Bash.json
08-claude-hooks-skills | harness/claude-hooks/fixtures/README.md -> extensions/claude-hooks/fixtures/README.md
08-claude-hooks-skills | harness/claude-hooks/fixtures/SessionStart.json -> extensions/claude-hooks/fixtures/SessionStart.json
08-claude-hooks-skills | harness/claude-hooks/hook-diag.test.ts -> extensions/claude-hooks/hook-diag.test.ts
08-claude-hooks-skills | harness/claude-hooks/hook-on-failure.test.ts -> extensions/claude-hooks/hook-on-failure.test.ts
08-claude-hooks-skills | harness/claude-hooks/hook-sources.test.ts -> extensions/claude-hooks/hook-sources.test.ts
08-claude-hooks-skills | harness/claude-hooks/hooks.test.ts -> extensions/claude-hooks/hooks.test.ts
08-claude-hooks-skills | harness/claude-hooks/http-hook-cap.test.ts -> extensions/claude-hooks/http-hook-cap.test.ts
08-claude-hooks-skills | harness/claude-hooks/internal/core-notes.test.ts -> extensions/claude-hooks/internal/core-notes.test.ts
08-claude-hooks-skills | harness/claude-hooks/internal/internal-hook.test.ts -> extensions/claude-hooks/internal/internal-hook.test.ts
08-claude-hooks-skills | harness/claude-hooks/output/hook-output-and-stop.test.ts -> extensions/claude-hooks/output/hook-output-and-stop.test.ts
08-claude-hooks-skills | harness/claude-hooks/ralph-stop.test.ts -> extensions/claude-hooks/bridge/ralph-stop.test.ts
08-claude-hooks-skills | harness/claude-hooks/updated-tool-output.test.ts -> extensions/claude-hooks/updated-tool-output.test.ts
08-claude-hooks-skills | harness/claude-skills/claude-plugins.test.ts -> extensions/claude-skills/plugins/claude-plugins.test.ts
08-claude-hooks-skills | harness/claude-skills/direct-md-skills.test.ts -> extensions/claude-skills/direct-md-skills.test.ts
08-claude-hooks-skills | harness/claude-skills/extended/skill-tool-and-nested.test.ts -> extensions/claude-skills/skill-tool-and-nested.test.ts
08-claude-hooks-skills | harness/claude-skills/forked-skill-dedupe.test.ts -> extensions/claude-skills/forked-skill-dedupe.test.ts
08-claude-hooks-skills | harness/claude-skills/managed-skill-overrides.test.ts -> extensions/claude-skills/managed-skill-overrides.test.ts
08-claude-hooks-skills | harness/claude-skills/plugin-skill-abort.test.ts -> extensions/claude-skills/plugins/plugin-skill-abort.test.ts
08-claude-hooks-skills | harness/claude-skills/plugin-skills.test.ts -> extensions/claude-skills/plugins/plugin-skills.test.ts
08-claude-hooks-skills | harness/claude-skills/synced-cache.test.ts -> extensions/claude-skills/synced-cache.test.ts
08-claude-hooks-skills | harness/context-file-imports/add-dir-memo.test.ts -> extensions/context-file-imports/add-dir-memo.test.ts
09-plan-todo-goal-question | harness/extensions/plan-mode/skill-path-and-clear.test.ts -> extensions/plan-mode/actions/skill-path-and-clear.test.ts
09-plan-todo-goal-question | harness/extensions/todo-turn-check/index.test.ts -> extensions/todo/turn-check.test.ts
09-plan-todo-goal-question | harness/extensions/todo/stale-reminder.test.ts -> extensions/todo/stale-reminder.test.ts
09-plan-todo-goal-question | harness/goal/goal-budget.test.ts -> extensions/goal/goal-budget.test.ts
09-plan-todo-goal-question | harness/goal/goal-checks.test.ts -> extensions/goal/goal-checks.test.ts
09-plan-todo-goal-question | harness/goal/goal-lifecycle.test.ts -> extensions/goal/goal-lifecycle.test.ts
09-plan-todo-goal-question | harness/goal/goal-plan-exclusion.test.ts -> extensions/goal/goal-plan-exclusion.test.ts
09-plan-todo-goal-question | harness/goal/output-limit.test.ts -> extensions/goal/output-limit.test.ts
09-plan-todo-goal-question | harness/plan-mode/framing/plan-framing.test.ts -> extensions/plan-mode/framing/plan-framing.test.ts
09-plan-todo-goal-question | harness/plan-mode/rules/plan-cache-keep.test.ts -> extensions/plan-mode/rules/plan-cache-keep.test.ts
09-plan-todo-goal-question | harness/plan-mode/rules/plan-done-rule.test.ts -> extensions/plan-mode/rules/plan-done-rule.test.ts
09-plan-todo-goal-question | harness/plan-mode/rules/plan-no-interrupt.test.ts -> extensions/plan-mode/rules/plan-no-interrupt.test.ts
09-plan-todo-goal-question | harness/plan-mode/rules/plan-sota.test.ts -> extensions/plan-mode/rules/plan-sota.test.ts
09-plan-todo-goal-question | harness/plan-mode/rules/plan-stalled.test.ts -> extensions/plan-mode/rules/plan-stalled.test.ts
09-plan-todo-goal-question | harness/plan-mode/rules/plan-state.test.ts -> extensions/plan-mode/rules/plan-state.test.ts
09-plan-todo-goal-question | harness/plan-mode/rules/tree-write-flags.test.ts -> extensions/plan-mode/rules/tree-write-flags.test.ts
09-plan-todo-goal-question | harness/plan-mode/support.ts -> extensions/plan-mode/fake-nycode-api.ts
09-plan-todo-goal-question | harness/plan-mode/view/plan-done-view.test.ts -> extensions/plan-mode/view/plan-done-view.test.ts
09-plan-todo-goal-question | harness/plan-mode/view/plan-modal.test.ts -> extensions/plan-mode/view/plan-modal.test.ts
09-plan-todo-goal-question | harness/plan-mode/view/plan-open-fallback.test.ts -> extensions/plan-mode/view/plan-open-fallback.test.ts
09-plan-todo-goal-question | harness/plan-mode/view/plan-source-reset.test.ts -> extensions/plan-mode/view/plan-source-reset.test.ts
09-plan-todo-goal-question | harness/plan-mode/view/todo-active.test.ts -> extensions/plan-mode/view/todo-active.test.ts
09-plan-todo-goal-question | harness/plan-mode/view/todo-follow-active.test.ts -> extensions/plan-mode/view/todo-follow-active.test.ts
09-plan-todo-goal-question | harness/plan-mode/view/todo-widget-mode.test.ts -> extensions/plan-mode/view/todo-widget-mode.test.ts
09-plan-todo-goal-question | harness/question/question-dialog.test.ts -> extensions/question/question-dialog.test.ts
09-plan-todo-goal-question | harness/question/question-hardening.test.ts -> extensions/question/question-hardening.test.ts
09-plan-todo-goal-question | harness/question/question-nav.test.ts -> extensions/question/question-nav.test.ts
09-plan-todo-goal-question | harness/question/question-view.test.ts -> extensions/question/question-view.test.ts
09-plan-todo-goal-question | harness/question/question.test.ts -> extensions/question/question.test.ts
09-plan-todo-goal-question | harness/question/support.ts -> extensions/question/question-fixtures.ts
09-plan-todo-goal-question | harness/todo/external.test.ts -> extensions/todo/external.test.ts
09-plan-todo-goal-question | harness/todo/plan-link.test.ts -> extensions/todo/plan/plan-link.test.ts
09-plan-todo-goal-question | harness/todo/plan-sync.test.ts -> extensions/todo/plan/plan-sync.test.ts
09-plan-todo-goal-question | harness/todo/todo-collapse.test.ts -> extensions/todo/todo-collapse.test.ts
09-plan-todo-goal-question | harness/todo/todo-progress.test.ts -> extensions/todo/plan/todo-progress.test.ts
09-plan-todo-goal-question | harness/todo/todo-status.test.ts -> extensions/todo/todo-status.test.ts
09-plan-todo-goal-question | harness/ui-display/plan-section-collapse.test.ts -> extensions/plan-mode/section/plan-section-collapse.test.ts
09-plan-todo-goal-question | harness/ui-display/plan-section-support.ts -> extensions/plan-mode/section/plan-section-fixtures.ts
09-plan-todo-goal-question | harness/ui-display/plan-section.test.ts -> extensions/plan-mode/section/plan-section.test.ts
09-plan-todo-goal-question | harness/ui-display/plan-table.test.ts -> extensions/plan-mode/table.test.ts
10-subagent | harness/subagent/builtin-agents.test.ts -> extensions/subagent/registry/builtin-agents.test.ts
10-subagent | harness/subagent/child-env/agent-permissions.test.ts -> extensions/subagent/env/agent-permissions.test.ts
10-subagent | harness/subagent/child-env/cache-affinity.test.ts -> extensions/subagent/env/cache-affinity.test.ts
10-subagent | harness/subagent/child-env/max-turns-summary.test.ts -> extensions/subagent/env/max-turns-summary.test.ts
10-subagent | harness/subagent/detach/async-default-routing.test.ts -> extensions/subagent/detach/async-default-routing.test.ts
10-subagent | harness/subagent/detach/detach-capacity.test.ts -> extensions/subagent/detach/detach-capacity.test.ts
10-subagent | harness/subagent/fleet-env.ts -> extensions/subagent/fleet-fixtures/fleet-env-restoring-tmpdir.ts
10-subagent | harness/subagent/fleet/background-hardening.test.ts -> extensions/subagent/fleet/background-hardening.test.ts
10-subagent | harness/subagent/fleet/fleet-entry.test.ts -> extensions/subagent/fleet/fleet-entry.test.ts
10-subagent | harness/subagent/fleet/fleet-faults.test.ts -> extensions/subagent/fleet/fleet-faults.test.ts
10-subagent | harness/subagent/fleet/fleet-lifecycle.test.ts -> extensions/subagent/fleet/fleet-lifecycle.test.ts
10-subagent | harness/subagent/fleet/fleet-spawn.test.ts -> extensions/subagent/fleet/fleet-spawn.test.ts
10-subagent | harness/subagent/fleet/fleet.test.ts -> extensions/subagent/fleet/fleet.test.ts
10-subagent | harness/subagent/fleet/sync/fleet-sync.test.ts -> extensions/subagent/fleet/sync/fleet-sync.test.ts
10-subagent | harness/subagent/fleet/sync/reload.test.ts -> extensions/subagent/fleet/sync/reload.test.ts
10-subagent | harness/subagent/fleet/sync/send.test.ts -> extensions/subagent/fleet/sync/send.test.ts
10-subagent | harness/subagent/fleet/tracker.test.ts -> extensions/subagent/fleet/tracker.test.ts
10-subagent | harness/subagent/fork/fork-and-coalescer.test.ts -> extensions/subagent/fork/fork-and-coalescer.test.ts
10-subagent | harness/subagent/handback/handback.test.ts -> extensions/subagent/handback/handback.test.ts
10-subagent | harness/subagent/handback/typed-output.test.ts -> extensions/subagent/handback/typed-output.test.ts
10-subagent | harness/subagent/hardening/agent-discovery-safety.test.ts -> extensions/subagent/registry/agent-discovery-safety.test.ts
10-subagent | harness/subagent/hardening/mcp-exact-tool-patterns.test.ts -> extensions/subagent/registry/mcp-exact-tool-patterns.test.ts
10-subagent | harness/subagent/hardening/registry-sanitize.test.ts -> extensions/subagent/registry/registry-sanitize.test.ts
10-subagent | harness/subagent/hardening/run-limits.test.ts -> extensions/subagent/core/run-limits.test.ts
10-subagent | harness/subagent/hardening/shorten-path.test.ts -> extensions/subagent/transcript/shorten-path.test.ts
10-subagent | harness/subagent/nesting/abort-recovery-scratch.test.ts -> extensions/subagent/nesting/abort-recovery-scratch.test.ts
10-subagent | harness/subagent/nesting/respawn.test.ts -> extensions/subagent/nesting/respawn.test.ts
10-subagent | harness/subagent/nesting/subagent-nesting.test.ts -> extensions/subagent/nesting/subagent-nesting.test.ts
10-subagent | harness/subagent/nesting/tree-limits.test.ts -> extensions/subagent/nesting/tree-limits.test.ts
10-subagent | harness/subagent/notices/runs-and-fork-notice.test.ts -> extensions/subagent/notices/runs-and-fork-notice.test.ts
10-subagent | harness/subagent/notices/session-notices.test.ts -> extensions/subagent/notices/session-notices.test.ts
10-subagent | harness/subagent/panel/fleet-ui-layout.test.ts -> extensions/subagent/fleet-ui/fleet-ui-layout.test.ts
10-subagent | harness/subagent/panel/fleet-ui.test.ts -> extensions/subagent/fleet-ui/fleet-ui.test.ts
10-subagent | harness/subagent/panel/fleet-viewer.test.ts -> extensions/subagent/fleet-ui/fleet-viewer.test.ts
10-subagent | harness/subagent/panel/sanitize.test.ts -> extensions/subagent/fleet-ui/sanitize.test.ts
10-subagent | harness/subagent/panel/tab-cyan.test.ts -> extensions/subagent/section-nav/tab-cyan.test.ts
10-subagent | harness/subagent/panel/viewer.test.ts -> extensions/subagent/fleet-ui/viewer.test.ts
10-subagent | harness/subagent/parallel-lane-isolation.test.ts -> extensions/subagent/core/parallel-lane-isolation.test.ts
10-subagent | harness/subagent/partial-output.test.ts -> extensions/subagent/core/partial-output.test.ts
10-subagent | harness/subagent/prefix-stagger.test.ts -> extensions/subagent/core/prefix-stagger.test.ts
10-subagent | harness/subagent/project-agent-gate.test.ts -> extensions/subagent/registry/project-agent-gate.test.ts
10-subagent | harness/subagent/register.test.ts -> extensions/subagent/register.test.ts
10-subagent | harness/subagent/roster/roster-budget.test.ts -> extensions/subagent/registry/roster-budget.test.ts
10-subagent | harness/subagent/routing/integration.test.ts -> extensions/subagent/routing/integration.test.ts
10-subagent | harness/subagent/routing/root-routing.test.ts -> extensions/subagent/routing/root-routing.test.ts
10-subagent | harness/subagent/routing/round3.test.ts -> extensions/subagent/routing/policy-persistence-and-inheritance.test.ts
10-subagent | harness/subagent/routing/route.test.ts -> extensions/subagent/routing/route.test.ts
10-subagent | harness/subagent/routing/setup-ui.test.ts -> extensions/subagent/routing/setup-ui.test.ts
10-subagent | harness/subagent/settle/settle.test.ts -> extensions/subagent/settle/settle.test.ts
10-subagent | harness/subagent/stall/stall.test.ts -> extensions/subagent/stall/stall.test.ts
10-subagent | harness/subagent/support/fleet-env.ts -> extensions/subagent/fleet-fixtures/fleet-env.ts
10-subagent | harness/subagent/support/fleet-records.ts -> extensions/subagent/fleet-fixtures/fleet-records.ts
10-subagent | harness/subagent/support/fleet-ui-fixtures.ts -> extensions/subagent/fleet-fixtures/fleet-ui-fixtures.ts
10-subagent | harness/subagent/team/claim-race.test.ts -> extensions/subagent/team/claim-race.test.ts
10-subagent | harness/subagent/team/team-faults.test.ts -> extensions/subagent/team/team-faults.test.ts
10-subagent | harness/subagent/team/team.test.ts -> extensions/subagent/team/team.test.ts
10-subagent | harness/subagent/todo-sync/index.test.ts -> extensions/subagent/todo-sync/index.test.ts
10-subagent | harness/subagent/todo-sync/modes.test.ts -> extensions/subagent/todo-sync/modes.test.ts
10-subagent | harness/subagent/transcript/model-effort-render.test.ts -> extensions/subagent/transcript/model-effort-render.test.ts
10-subagent | harness/subagent/transcript/render.test.ts -> extensions/subagent/transcript/render.test.ts
10-subagent | harness/subagent/transcript/sanitize.test.ts -> extensions/subagent/transcript/sanitize.test.ts
10-subagent | harness/ui-display/assembled.test.ts -> extensions/subagent/fleet-ui/assembled-display.test.ts
10-subagent | harness/ui-display/display.test.ts -> extensions/subagent/fleet-ui/display-polish.test.ts
10-subagent | harness/ui-display/native/native-entry.ts -> extensions/subagent/section-nav/native/native-entry.ts
10-subagent | harness/ui-display/native/native-frame.test.ts -> extensions/subagent/section-nav/native/native-frame.test.ts
10-subagent | harness/ui-display/native/native-harness.ts -> extensions/subagent/section-nav/native/native-harness.ts
10-subagent | harness/ui-display/native/native-panels.test.ts -> extensions/subagent/section-nav/native/native-panels.test.ts
10-subagent | subagent-delegation-e2e.test.ts -> extensions/subagent/delegation-e2e.test.ts
10-subagent | subagent-worktree-team-hardening.test.ts -> extensions/subagent/team/worktree-team-hardening.test.ts
11-mcp-codemode-web | codemode-worker-admission.test.ts -> extensions/codemode/codemode-worker-admission.test.ts
11-mcp-codemode-web | harness/codemode/default-activation.test.ts -> extensions/codemode/default-activation.test.ts
11-mcp-codemode-web | harness/codemode/nested-gate.test.ts -> extensions/codemode/nested-gate.test.ts
11-mcp-codemode-web | harness/codemode/payloads.test.ts -> extensions/codemode/payloads.test.ts
11-mcp-codemode-web | harness/codemode/speculation.test.ts -> extensions/codemode/speculation.test.ts
11-mcp-codemode-web | harness/mcp/always-load-meta.test.ts -> extensions/mcp/always-load-meta.test.ts
11-mcp-codemode-web | harness/mcp/auto-codemode-env.test.ts -> extensions/mcp/auto-codemode-env.test.ts
11-mcp-codemode-web | harness/mcp/cli-subcommands.test.ts -> extensions/mcp/cli/cli-subcommands.test.ts
11-mcp-codemode-web | harness/mcp/mcp-hardening.test.ts -> extensions/mcp/mcp-hardening.test.ts
11-mcp-codemode-web | harness/mcp/mcp-security-and-catalog.test.ts -> extensions/mcp/mcp-security-and-catalog.test.ts
11-mcp-codemode-web | harness/mcp/meta-and-retry.test.ts -> extensions/mcp/runtime/meta-and-retry.test.ts
11-mcp-codemode-web | harness/mcp/prompts-capability.test.ts -> extensions/mcp/runtime/prompts-capability.test.ts
11-mcp-codemode-web | harness/mcp/runtime/tool-pinning.test.ts -> extensions/mcp/runtime/tool-pinning.test.ts
11-mcp-codemode-web | harness/web/web-api-first.test.ts -> extensions/web/web-api-first.test.ts
11-mcp-codemode-web | harness/web/web-default-off.test.ts -> extensions/web/web-default-off.test.ts
11-mcp-codemode-web | harness/web/web-fast-and-search.test.ts -> extensions/web/web-fast-and-search.test.ts
11-mcp-codemode-web | harness/web/web-v2.test.ts -> extensions/web/web-v2.test.ts
11-mcp-codemode-web | mcp-command.test.ts -> extensions/mcp/cli/mcp-command.test.ts
11-mcp-codemode-web | mcp-conformance/README.md -> extensions/mcp/conformance/README.md
11-mcp-codemode-web | mcp-conformance/baseline.json -> extensions/mcp/conformance/baseline.json
11-mcp-codemode-web | mcp-conformance/client.ts -> extensions/mcp/conformance/client.ts
11-mcp-codemode-web | mcp-conformance/run.ts -> extensions/mcp/conformance/run.ts
11-mcp-codemode-web | mcp-extension.test.ts -> extensions/mcp/mcp-extension.test.ts
11-mcp-codemode-web | mcp-policy-and-strict.test.ts -> extensions/mcp/mcp-policy-and-strict.test.ts
11-mcp-codemode-web | mcp-secret-redaction.test.ts -> extensions/mcp/runtime/mcp-secret-redaction.test.ts
11-mcp-codemode-web | mcp-tools-channel.test.ts -> extensions/mcp/mcp-tools-channel.test.ts
11-mcp-codemode-web | tool-search.test.ts -> extensions/tool-search/tool-search.test.ts
12-rest | harness/env-settings/default-env.test.ts -> extensions/env-settings/default-env.test.ts
12-rest | harness/env-settings/env-settings.test.ts -> extensions/env-settings/env-settings.test.ts
12-rest | harness/env-settings/project-env.test.ts -> extensions/env-settings/project-env.test.ts
12-rest | harness/git-checkpoint/bash-changes.test.ts -> extensions/git-checkpoint/bash-changes.test.ts
12-rest | harness/git-checkpoint/git-checkpoint-rewind-safety.test.ts -> extensions/git-checkpoint/git-checkpoint-rewind-safety.test.ts
12-rest | harness/git-checkpoint/git-checkpoint.test.ts -> extensions/git-checkpoint/git-checkpoint.test.ts
12-rest | harness/git-checkpoint/hardening.test.ts -> extensions/git-checkpoint/hardening.test.ts
12-rest | harness/git-checkpoint/redo.test.ts -> extensions/git-checkpoint/redo.test.ts
12-rest | harness/git-checkpoint/rewind-summarize.test.ts -> extensions/git-checkpoint/rewind-summarize.test.ts
12-rest | harness/git-checkpoint/rewind/real-session.ts -> extensions/git-checkpoint/rewind/real-session.ts
12-rest | harness/git-checkpoint/rewind/rewind-snapshots.test.ts -> extensions/git-checkpoint/rewind/rewind-snapshots.test.ts
12-rest | harness/git-checkpoint/session-helper.ts -> extensions/git-checkpoint/checkpoint-session-driver.ts
12-rest | harness/gpt-base-prompt/model-prompt.test.ts -> extensions/gpt-base-prompt/model-prompt.test.ts
12-rest | harness/lsp/config.test.ts -> extensions/lsp/config.test.ts
12-rest | harness/lsp/extension.test.ts -> extensions/lsp/extension.test.ts
12-rest | harness/lsp/fixtures/fake-server.mjs -> extensions/lsp/fixtures/fake-server.mjs
12-rest | harness/lsp/glob-paths.test.ts -> extensions/lsp/glob-paths.test.ts
12-rest | harness/lsp/init-failure-retry.test.ts -> extensions/lsp/init-failure-retry.test.ts
12-rest | harness/lsp/output.test.ts -> extensions/lsp/output.test.ts
12-rest | harness/lsp/post-edit.test.ts -> extensions/lsp/post-edit.test.ts
12-rest | harness/lsp/reactive/reactive-diagnostics.test.ts -> extensions/lsp/reactive/reactive-diagnostics.test.ts
12-rest | harness/lsp/shutdown.test.ts -> extensions/lsp/shutdown.test.ts
12-rest | harness/lsp/v2/lsp-v2.test.ts -> extensions/lsp/v2/lsp-v2.test.ts
12-rest | harness/memory/cap-index.test.ts -> extensions/memory/cap-index.test.ts
12-rest | harness/memory/claude-storage.test.ts -> extensions/memory/claude-storage.test.ts
12-rest | harness/memory/memory-notice.test.ts -> extensions/memory/memory-notice.test.ts
12-rest | harness/memory/scanner-standing.test.ts -> extensions/memory/scanner-standing.test.ts
12-rest | harness/memory/session-snapshot.test.ts -> extensions/memory/session-snapshot.test.ts
12-rest | harness/model-identity/model-identity.test.ts -> extensions/model-identity/model-identity.test.ts
12-rest | harness/monitor/background.test.ts -> extensions/monitor/background.test.ts
12-rest | harness/output-styles/builtin-styles.test.ts -> extensions/output-styles/builtin-styles.test.ts
12-rest | harness/settings-flags/settings-flags.test.ts -> extensions/settings-flags/settings-flags.test.ts
12-rest | harness/status-line/default-config.test.ts -> extensions/status-line/default-config.test.ts
12-rest | harness/status-line/fallback.test.ts -> extensions/status-line/fallback.test.ts
12-rest | harness/status-line/provider.test.ts -> extensions/status-line/provider.test.ts
12-rest | harness/status-line/statusline-multiline.test.ts -> extensions/status-line/statusline-multiline.test.ts
12-rest | init-prompt.test.ts -> extensions/init/init-prompt.test.ts
12-rest | llama-extension.test.ts -> extensions/llama/llama-extension.test.ts
```

## Prova de que nada se perdeu

### Baseline (antes de mover)

Comando: `python3 ~/.local/state/nycode-epic/bin/vitest-file-results.py run packages/coding-agent ~/.local/state/nycode-epic/briefs/coding-agent-test-layout-L05D.txt ~/.local/state/nycode-epic/test-layout/L05D-before.tsv` (2026-12-02, 11 chunks de 40, todos com saída 0).

```text
~/.local/state/nycode-epic/test-layout/L05D-before.tsv: 405 files, tests passed 3768, failed 0, skipped 2
~/.local/state/nycode-epic/test-layout/L05D-before.tsv: files by status {'passed': 370, 'not-run': 35}
```

Os 35 `not-run` são arquivos de apoio, dados e scripts que o Vitest não carrega (fixtures JSON, `*.mjs`, `*.ts` de apoio, README, `mcp-conformance/run.ts`). Os 2 testes pulados: `transcript-rendering/estado/theme-contrast.test.ts` (1) e `subagent/fleet/fleet.test.ts` (1).

### Falhas que já existiam

Nenhuma: 0 testes com falha no baseline.

### Depois do último lote

Comando (o mesmo da baseline, com o arquivo de saída novo): `python3 ~/.local/state/nycode-epic/bin/vitest-file-results.py run packages/coding-agent ~/.local/state/nycode-epic/briefs/coding-agent-test-layout-L05D.txt ~/.local/state/nycode-epic/test-layout/L05D-after-final.tsv` (2026-12-02, depois do biome e das correções de comentário; 11 chunks, todos com saída 0). A ferramenta segue `applied-moves.tsv`, então cada arquivo da lista é executado no caminho novo (os 2 que ficaram para outra lane, no caminho antigo).

```text
before: 405 files, tests passed 3768, failed 0, skipped 2
before: files by status {'passed': 370, 'not-run': 35}
after: 405 files, tests passed 3768, failed 0, skipped 2
after: files by status {'passed': 370, 'not-run': 35}
0 differences
```

`compare ... L05D-before.tsv ... L05D-after-final.tsv` imprimiu `0 differences`. Uma primeira rodada (`L05D-after.tsv`, antes do biome e dos comentários) deu o mesmo resultado: 405 arquivos, 3768 passaram, 0 falharam, 2 pulados, `0 differences`.

Outras provas, todas na árvore final:

| verificação | resultado |
|---|---|
| `tsc --noEmit` filtrado para `packages/coding-agent/` | 0 erros |
| `node scripts/check-ts-relative-imports.mjs` | saída 0 |
| `node_modules/.bin/biome check --write packages/coding-agent/test/extensions` | 388 arquivos verificados, 10 reformatados (todos em `_shared/`, sem mudança de lógica: o Vitest depois deu `0 differences`); segunda passada: `No fixes applied` |
| `check-path-fragments.py packages/coding-agent/test/extensions` | 3 STALE no primeiro passe, corrigidos (abaixo); depois: `0 path fragments named something at a base tree and name nothing now` |
| `structure.py` na subárvore | 0 `over-7-code-files`; 2 `over-800-lines` (abaixo) |

STALE corrigidos (comentários que citavam caminhos de teste; sem efeito em lógica):

- `claude-hooks/bridge/hook-rewrite-recheck.test.ts:96`: `test/harness/permissions/guard-bypasses.test.ts` -> `test/core/permissions/guard/guard-bypasses.test.ts` (o arquivo existe nesse caminho, movido por outra lane).
- `subagent/fleet/sync/fleet-sync.test.ts:3`: `test/harness/subagent/fleet/sync/fleet-sync.test.ts` -> `test/extensions/subagent/fleet/sync/fleet-sync.test.ts`.
- `subagent/transcript/render.test.ts:3`: `test/harness/subagent/transcript/render.test.ts` -> `test/extensions/subagent/transcript/render.test.ts`.

Um comentário que a ferramenta não marca como STALE porque o alvo ainda existe: `_shared/ui/a11y.test.ts:2` cita `test/harness/core/appearance/header-no-color.test.ts` (arquivo de outra lane). Quem o mover verá a menção; não é meu arquivo de destino.

Correções à mão que a ferramenta não faz (caminhos para alvos fora de `packages/` ou fora do git, em `new URL(..., import.meta.url)` e comentários):

- `image-open/image-open.test.ts:162`: `../../../../dist/bundle/cli.js` -> `../../../dist/bundle/cli.js`.
- `claude-compat/clear.test.ts:202`: `../../../../../../docs/claude-code-compat.md` -> `../../../../../docs/claude-code-compat.md`.
- `subagent/section-nav/native/native-harness.ts:14`: `../../../../dist/bundle/cli.js` -> `../../../../../dist/bundle/cli.js`.
- `mcp/conformance/run.ts:276` (texto de uso) e `mcp/conformance/README.md:30-31`: `packages/coding-agent/test/mcp-conformance/run.ts` -> `packages/coding-agent/test/extensions/mcp/conformance/run.ts`. `node packages/coding-agent/test/extensions/mcp/conformance/run.ts --help` imprime o uso.
- 5 comentários em `transcript-rendering/tools/**`: `base.ts` -> `tool-render-fixtures.ts`.

Não rodado nesta lane: a execução completa de `mcp/conformance/run.ts` (baixa a suíte fixada da rede), `npm run check`, `./test.sh` e build; o gate é do orquestrador.

## Estrutura (antes e depois)

Método: contagem de arquivos de código (`.ts .tsx .js .mjs .cjs .py .sh`) diretos por diretório, em `git ls-tree HEAD` (antes) e no disco (depois); `structure.py` + `structure-summary.py` para os limites.

| | antes (HEAD) | depois |
|---|---|---|
| diretórios que guardam os 405 arquivos | 135 (`test/harness/**`, `test/devin/**`, `test/mcp-conformance/` e a raiz `test/`) | 140 sob `test/extensions/` (inclui os de passagem, como `_shared/` e `subagent/`) |
| arquivos de código da minha lista (os outros 14 são dados e README) | 391 (15 soltos da raiz de `test/`, `harness/`, `devin/`, `mcp-conformance/`) | 389 em `test/extensions/` (mais 2 que ficaram para outra lane); 390 no disco contando o `ui-handoff.test.ts` da L05C |
| diretórios com mais de 7 arquivos de código diretos | 1: a raiz `packages/coding-agent/test/` (362 arquivos de código diretos no HEAD, 15 deles da minha lista) | 0 na subárvore (`over-7-code-files` sem linha para `test/extensions`) |
| diretórios com exatamente 7 | (os de `harness/` já respeitavam o limite) | 12: `_shared/settings`, `claude-hooks`, `diagnostics`, `git-checkpoint`, `lsp`, `mcp`, `notify`, `plan-mode/rules`, `plan-mode/view`, `subagent/fleet`, `subagent/fleet-ui`, `transcript-rendering/tools/cards` |
| arquivos acima de 800 linhas | 2 | os mesmos 2 (movimento puro): `llama/llama-extension.test.ts` (820) e `mcp/mcp-extension.test.ts` (969) |

Ainda em `packages/coding-agent`, `structure.py` mostra 1 `over-7-code-files`: a raiz `test/` (66 arquivos de código diretos agora, porque as lanes L05C e L05E ainda movem os seus); não é da minha subárvore.

Diretórios que esvaziaram e sumiram: `test/devin/`, `test/mcp-conformance/`, `test/harness/extensions/` e todo `test/harness/**` da minha lista. Restam em `test/harness/`: `commands/` e `core/` (outras lanes) e `ui-display/native/native-cli-e2e.test.ts` (arquivo de outra lane, ver acima).

`test/extensions/ui-handoff.test.ts` (L05C) já está na raiz de `test/extensions/`, ao lado de `builtin-extensions.test.ts`: são 2 arquivos de código ali.

### Partição proposta para a fase 2

Cada grupo junta `src/extensions/<nome>/` e `test/extensions/<nome>/` (linhas de arquivos `.ts .tsx .js .mjs .cjs`, medidas em 2026-12-02; total 173307). Grupos disjuntos de cerca de 10000 linhas no máximo; `subagent` (27884) e `transcript-rendering` (15352) são divididos por subdiretório (o mesmo vale para `claude-compat`, 11639). Arquivos acima de 800 linhas dentro dos grupos: `mcp/index.ts` (1516, fonte), `mcp-extension.test.ts` (969), `llama-extension.test.ts` (820), `codemode/execute.ts` (910, fonte).

| # | grupo | linhas | acima de 800 |
|---|---|---|---|
| 1 | `subagent`: `fleet`, `fleet-fixtures`, `detach`, `stall`, `settle`, `respawn`, `checkpoint`, `notices` | 7251 | |
| 2 | `subagent`: `fleet-ui`, `section-nav`, `render`, `todo-sync`, `nesting`, `env`, `fork` | 8077 | |
| 3 | `subagent`: `core`, `routing`, `handback`, `typed-output` e os arquivos da raiz | 7587 | |
| 4 | `subagent`: `team`, `transcript`, `registry` | 4969 | |
| 5 | `transcript-rendering`: `tools`, `header`, `icons`, `tool-headers`, `question`, `mcp`, `memory`, `frame`, `run` | 8060 | |
| 6 | `transcript-rendering`: raiz, `motion`, `plan`, `subagents` | 7292 | |
| 7 | `claude-compat`: `commands`, `runbooks`, `directory`, raiz; mais `claude-commands`, `claude-rules` | 7851 | |
| 8 | `claude-compat`: `vim`, `lifecycle`, `interface`, `permissions`; mais `claude-skills` | 8641 | |
| 9 | `mcp` | 10329 | `mcp/index.ts`, `mcp-extension.test.ts` |
| 10 | `diagnostics`, `monitor` | 9109 | |
| 11 | `plan-mode`, `plan-gate`, `completion-gate` | 9120 | |
| 12 | `devin`, `llama` | 10020 | `llama-extension.test.ts` |
| 13 | `claude-hooks`, `hook-message-view`, `env-settings`, `settings-flags`, `output-styles`, `init` | 9221 | |
| 14 | `ui`, `sheet-dialogs`, `chat-margin`, `sticky-prompt`, `footer`, `status-line` | 10037 | |
| 15 | `_shared`, `goal` | 10059 | |
| 16 | `git-checkpoint`, `lsp`, `dap`, `syntax-check`, `commit`, `worktree-tools`, `notebook-edit`, `hashline-edit` | 9540 | |
| 17 | `run`, `todo`, `question`, `workflows`, `process-tree` | 9606 | |
| 18 | `web`, `codemode`, `memory`, `tool-search`, `cross-session` | 8486 | `codemode/execute.ts` |
| 19 | `command-palette`, `code-blocks`, `image-open`, `queued-messages`, `dev-commands`, `context-usage`, `session-title`, `compaction-controls`, `auto-resume`, `ui-handoff.test.ts` | 8394 | |
| 20 | `apply-patch`, `model-lock`, `headless-lean`, `ponytail`, `tool-guards`, `bash-main-guard`, `gpt-base-prompt`, `secrets-obfuscator`, `docs-pointer`, `fallback-chains`, `effort-sandwich`, `model-identity`, `prefix-cache-1h`, `ultrathink-keyword`, `notify`, `context-file-imports`, `index.ts` e `builtin-extensions.test.ts` da raiz | 9658 | |

## Ripples

MENTIONS por lote (cabeçalho da ferramenta `apply-move-map.py` ao aplicar; conta as linhas fora do lote que ainda citam um caminho antigo):

| lote | movimentos | MENTIONS |
|---|---|---|
| 01-shared | 18 | 28 |
| 02-small-extensions | 64 | 55 |
| 03-diagnostics | 12 | 2 |
| 04-claude-compat | 35 | 40 |
| 05-transcript-rendering | 33 | 0 |
| 06-ui | 11 | 17 |
| 07-devin | 24 | 20 |
| 08-claude-hooks-skills | 32 | 1 |
| 09-plan-todo-goal-question | 40 | 52 |
| 10-subagent | 69 | 72 |
| 11-mcp-codemode-web | 27 | 30 |
| 12-rest | 38 | 33 |
| total | 403 | 350 |

Varredura final (depois de todos os lotes): `rg --hidden -n -F -f <403 caminhos antigos sem o prefixo "packages/coding-agent/">` no repositório inteiro, fora de `node_modules`, `.git`, desta subárvore e dos relatórios e mapas do épico: 394 linhas em 59 arquivos. Dessas, **379 são menções com caminho completo em `docs/`** (364 em `docs/audits/**`, registros históricos; 15 em `docs/specs`, `docs/migration`, `docs/perf` e `docs/harness`): só contadas, sem linha de ripple, como manda o contrato. As 15 restantes (fora de `docs/`) e as chaves por glob ou regex que a varredura por caminho exato não acha (`rg` por `test/harness`, `harness/extensions`, `test/devin`, `test/mcp-conformance`) estão na tabela. Conferi também `.gitleaksignore`, `AGENTS.md` (só cita `test/harness/statusline/`, da L05E), `docs/bench/coverage-map.json`, `bench/classify/affects.py`, `vitest.config.ts` e `package.json` do pacote: sem citação de caminhos da minha lista.

`path | texto antigo exato | texto novo exato | por quê` (31 entradas; nenhuma aplicada por mim, são do orquestrador):

| path | texto antigo | texto novo | por quê |
|---|---|---|---|
| `package.json:41` | `node packages/coding-agent/test/mcp-conformance/run.ts` | `node packages/coding-agent/test/extensions/mcp/conformance/run.ts` | script `test:mcp-conformance` (CI, job `mcp-conformance`); sem isso o job quebra. Crítico. |
| `.github/workflows/ci.yml:159` | `packages/coding-agent/test/mcp-conformance/baseline.json` | `packages/coding-agent/test/extensions/mcp/conformance/baseline.json` | comentário do job |
| `knip.json:102` | `"test/mcp-conformance/{run,client}.ts"` | `"test/extensions/mcp/conformance/{run,client}.ts"` | entrada do knip (glob); `run.ts` e `client.ts` seguem como entradas |
| `.leak-allow:57` | `packages/coding-agent/test/harness/extensions/diagnostics/index.test.ts:` | `packages/coding-agent/test/extensions/diagnostics/index.test.ts:` | chave da lista de exceções (caminho do arquivo) |
| `.leak-allow:58` | `packages/coding-agent/test/harness/extensions/diagnostics/obs/correlacao.test.ts:` | `packages/coding-agent/test/extensions/diagnostics/observability/trace-correlation.test.ts:` | idem (arquivo renomeado) |
| `.leak-allow:59` | `packages/coding-agent/test/harness/extensions/hook-message-view/index.test.ts:` | `packages/coding-agent/test/extensions/hook-message-view/index.test.ts:` | idem |
| `.leak-allow:122` | `packages/coding-agent/test/harness/claude-skills/extended/skill-tool-and-nested.test.ts:` | `packages/coding-agent/test/extensions/claude-skills/skill-tool-and-nested.test.ts:` | idem |
| `.leak-allow:124` | `packages/coding-agent/test/harness/extensions/context-usage/context-view.test.ts:` | `packages/coding-agent/test/extensions/context-usage/context-view.test.ts:` | idem |
| `.leak-allow:125` | `packages/coding-agent/test/harness/extensions/sheet-dialogs/info.test.ts:` | `packages/coding-agent/test/extensions/sheet-dialogs/info.test.ts:` | idem |
| `.gitleaks.toml:33 e :41` | `packages/coding-agent/test/harness/extensions/diagnostics/obs/otlp-export\.test\.ts$` | `packages/coding-agent/test/extensions/diagnostics/observability/otlp-export\.test\.ts$` | regex de allowlist, 2 linhas (o arquivo é o mesmo, só moveu) |
| `scripts/fork/seams.txt:12` | `packages/coding-agent/test/harness/extensions/registry/builtin-extensions.test.ts` | `packages/coding-agent/test/extensions/builtin-extensions.test.ts` | costura K5; `check-seams.sh --strict` exige o teste no caminho |
| `scripts/ci/lint/criterio2/criterio2-allow.txt:20` | `packages/coding-agent/test/harness/env-settings/env-settings.test.ts` | `packages/coding-agent/test/extensions/env-settings/env-settings.test.ts` | chave da allowlist |
| `scripts/ci/lint/criterio2/criterio2-allow.txt:21` | `packages/coding-agent/test/harness/_shared/config-dir.test.ts` | `packages/coding-agent/test/extensions/_shared/settings/config-dir.test.ts` | idem |
| `scripts/ci/lint/criterio2/criterio2-allow.txt:25` | `packages/coding-agent/test/harness/memory/claude-storage.test.ts` | `packages/coding-agent/test/extensions/memory/claude-storage.test.ts` | idem |
| `scripts/ci/lint/criterio2/criterio2-allow.txt:26` | `packages/coding-agent/test/harness/claude-hooks/fixtures/*.json` | `packages/coding-agent/test/extensions/claude-hooks/fixtures/*.json` | glob dos 9 payloads de hook (chave por glob) |
| `scripts/ci/lint/residuo/residuo-allow.txt:21` | `packages/coding-agent/test/harness/claude-hooks/fixtures/*` | `packages/coding-agent/test/extensions/claude-hooks/fixtures/*` | glob (chave por glob) |
| `scripts/ci/lint/residuo/residuo-allow.txt:29` | `packages/coding-agent/test/harness/extensions/headless-lean/index.test.ts` | `packages/coding-agent/test/extensions/headless-lean/index.test.ts` | chave da allowlist |
| `scripts/fork/rename.py:42` | `"packages/coding-agent/test/harness/claude-hooks/fixtures/"` | `"packages/coding-agent/test/extensions/claude-hooks/fixtures/"` | lista de exclusão do rename (payloads reais); sem isso o rename reescreveria os dados |
| `scripts/ci/stryker/vitest.stryker.config.ts:12` | `"test/harness/extensions/completion-gate/**/*.test.ts"` | `"test/extensions/completion-gate/**/*.test.ts"` | glob do Stryker; sem isso o teste do gate de conclusão sai da mutação |
| `scripts/ci/lint/structure_changed.py:31` | `"packages/coding-agent/test/harness/",` |     `"packages/coding-agent/test/harness/",\n\n    "packages/coding-agent/test/extensions/",` | `OWN_PREFIXES`: arquivos de autoria nycode sob o limite de 800 linhas e 7 arquivos; a subárvore nova precisa entrar (decisão do orquestrador se `harness/` fica) |
| `NOTICE:29` | `packages/coding-agent/test/devin/fixtures/` | `packages/coding-agent/test/extensions/devin/fixtures/` | atribuição do fixture `contract.json` |
| `.nycode/skills/terminal-design.md:80` | `packages/coding-agent/test/harness/extensions/ui*` | `packages/coding-agent/test/extensions/ui*` | glob na instrução do skill (cobre `ui/` e `ui-handoff.test.ts`) |
| `scripts/harness/ui-gates/terminal-sota/gate.sh:20` | `H=test/harness/extensions` | `H=test/extensions` | base dos caminhos `$H/ui`, `$H/dev-commands/...`, `$H/sticky-prompt/...` (as linhas 22, 24 e 26 ficam iguais) |
| `scripts/harness/ui-gates/nycode-ui-final-gate.sh:24` | `H=test/harness` | `H=test/extensions` | base; exige trocar também os sufixos abaixo |
| `scripts/harness/ui-gates/nycode-ui-final-gate.sh:25, 28, 34, 36, 43, 45` | `$H/extensions/ui, $H/extensions/transcript-rendering, $H/extensions/todo/stale-reminder.test.ts, $H/extensions/notify, $H/extensions/syntax-check/index.test.ts, $H/extensions/docs-pointer/index.test.ts` | `$H/ui, $H/transcript-rendering, $H/todo/stale-reminder.test.ts, $H/notify, $H/syntax-check/index.test.ts, $H/docs-pointer/index.test.ts` | sem o `extensions/` do meio; `$H/git-checkpoint/...` e `$H/todo/todo-collapse.test.ts` (linhas 32 e 34) ficam iguais |
| `scripts/harness/ui-gates/nycode-ui-final-gate.sh:40` | `npx vitest --run $H  (todos os testes de test/harness)` | `decisão do orquestrador:`$H` agora é só `test/extensions`; o item 3 "todos os testes de harness" passa a cobrir só as extensões` | mudança de sentido, não de texto |
| `scripts/harness/ui-gates/lib.sh:47` | `git ls-files packages/coding-agent/src/extensions packages/coding-agent/test/harness` | `git ls-files packages/coding-agent/src/extensions packages/coding-agent/test/harness packages/coding-agent/test/extensions` | função `structure`: lista os arquivos checados pelo `structure_changed.py` |
| `scripts/harness/ui-gates/README.md:29, 31, 36` | ``test/harness/extensions/ui`; `vitest --run test/harness`; `test/harness`` | ``test/extensions/ui`; `vitest --run test/extensions`; `test/extensions`` | tabela de itens do gate (texto) |
| `packages/coding-agent/src/extensions/plan-gate/index.ts:16` | `test/harness/extensions/plan-gate/index.test.ts` | `test/extensions/plan-gate/index.test.ts` | comentário de código-fonte (arquivo de outra lane) |
| `docs/research/2026-12-02-observabilidade-sota.md:162` | `packages/coding-agent/test/harness/extensions/diagnostics/` | `packages/coding-agent/test/extensions/diagnostics/` | texto de doc |
| `apps/p2/docs/mcp-durable.md:390` | ``test/mcp-command.test.ts`, `test/mcp-extension.test.ts`` | ``test/extensions/mcp/cli/mcp-command.test.ts`, `test/extensions/mcp/mcp-extension.test.ts`` | texto de doc |

### Ripples para a L05E

Nenhum que dependa de mim: `packages/coding-agent/vitest.config.ts` e `packages/coding-agent/package.json` não citam caminhos da minha lista. `knip.json:97` (`test/harness/statusline/*.test.mjs`) e `AGENTS.md:69` são da L05E, não tocados. Dois pontos que a L05E deve saber: (1) `test/harness/ui-display/native/native-cli-e2e.test.ts` e `test/internal-git-hardening.test.ts` ficaram no lugar para ela mover (ver "Arquivos de outra lane"); (2) 12 diretórios de `test/extensions/` têm exatamente 7 arquivos de código, então um arquivo novo ali estoura o limite.

## Literais fora de posição de import

Comando (depois do aviso do orquestrador sobre a ferramenta de movimento, na árvore final): `python3 ~/.local/state/nycode-epic/bin/audit-path-literal-rewrites.py --all --prefix packages/coding-agent/test/extensions` (todos os meus arquivos movidos estão sob esse prefixo; não movi arquivo para outro diretório).

```text
2 CHANGED bare; 5 CHANGED anchored; 0 NEW bare; 0 NEW anchored
```

**Restaurados: nenhum.** Li cada uma das 7 linhas e todas são caminho relativo ao próprio arquivo (a reescrita é correta); nenhuma é dado de teste nem checagem de caminho. Conferi que cada alvo existe na árvore final (`fs.existsSync` do literal resolvido a partir do diretório do arquivo).

| arquivo:linha | antes | depois | classe | motivo para manter |
|---|---|---|---|---|
| `claude-commands/runbook-commands.test.ts:11` | `../../../../../resources` | `../../../resources` | anchored (`import.meta.dirname`) | o arquivo subiu de `test/harness/extensions/claude-compat/runbooks/` para `test/extensions/claude-commands/`; o alvo é `packages/coding-agent/resources` e existe |
| `claude-compat/commands/settings.test.ts:32` | `../../../../../src/extensions/claude-compat/commands/settings/store.ts` | `../../../../src/extensions/claude-compat/commands/settings/store.ts` | anchored | caminho para o código-fonte, existe |
| `claude-compat/runbooks/usage.test.ts:18` | `../../../../../src/extensions/claude-compat/runbooks/usage.ts` | `../../../../src/extensions/claude-compat/runbooks/usage.ts` | bare só porque o statement tem 3 linhas; a linha 17 traz `fileURLToPath(import.meta.url)` | caminho relativo ao arquivo, existe |
| `command-palette/catalog.test.ts:34` | `../core/slash-commands.ts` | `../core/resources/slash-commands.ts` | bare: `raiz` vem de `keybinding-fixtures.ts:6` (`fileURLToPath(new URL("../../../src/extensions", import.meta.url))`, ou seja `src/extensions`) | a mudança não é minha: a lane do `src` moveu `src/core/slash-commands.ts` para `src/core/resources/slash-commands.ts`; o literal acompanha o arquivo real, que existe só no caminho novo |
| `mcp/cli/mcp-command.test.ts:10` | `../../mcp/test/fixtures/stdio-server.mjs` | `../../../../../mcp/test/transports/fixtures/stdio-server.mjs` | anchored (`import.meta.dirname`) | aponta para `packages/mcp/test/transports/fixtures/stdio-server.mjs`, que existe (o `transports/` veio da lane do pacote `mcp`) |
| `mcp/conformance/run.ts:35` | `../../src/experimental/source-resolver.ts` | `../../../../src/experimental/source-resolver.ts` | anchored (`here` vem de `import.meta.url`) | existe |
| `subagent/delegation-e2e.test.ts:112` | `../src/cli.ts` | `../../../src/cli.ts` | anchored (`import.meta.dirname`) | existe |

Conferência independente, porque a ferramenta de auditoria não lista os literais de `new URL("...", import.meta.url)` (ela os trata como posição de import): comparei, arquivo a arquivo, o multiconjunto de literais relativos fora de `import`/`vi.mock` entre `git show HEAD:<caminho antigo>` e o arquivo novo, para todo arquivo da lista presente no HEAD (39 arquivos da lista não existiam no HEAD; para esses a auditoria usa as bases do épico e não achou nada, e listei à mão os literais deles). Diferenças: só literais de caminho relativo ao próprio arquivo, todos com alvo existente: `claude-compat/clear.test.ts:202` (`docs/claude-code-compat.md`, 6 -> 5 níveis, à mão), `command-palette/keybinding-fixtures.ts:6` (`src/extensions`), `image-open/image-open.test.ts:161,194,195,321` (`dist/bundle/cli.js` à mão, `src/extensions/image-open/index.ts` e `./native-fixture.ts` -> `./native-click-fixture.ts`, o arquivo renomeado), `transcript-rendering/theme-contrast.test.ts:8` (`src/modes/interactive/theme/`), `subagent/section-nav/native/native-harness.ts:14` (`dist/bundle/cli.js`, à mão), mais os 7 da tabela. Nenhum literal só de pontos (`"./"`, `"../"`) ou de dado mudou. Dados que continuam como estavam: `ui/diff.test.ts:540` (`../escape.txt`), `claude-compat/commands/settings.test.ts:80` (`../../x y`), `subagent/fleet/fleet.test.ts:29-36` (`../evil`, `../x`), `subagent/nesting/tree-limits.test.ts:131` (`../escape.ts`), `subagent/nesting/subagent-nesting.test.ts:51` (`../x`), `devin/catalog/catalog.test.ts:116` (`../x`), `lsp/glob-paths.test.ts:28,96` (`./src/a.ts`, `./bin/s`), `lsp/v2/lsp-v2.test.ts:121` (`../other/a`), `diagnostics/observability/trace-correlation.test.ts:480` e `observability-integration.test.ts:486` (`../x`, `../fg-abc123`), `claude-hooks/hook-sources.test.ts:49,55` (`./extra.json`).

Segmentos `".."` (a regra nova da ferramenta nunca os reescreve): `claude-hooks/internal/core-notes.test.ts:10` (`join(import.meta.dirname, "..", "fixtures", name)`: relativo ao arquivo, os dados `claude-hooks/fixtures/` moveram junto, então segue válido) e `ui/index.test.ts:10` (`new URL("..", import.meta.url)` guardado em `_src`, que ninguém usa; sem efeito). Os demais `".."` do subtree são `mkdirSync(join(file, ".."))` e `join(work, "..", ...)` sobre diretórios temporários, sem relação com o local do arquivo.

Os 12 lotes rodaram com a versão antiga da ferramenta, que ainda não imprimia linhas REVIEW. Em compensação rodei, antes de cada lote, um pré-check de `import.meta`, `new URL`, literais `../` e `vi.mock`, e depois de cada lote o tsc e o Vitest dos arquivos movidos; a auditoria nova e a conferência contra o HEAD confirmam o resultado.

Nada fora da minha lista foi editado por causa disso, e não há ripple novo.

## Testes instáveis

Nenhum até agora.

## O que não foi feito e por quê

- **Não dividi os 2 arquivos acima de 800 linhas** (`llama/llama-extension.test.ts`, 820; `mcp/mcp-extension.test.ts`, 969): a lane é de movimento puro, sem dividir arquivo (o contrato manda as divisões para a fase 2). Constam na partição proposta (grupos 9 e 12).
- **Não movi 2 arquivos da lista**: `test/harness/ui-display/native/native-cli-e2e.test.ts` e `test/internal-git-hardening.test.ts`, que testam código fora de `src/extensions` (`src/modes/interactive/send-now/` e `src/git/git.ts`). Ficam sob "Arquivos de outra lane" com destino proposto.
- **Não apliquei nenhum ripple** (só os arquivos da minha subárvore e este relatório são meus): `package.json` raiz, `ci.yml`, `knip.json`, allowlists, scripts de gate e docs estão na tabela de ripples. O mais urgente é o `package.json:41`, que quebra o job `mcp-conformance` do CI se ficar para trás.
- **Não rodei** a suíte de conformidade MCP inteira (precisa de rede para baixar a suíte fixada), `npm run check`, `./test.sh` nem build. Só provei `mcp/conformance/run.ts --help`. O gate completo é do orquestrador.
- **Não toquei** nos testes de extensão que ficaram fora da minha lista e têm dono em outra lane: `test/mcp-manager-view.test.ts`, `test/mcp-oauth-refresh.test.ts`, `test/mcp-oauth-store.test.ts`, `test/codemode-renderer.test.ts`, `test/codemode-worker-config.test.ts`. Pela regra do espelho, o destino natural é `test/extensions/mcp/**` e `test/extensions/codemode/**`; como `mcp/` já tem 7 de 7 arquivos diretos, os de `mcp-*` teriam de ir para subdiretórios (por exemplo `mcp/oauth/`).
- **Não mudei** nenhuma asserção, nome de teste ou lógica. Os 10 arquivos que o biome reformatou (`_shared/`) não mudaram de lógica; as únicas edições à mão estão listadas em "Depois do último lote".
- **Risco aberto**: as lanes L05C e L05E também aplicam mapas, e a ferramenta reescreve imports no repositório inteiro; um arquivo meu pode mudar sob os pés. A prova final foi rodada depois do último lote meu, com `0 differences`; rodar de novo no fim da integração custa uma rodada de 5 a 8 minutos.
