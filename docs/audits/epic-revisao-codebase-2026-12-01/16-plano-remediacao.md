# Unidade 16: médios e baixos herdados de `docs/audits/plano-remediacao-2026-11-27.md`

Aberta pelo orquestrador em 2026-12-03 (lanes paradas pela cota). Prefixo dos achados: U16. A unidade revalida cada
item médio e baixo do plano na cabeça atual do ramo: os caminhos do plano são de antes do épico (o layout mudou), então
cada item "FIXED" precisa ser achado no lugar novo e conferido, e cada item aberto precisa de decisão.

## Itens abertos (10 nas tabelas de médios e baixos)

| id do plano | sev | situação no plano | revalidação (2026-12-03) | dono |
| --- | --- | --- | --- | --- |
| S04R2-2 | média | adiado: a correção quebra `fingerprint/schema-switch.test.ts` | confirmado no código atual: `packages/chord/src/contracts/schema/constructors.ts:143` monta `map()` como `patternProperties: { "^.*$": value }`; em regex ECMAScript `.` não casa terminador de linha, então uma chave com `\n`, `\r`, U+2028 ou U+2029 não casa nenhum padrão e seu valor passa sem validação (propriedades adicionais são aceitas). Fronteira de confiança: argumentos e estado checados por schema que chegam pelo fio. Toda correção (`"^[\\s\\S]*$"`, padrão vazio, `additionalProperties`) muda o JSON do schema e, com ele, a impressão digital de todo contrato que usa `map()`: mudança de compatibilidade de fio | dono (decisão de contrato de fio); o teste vermelho da correção fica pronto com a decisão |
| S07R3-8, S07R1-9, S07R2-1, S07R3-11 | média, baixas | bloqueados no Linux (`swiftc`) | sem mudança: `apps/p2-mac` depende da decisão do dono de remover ou manter o app | dono |
| S01F-004 | baixa | adiado: contrato público de extensões | sem mudança: `editor()` do modo RPC sem timeout nem abort; muda a API de extensões | dono |
| S04F-DIFFBASE, S04F-GIVENQUERY-BATCH | baixas | carry-over de `packages/chord/docs/slices.md` | o processo de slices do chord é dono; conferir que continuam registrados lá (lane chord CH09/CH11) | lanes chord |
| S05F-002, S05F-003 | baixas | `apps/p2`, decisão do dono e redesenho moderado | dependem da decisão sobre `apps/p2` | dono |

## Revalidação dos itens marcados FIXED (feita pela lane U16: ver seção abaixo)

As tabelas de médios e baixos têm cerca de 338 linhas marcadas `FIXED <commit>`, e os lotes A a H têm mais 63. Para
cada um: achar o arquivo no caminho atual (mapas de movimento em `layout-maps/`, `git log --follow`), ler o trecho,
confirmar que a correção continua lá e que o teste citado existe e cobre o caso; registrar `revalidado` ou um achado
U16 novo. É trabalho de lane (leitura, sem rodar nada pela regra do dono): brief em
`~/.local/state/nycode-epic/briefs/unit16.md`.

## Primeira passada mecânica (orquestrador, 2026-12-03)

Os 21 commits citados como `FIXED <sha>` não são ancestrais da cabeça: são os commits de antes do squash. Os PRs #457
e #458 foram fechados sem merge, e o conteúdo entrou em `main` pelo squash `a58854f91` (#459, "fix: harden security,
stability and correctness across the codebase", 682 arquivos), que está no ramo do épico. Por isso a revalidação não
segue os SHAs: confere o conteúdo. `remediation-precheck.py` (diretório de estado) lista, por commit, os arquivos de
teste que ele adicionou e onde estão hoje (seguindo as renomeações do épico); `remediation-presence.py` mede, por commit,
a fração das linhas distintivas adicionadas fora de teste que existem em algum arquivo da cabeça.

### Resultado da presença (`remediation-presence.py`, 21 commits, até 60 linhas distintivas por commit, 2026-12-03)

Linhas distintivas adicionadas fora de teste que existem na cabeça, por commit:

```text
971531dd0 checked=60 present=60 share=100%
4836b205a checked=60 present=60 share=100%
49b11cf02 checked=60 present=60 share=100%
542be5641 checked=60 present=59 share=98%
    absent: ].map((pattern) => new RegExp(`^\\s*(?:${pattern.source})`, pattern.flags));
936ed01cf checked=60 present=60 share=100%
9a0f2de87 checked=60 present=60 share=100%
12ec167c2 checked=60 present=59 share=98%
    absent: def test_neutral_keeps_security_tasks_at_k3_in_look2_and_neutralises_security_rule() -> (
1a5feb4f5 checked=60 present=58 share=97%
    absent: for (const [name, config] of Object.entries(resolved.servers)) servers[name] = config;
    absent: "/doctor (extensions/diagnostico/index.ts) e /checkup (commands/skills/doctor.ts); checks locais em resources/
9b3008773 checked=60 present=60 share=100%
9b93bc2d6 checked=60 present=58 share=97%
    absent: proc = subprocess.run([interp, str(script)], capture_output=True, text=True, check=False)
    absent: assert proc.returncode == 0, f"Harbor contract check failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
a1f0edad2 checked=60 present=60 share=100%
bd84331d0 checked=60 present=58 share=97%
    absent: cmd = [*harbor_bin(), "run", "-d", dataset, *agent_args, "-n", str(concurrent), "-k", str(k)]  # fmt: skip
    absent: def _pi_msg_cost(msg: dict[str, Any]) -> float:
d87580e76 checked=60 present=57 share=95%
    absent: const GUARDED_TOOLS = new Set(["Bash", "PowerShell", "run", "Edit", "Write", "Read", "Grep"]);
    absent: const tool = toolName === "powershell" ? "PowerShell" : (call.name ?? (toolName === "run" ? "run" : undefined)
    absent: const ENV_GLOB_RE = /^\.env(?=[*?[])/;
f3e3432f9 checked=60 present=60 share=100%
f5cdf8387 checked=60 present=54 share=90%
    absent: export function parseArgs(args: string[], extensionFlags?: ReadonlyMap<string, Pick<ExtensionFlag, "type">>): 
    absent: const knownFlag = extensionFlags?.get(flagName);
    absent: const isBooleanFlag = knownFlag
f38e37d18 checked=23 present=23 share=100%
6ac2b7b09 checked=60 present=60 share=100%
e53e66b49 checked=22 present=21 share=95%
    absent: const response = await fetch(new URL(path, this.#url), { headers: this.#headers, redirect: "manual" });
2c32a6fa0 checked=60 present=55 share=92%
    absent: c_runs, look = extend(tasks, LOOK2_REPS), 2
    absent: c_runs = extend(tasks, EXTEND_REPS)
    absent: ["bash", "-c", case["test_cmd"]], cwd=wd, capture_output=True, text=True, timeout=600, check=False)  # fmt: sk
4d2f565d9 checked=20 present=19 share=95%
    absent: const pastedContent = this.pasteBuffer
d54842e06 checked=26 present=17 share=65%
    absent: export function decodeJwtPayload(token: string): Record<string, unknown> | null {
    absent: if (parts.length !== 3) return null;
    absent: if (unpadded.length === 0 || padLength > 2 || unpadded.length % 4 === 1) return null;
```

Conferência das ausências de código de produção (orquestrador):

- `f5cdf8387` (S01R0-001, flags booleanas de extensão): refeito; `cli/args/args.ts:554-575` consulta
  `extensionFlags?.get(flagName)` (tipo `RegisteredExtensionFlagMap`). Presente.
- `d87580e76` (S01-00x, regras do guard): `GUARDED_TOOLS` e o mapeamento de `powershell` estão em
  `core/permissions/gate.ts:35-55,204` em várias linhas (só formatação). `ENV_GLOB_RE`: a lane confere a regra de
  `.env` com curinga.
- `d54842e06` (S03B0-002, decodificador base64url de JWT; S06R1-6, erro de renomear sessão): o decodificador foi
  substituído por `ai/src/utils/oauth/jwt.ts` (base64url com recuo para `atob`): a lane confere que a validação de
  preenchimento malformado do original continua; S06R1-6 presente em `session-selector.ts:962`.
- `4d2f565d9` (S06R0-8, pastejacking): presente, refeito em `tui/src/terminal/stdin-buffer.ts` (`findPasteEndIndex`).
- `e53e66b49` (S04G3R2-001/005): presente em `chord/src/node/tui/launcher.ts:527-531` (`redirect: "manual"`, só
  formatação).
- `542be5641`, `1a5feb4f5`: uma regex de prefixo e um laço de servidores MCP; a lane confere.
- `bench` (`12ec167c2`, `9b93bc2d6`, `bd84331d0`, `2c32a6fa0`): código do bench que as lanes L14A/L14B mudaram nesta
  noite; a lane confere item a item contra o código atual.

Conclusão desta passada: nenhuma correção de código de produção comprovadamente perdida; as ausências acima são a
lista inicial da lane da unidade 16, que ainda confere item a item (código e teste) os ~400 itens.

## Revalidação (lane U16, 2026-12-03, somente leitura: nada foi executado)

Método: cada linha é lida no código da cabeça atual (caminho achado pelos mapas de movimento e por `rg`), e o teste citado é
localizado no caminho novo e conferido por leitura (existência e carga útil do caso). Nada foi rodado (regra do dono): o
veredito "revalidado" diz que a correção está no código e que um teste do caso existe; o vermelho/verde é do orquestrador.
Os SHAs do plano não são ancestrais (squash `a58854f91`); a prova é o conteúdo. Legenda: R = revalidado, REG = regrediu,
TF = teste ausente.

### Diário

- 2026-12-03 (lane U16) bloco 1 (itens 1-44: lotes A a E): lido e escrito abaixo.
- 2026-12-03 bloco 2 (itens 45-125): escrito; 1 regressão: s06-001 (U16-001).
- 2026-12-03 blocos 3 e 4 (itens 126-202, até s09-004): escritos, todos R. Bloco 5 (203-245) escrito, todos R. Bloco 6 (246-290) escrito, todos R (cobertura por leitura de cabeçalhos de teste citados). Bloco 7 (291-345) escrito, todos R. Bloco 8 (346-399) escrito. Todos os 399 itens têm linha. Achados U16-001 e U16-002 e resumo escritos no fim do arquivo.

### Bloco 1: lotes A a E (sanitização, guard, injeção de comando, concorrência de sessão)

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| (follow-up) `handleImportCommand` | ver S06F-BRICK adiante | R | registrado no lote H; conferido lá |
| S01R0-018 | `core/tools/renderers/search/find.ts:20` (`sanitizeInline`, usado em :30,:32,:41) | R | pattern, path e limit passam por `sanitizeInline`; teste `test/core/tools/renderers/find-sanitize.test.ts` (ESC/OSC) |
| S02G2R3-001 | `extensions/subagent/fleet-ui/viewer.ts:18` | R | `formatItem` sanitiza o texto do transcript; `test/extensions/subagent/fleet-ui/sanitize.test.ts` |
| S02R0-002 | `extensions/diagnostics/panel.ts:6` | R | atributos de span sanitizados; `test/extensions/diagnostics/panel.test.ts` |
| S02R0-003 | `extensions/todo/index.ts:39` | R | modal, renderCall e renderResult sanitizam; `test/extensions/todo/todo-status.test.ts:219` (OSC 52, CSI, DCS) |
| S02R0-009 | `extensions/_shared/ui/question-nav.ts:13` (`safeLine`) | R | abas e revisão passam por `sanitizarTextoPlano`; `test/extensions/question/question-nav.test.ts` |
| S02R0-011 | `examples/extensions/dialogs/questionnaire.ts:69` | R | `test/examples/extensions/terminal-sanitization.test.ts` (importa o exemplo, 48 cargas ESC) |
| S02R0-016 | `extensions/ui/diff.ts:13` | R | `test/extensions/ui/diff.test.ts` (34 cargas ESC) |
| S02R0-019 | `extensions/subagent/render/render-result.ts:12` | R | `test/extensions/subagent/transcript/sanitize.test.ts` importa `render/render-result` |
| S02R1-1 | `examples/extensions/rendering/minimal-mode.ts:36` | R | `terminal-sanitization.test.ts` importa `minimal-mode` |
| S02R1-10 | `extensions/hook-message-view/index.ts:8` | R | `test/extensions/hook-message-view/index.test.ts` (26 cargas) |
| S02R1-15 | `extensions/plan-gate/index.ts:112,290` | R | texto do revisor sanitizado; `test/extensions/plan-gate/index.test.ts` |
| S02R1-16 | `examples/extensions/tools/todo.ts:40` | R | `terminal-sanitization.test.ts` importa o exemplo |
| S02R1-4 | `extensions/transcript-rendering/diff.ts:6` | R | `test/extensions/transcript-rendering/diff.test.ts` |
| S02R1-8 | `resources/statusline/calm-statusline.mjs:226` (`cleanText`, usado em :233,:242,:246,:319) | R | TERMINAL_SEQ e C0/C1 removidos de ramo, dir, modelo, esforço e sessão; `test/resources/statusline/calm-statusline.test.mjs:351` (caso nomeado S02R1-8; model, effort, cwd, session_name e branch com ESC/OSC/DCS/C1) |
| S02R2-10 | `extensions/mcp/ui.ts:25` | R | `test/extensions/mcp/ui/manager-view.test.ts` |
| S02R2-12 | `extensions/subagent/fleet-ui/view-model.ts:129,180` | R | `fleet-ui/sanitize.test.ts` |
| S02R2-2 | `extensions/image-open/image-background.ts:93,200,205` | R | nome e extensão sanitizados; `test/extensions/image-open/image-background.test.ts` |
| S02R2-3 | `extensions/plan-mode/render/done-view.ts:9` | R | `test/extensions/plan-mode/view/plan-done-view.test.ts` |
| S02R2-5 | `extensions/plan-mode/table.ts:167,278` | R | `test/extensions/plan-mode/table.test.ts` |
| S02R2-6 | `examples/extensions/dialogs/question.ts:39` | R | `terminal-sanitization.test.ts` |
| S02R2-9 | `extensions/transcript-rendering/working.ts:30` | R | `test/extensions/transcript-rendering/working.test.ts` |
| S02R3-1 | `examples/extensions/rendering/built-in-tool-renderer.ts:40` | R | `terminal-sanitization.test.ts` |
| S02R3-11 | `extensions/subagent/registry/registry-text.ts:159,173` | R | `test/extensions/subagent/registry/registry-sanitize.test.ts` |
| S02R3-15 | `examples/extensions/tools/truncated-tool.ts:51` | R | `terminal-sanitization.test.ts` + `test/examples/extensions/tools/truncated-tool.test.ts` |
| S02R3-4 | `extensions/run/view.ts:7` | R | `test/extensions/run/run-section.test.ts` |
| S02R3-9 | `extensions/subagent/transcript/result.ts:11` | R | `subagent/transcript/sanitize.test.ts` |
| S02R5-1 | `extensions/transcript-rendering/question/answer-block.ts:18,78` | R | `.../tools/cards/answer-block.test.ts` |
| S02R5-2 | `extensions/plan-mode/modal.ts:8` | R | `test/extensions/plan-mode/view/plan-modal.test.ts` |
| S02R5-3 | `extensions/transcript-rendering/plan/plan-complete.ts:18,111` | R | `.../tools/cards/plan-complete.test.ts` |
| S02R5-4 | `extensions/transcript-rendering/memory/memory-line.ts:17` | R | `.../tools/cards/memory-line.test.ts` |
| S02R6-3 | `extensions/transcript-rendering/subagents/status.ts:10` | R | coberto por `.../tools/cards/subagent-card.test.ts` (42 cargas ESC; `subagent-card.ts` importa `status`) |
| S06R1-4 | `tui/src/line-editing/input.ts:442` + `paste-sanitize.ts` | R | `sanitizePaste` remove OSC/DCS/CSI e C0/C1, laço linear; `tui/test/line-editing/input-paste-sanitize.test.ts` |
| S01-001 | `core/permissions/gate.ts:37,204,353` | R | `PowerShell` em `GUARDED_TOOLS`, `powershell` mapeado e tratado como shell; `guard/powershell.test.ts` (1ª linha cita S01-001) |
| S01-002 | `core/permissions/guard/bash/commands.ts:173,444` + `rules/read.ts:21` | R | operandos de leitura de `.env` (com curinga, `ENV_GLOB_RE`) e de credenciais viram deny; `guard/hardening/bash-secrets.test.ts`, `interpreters-secrets-audit.test.ts` |
| S01-003 | `core/permissions/guard/rules/read.ts:118` | R | globs de exclusão obrigatórios para nomes secretos no ripgrep; `guard/hardening/grep-secrets.test.ts` |
| S01-004 | `core/permissions/guard/bash/rules.ts:320-330,367` | R | `STDIN_PATHS` (`/dev/stdin`, `/dev/fd/0`, `/proc/self/fd/0`, `/proc/thread-self/fd/0`) em `readsStdinArg`; `guard/hardening/download-exec-stdin.test.ts` |
| S01-005 | `core/permissions/guard/bash/commands.ts:107-134,426-429` | R | `~`, `~user`, `$HOME`, `${HOME}`, `~+` expandidos antes do teste do `rm` recursivo; `guard/hardening/rm-tilde.test.ts` |
| S01-006 | `core/permissions/guard/rules/edit.ts` (usa `realpath` de `py-path.ts`) | R | alvo resolvido por realpath antes do teste de fora do projeto; `guard/rules/edit.test.ts`, `py-path.test.ts` |
| S01-008 | `core/permissions/guard/rules/git.ts:97,150-153` | R | `-C`/`--git-dir` resolvem o ramo (`resolveBranch`); `guard/rules/git.test.ts`, `hardening/git-hardening.test.ts` |
| S02R1-2 | `extensions/transcript-rendering/motion/shell.ts:54-56,86,186` | R | regex estrita do rodapé do clamp (sem C0/C1 no caminho) e `sanitizarExibicao` na descrição em execução; `.../motion/shell.test.ts` |
| S02R3-14 | `examples/extensions/tools/truncated-tool.ts:51` | R | comando do ripgrep sem concatenar argumentos do modelo; `test/examples/extensions/tools/truncated-tool.test.ts` |
| S02R3-2 | `examples/extensions/tools/ssh.ts:47` (`shellQuote`, usado em :54-90) | R | aspas de shell (`'` com `'\''`) em vez de JSON; `test/examples/extensions/tools/ssh-quoting.test.ts` |
| S04R1-1 | `durable/src/tools/read.ts:294` | R | caminho entre aspas simples com escape no `sed` do diagnóstico; `durable/test/tools/read-quoting.test.ts` |
| S01B0-001 | `core/agent-session/agent-session.ts:3161-3167` | R | rechecagem síncrona de `isStreaming` antes de reivindicar a corrida; `test/core/agent-session/concurrent-idle-prompt.test.ts` (cita S01B0-001), `concurrent-prompt-guard.test.ts` |

### Bloco 2: lotes F a G e médios 1 a 20 (itens 45-85)

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| S02G2R2-001 | `examples/extensions/gondolin/index.ts:188-252` | R | wrapper de guest com `kill_group` e sentinela de cancelamento, chamado em abort/timeout do host; `test/examples/extensions/gondolin/cancel.test.ts:141` |
| S04R3-3 | `chord/src/node/workers/process.ts:105,110-120` | R | `#killGroup` só sinaliza com `pid` inteiro positivo (nunca `-1`/`0`); `chord/test/node/workers/process.test.ts:100` |
| s08-p3-worker-no-process-lock | `apps/p3/src/worker.ts:80` (`processLock(workerLock(dir))`) | R | lock por diretório canônico da sessão antes de abrir o store; `apps/p3/plugins/runner/worker-process.test.ts:127-241` (segundo worker espera, symlink, parada durante espera). O caminho do plano (`plugins/runner/worker-process.ts`) hoje só supervisiona; o lock vive em `src/worker.ts` |
| S06R0-8 | `tui/src/terminal/stdin-buffer.ts:255,408,430` (`findPasteEndIndex`) | R | fim de colagem localizado sem confiar em marcador embutido; `tui/test/terminal/stdin-buffer-paste.test.ts:85-99` (cita S06R0-8) |
| S04G3R2-001 | `chord/src/node/tui/launcher.ts:527-531` | R | `fetch(..., redirect: "manual")` e URL resolvida contra a origem; `chord/test/node/tui/launcher.test.ts:269,333` |
| S04G3R2-005 | `chord/src/node/tui/sandbox.ts:259-365` | R | `Object.create`/`freeze` capturados antes do código baixado, `process` falso congelado; `chord/test/node/tui/sandbox.test.ts:138` |
| S09-S1 | `bench/gate.py:59-63,171,184` | R | retorno diferente de zero do comando de extensão vira `extend_error` e o veredito não passa como PASS silencioso; `bench/tests/gate/test_flow.py:118,131` |
| s09-001 | `bench/runners.py:467,659-665` (`_replace_hidden`) | R | `hidden/` do agente (dir, arquivo ou symlink) é substituído por cópia limpa; `bench/tests/test_runners.py:737,757,782` |
| S02G3R1-001 | `extensions/mcp/index.ts:417-504` | R | aliases por servidor publicados em `MCP_TOOLS_CHANNEL`; `test/extensions/mcp/mcp-tools-channel.test.ts:71` |
| S02R0-001 | `examples/rpc-extension-ui.ts:263-278` (`dialogQueue`/`enqueueDialog`) | R | pedidos concorrentes enfileirados; `test/examples/rpc-extension-ui.test.ts:39` |
| S02R0-004 | `examples/extensions/custom-provider-anthropic/index.ts:92-105` | R | `state` do OAuth comparado ao verificador, erro "OAuth state mismatch"; `.../custom-provider-anthropic/oauth.test.ts:21` |
| S02R0-008 | `extensions/claude-commands/index.ts:22,175` | R | restauração do conjunto de tools e do modelo por turno; `test/extensions/claude-commands/commands-override-restore.test.ts:119` |
| S02R2-8 | `extensions/devin/wire/assistant.ts:98-99` | R | argumentos finais com parse estrito, malformado vira `argumentsError`; `test/extensions/devin/wire/assistant-tool-args.test.ts:54` |
| S02R3-16 | `examples/extensions/agent-workflows/plan-mode/utils.ts:463-466` | R | formas destrutivas de `find`/`curl` tratadas; `.../plan-mode/utils-hardening.test.ts:4` |
| S02R3-5 | `extensions/claude-skills/skill-tool.ts:347` -> `index.ts:425,556` | R | o `signal` da tool chega a `runForkedSkill`; `test/extensions/claude-skills/plugins/plugin-skill-abort.test.ts:41` |
| S02R4-1 | `extensions/subagent/team/tasks.ts:79-81,125-200` | R | claim e revisão por `wx` (O_EXCL) e checagem de sobreposição; `test/extensions/subagent/team/claim-race.test.ts:43,88` |
| S05R0-001 | `apps/p2/scripts/migrate-data.ts:78-82` | R | trava pelo `realpathSync` do diretório e também pela grafia dada; `apps/p2/test/p2/migrate-data-lock.test.ts` |
| s06-001 | `extensions/claude-compat/shortcuts.ts:96` (`mergeKeybindings`), `claude-compat/index.ts:53`, `core/extensions/runner.ts:101-129,710-723` | REG | ver U16-001: a função continua sem chamador de produção e a migração deixou de criar `keybindings.json` (commit `fd3898898`); numa instalação nova `ctrl+o` continua padrão de `app.tools.expand` (reservado) e o atalho do claude-compat é ignorado com aviso. O teste `keybindings-fresh-install.test.ts` escreve o arquivo ele mesmo ("simulated") |
| s08-p3-signin-reload-revocation | `apps/p3/plugins/sign-in/sign-ins.ts:102-109` | R | links `/chord` fechados quando o gerador termina; `apps/p3/plugins/sign-in/sign-ins.test.ts` |
| S01-007 | `core/permissions/guard/rules/read.ts:13-16,51` | R | segredos do diretório de agente customizado (`NYCODE_CODING_AGENT_DIR`) protegidos; `guard/hardening/read-agent-dir.test.ts` |
| S01B0-002 | `core/resources/package-manager.ts:489,501-507` | R | conjunto `visited` por realpath; `test/core/resources/package-manager/symlink-cycle.test.ts:12` |
| S01B0-003 | `core/session/session-manager.ts:637-640,2371-2374` | R | travessia com `visited`; `test/core/session/session-manager/cyclic-parent.test.ts:96` |
| S01B1-001 | `core/settings/settings-manager.ts:209-258` | R | `withLock` adquire a trava antes do callback de leitura-modificação-escrita; se o diretório existe a trava vem antes da leitura; se não, relê sob trava depois de criar o diretório; `test/core/settings/settings-manager/external-edit-preservation.test.ts:149,166` |
| S01B1-002 | `core/resources/resource-loader.ts:84-93` | R | `package.json` ilegível vira aviso, sem lançar; `.../resource-loader/malformed-manifest.test.ts:8` |
| S01B1-003 | `core/models/model-runtime.ts:87,260` | R | `isOfflineModeEnabled()` interpreta `0`/`false` como ligado; `.../model-runtime/offline.test.ts:47` |
| S01B1-004 | `core/extensions/loader.ts:565-582` | R | colisão de namespace MCP checada contra servidores efetivos, pendentes incluídos (`pendingMcpServers`); `test/core/extensions/loader-mcp-namespace.test.ts` |
| S01G2REC-001 | `core/tools/renderers/edit.ts:86-88,196` | R | caminho malformado cai no catch do renderer; `test/core/tools/renderers/edit-malformed-path.test.ts` |
| S01G2REC-002 | `core/cwd-switch/transaction.ts:114-127` | R | cabeçalho reescrito com `backup` e reconciliação; `test/core/cwd-switch/undo-after-append.test.ts` |
| S01G3R0-001 | `git/git.ts:22-45` | R | fragmento `#ref` separado do URL de clone; `test/git/git-ssh-url.test.ts` |
| S01R0-001 | `cli/args/args.ts:554-575` | R | tipo da flag consultado em `extensionFlags` (boolean não engole o próximo posicional); `test/cli/args/session-and-resource-flags.test.ts`, `tools-messages-and-modes.test.ts` |
| S01R0-002 | `core/agent-session/agent-session-runtime.ts:153-156` | R | substituições serializadas; `test/core/agent-session/runtime/hardening.test.ts:108-110` |
| S01R0-007 | `core/bug-report/bug-report.ts:21` | R | `sig`, `signature`, `sas` na lista de chaves sensíveis; `test/core/bug-report/bug-report.test.ts` |
| S01R0-011 | `core/lifecycle/supervisor.ts:33,125` | R | prefixos só dos formatos que `parseArgs` aceita (`--mode=`, `--export=`, `--list-models=`); `test/core/lifecycle/supervisor.test.ts:51-69` |
| S01R0-012 | `core/agent-session/turn/nested-tool-calls.ts:156-264` | R | fila FIFO exclusiva para chamadas aninhadas sob pai sequencial; `test/core/agent-session/turn/nested-tool-calls.test.ts` |
| S01R0-014 | `core/tools/shell/output-accumulator.ts:157,347` | R | `error` do WriteStream tratado; `test/core/tools/shell/output-accumulator.test.ts:40` |
| S01R0-015 | `image/exif-orientation.ts:62-86` | R | limite de bloco e avanço de deslocamento garantido; `test/image/exif-orientation.test.ts` |
| S01R0-016 | `cli/auth/auth-command.ts:103-104` | R | unidade em minúsculas antes do multiplicador; `test/cli/auth/credential-print.test.ts` |
| S02B0-001 | `examples/extensions/agent-workflows/subagent/index.ts:440-494` | R | `settled`/`closed` e encerramento por `close`; `test/examples/extensions/agent-workflows/subagent.test.ts:410,439` |
| S02B0-003 | `extensions/plan-mode/index.ts:226-237` (`restoreTools`) | R | `savedTools` consumido na saída, ferramentas tardias preservadas; `test/extensions/plan-mode/rules/plan-state.test.ts:252` |
| S02B0-004 | `extensions/plan-mode/index.ts:92-95` | R | `mkdtempSync` + `writeFileSync(..., { mode: 0o600, flag: "wx" })` em vez de caminho previsível; `test/extensions/plan-mode/view/plan-open-fallback.test.ts:25` |
| S02B0-005 | `extensions/lsp/index.ts:119-130` | R | em falha de `ensureStarted` o cliente sai do mapa e entra `backoff` com nova tentativa; `test/extensions/lsp/init-failure-retry.test.ts` |
| S02B0-007 | `extensions/plan-mode/utils.ts:220-221` (`treeWrites`) | R | `tree -R`/`-o` tratados como escrita; `test/extensions/plan-mode/rules/tree-write-flags.test.ts` |
| S02G2R1-001 | `extensions/subagent/core/modes.ts` (`runParallelMode`) | R | falha de uma raia vira `SingleResult` falho; `test/extensions/subagent/core/parallel-lane-isolation.test.ts:1` |
| S02G2R2-002 | `examples/extensions/gondolin/search.ts:18,174-179` | R | `find`/`grep` aplicam `.gitignore`/`.ignore` (o código de busca saiu de `index.ts` para `search.ts`); `test/examples/extensions/gondolin/gondolin.test.ts:254` |
| S02G2R2-003 | `examples/extensions/gondolin/search.ts:459-461` | R | arquivo lido por `readFileStream`, não inteiro em memória; `gondolin.test.ts:369` |
| S02G2R2-007 | `examples/extensions/gondolin/index.ts:103-104` | R | `toGuestContext` espalha `...ctx` (preserva o contexto de execução); `gondolin.test.ts:414` |
| S02G2R2-010 | `examples/extensions/gondolin/search.ts:269,290-292` | R | caminhada classifica `symlink` e usa `visitedDirs`; `gondolin.test.ts:458` |
| S02G2R2-F3 | `examples/extensions/gondolin/index.ts:170-180,349` | R | `filterGuestEnv` com lista de permissão (`DEFAULT_GUEST_ENV_ALLOWLIST` + `GONDOLIN_FORWARD_ENV`); `gondolin.test.ts:512` |
| S02G3R0-001 | `extensions/_shared/settings/plugins.ts:293-297` | R | fingerprint inclui `managed-settings.json` e `managed-settings.d/*.json`; `test/extensions/_shared/settings/plugins-managed-cache.test.ts` |
| S02G3R1-002 | `extensions/subagent/registry/agents.ts:330-371` | R | nome exato `mcp__<server>__<tool>` traduzido; `mcp__<server>` e `mcp__<server>__*` são de servidor; `.../registry/mcp-exact-tool-patterns.test.ts` |
| S02G3R1-003 | `extensions/subagent/registry/agents.ts:467-508` | R | limite de 256 KiB, `isFile` por fstat do descritor; `.../registry/agent-discovery-safety.test.ts` |
| S02G3R2-001 | `extensions/claude-skills/index.ts:92-98` | R | skills `.md` diretas recebem o nome que o loader do core atribui; `test/extensions/claude-skills/direct-md-skills.test.ts` |
| S02G3R3-002 | `extensions/subagent/fleet/background.ts:604-609` | R | morte por sinal (`code` nulo) vira `exitCode` 1 e estado `failed`; `.../fleet/background-hardening.test.ts:36-52` |
| S02R0-005 | `examples/extensions/custom-provider-anthropic/index.ts` | R | `message_delta` preserva uso de entrada/cache; `.../custom-provider-anthropic/usage.test.ts:55` |
| S02R0-006 | `extensions/git-checkpoint/index.ts:222-273,356` | R | `agent_start` recorre a snapshot por follow-up e steering; `test/extensions/git-checkpoint/hardening.test.ts:129-163` |
| S02R0-007 | `extensions/context-file-imports/index.ts:180,254-282` | R | memo revalidado por `statToken` e `addDirToken` (cobre `.claude/CLAUDE.md` e `rules/*.md` do add-dir); `.../context-file-imports/add-dir-memo.test.ts` |
| S02R1-11 | `extensions/code-blocks/blocks.ts:182` | R | id do bloco por `sha256` base64url em vez de FNV-1a; `test/extensions/code-blocks/blocks.test.ts:186` |
| S02R1-13 | `extensions/model-lock/index.ts:55,92-124` | R | trava lê o ambiente injetado e recusa chamada de modelo fora da trava (fail closed); `test/extensions/model-lock/index.test.ts:246` |
| S02R1-17 | `examples/extensions/tools/todo.ts:132` | R | `snapshot` copia cada item (`{...t}`); `.../tools/todo-branching.test.ts:58` |
| S02R1-5 | `extensions/subagent/fleet/source.ts:53-56` | R | Windows usa `taskkill /T /F` do System32; `.../fleet/fleet-faults.test.ts:74,101` |
| S02R2-1 | `core/permissions/rules/path-rules.ts:15,131-169` (`extensions/_shared/rules/path-rules.ts` é só reexportação) | R | âncoras cwd/home/projectRoot escapadas como literais, glob só no sufixo do usuário; `test/extensions/_shared/rules/path-rules.test.ts` |
| S02R3-13 | `extensions/_shared/project/project-root.ts:75-85` | R | `MAX_GITDIR_BYTES = 4096` e `isFile`; `.../project/project-root.test.ts:52,67` |
| S02R3-17 | `resources/ralph-loop/hooks/stop-hook.sh:128-134` | R | só aceita texto dentro de `<promise>...</promise>` (Perl, `-ne` sem casamento imprime nada); `test/extensions/claude-hooks/bridge/ralph-stop.test.ts:117` |
| S02R3-3 | `extensions/run/shell.ts` (`startShell`) | R | falha ao abrir o log não deixa entrada fantasma; `test/extensions/run/start-shell-log-error.test.ts` |
| S02R3-6 | `extensions/_shared/model/model-complete.ts:174-179` | R | `completeText` lança em `error`/`aborted`/`length`; `.../model/model-complete.test.ts` |
| S02R3-7 | `resources/ralph-loop/scripts/setup-ralph-loop.sh:24-25` | R | promessa normalizada como o hook; `test/core/resources/builtin-resources/ralph-loop-command.test.ts:77,109` |
| S02R3-8 | `resources/ralph-loop/scripts/setup-ralph-loop.sh:145-199` | R | recusa segundo loop ativo ("Another Ralph loop is already active"), arquivo temporário e troca atômica; `ralph-loop-command.test.ts:119` |
| S02R4-4 | `extensions/run/detect.ts:36,181-182` | R | marcador de pid autenticado por nonce por invocação; `test/extensions/run/run-section.test.ts:199` |
| S02R4-6 | `examples/extensions/agent-workflows/subagent/agents.ts` | R | descoberta limitada ao repositório; `.../agent-workflows/subagent.test.ts:680-704` |
| S03B0-001 | `ai/src/api/openai-codex/openai-codex-responses.ts:1243` | R | CRLF (inclusive CR no fim de um pedaço) tratado; `ai/test/api/openai-codex/openai-codex-sse-crlf.test.ts` |
| S03B0-002 | `ai/src/utils/oauth/jwt.ts:11-60` (importado em `openai-codex-responses.ts:38`) | R | base64url com recuo para `atob`, padrão `=` validado (`x=` onde se exige `x==` é nulo; `length % 4 === 1` nulo; `padLength > 2` nulo): preserva a validação do original; `ai/test/auth/oauth/jwt-and-oauth-validation.test.ts` |
| S03B0-003 | `schema/src/coerce.ts:169` | R | irmãos de `$ref` coagidos; `schema/test/coerce/coerce.test.ts:246` |
| S03G3R1-001 | `schema/src/explain.ts:88,384` | R | números e bigints comparados, valores listados com suporte a bigint; `schema/test/validator.test.ts:77-91` |
| S03G3R1-002 | `schema/src/explain.ts:31-32,353-357` | R | cópia sem `unevaluated*` em `WeakMap` por nó; `schema/test/validator.test.ts:303` |
| S03R0-001 | `ai/src/api/google/google-vertex.ts:135-223` | R | `shouldStartNewGoogleTextBlock` separa partes com assinatura; `ai/test/api/google/google-signed-part-boundaries.test.ts:57` |
| S03R0-003 | `env/src/ssh/daemon-deployment.ts:33,71` (`validateRemoteHome` de `remote-platform.ts`) | R | HOME remoto vazio/relativo recusado (o arquivo `env/src/ssh.ts` foi dividido); `env/test/ssh/ssh-fake-host.test.ts:57` |
| S03R0-004 | `env/src/ssh/daemon-deployment.ts:36` + `ssh/remote-shell-quoting.ts` | R | caminho do cmd.exe com aspas/escape; `env/test/ssh/ssh-fake-host.test.ts:136`, `remote-shell-quoting.test.ts` |
| S04G3R2-002 | `chord/src/node/tui/launcher.ts:128,356-361` | R | id de socket duplicado recusado e teto `MAX_SOCKETS`; `chord/test/node/tui/launcher.test.ts:378,437` |
| S04G3R2-003 | `chord/src/node/tui/launcher.ts:133-134,223-240,251` | R | `#restarting` único em voo, aguardado por `finish`; `launcher.test.ts:520,583` |
| S04G3R2-004 | `chord/src/node/tui/launcher.ts:71,149,228,350` | R | teto de bytes na saída, quadros descartados até `drain` e redesenho; `launcher.test.ts:649` |

### Bloco 3: médios 21 a 60 (itens 126-165)

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| S04R0-001 | `chord/src/store/archive/host-data.ts:231,237` (`jsonValue`) | R | valores de base e deltas validados como JSON na fronteira do arquivo; `chord/test/store/archive/host-data.test.ts:410` |
| S04R2-1 | `chord/src/host/admission/route-admission.ts:1-20` | R | decisão por chave de principal e endereço sem colisão por quebra de linha; `chord/test/host/admission/route-admission.test.ts:319` |
| S04R2-4 | `chord/src/documents/persistence.ts:36-76` | R | registro com `host` diferente da chave é recusado; `chord/test/documents/persistence.test.ts:346` |
| S04R4-2 | `durable/src/images/fit.ts` | R | PNG animado (`acTL`) omitido, estático segue igual; `durable/test/images/fit.test.ts:87` |
| S04R4-4 | `chord/src/node/app/layout.ts:95-119` (`encodedSegment`) | R | `.` e maiúsculas codificados, tamanho limitado por hash; `chord/test/node/app/layout.test.ts:54` |
| S05B0-002 | `apps/p2/plugins/discord/relay.ts:120,248-252` | R | respostas pendentes sobrevivem a falha de envio e retomam sem duplicar pedaços; `apps/p2/test/p2/discord.test.ts:808-824` |
| S05B1-001 | `apps/p2/plugins/mcp/server.ts:264-274` | R | ambientes incluem as localizações próprias dos subagentes (inclusive arquivados); `apps/p2/test/p2/mcp.test.ts:104-128` (fixture com `ChildStore`; não há asserção nomeada por id) |
| S05B1-003 | `apps/p2/plugins/discord/worker.ts:307` | R | `offset + pending.length + chunk.length > MAX_UPLOAD_BYTES` antes de gravar; `discord.test.ts:972` |
| S05B1-005 | `apps/p2/plugins/prompt/worker.ts:61-67` | R | expansão local espera a primeira carga; `apps/p2/test/p2/prompt.test.ts:275` |
| S05B1-006 | `apps/p2/plugins/prompt/worker.ts:253-256` | R | recursos globais restritos a projeto sob trava; `prompt.test.ts:102` |
| S05B1-011 | `apps/p2/plugins/mcp/sign-in.ts:58-81` | R | geração por servidor e `AbortController` por login; `apps/p2/test/p2/mcp-sign-in.test.ts:388` |
| S05G3R0-001 | `apps/p2/plugins/search/server.ts:15,59,133-139` | R | semeia do SQLite sem baixar marcadores de ramos `/tree`; `apps/p2/test/p2/search.test.ts:241-263` (reinício) |
| S05R0-002 | `apps/p2/plugins/mcp/worker.ts:238-242` | R | leitura em blocos com teto de bytes (`PROJECT_FILE_MAX_CHARS * 3`); `apps/p2/test/p2/mcp-project.test.ts:133,157` |
| S05R0-005 | `apps/p2/plugins/discord/fleet.ts:24-26` | R | gravações do `discord.json` uma de cada vez; `apps/p2/test/p2/discord-fleet.test.ts:12` |
| S05R0-006 | `apps/p2/plugins/artifacts/server.ts:208-215` (`SessionCopied`) | R | `store.copy` propaga a falha (o `failCopy` vive em `plugins/sessions/server.ts:391`); `apps/p2/test/p2/artifacts.test.ts:320-374` |
| S05R2-3 | `apps/p2/src/runtime/shell.ts:73-97` | R | corte do rabo em UTF-8 numa passada, em fronteira de ponto de código; `apps/p2/test/p2/shell.test.ts:209-232` (inclui tempo linear com 30 mil emojis) |
| S06G2R0-001 | `tui/src/editor/text/` (quebra de palavra) | R | grafema largo com `maxWidth` 1 termina; `tui/test/editor/text/editor-paste-wrap-regressions.test.ts:44-52` |
| S06G2R0-003 | `tui/src/editor/editor.ts:10-11` (`expandPasteMarkers`) | R | marcador duplicado não perde o conteúdo; `editor-paste-wrap-regressions.test.ts:82` |
| S06G2R1-001 | `tui/src/alt-screen/tui-alt-screen.ts:261` | R | overlays sem altura são limitados à altura do terminal; `tui/test/alt-screen/tui-alt-screen/tui-alt-screen-overlay-input.test.ts:327` |
| S06G2R2-001 | `tui/src/tui/tui-base.ts:129,206,230,248-260` | R | `renderRequested` zerado quando parado, não trava o reinício; `tui/test/tui/render/render-scheduling.test.ts` |
| S06G2R2-002 | `tui/src/tui/overlay/overlay-host.ts:290-303` | R | `hideOverlay` remove o overlay visualmente mais alto (`focusOrder`); `tui/test/tui/overlay/non-capturing/overlay-focus-order` e vizinhos |
| S06G2R2-003 | `tui/src/tui/overlay/overlay-host.ts:209-222` | R | `setHidden` ignora entrada que saiu da pilha (escondida de vez); `.../overlay-no-op-guards.test.ts` |
| S06G3R1-001 | `tui/src/markdown/latex/symbol-tables.ts:21,39` | R | `pi`/`Pi` de volta; `tui/test/markdown/latex.test.ts:79,169,236` (o arquivo `latex.ts` virou o diretório `markdown/latex/`) |
| S06G3R1-002 | `tui/src/markdown/latex/script-formatting.ts:121` e `math-layout.ts` | R | marcadores de layout nos limites expandidos; `tui/test/markdown/latex.test.ts:550` (`\sum_{i=1}^{2^{N}}` em modo display) |
| S06R1-1 | `coding-agent/src/modes/interactive/mode-actions/selectors.ts:31-48` | R | reenvio da fila marca `consumed` e restaura só o que sobrou; `test/modes/interactive/interactive-mode/runtime-events/compaction-events.test.ts` e `.../sessions/tree-navigation.test.ts` (sem id citado) |
| S06R1-2 | `coding-agent/src/modes/rpc/rpc-client.ts:543-549` | R | `promptAndWait` resolve quando a disposição é `handled`; `test/modes/rpc/rpc-client/prompt-and-wait.test.ts` |
| S06R1-3 | `coding-agent/src/modes/interactive/mode-actions/events.ts:416-434` | R | só captura o handler do Escape na 1ª tentativa e o restaura em sucesso e em falha; `test/modes/interactive/interactive-mode/status-and-notices/retry-escape.test.ts:44,82` |
| S06R1-6 | `coding-agent/src/modes/interactive/components/session-selectors/session-selector.ts:955-965` | R | erro de renomear vira mensagem de erro no cabeçalho; `.../session-selectors/session-selector-rename-error.test.ts:32,106` |
| S06R1-8 | `coding-agent/src/modes/interactive/components/model-selectors/scoped-models-selector.ts:225-228` | R | `selectedIndex` limitado por `Math.max(0, ...)`; `.../model-selectors/scoped-models-selector.test.ts:175` |
| S06R2-2 | `coding-agent/src/modes/interactive/mode-ui/helpers.ts:176-184` (`quoteIfNeeded`, `formatResumeArg`) | R | id de sessão sem controles e entre aspas no comando copiável; `test/modes/interactive/interactive-mode/sessions/format-resume-command.test.ts` |
| S06R2-3 | `coding-agent/src/modes/interactive/components/login/login-dialog.ts:158` | R | `info` é reatribuído com `userCode` sanitizado (`stripTerminalSequences` + `replaceControlCharacters`) antes de montar `Enter code:` (:171); `test/modes/interactive/components/login/login-dialog-device-code.test.ts` |
| S07G2R0-001 | `apps/p2/src/web/style.css:486-518` | R | gaveta fechada com `visibility: hidden` (fora do Tab e das tecnologias assistivas); `apps/p2/test/p2/ui-drawer-a11y.test.ts:24` (teste de navegador, pulado sem `browserTests`) |
| S07G3R1-001 | `apps/p2/plugins/workspace/Workspace.tsx:305-306` | R | comentários por conversa guardados; `apps/p2/test/p2/ui-workspace-fixes.test.ts:28` |
| S07G3R1-002 | `apps/p2/plugins/workspace/Workspace.tsx:407-416` | R | recarga explícita ignora o cache fresco; `ui-workspace-fixes.test.ts:93` |
| S07R0-003 | `apps/p2/src/tui/theme/system-theme.ts` (famílias de token com regras de contraste) | R | contraste de corpo alcançado por curva OKLab; `apps/p2/test/p2/tui-theme.test.ts:302` (varredura do cubo sRGB inclusive luminância média) |
| S07R0-004 | `apps/p2/plugins/voice/web.tsx:122` | R | falha do microfone desliga o modo; `apps/p2/test/p2/ui-voice-fixes.test.ts:159` |
| S07R0-005 | `apps/p2/plugins/voice/web.tsx:41-44` | R | escolhas fora de uma conversa persistidas em `localStorage`; `ui-voice-fixes.test.ts:21,83` |
| S07R1-1 | `apps/p2/src/web/transcript.ts` | R | resultado casado por rodada; `apps/p2/test/p2/transcript-repeated-ids.test.ts:60,106` |
| S07R1-2 | `apps/p2/plugins/discord/LinkSheet.tsx:101` | R | formulário só salva após carga; `apps/p2/test/p2/ui-discord-races.test.ts:27,62` |
| S07R1-5 | `apps/p2/src/tui/components/transcript.ts:346-399` | R | `topRequestedFor` zerado ao esgotar `earlier`; `apps/p2/test/p2/tui-transcript.test.ts` |

### Bloco 4: médios 61 em diante e baixos iniciais (itens 166-202)

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| S07R3-6 | `apps/p2/plugins/envs/SecretsSection.tsx:19-26` | R | estado (lista, rascunho, erro) chaveado por `sandbox`, resposta velha ignorada; `apps/p2/test/p2/ui-secrets-switch.test.ts:27` |
| S09-S2 | `bench/runners.py:130,145,606` | R | `--budget-usd` repassado ao braço; `bench/tests/runners/test_pi_budget.py:13,42` |
| S09-S3 | `scripts/tool-stats.ts:156-163` | R | JSON embutido com `<`, `>`, `&` escapados como `\\u003c` etc.; `scripts/tool-stats.test.ts:17-18` (payload `</script>`) |
| S09R0-1 | `scripts/profile-coding-agent-node.mjs` (`startupReadyMarker`, `runTuiBenchmarkRun`) | R | tempo de início medido até o marcador de prontidão, sem a espera de 150 ms e sem o teardown; `scripts/profile-coding-agent-node.test.mjs:41` |
| S09R0-2 | `bench/tools/gate_sim.py:296-300` (`neutral`) | R | só limpa o flag de segurança da base; o primeiro estágio de segurança do look 2 continua; `bench/tests/gate/test_secrule.py:89,146` |
| S09R0-3 | `scripts/session-transcripts.ts` | R | agregação só de resumos da corrida atual, detecta FINAL-SUMMARY ausente; `scripts/session-transcripts.test.ts:104,182` |
| S09R0-4 | `scripts/session-transcripts.ts:64-114` (`sanitizeTerminalText`) | R | texto, nomes, caminhos e stderr sanitizados; `scripts/session-transcripts.test.ts:19` |
| S09R0-5 | `scripts/session-context-stats.mjs:120-139` | R | `contextWindow` lido dos modelos e de overrides; `scripts/session-context-stats.test.mjs:24` |
| S09R0-6 | `scripts/session-context-stats.mjs` | R | pico por modelo; `scripts/session-context-stats.test.mjs:85,199` |
| S09R1-001 | `scripts/cost.ts:116-146` | R | filtro por `timestamp` da entrada, não por data do arquivo; `scripts/cost.test.ts:51,160` |
| S09R1-003 | `scripts/cost.ts:128,154` | R | entradas `type: "usage"` somadas; `scripts/cost.test.ts:115,160` |
| S09R1-004 | `scripts/check-runtime-deps.mjs:57-92` | R | alias de `createRequire` rastreado (`createRequireFns`); `scripts/check-runtime-deps.test.mjs` |
| S09R1-005 | `scripts/check-lockfile-commit.mjs:51-80` | R | mudança só de metadado do workspace distinguida de nova dependência externa; `scripts/check-lockfile-commit.test.mjs:67-100` |
| S09R1-006 | `bench/metrics/classify.py:1-10` | R | negação cancela só a afirmação do mesmo trecho; `bench/metrics/test_classify.py:199` |
| S09R1-011 | `scripts/harness/ui-gates/nycode-ui-final-gate.sh:20` | R | confere status, diffs rastreados e conteúdo de não rastreados; `scripts/harness/ui-gates/test_nycode_ui_final_gate.py:87` (assere que o proxy `git status --porcelain \| sha256sum` saiu) |
| T01R17-2 | `coding-agent/test/core/session/session-manager/persistence/migration.test.ts` | R | migra v1, idempotência, `firstKeptEntryIndex` válido e fora do intervalo (4 casos, 169 linhas); revalidado por leitura dos nomes de caso |
| T01R17-6 | `coding-agent/test/core/export-html/xss.test.ts:14-24` | R | extrai o `session-data` e o script do visualizador do HTML gerado (não só regex no template); revalidado por leitura |
| T01R17-8 | `coding-agent/test/extensions/subagent/registry/project-agent-gate.test.ts:46-66` | R | 4 casos de confirmação (projeto confiável com/sem flag, não confiável, recusa) |
| T01R6-1 | `coding-agent/test/suite/regressions/modes/interactive-lifecycle/5943-session-start-notify.test.ts:231-289` | R | 3 casos de ordem de renderização e assinatura |
| T01R6-2 | `coding-agent/test/session-builders/faux-session-harness.ts:254,311-328` | R | faux stream honra `AbortSignal` e emite resposta abortada |
| T03R4-1 | `ai/test/provider-conformance/stream-lifecycle/abort.test.ts:35-67` | R | asserções do resultado abortado (`stopReason === "aborted"`) mantidas após a espera do fim do fluxo |
| T03R6-1 | `ai/test/api/anthropic/tools/anthropic-tool-name-normalization.test.ts:163-240` | R | normalização de ida e volta, built-ins, não mapear `find` para `Glob`, ferramentas custom |
| T05R6-5 | `apps/p2/test/p2/worker-base.test.ts` | R | prova sobre o grafo estático; revalidado por leitura do cabeçalho (nota: o arquivo trata imports de `nycode-ai` por pedaços preguiçosos) |
| T09R0-2 | `bench/tests/test_cli.py:513-648` | R | quatro casos do `execute` paralelo (orçamento compartilhado, erro concorrente, fronteira exata) |
| T09R0-3 | `bench/tests/harbor/test_nycode_agent.py:392` | R | o teste de contrato Harbor roda o interpretador com o pacote instalado e falha com STDOUT/STDERR; o stub `_Pi` ainda monta a linha de comando como a base real (esperado: é a fixture) |
| T09R0-4 | `scripts/preview-packages.test.mjs:114-203` | R | `publish` testado com resposta não JSON, ref de outra corrida, tipos de push; casos de artefato malicioso restritos a esses |
| s02-001 | `coding-agent/src/extensions/claude-hooks/runners.ts:382-467` | R | corpo lido em fluxo com teto e `cancel()` no estouro; `coding-agent/test/extensions/claude-hooks/http-hook-cap.test.ts:4` |
| s03-001 | `ai/src/auth/resolve.ts:96-100` (`overlayEnvAuthContext`) | R | `Object.hasOwn(env, name)` vence o ambiente (valor vazio inclusive); `ai/test/auth/auth-resolve.test.ts` |
| s03-002 | `mcp/src/oauth/flow.ts:91,135-148,477` | R | endpoint só `https`, exceto loopback; `mcp/test/oauth/flow.test.ts:489` |
| s04-001 | `chord/src/node/http/response/file.ts:92-103` | R | `open` com `O_NOFOLLOW`, descritor reverificado e identidade fixada; `chord/test/node/http/response/file.test.ts:97,150` |
| s05-p2-backend-001 | `apps/p2/plugins/sharing/store.ts:178` (`links.page`) | R | leitura paginada, sem teto de 1.000; `apps/p2/test/p2/sharing-db.test.ts:181` |
| s07-p2-visual-chat-draft-claim-loss | `apps/p2/plugins/chat/restored-drafts.ts` | R | reivindicação falha não perde o texto; `apps/p2/test/p2/ui-restored-drafts.test.ts:29` |
| s07-p2-visual-term-attach-race | `apps/p2/plugins/terminals/Terminal.tsx` | R | ordem dos eventos de anexo preservada; `apps/p2/test/p2/ui-terminal-attach-race.test.ts:39,106` |
| s08-p3-runner-close-start-race | `apps/p3/plugins/runner/local-runner.ts:24-48,86-90` | R | cada etapa da fila reconfere `#closed`; `apps/p3/plugins/runner/runner.test.ts:49,80` |
| s09-002 | `bench/runners.py:494,512` | R | `start_new_session=True` e `os.killpg(pid, SIGKILL)`; `bench/tests/runners/test_timeout_cleanup.py:50,73` |
| s09-003 | `bench/arms/nycode:24,45` | R | `flock` em `$stage.lock` em torno do build; `bench/tests/arms/test_arms_nycode.py:143` |
| s09-004 | `scripts/ci/changed-files.sh:18,24` | R | `git diff --name-only -z`; `scripts/ci/lint/test_changed_files.py:70,92` |

### Bloco 5: baixas, grupo S01/S02 (itens 203-245)

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| S01F-002 | `packages/coding-agent/src/core/providers/remote-catalog-provider.ts:212-224` | R | 404/501 publica `persist` vazio e `update` zera `dynamicModels`; `test/core/providers/remote-catalog-provider.test.ts:383,408` |
| S01F-003 | `packages/coding-agent/src/core/providers/remote-catalog-provider.ts:39,84-93` | R | `isValidCatalogModel` filtra entradas malformadas; teste `:224` (descarta entradas inválidas) |
| S01R0-003 | `packages/coding-agent/src/core/agent-session/agent-session-runtime.ts` | R | `test/core/agent-session/runtime/hardening.test.ts:188-190` |
| S01R0-004 | `packages/coding-agent/src/core/compaction/branch-summarization.ts:205-242` | R | `fileOps` acumulado também de `branch_summary` aninhados; `test/core/compaction/branch-summarization.test.ts:226,242` |
| S01R0-005 | `packages/coding-agent/src/management-http/tools-manager.ts:293,321-323,365` | R | `inFlightInstalls` serializa, temp com `uniqueId`; `test/management-http/tools-manager.test.ts:211` |
| S01R0-006 | `packages/coding-agent/src/core/footer-data-provider.ts:244-256` | R | `refreshGeneration` descarta refresh obsoleto; `packages/coding-agent/test/core/footer-data-provider.test.ts:286` (descarta o refresh em voo quando `setCwd` troca de repositório) |
| S01R0-008 | `packages/coding-agent/src/core/bug-report/bug-report.ts:85-88` | R | lista nomes `NYCODE_*` (e legados `PI_*`) sem valores; `test/core/bug-report/bug-report.test.ts` |
| S01R0-009 | `packages/coding-agent/src/core/tools/search/find.ts:387-390` | R | só `\r` final removido (sem `trim`); `packages/coding-agent/test/core/tools/tools/grep-find-and-ls.test.ts:354` (preserva espaços finais em nomes; o único `trim` restante é o de stderr, `:424`) |
| S01R0-010 | `packages/coding-agent/src/core/export-html/index.ts:165-168` | R | `.replace(..., () => valor)` (função, sem `$`-padrões); `test/core/export-html/xss.test.ts:336` |
| S01R0-013 | `packages/coding-agent/src/core/agent-session/turn/nested-tool-calls.ts:89-91` | R | argumentos acumulados e `JSON.parse` só do JSON serializado completo; `test/core/agent-session/turn/nested-tool-calls.test.ts` |
| S01R0-017 | `packages/coding-agent/scripts/migrate-sessions.sh:36-60` | R | contadores com `$((..))` (não `((x++))`, que sai sob `set -e`); `packages/coding-agent/test/scripts/migrate-sessions.test.ts` |
| S01R1-1 | `packages/coding-agent/src/cli/initial-message.ts:23-35` | R | `appendPart` insere `\n` entre partes sem quebra final; `test/cli/initial-message.test.ts:49` |
| S02B0-002 | `packages/coding-agent/examples/extensions/games/tic-tac-toe.ts` | R | `test/examples/extensions/games.test.ts:26` |
| S02B0-006 | `packages/coding-agent/src/extensions/memory/index.ts:53,202-213,356` | R | `capIndexForPrompt` limita bytes com `sliceBytes`; `test/extensions/memory/cap-index.test.ts:6-13` (linha única de 25 KB+1) |
| S02B0-008 | `packages/coding-agent/src/extensions/plan-mode/section.ts` | R | `test/extensions/plan-mode/view/plan-source-reset.test.ts:95` |
| S02F-GONDOLIN-LEAK | `packages/coding-agent/examples/extensions/gondolin/index.ts:452` | R | `test/examples/extensions/gondolin/cancel.test.ts:273` |
| S02F-PRESET-INJ | `packages/coding-agent/examples/extensions/commands/preset.ts:55,94-95` | R | `sanitizeInline` em nome e caminho; `test/examples/extensions/commands/preset.test.ts:142` |
| S02G2R1-002 | `packages/coding-agent/src/extensions/transcript-rendering/tools/builtin.ts:370-371` | R | só `no ... found/match` e `(empty directory)` ficam fora da contagem; `test/extensions/transcript-rendering/tools/tools.test.ts:726-731` |
| S02G2R1-003 | `packages/coding-agent/src/extensions/transcript-rendering/tools/builtin.ts:376-385` | R | `READ_NOTICE` removido e `outputLines` preferido; `tools.test.ts:751` |
| S02G2R1-004 | `packages/coding-agent/src/extensions/transcript-rendering/tools/base.ts:158-162` | R | fim inclusivo `start + limit - 1`; `tools.test.ts:121-123` (`:10-29`, `:5-14`) |
| S02G2R1-S1-F | `packages/coding-agent/src/extensions/subagent/fleet/background.ts` | R | `test/extensions/subagent/fleet/background-hardening.test.ts:168-170` |
| S02G2R2-004 | `packages/coding-agent/examples/extensions/gondolin/` (grep) | R | `gondolin.test.ts:578` |
| S02G2R2-005 | `packages/coding-agent/examples/extensions/gondolin/` (grep) | R | `gondolin.test.ts:599` |
| S02G2R2-006 | `packages/coding-agent/examples/extensions/gondolin/` (grep) | R | `gondolin.test.ts:626` |
| S02G2R2-008 | `packages/coding-agent/examples/extensions/gondolin/` (find) | R | `gondolin.test.ts:693` |
| S02G2R2-009 | `packages/coding-agent/examples/extensions/gondolin/` (`toGuestPath`) | R | `gondolin.test.ts:710` |
| S02G3R0-002 | `packages/coding-agent/src/extensions/_shared/settings/plugins.ts` | R | `test/extensions/_shared/settings/plugins-precedence-and-versions.test.ts:1-15` |
| S02G3R0-003 | `packages/coding-agent/src/extensions/_shared/settings/plugins.ts` | R | mesmo teste, `:15` em diante |
| S02G3R2-002 | `packages/coding-agent/src/extensions/claude-skills/index.ts` | R | `test/extensions/claude-skills/direct-md-skills.test.ts:133` |
| S02G3R3-001 | `packages/coding-agent/src/extensions/subagent/fleet/background.ts` | R | `background-hardening.test.ts:36,87` |
| S02G3R3-003 | `packages/coding-agent/src/extensions/subagent/fleet/background.ts` | R | `background-hardening.test.ts:128-130` |
| S02G3R3-004 | `packages/coding-agent/src/extensions/transcript-rendering/subagents/subagent-card.ts` | R | `test/extensions/transcript-rendering/tools/cards/subagent-card.test.ts:373` |
| S02R0-010 | `packages/coding-agent/examples/extensions/dialogs/questionnaire.ts:111-112` | R | `seenIds`/`duplicateIds`; `test/examples/extensions/questionnaire-summarize-handoff.test.ts:58` |
| S02R0-012 | `packages/coding-agent/examples/extensions/commands/preset.ts` | R | `preset.test.ts:203` |
| S02R0-013 | `packages/coding-agent/examples/extensions/commands/preset.ts:129` | R | `tools` exige array de strings; `preset.test.ts:275` |
| S02R0-014 | `packages/coding-agent/examples/extensions/agent-workflows/plan-mode/index.ts` | R | `test/examples/extensions/agent-workflows/plan-mode/regressions.test.ts:67` |
| S02R0-015 | `packages/coding-agent/examples/extensions/agent-workflows/plan-mode/index.ts` | R | `regressions.test.ts:142` |
| S02R0-017 | `packages/coding-agent/src/extensions/run/section.ts` | R | `test/extensions/run/run-section.test.ts:709` |
| S02R0-018 | `packages/coding-agent/src/extensions/claude-compat/matrix.ts:110-116` | R | linha `doctor` cita `/doctor`, `/checkup` e `resources/bin/doctor/nycode-doctor` (os três existem); `test/extensions/claude-compat/clear.test.ts:206` |
| S02R0-S02-F | `packages/coding-agent/examples/extensions/games/space-invaders.ts` | R | `games.test.ts:160` |
| S02R1-12 | `packages/coding-agent/src/extensions/transcript-rendering/icons.ts` | R | `test/extensions/transcript-rendering/icons/icons.test.ts:285` |
| S02R1-14 | `packages/coding-agent/src/extensions/_shared/settings/cli-settings.ts:218-227` | R | `Object.create(null)` e recusa de nomes reservados; `test/extensions/_shared/settings/cli-settings-mcp-proto.test.ts:19` |
| S02R1-3 | `packages/coding-agent/src/extensions/mcp/resources.ts` | R | `test/extensions/mcp/mcp-extension/connections-and-resources.test.ts:470` |

### Bloco 6: baixas S02R1-6 a S05B1-010 (itens 246-290)

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| S02R1-6 | `packages/coding-agent/examples/extensions/games/snake.ts` | R | `packages/coding-agent/test/examples/extensions/games.test.ts:286,324` |
| S02R1-7 | `packages/coding-agent/examples/extensions/games/snake.ts` | R | `games.test.ts:286,340` |
| S02R1-9 | `packages/coding-agent/src/extensions/command-palette/catalog.ts` | R | `packages/coding-agent/test/extensions/command-palette/catalog.test.ts:85` |
| S02R2-11 | `packages/coding-agent/src/extensions/git-checkpoint/checkpoints.ts` | R | `packages/coding-agent/test/extensions/git-checkpoint/hardening.test.ts:194` |
| S02R2-4 | `packages/coding-agent/src/extensions/plan-mode/render/done-view.ts` | R | `packages/coding-agent/test/extensions/plan-mode/view/plan-done-view.test.ts:254` |
| S02R2-7 | `packages/coding-agent/src/extensions/question/view.ts` | R | `packages/coding-agent/test/extensions/question/question-view.test.ts:159`, `question-nav.test.ts:554` |
| S02R3-10 | `packages/coding-agent/src/extensions/claude-compat/lifecycle/targets.ts` | R | `packages/coding-agent/test/extensions/claude-compat/lifecycle/terminal-setup.test.ts:318` |
| S02R3-12 | `packages/coding-agent/examples/extensions/sessions/summarize.ts` | R | `packages/coding-agent/test/examples/extensions/questionnaire-summarize-handoff.test.ts:96` |
| S02R3-18 | `packages/coding-agent/examples/extensions/sessions/handoff.ts` | R | mesmo arquivo de teste, `:198` |
| S02R4-2 | `packages/coding-agent/src/extensions/queued-messages/index.ts` | R | `packages/coding-agent/test/extensions/queued-messages/index.test.ts:235` |
| S02R4-3 | `packages/coding-agent/src/extensions/claude-compat/vim/host.ts` | R | `packages/coding-agent/test/extensions/claude-compat/vim/host.test.ts:270` |
| S02R4-5 | `packages/coding-agent/src/extensions/transcript-rendering/motion/text-marks.ts` | R | `packages/coding-agent/test/extensions/transcript-rendering/motion/text-marks.test.ts:62` |
| S02R4-7 | `packages/coding-agent/examples/extensions/agent-workflows/subagent/agents.ts` | R | `packages/coding-agent/test/examples/extensions/agent-workflows/subagent.test.ts:716` |
| S02R4-8 | `packages/coding-agent/src/extensions/subagent/render/render.ts` | R | `packages/coding-agent/test/extensions/subagent/transcript/shorten-path.test.ts:5` |
| S02R4-9 | `packages/coding-agent/src/extensions/syntax-check/index.ts` | R | `packages/coding-agent/test/extensions/syntax-check/index.test.ts:111` |
| S02R6-1 | `packages/coding-agent/examples/extensions/input-and-events/inline-bash.ts` | R | `questionnaire-summarize-handoff.test.ts:331` |
| S02R6-2 | `packages/coding-agent/src/extensions/devin/auth/jwt.ts` | R | `packages/coding-agent/test/extensions/devin/wire/stream.test.ts:247` |
| S02R7-1 | `packages/coding-agent/examples/extensions/input-and-events/file-trigger.ts` | R | `questionnaire-summarize-handoff.test.ts:371` |
| S03F-001 | `packages/mcp/src/client.ts:379,418` | R | `callTool` e `tasks/result` passam por `validateCallToolResult`; `packages/mcp/test/client/client.test.ts:295` (blocos malformados rejeitados com `invalidRequest`) |
| S03G3R0-F4 | `packages/ai/src/auth/oauth/openai-codex.ts:130-175` | R | refresh sem `refresh_token` mantém o atual (RFC 6749 6); `packages/ai/test/auth/oauth/openai-codex-oauth.test.ts:680` |
| S03G3R1-003 | `packages/schema/src/explain.ts:218-222` | R | `dependentRequired` explicado mesmo com `dependencies` legado; `packages/schema/test/validator.test.ts:96` |
| S03R0-002 | `packages/env/daemon/src/sys/unix.rs:88,133` | R | `passwd_home()` via `getpwuid_r` quando `HOME` falta; teste Rust no mesmo arquivo (`:594-602`, valor sem `HOME` igual ao do passwd) |
| S03R0-005 | `packages/env/src/ssh/daemon-deployment.ts:86` (e `ssh/*`) | R | arquivo temporário com GUID por deploy, binários nomeados por hash preservados; `packages/env/test/ssh/ssh-fake-host.test.ts:192` |
| S03R0-006 | `packages/ai/src/api/nycode/nycode-messages.ts` | R | `packages/ai/test/api/nycode/nycode-messages.test.ts:345` (CR-only e CRLF dividido entre chunks) |
| S03R0-007 | `packages/ai/src/api/classifiers/llama-cpp-classify.ts:15,230` | R | `retryProviderRequest` em volta do fetch; `packages/ai/test/api/classifiers/llama-cpp-classify.test.ts` (o caso `:238` cobre releitura por rótulo ausente; nenhum teste nomeado de falha de rede do fetch: confiança menor) |
| S03R1-1 | `packages/evals/docker/entrypoint.ts` | R | `packages/evals/test/input-validation.test.ts:6` |
| S04B2-001 | `packages/durable/src/storage/sqlite/storage.ts:85` | R | `clause: "id <= ?"` com `Number.MAX_SAFE_INTEGER`; `packages/durable/test/storage/sqlite/storage/persistence-and-recovery.test.ts:546` |
| S04F-TOCTOU | `packages/chord/src/node/http/response/file.ts:92-103` | R | descritor aberto e `fstat` no mesmo handle; `packages/chord/test/node/http/response/file.test.ts:199` |
| S04G3R0T-001 | `packages/chord/src/contracts/versions/evolve.ts` | R | `packages/chord/test/contracts/versions/evolve.test.ts:184` |
| S04R0-002 | `packages/durable/src/tools/file-operations/edit-diff.ts:258-265` | R | contagem de ocorrências por texto; `packages/durable/test/tools/tools.test.ts:387-415` |
| S04R0-S1-F | `packages/chord/src/node/plugins/sources/discover.ts` | R | `packages/chord/test/node/plugins/sources/discover.test.ts:135` |
| S04R2-3 | `packages/chord/src/sync/directory-backed/filesystem.ts` | R | `packages/chord/test/sync/sync/bodies-memory-hosts-and-flush.test.ts:171` |
| S04R2-S1-F | `packages/chord/src/node/plugins/sources/install.ts` | R | `packages/chord/test/node/plugins/sources/install.test.ts:347` |
| S04R2-S3-F | `packages/chord/src/store/reads/read-plan.ts` | R | `packages/chord/test/store/reads/read-plan.test.ts:401` |
| S04R3-1 | `packages/chord/src/node/app/auth/pairing.ts` | R | `packages/chord/test/node/app/auth/pairing.test.ts:71` |
| S04R3-5 | `packages/chord/src/documents/definition.ts` | R | `packages/chord/test/documents/definition.test.ts:54` |
| S04R4-1 | `packages/chord/src/web/page.ts` | R | `packages/chord/test/node/web/page.test.ts:241` |
| S04R4-3 | `packages/chord/src/surfaces/languages/language.ts` | R | `packages/chord/test/surfaces/languages/language.test.ts:21` |
| S05B0-003 | `apps/p2/plugins/sessions/tui.ts` | R | `apps/p2/test/p2/tui-mark-read.test.ts` |
| S05B1-002 | `apps/p2/plugins/models/tui.ts` | R | `apps/p2/test/p2/tui-thinking.test.ts` |
| S05B1-004 | `apps/p2/plugins/terminals/service.ts:364` | R | `apps/p2/test/p2/terminal-service.test.ts:99` (sem rejeição não tratada, espera o fechamento) |
| S05B1-007 | `apps/p2/plugins/workspace/tui.ts` | R | `apps/p2/test/p2/tui-files-race.test.ts` |
| S05B1-008 | `apps/p2/voice-server/supertonic_helper.py:30` | R | remove pontos de código astrais após tirar emojis; `apps/p2/voice-server/test_supertonic_helper.py:1-15` |
| S05B1-009 | `apps/p2/plugins/models/provider-config.ts:197-206` | R | `mergeHeaders` com chave sem distinção de caixa; teste `authHeader deduplicates ...` (`apps/p2/test/p2/*provider*.test.ts:10`) |
| S05B1-010 | `apps/p2/plugins/artifacts/tool.ts:247-268` | R | memo `deleting` + tolerância de "No artifact" só no replay; `apps/p2/test/p2/artifacts.test.ts:382` |

### Bloco 7: baixas S05F-001 a S07R3-S1-F (itens 291-345)

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| S05F-001 | `apps/p2/plugins/radius/brain.ts` | R | `apps/p2/test/p2/radius.test.ts:864` (frame `credit` sem `bytes` fecha a conexão com 1008) |
| S05R0-003 | `apps/p2/plugins/views/tool.ts:12-18` | R | memo `closed`; `apps/p2/test/p2/views.test.ts:228` (replay idempotente) |
| S05R0-004 | `apps/p2/plugins/discord/fleet.ts:25` (`#adding`) | R | tokens em voo rastreados; `apps/p2/test/p2/discord-fleet.test.ts:72` |
| S05R1-1 | `apps/p2/scripts/verify-sessions.ts` | R | `apps/p2/test/p2/verify-sessions.test.ts` |
| S05R2-1 | `apps/p2/src/runtime/image-size.ts:81-83` | R | `apps/p2/test/p2/image-size.test.ts:80` (APP1 não EXIF posterior não apaga a rotação) |
| S05R2-2 | `apps/p2/src/runtime/local-owner.ts:51,67,83-85` | R | `readBounded` com `MAX_RESPONSE_BYTES`; `apps/p2/test/p2/local-owner.test.ts:39-76` |
| S05R2-5 | `apps/p2/src/runtime/location.ts:41-61` (`joinPath`) | R | raiz UNC `\\\\server\\share\\` preservada e sem subir acima dela; `apps/p2/test/p2/tui-location.test.ts:239` |
| S06F-OSC133 | `packages/coding-agent/src/modes/interactive/components/messages/assistant-message.ts:8-10` | R | `packages/coding-agent/test/modes/interactive/components/messages/assistant-message.test.ts` |
| S06G2R0-004 | `packages/tui/src/editor/editor.ts` | R | `packages/tui/test/editor/text/editor-paste-wrap-regressions.test.ts:150` |
| S06G2R1-002 | `packages/tui/src/alt-screen/tui-alt-screen.ts` | R | `packages/tui/test/alt-screen/tui-alt-screen/tui-alt-screen-wheel-and-scrollbar.test.ts:264` |
| S06G3R0-001 | `packages/tui/src/ansi-text/ansi-text.ts` | R | `packages/tui/test/ansi-text/wrap-ansi.test.ts:249` |
| S06G3R0-002 | `packages/tui/src/ansi-text/ansi-text.ts` | R | `wrap-ansi.test.ts:261` |
| S06G3R0-S2-F | `packages/tui/src/ansi-text/ansi-text.ts` | R | `packages/tui/test/ansi-text/visible-width.test.ts:43` (ESC solto não cola o texto seguinte) |
| S06G3R1-003 | `packages/tui/src/markdown/latex/latex-parser.ts:30` | R | `MAX_PARSE_DEPTH = 256`; `packages/tui/test/markdown/latex-hardening.test.ts:81-83` (200 níveis) |
| S06G3R1-F1 | `packages/tui/src/markdown/latex/latex-environments.ts` | R | `packages/tui/test/markdown/latex.test.ts:596` |
| S06R0-1 | `packages/tui/src/keyboard/*` | R | `packages/tui/test/keyboard/keys.test.ts:664` |
| S06R0-2 | `packages/coding-agent/src/modes/interactive/components/session-selectors/tree-selector.ts` | R | `packages/coding-agent/test/modes/interactive/components/session-selectors/tree-selector.test.ts` (backspace em astral) |
| S06R0-3 | `packages/coding-agent/src/modes/interactive/components/settings/settings-selector.ts` | R | `packages/coding-agent/test/modes/interactive/components/settings/settings-selector.test.ts` |
| S06R0-4 | `packages/coding-agent/src/modes/interactive/components/settings/config-selector.ts` | R | `packages/coding-agent/test/modes/interactive/components/settings/config-selector.test.ts` |
| S06R0-5 | `packages/coding-agent/src/modes/interactive/components/settings/config-selector.ts` | R | mesmo teste (estado herdado) |
| S06R0-6 | `packages/coding-agent/src/modes/rpc/rpc-mode.ts` | R | `packages/coding-agent/test/modes/rpc/rpc-shutdown-and-frame-limit.test.ts` |
| S06R0-7 | `packages/coding-agent/src/modes/interactive/mode-actions/commands.ts` | R | `packages/coding-agent/test/modes/interactive/interactive-mode/input/startup-input.test.ts` e `status-and-autocomplete.test.ts` (`pendingBashComponents`; sem id citado: confiança menor) |
| S06R0-9 | `packages/tui/src/tui/tui-main-screen.ts` | R | `packages/tui/test/tui/render/kitty-image-cleanup.test.ts:239` |
| S06R1-5 | `packages/tui/src/line-editing/input.ts` | R | `packages/tui/test/line-editing/input.test.ts` |
| S06R1-7 | `packages/coding-agent/src/modes/interactive/mode-ui/extension-dialogs.ts:369-448` | R | `extensionUIGeneration` conferido antes de mostrar; `packages/coding-agent/test/modes/interactive/interactive-mode/runtime-events/extension-dialogs.test.ts` |
| S06R2-1 | `packages/coding-agent/src/modes/interactive/components/easter-eggs/armin.ts:194-276` | R | `packages/coding-agent/test/modes/interactive/components/easter-eggs/armin.test.ts:16` |
| S06R2-4 | `packages/coding-agent/src/modes/interactive/components/login/login-dialog.ts` | R | `packages/coding-agent/test/modes/interactive/components/login/login-dialog-device-code.test.ts` |
| S06R2-5 | `packages/coding-agent/src/modes/interactive/components/input-area/footer.ts` | R | `packages/coding-agent/test/modes/interactive/components/input-area/footer-width.test.ts` e `status-indicator.test.ts` |
| S06R2-6 | `packages/coding-agent/src/modes/interactive/session-sharing/bug-report.ts:132-145` | R | `try`/`catch` ao redor de `new URL`; `packages/coding-agent/test/core/bug-report/bug-report.test.ts:82` |
| S06R2-7 | `packages/coding-agent/src/modes/interactive/notices/base.ts` | R | `packages/coding-agent/test/modes/interactive/notices/hooks.test.ts` |
| S06R3-001 | `packages/coding-agent/src/modes/interactive/components/model-selectors/thinking-selector.ts` | R | `thinking-selector.test.ts` e `settings-submenu.test.ts` |
| S06R3-002 | `packages/coding-agent/src/modes/interactive/components/easter-eggs/earendil-announcement.ts` | R | `packages/coding-agent/test/modes/interactive/components/easter-eggs/earendil-announcement.test.ts:13` |
| S07F-RADIUS-RACE | `apps/p2/plugins/radius/brain.ts:1-2` (`randomUUID`, `rename`) | R | `apps/p2/test/p2/radius.test.ts:890` |
| S07G2R2-001 | `apps/p2/plugins/envs/EnvsPanel.tsx` | R | `apps/p2/test/p2/ui-panels-fixes.test.ts:27` |
| S07G3R1-S1-F | `apps/p2/plugins/workspace/file.tsx` | R | `apps/p2/test/p2/ui-workspace-fixes.test.ts:123` |
| S07G3R2-001 | `apps/p2/src/web/Chat.tsx` | R | `apps/p2/test/p2/ui-chat-fixes.test.ts:50` |
| S07G3R2-002 | `apps/p2/src/web/Chat.tsx` | R | `ui-chat-fixes.test.ts:77` |
| S07G3R2-003 | `apps/p2/src/web/Chat.tsx` | R | `ui-chat-fixes.test.ts:131` |
| S07R0-002 | `apps/p2/src/web/activity/model.ts` | R | `apps/p2/test/p2/activity-model.test.ts:497` |
| S07R1-3 | `apps/p2/plugins/discord/LinkSheet.tsx` | R | `ui-panels-fixes.test.ts:102` |
| S07R1-4 | `apps/p2/src/web/elanor-extra/drawer.tsx` | R | `apps/p2/test/p2/ui-drawer-composer-fixes.test.ts:27` |
| S07R1-6 | `apps/p2/plugins/views/annotate.tsx` | R | `apps/p2/test/p2/ui-views-fixes.test.ts:41` |
| S07R1-7 | `apps/p2/src/tui/settings.ts` | R | `apps/p2/test/p2/tui-settings.test.ts:234` |
| S07R1-8 | `apps/p2/src/tui/settings.ts` | R | `tui-settings.test.ts:240` |
| S07R3-1 | `apps/p2/src/tui/components/bash-execution.ts` | R | `apps/p2/test/p2/tui-shell.test.ts:194-199` |
| S07R3-10 | `apps/p2/src/web/conversation-cache.ts` | R | `apps/p2/test/p2/conversation-cache.test.ts:69` |
| S07R3-12 | `apps/p2/plugins/chat-mode/web.tsx` | R | `ui-panels-fixes.test.ts:156` |
| S07R3-13 | `apps/p2/src/tui/components/user-message-selector.ts:14-15` | R | `apps/p2/test/p2/tui-fork.test.ts:165` (80x24) |
| S07R3-2 | `apps/p2/src/web/elanor-extra/drum.ts` | R | `apps/p2/test/p2/drum.test.ts:5` (`deltaMode`) |
| S07R3-3 | `apps/p2/src/tui/components/tool-execution.ts` | R | `apps/p2/test/p2/tui-render.test.ts:155` |
| S07R3-4 | `apps/p2/src/web/activity/ThoughtSlot.tsx` | R | `apps/p2/test/p2/ui-activity.test.ts:685` |
| S07R3-5 | `apps/p2/plugins/views/panes.tsx` | R | `ui-views-fixes.test.ts:27` |
| S07R3-7 | `apps/p2/plugins/coding-tools/activity.tsx` | R | `ui-activity.test.ts:650` |
| S07R3-9 | `apps/p2/src/web/composer-state.tsx` | R | `ui-drawer-composer-fixes.test.ts:90` |
| S07R3-S1-F | `apps/p2/plugins/tree/TreePanel.tsx` | R | `apps/p2/test/p2/ui-tree-panel.test.ts` + fixture `test/fixtures/tree-panel-race.ts` |

### Bloco 8: baixas S08F-002 a s09-006 (itens 346-399)

Todas R, exceto T04R6-1 (TF parcial, U16-002).

| id do plano | caminho atual:linha | veredito | evidência |
| --- | --- | --- | --- |
| S08F-002 | `apps/p3/plugins/sign-in/owner.ts` | R | `apps/p3/plugins/sign-in/owner.test.ts:28` |
| S09-S4 | `scripts/build-binaries.sh:78-135` | R | `validate_output_dir` recusa diretório não vazio sem `OUT_MARKER` antes da remoção recursiva do `--out`; `scripts/build-binaries.test.mjs` |
| S09F-001 | `bench/harbor/nycode_agent.py:96-115` (`_dashdash`) | R | passe `shlex` único antes da cauda citada; `bench/tests/harbor/test_nycode_agent.py:248-262` |
| S09R0-7 | `scripts/release-notes.mjs` | R | `scripts/release-notes.test.mjs:11` |
| S09R0-8 | `scripts/ci/lint/residuo/residuo.py:179-190` | R | `partition("\0")` (saída `-z`), não `split(":")`; `scripts/ci/lint/residuo/test_residuo.py:176` |
| S09R0-9 | `packages/coding-agent/src/core/cwd-switch/finders.ts:22-30` (`encodeSessionDirName`) | R | slug mais hash sha256 do caminho (injetivo); legado em `encodeLegacySessionDirName`; `packages/coding-agent/test/core/session/session-manager/legacy-session-dir.test.ts` e `packages/coding-agent/test/core/cwd-switch/transition-and-finders.test.ts` |
| S09R1-002 | `scripts/cost.ts` | R | `scripts/cost.test.ts:221,255,338` |
| S09R1-007 | `bench/metrics/classify.py:60` | R | negação não marca pendência; `bench/metrics/test_classify.py:50,98-99` |
| S09R1-008 | `scripts/fork/image.sh:42,50` | R | `update-lock.mjs` entra no hash do pipeline; `scripts/fork/tests/test_image.py` |
| S09R1-009 | `scripts/harness/cache-misses.sh` | R | `scripts/harness/test_cache_misses.py:42,115` (zeros numéricos, rc 0) |
| S09R1-010 | `bench/tools/micro.sh:9-12` | R | `sh_quote`; `bench/tools/test_tools.sh:451` |
| T01R11-1 | `packages/coding-agent/test/extensions/transcript-rendering/tools/read-chips.test.ts:78,104` | R | `vi.useFakeTimers()` no lugar de wall-clock |
| T01R13-1 | `packages/coding-agent/test/extensions/status-line/provider.test.ts:12,114` | R | importa `FOOTER_BRIDGE_CHANNEL` do código e observa a saída, sem grep no fonte |
| T01R17-1 | `packages/coding-agent/test/core/export-html/template/system-messages.test.ts:25-43` | R | executa o visualizador exportado; o regex restante só extrai `session-data` |
| T01R17-3 | `packages/coding-agent/test/extensions/memory/memory-notice.test.ts` | R | sem `readFileSync` do fonte |
| T01R17-4 | `packages/coding-agent/test/extensions/claude-hooks/hooks.test.ts` | R | sem `readFileSync` do fonte |
| T01R17-5 | `packages/coding-agent/test/modes/interactive/interactive-mode/sessions/clone-command.test.ts:73,101` | R | casos de cancelamento e de erro do fork |
| T01R17-7 | `packages/coding-agent/test/resources/statusline/claude-hud-statusline.test.mjs:3` | R | `NYCODE_CODING_AGENT_DIR` isolado, sem depender de `~/.claude` |
| T01R18-1 | `packages/coding-agent/test/core/export-html/skill-block.test.ts:128-137` | R | renderiza o visualizador exportado e verifica a saída |
| T01R6-3 | `packages/coding-agent/test/extensions/subagent/fleet/fleet.test.ts:413,462,502` | R | `test.skipIf` por plataforma |
| T01R7-1 | `packages/coding-agent/test/core/prompts/skills.test.ts:376-379` | R | HOME falso com skill real; compara com leitura de caminho absoluto |
| T01R7-2 | `packages/coding-agent/test/core/prompts/skills.test.ts:415-419` | R | colisão exercitada com fixtures reais (`skills-collision`) |
| T03R3-1 | `packages/ai/test/auth/oauth/openai-codex-oauth.test.ts:22,30,646` | R | JWT em `base64url`, caso com `-` e `_` |
| T03R5-1 | `packages/ai/test/api/nycode/nycode-messages.test.ts:321-325` | R | termina em `stopReason === "error"` e mensagem de erro |
| T03R5-2 | `packages/ai/test/api/openai/openai-responses/reasoning/openai-responses-reasoning-replay-e2e.test.ts` | R | sem `retry` (grep vazio) |
| T03R7-1 | `packages/ai/test/api/anthropic/tools/anthropic-eager-tool-input-e2e.test.ts:122-139` | R | cobertura contra a lista gerada, asserções de erro/stop |
| T03R8-1 | `packages/ai/test/providers/opencode/opencode-zen-models-smoke.test.ts:7-19` | R | `assertSmokeResponse` exige conteúdo, e falha em vazio (`:19`) |
| T04R13-1 | `packages/chord/test/surfaces/client.test.ts:177-181` | R | `until()` com sondagem em vez de sleep fixo |
| T04R14-1 | `packages/chord/test/tui/scope.test.ts:69` | R | sondagem `until` |
| T04R15-1 | `packages/chord/test/delta/diff.test.ts` | R | `state-diff.test.ts` removido (o commit `9a0f2de87` o apaga, 256 linhas); só resta `delta/diff.test.ts` |
| T04R17-1 | `packages/durable/test/harness/extensions/registry-reader.test.ts` | R | sem `sleep`/`setTimeout` fixos |
| T04R17-2 | `packages/chord/test/bench/remote/events.ts:145-160` | R | `GCProfiler` soma o que o GC liberou ao crescimento do heap |
| T04R17-3 | `packages/durable/test/session/cached-storage.test.ts:56-87` | R | leitura sobreposta exercitada (`overlapped`/`stale`) |
| T04R17-4 | `packages/chord/test/node/react/hooks.test.ts:137` | R | sem sleep de 200 ms; o `setTimeout` restante dispara o evento positivo |
| T04R17-5 | `packages/chord/test/node/reload/failed.test.ts` | R | sem sleeps fixos |
| T04R6-1 | `packages/chord/test/node/http/http/cancellation.test.ts:42`, `packages/chord/test/node/http/upgrades.test.ts:322,340` | **TF (parcial)** | o commit `9a0f2de87` trocou os sleeps de 100/200 ms de `app.test.ts`, mas o de 20 ms do `http.test.ts` (prova de ausência `expect(later).toBe(0)`, hoje `cancellation.test.ts:42`) e os de 50 ms (`calls` vazio e socket aberto, hoje `upgrades.test.ts:322,340`) ficaram: ver U16-002 |
| T05R3-1 | `apps/p2/test/p2/chat-mode.test.ts:243-299` | R | suíte com casos reais, não vazia |
| T05R5-1 | `apps/p2/test/p2/completion.test.ts:11-20` | R | a prova do cache agora é determinística (arquivo novo não aparece: `uncachedProbe.items` vazio); o limite de 1 s restante é secundário |
| T05R6-1 | `apps/p2/test/p2/tui-shell.test.ts:116-131` | R | bytes brutos capturados antes do emulador |
| T05R6-2 | `apps/p2/test/p2/v1-data.test.ts:28-56` | R | compara `dataReport` antes e depois com `deepEqual` do relatório inteiro |
| T05R6-3 | `apps/p2/test/p2/ui-rollups.test.ts:125-135` | R | verifica que a última saída boa permanece |
| T05R6-4 | `apps/p2/test/p2/ui-file-completion.test.ts:56-57` | R | a fixture tem `nycode.ts` |
| T05R7-1 | `apps/p2/test/p2/ui-service-worker.test.ts` | R | sem espera fixa de 1,5 s |
| T06R2-1 | `packages/tui/test/tui/overlay/overlay-options.test.ts:73-74` | R | asserta o texto e a largura visível truncados |
| T06R2-2 | `packages/tui/test/image/is-image-line-regression.test.ts:14` | R | importa `isImageLine` do código de produção |
| T09R0-1 | `bench/tests/test_runners.py:268-297` | R | `_sleepy_make` com arquivo-portão em vez de ordem por `sleep` |
| T09R0-5 | `bench/tools/test_tools.sh:322-330` | R | barreira determinística no meio da escrita (`sitecustomize.py`) |
| T09R0-6 | `scripts/model-catalog-protocol.test.ts` | R | sem limiar de wall-clock (grep sem acerto) |
| s02-002 | `packages/coding-agent/src/extensions/command-palette/key-help-panel.ts:100-110` | R | `packages/coding-agent/test/extensions/command-palette/key-help-panel.test.ts:145` |
| s06-002 | `packages/tui/src/editor/editor.ts` | R | `packages/tui/test/editor/text/editor-paste-wrap-regressions.test.ts:190` |
| s06-suspect-3-F | `packages/tui/src/terminal/stdin-buffer.ts:284-319,419` | R | `pasteTimeout`; `packages/tui/test/terminal/stdin-buffer-paste.test.ts:124,149` |
| s07-p2-visual-sw-new-route | `apps/p2/public/sw.js:4,23` | R | `/new` é página do app; `apps/p2/test/p2/ui-service-worker.test.ts:96-97` |
| s09-005 | `bench/tools/bench-nightly.sh:16-17` | R | aceita `BENCH_API_KEY_FILE` sem `BENCH_CC_CREDENTIALS`; `bench/tools/test_tools.sh:427` |
| s09-006 | `scripts/ci/run-static.sh:24-28` | R | `cleanup_tmp` remove `MUTATION_SCRATCH` no `trap EXIT` (sem teste dedicado: verificado por leitura) |

## Achados U16

### Resumo

399 itens `FIXED` revalidados por leitura (nada executado, regra do dono): **397 R (revalidado), 1 REG (regrediu), 1 TF (teste ausente, parcial)**.
Os 10 itens abertos da primeira tabela não entram na contagem. R significa "correção presente no código atual e teste do caso
localizado e conferido por leitura"; o vermelho e o verde ficam com o orquestrador.

Confiança menor, mas sem veredito diferente (cada uma está na sua linha): S05B1-001 (o teste de `mcp` só tem fixture),
S07G2R0-001 (teste de navegador pulado sem `browserTests`), S06R1-1 e S06R0-7 (sem id citado, teste achado por nome),
S03R0-007 (nenhum teste nomeado de falha de rede do fetch do classificador llama.cpp), S09-006 (sem teste dedicado),
e os itens `T*` (qualidade de teste), conferidos pelos nomes de caso e pelas asserções, não por execução.

### U16-001 (high): atalhos do claude-compat ficam inativos em instalação nova (regressão de s06-001)

- Onde: `packages/coding-agent/src/extensions/claude-compat/shortcuts.ts:96` (`mergeKeybindings`, sem chamador de produção),
  `packages/coding-agent/src/core/keybindings/keybindings.ts:54` (`app.tools.expand` padrão `ctrl+o`),
  `packages/coding-agent/src/core/extensions/runner.ts:101-129` (`RESERVED_KEYBINDINGS_FOR_EXTENSION_CONFLICTS`),
  `packages/coding-agent/src/extensions/claude-compat/interface/transcript.ts:69`.
- Evidência: o fix de s06-001 dependia de `mergeKeybindings` gravar o `keybindings.json`. O commit `fd3898898` fez as migrações
  deixarem de criar esse arquivo, e nenhum código de produção chama `mergeKeybindings` (só os testes). Numa instalação nova,
  `ctrl+o` continua reservado ao `app.tools.expand`: o atalho `ctrl+o` do claude-compat é ignorado com aviso, e `ctrl+e`
  (diagnóstico) gera aviso de conflito. O teste `test/extensions/claude-compat/keybindings-fresh-install.test.ts` escreve ele
  mesmo o `keybindings.json` ("simulado"), então passa sem exercitar a instalação nova.
- Correção proposta: (a) chamar `mergeKeybindings` no startup da extensão (gravando só as chaves ausentes), ou (b) registrar os
  atalhos do claude-compat com ids próprios, sem depender do arquivo, ou (c) mudar o padrão de `app.tools.expand`. Escolher uma
  é decisão de produto (as três mudam comportamento visível). Teste novo: iniciar com HOME vazio, sem `keybindings.json`, e
  afirmar que `ctrl+o` e `ctrl+e` ficam registrados sem aviso.

### U16-002 (low): provas de ausência por sleep fixo continuam no chord HTTP (T04R6-1, parcial)

- Onde: `packages/chord/test/node/http/http/cancellation.test.ts:42` (20 ms, `expect(later).toBe(0)`),
  `packages/chord/test/node/http/upgrades.test.ts:322,340` (50 ms, `calls` vazio e socket ainda aberto).
- Evidência: o item pedia trocar sleeps fixos de 100/200 ms em `app.test.ts` e de 20 ms em `http.test.ts`. O commit `9a0f2de87`
  só tocou o `app.test.ts`; o trecho do `http.test.ts` (linha 559 naquele commit) mudou de arquivo e está idêntico em
  `cancellation.test.ts:42`. A mesma classe aparece em `upgrades.test.ts` (eram `http.test.ts:667,676`).
- Correção proposta: trocar cada espera por um evento determinístico (um `Deferred` resolvido pelo caminho tardio, ou
  `await server.close()` seguido da asserção) e, onde só existe ausência, drenar a fila com um marcador positivo em vez de
  um tempo.

## O que não foi alcançado

- Nada foi executado (regra do dono): nenhum teste, tsc, build ou cobertura; as linhas R valem por leitura. O orquestrador
  confirma o vermelho (com a correção revertida) e o verde na verificação final.
- Para os itens com teste citado por id (221 dos 398) a conferência foi do caso nomeado; para os outros, do nome do caso e das
  asserções achados por busca de palavras-chave, com confiança menor (marcada na linha quando relevante).
- Os SHAs do plano não são ancestrais da cabeça: a comparação foi de conteúdo, não de diff por commit.
- Não foi revalidado nenhum item aberto (S04R2-2, S07R3-8, S07R1-9, S07R2-1, S07R3-11, S01F-004, S04F-DIFFBASE,
  S04F-GIVENQUERY-BATCH, S05F-002, S05F-003): estão na tabela do início, com a decisão pendente do dono.

## Decisões do orquestrador sobre os achados U16 (2026-12-03)

- U16-001 (high): corrigir pela opção (a) sem escrever arquivo: no startup do claude-compat, os atalhos dele que faltarem na
  configuração efetiva entram em memória (`mergeKeybindings` sobre o mapa carregado, sem gravar `keybindings.json`, o que
  respeita a decisão do #483 de a migração não criar o arquivo e não muda nenhum padrão público). É restaurar o comportamento
  já aprovado de s06-001, não produto novo. Teste vermelho antes: HOME vazio, sem `keybindings.json`, `ctrl+o` e `ctrl+e` do
  claude-compat registrados sem aviso. Vai para a lane de extensões do `coding-agent`.
- U16-002 (low): vai para a lane do chord dona de `test/node/http/**` (CH13).

## Correção U16-001 (2026-12-03)

Escrita por leitura, sem executar nada (regra do dono): o vermelho e o verde ficam com o orquestrador.

### O que mudou

- `packages/coding-agent/src/extensions/claude-compat/keybindings.ts` (novo): no `session_start`, se o gerente global de teclas
  (`getKeybindings()` do `@nycode/tui`, que o modo interativo preenche com `setKeybindings`) é o `KeybindingsManager` do app,
  chama `setUserBindings` com `addMissingClaudeKeybindings(getUserBindings())`. Só memória: `keybindings.json` não é criado nem
  alterado e nenhum padrão do núcleo muda. Em print/RPC/ACP o gerente global é o do tui (não é o do app): no-op. Os valores
  passam por `KeybindingValueSchema` (mesma checagem de `toKeybindingsConfig`), sem cast.
- `claude-compat/shortcuts.ts`: `addMissingClaudeKeybindings(user)`: acrescenta os ids de `CLAUDE_KEYBINDINGS` ausentes em
  `user`; o que o usuário definiu vence; os de `KEEP_USER_CUSTOM` com o padrão antigo do nycode são trocados como em
  `mergeKeybindings`. Idempotente (o `session_start` roda em `/new`, `/resume`, fork e reload). `mergeKeybindings` passa a ter
  chamador de produção (indireto).
- `claude-compat/index.ts`: registra o gancho; o texto de `/compat` não diz mais "em keybindings.json" (agora é "aplicados em
  memória a cada início; o que você definir em keybindings.json vence").
- Teste: `test/extensions/claude-compat/keybindings-fresh-install.test.ts`. O caso que escrevia o arquivo ele mesmo foi mantido,
  renomeado para dizer o que cobre (arquivo já gravado por `mergeKeybindings`); entram três casos novos.

### TDD

| Teste | Falha esperada sem a correção |
|---|---|
| `fresh install without keybindings.json: claude-compat merges its shortcuts in memory, ctrl+o and ctrl+e register with zero warnings` | `expect(effective["app.tools.expand"]).toBe("alt+o")` recebe `"ctrl+o"`; sem isso, `getShortcutDiagnostics()` teria os avisos de `ctrl+o` reservado e de conflito de `ctrl+e` |
| `in-memory merge keeps what the user set in keybindings.json and leaves the file untouched` | `app.tree.filter.cycleForward` fica no padrão `ctrl+o`, não `alt+shift+o` |
| `addMissingClaudeKeybindings only adds absent ids, swaps stale nycode defaults and is idempotent` | `addMissingClaudeKeybindings` não existe (falha de import/TypeError) |

### Ripples fora do escopo

1. `packages/coding-agent/src/modes/interactive/mode-actions/commands.ts:101-103` | `await this.session.reload({ beforeSessionStart: restoreChatBeforeSessionStart });\n\t\t\trestoreChatBeforeSessionStart();\n\t\t\tthis.keybindings.reload();` | mover `this.keybindings.reload();` para antes de `await this.session.reload(...)` (dentro do mesmo `try`) | `keybindings.reload()` volta as teclas ao arquivo; hoje roda depois do `session_start` do reload e apaga a mescla em memória do claude-compat até o próximo início. Com a ordem trocada, o `session_start` do reload mescla de novo por cima. Sem este ripple o `/reload` (e `/keybindings`, `/atalhos` que recarregam) desativa os atalhos até reiniciar.

### Riscos e o que não foi feito

- A extensão alcança o gerente pelo global do tui (`getKeybindings()`), não por API de extensão. Alternativa mais limpa, que exige
  núcleo (`core/extensions` + `core/keybindings`): `ExtensionAPI` com um método que registre "padrões de extensão" aplicados
  abaixo do arquivo do usuário e preservados por `reload()`; aí o ripple 1 e o global somem.
- A paleta (`command-palette/keybindings.ts:92`) marca como `origem: "seu"` as ações cujo valor mesclado difere do padrão
  (ex.: `app.tools.expand` = `alt+o`), pois a mescla entra em `userBindings`; antes, com o arquivo gravado, era igual.
- Não alterei `CHANGELOG.md` (fora dos caminhos do brief): sugestão para `packages/coding-agent/CHANGELOG.md`, `### Fixed`:
  "Fixed the claude-compat shortcuts (ctrl+o transcript, ctrl+e diagnostics) being inactive on a fresh install without keybindings.json".
- Nada executado: tsc, vitest e biome de lint não rodei (só `biome check --write` nos 4 arquivos: sem alterações).

## Integração da correção U16-001 (orquestrador, 2026-12-03)

O ripple foi aplicado: em `modes/interactive/mode-actions/commands.ts` o `keybindings.reload()` roda antes do
`session.reload`, então o `session_start` do reload refaz a mescla em memória. Os comentários de
`claude-compat/keybindings.ts` estavam em português e passaram para inglês (regra do repositório). Falta o teste do
caminho do `/reload` (abrir, `/reload`, atalhos do claude-compat ainda registrados): vai para a lane de extensões do
`coding-agent`. Linha de CHANGELOG do `coding-agent` aplicada; o `[Unreleased]` dele tinha duas subseções `### Fixed`,
agora uma só, com as mesmas 168 entradas.
