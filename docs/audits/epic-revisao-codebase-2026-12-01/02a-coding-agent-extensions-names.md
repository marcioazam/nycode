# L02A: nomes e layout de `packages/coding-agent/src/extensions` (só movimento)

Lane L02A do épico de revisão. Contratos: `contrato-de-layout.md`, `contrato-de-lane.md`; ordem de trabalho:
`01-nomes.md` seções 6 (linhas 1-15 e a metade `extensions/ui/btw` da linha 17) e 8 (R1-R6). `P` = `packages/coding-agent`.

Status: em andamento.

## Prova: diretório e id não se acoplam

Comando do brief (`rg -n "builtin:|extensions/\$\{|readdir|import\.meta\.(url|dirname)|__dirname" ...`; o
`resource-loader` mudou para `src/core/resources/`, incluído) e leitura do registro e do carregador:

- `src/extensions/index.ts:75-159`: cada entrada é `{ name: "<literal>", factory: <import estático> }`. O id vem só do
  literal; o diretório só do especificador do import. Nenhum caminho é derivado do id.
- `src/core/resources/package-manager.ts:288,1198-1228`, `resource-loader.ts:153,828`, `source-info.ts:28-29`: tratam
  `builtin:<name>` como nome de recurso resolvido contra a lista de nomes do registro; nada lê `src/extensions/<dir>`.
- `src/core/extensions/loader.ts:92-115`: `import.meta.url` resolve só `index.js`, `packages/` e
  `nycode-ai-extension-view.js` (fora das extensões). `loader.ts:952` faz `readdirSync` de diretórios de extensões do
  usuário, não das embutidas.
- Dentro de `src/extensions`, `import.meta.url` só aparece em `syntax-check`, `devin`, `claude-compat/runbooks` (não
  renomeados); `readdir` só lê diretórios de dados (`.claude/rules`, `/proc`, sessões), nunca a árvore de fontes.
- Testes: `test/harness/extensions/registry/builtin-extensions.test.ts` verifica ids (`name`), não diretórios. Nenhum
  teste afirma "diretório = id" (`rg 'readdirSync\([^)]*extensions' P/test scripts` vazio). Contrato de teste não muda.

Conclusão: nenhum acoplamento em código de produção; todas as linhas 1-15 e 17 (metade `ui/btw`) podem seguir. Depois
das renomeações, diretório e id divergem nas extensões renomeadas (intencional, R5).

## Baseline (antes de mover)

- `node_modules/.bin/tsc --noEmit | grep ^packages/coding-agent`: 6 erros, todos `TS2307 Cannot find module
  '@nycode/ai/{api,utils}/...'` (exports do pacote `ai` em movimento pela lane L06A; fora daqui):
  `agent-session.ts`, `sdk.ts`, `settings-defaults.ts`, `llama/provider.ts` (2), `mcp/oauth/oauth.ts`.
- `node scripts/check-ts-relative-imports.mjs`: exit 0.
- Testes dos espelhos + registro (`test/harness/extensions/{comandos,contexto,diagnostico,folha,processos,
  travar-modelos,hook-msgs,up-dequeue,ui-visual,ui,registry}`, `test/harness/{commands,hooks,context-imports,
  skills-compat,model-prompt}`): 101 arquivos, 82 falham / 19 passam; 199 testes, 1 falha / 198 passam. Causa das 82
  falhas de arquivo: `Cannot find package '@nycode/ai/utils/retry'` importado por `src/core/settings/settings-defaults.ts`
  (mesma causa externa do tsc). A falha de teste: `comandos/catalog.test.ts:35` lê `../core/slash-commands.ts`, que a
  lane L01A moveu para `src/core/resources/slash-commands.ts`.
- Estrutura (`structure.py`): nenhum `over-7-code-files` em `P/src/extensions` nem em `P/test/harness`; `over-800-lines`:
  `codemode/execute.ts` (910), `mcp/index.ts` (1516).

## Plano

Um lote por linha da tabela de 6, na ordem de 8 (13, 14, 9, 7, 10, 5, 1, 3, 6, 2, 11, 12, 15, 4, 8), depois `ui/btw`
(17) e um lote de arquivos com nome em português fora dos diretórios renomeados (16). Mapas em
`layout-maps/L02A-<lote>.tsv`. Renomeações de arquivo dentro de um diretório renomeado vão no lote dele.

### Decisões

- Espelho de `commands` (linha 2): `test/harness/commands/` tem 4 testes; só `commands-override-restore.test.ts` e
  `commands-print.test.ts` importam `src/extensions/commands`. `ralph-loop.test.ts` (recurso `resources/commands`) e
  `update-binary.test.ts` (`package-manager-cli.ts`) não são espelho e ficam em `test/harness/commands/`.
- Linha 15, subdiretório `read`: a auditoria propõe `edit-header` "(só tem o cabeçalho do Edit e chips)", mas
  `read/chips.ts:1-2` é "Read em chips" (cabeçalho da ferramenta Read) e `read/cabecalho-edit.ts` é o fundo do cabeçalho
  do Edit. `edit-header/` nomearia errado o arquivo do Read. Escolha: `tool-headers/` com `read-chips.ts` e
  `edit-header-background.ts`.
- Espelhos de teste: o diretório do espelho troca de nome; subdiretórios de teste só trocam quando espelham um
  subdiretório renomeado (`ui-visual/plano` -> `plan`); um arquivo de teste só troca de nome quando espelha um arquivo
  de fonte renomeado. `diagnostico/obs/` não espelha `observabilidade/` (tem `doctor.test.ts`, que é da raiz): fica.
  Os demais nomes em português dentro dos testes (`estado/`, `cartao/`, `chamadas/`, `leitura.test.ts`, ...) ficam
  para a lane de layout de testes.
- R4: renomeio as fábricas no `index.ts` do registro, a declaração `export default function <nome>` de cada extensão
  e os importadores nos meus caminhos. Importadores fora deles são ripples (seção própria).

### Renomeação de arquivos (passo 3), por responsabilidade lida no arquivo

| Antigo | Novo | Responsabilidade (cabeçalho do arquivo) |
|---|---|---|
| `_shared/model/trava.ts` | `_shared/model/model-lock-policy.ts` | formato, leitura (args/env) e decisão da trava de modelos |
| `bash-main-guard/espera.ts` | `bash-main-guard/foreground-wait.ts` | detecta comando bash que espera em primeiro plano |
| `comandos/atalhos.ts` | `command-palette/keybindings-editor.ts` | tela `/atalhos`: lista, filtra e regrava teclas |
| `comandos/painel.ts` | `command-palette/key-help-panel.ts` | painel `?` com as teclas efetivas |
| `comandos/paleta.ts` | `command-palette/palette-provider.ts` | provider de autocomplete da paleta `/` |
| `comandos/teclas.ts` | `command-palette/keybindings.ts` | teclas efetivas, marcas de conflito, gravação de `keybindings.json` |
| `diagnostico/contexto.ts` | `diagnostics/diagnostic-context.ts` | injeta o contexto de diagnóstico para o modelo |
| `diagnostico/painel.ts` | `diagnostics/panel.ts` | folha `/diagnostico` |
| `diagnostico/registro.ts` | `diagnostics/issue-log.ts` | registro de erros e avisos (memória, JSONL, caixa TSV) |
| `diagnostico/observabilidade/exportar.ts` | `diagnostics/observability/otlp-export.ts` | exportação OTLP (arquivo e HTTP) |
| `diagnostico/observabilidade/fio.ts` | `diagnostics/observability/wire-observer.ts` | embrulha o stream e gera spans `chat` |
| `diagnostico/observabilidade/trilha.ts` | `diagnostics/observability/span-trail.ts` | trilha de spans (com detector derivado: ver fase 2) |
| `folha/painel.ts` | `sheet-dialogs/overview-panel.ts` | comando `/painel`: visão geral |
| `image-open/fundo.ts` | `image-open/image-background.ts` | pinta a imagem do resultado no fundo da ferramenta |
| `notify/notificar.ts` | `notify/turn-notification.ts` | textos, sanitização e bytes OSC da notificação de fim de turno |
| `notify/painel.ts` | `notify/notifications-panel.ts` | painel `/notifications` |
| `notify/progresso.ts` | `notify/tab-progress.ts` | progresso na aba do terminal (OSC 9;4) |
| `notify/turno.ts` | `notify/turn-outcome.ts` | regras puras do fim de turno (desfecho, ausência, duração, causa) |
| `ui-visual/mcp/linha.ts` | `transcript-rendering/mcp/mcp-line.ts` | ferramentas MCP em uma linha |
| `ui-visual/memoria/linha.ts` | `transcript-rendering/memory/memory-line.ts` | ferramenta `memory` em uma linha |
| `ui-visual/moldura/nasce.ts` | `transcript-rendering/frame/rise-in.ts` | animação "nasce do fundo" |
| `ui-visual/moldura/quadro.ts` | `transcript-rendering/frame/result-frame.ts` | moldura do resultado de Read/Write |
| `ui-visual/motion/escrita.ts` | `transcript-rendering/motion/streaming-text.ts` | ritmo e tinta da escrita da resposta e do raciocínio |
| `ui-visual/motion/marcas.ts` | `transcript-rendering/motion/text-marks.ts` | sublinhado ondulado e links OSC 8 |
| `ui-visual/motion/vivo.ts` | `transcript-rendering/motion/tool-live-state.ts` | estado vivo das ferramentas (início, fim, redesenho) |
| `ui-visual/motion/nycode.ts` | `transcript-rendering/motion/wordmark.ts` | marca "nycode" do cabeçalho |
| `ui-visual/pergunta/bloco.ts` | `transcript-rendering/question/answer-block.ts` | resultado da ferramenta `question` |
| `ui-visual/plano/bloco.ts` | `transcript-rendering/plan/progress-block.ts` | bloco de progresso do plano |
| `ui-visual/plano/mensagem.ts` | `transcript-rendering/plan/execute-message.ts` | mensagem `[plan-mode-execute]` |
| `ui-visual/plano/modelo.ts` | `transcript-rendering/plan/plan-state.ts` | estado do plano a partir do ramo da sessão |
| `ui-visual/plano/pronto.ts` | `transcript-rendering/plan/plan-complete.ts` | resultado de `plan_mode_complete` |
| `ui-visual/read/cabecalho-edit.ts` | `transcript-rendering/tool-headers/edit-header-background.ts` | fundo do cabeçalho do Edit |
| `ui-visual/read/chips.ts` | `transcript-rendering/tool-headers/read-chips.ts` | cabeçalho do Read em pílulas |
| `ui-visual/run/banda.ts` | `transcript-rendering/run/run-strip.ts` | faixa de uma linha do `run` |
| `ui-visual/sub/chips.ts` | `transcript-rendering/subagents/subagent-card.ts` | cartão dos subagentes |
| `ui-visual/tools/outras.ts` | `transcript-rendering/tools/other-tools.ts` | renderers das demais ferramentas (não embutidas) |

Ficam com o nome (catch-all que mistura responsabilidades; dividir não é movimento, vai para a fase 2):
`_shared/util/values.ts` (errorMessage, isRecord, isDirectory, contentText, escapeRegExp, parseNumericEnv,
realpathOr), `diagnostico/base.ts` (constantes, forma de deps, helpers), `plan-mode/utils.ts` (792 linhas: comando
seguro, todos, estado restaurado, lint do plano, política de ferramentas, diretório de planos),
`ui-visual/tools/base.ts` (tipos e helpers dos renderers). Fora da ordem de trabalho e também para a fase 2:
`lsp/_shared/` (catch-all), `dev-commands/` (hipótese de fusão sem prova), dissolver `_shared/`.

## Diário

- 2026-12-02: relatório criado; contratos e brief lidos.
- 2026-12-02: prova de acoplamento feita (nenhum); baseline registrada; arquivos com nome em português lidos
  (cabeçalho, exports); plano e mapas gerados (`layout-maps/L02A-*.tsv`, 17 lotes). Próximo: aplicar lote 13.
- 2026-12-02: lotes 13, 14, 09, 07, 10, 05, 01, 03, 06, 02, 11, 12 aplicados com fábricas renomeadas (R4); tsc do coding-agent = baseline (6 erros externos de `@nycode/ai`). Próximo: lote 15.
