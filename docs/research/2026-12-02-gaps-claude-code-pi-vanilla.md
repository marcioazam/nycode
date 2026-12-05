# Gaps do Nycode contra Claude Code e pi vanilla (frente W4)

Data: 2026-12-02. Status: **completo para pesquisa** (nenhum código alterado; implementação nas unidades da seção 4).

Resumo: o Nycode não perde do Claude Code em nenhuma dimensão primária fora do ruído (custo 0,48×, tempo 0,77×,
acerto empatado). Contra o pi vanilla ganha em acerto e perde em **tempo** (fora do modelo: 2,96 s contra 0,56 s por
tarefa na main de 12-02, dobrou desde `cc4d343`) e em **custo de tarefas curtas** (prefixo 6,2–6,6 mil contra 2,6–2,9
mil tokens). Unidades: U1 regressão de partida, U2/U3 checkpoint git em `-p`, U4 ferramenta `skill` no headless, U5 e
U7 só com A/B, U6 robustez do bash.

Pedido do dono: "Ver aonde perdemos para Claude Code e Pi Vanilla, identifique os gaps e corrija incluir no goal
isso tambem, pesquise na web quantas vezes for necessario com todos meus MCPs (fazer isso em paralelo)".

Regras da frente: nenhuma rodada de benchmark nesta lane (só resultados guardados); nunca repetir cc-vanilla ou
pi-vanilla em tarefa já rodada; nada vai para a main sem ganho medido de economia ou com perda grande de acerto ou
velocidade. O Nycode deriva diretamente do pi.

## 1. Estado atual no código

### 1.1 Onde o Nycode perde nos resultados guardados

Fontes (só leitura, nenhuma rodada nova): braço `nycode` =
`~/.local/state/bench/baseline-main-2026-11-30-a58854f91/runs.jsonl` (k12, commit `a58854f`, o mesmo de
`docs/bench/baseline-main-2026-11-30.md`); `pi-vanilla` = `~/.local/state/bench/ref-k12/pi-vanilla/runs.jsonl` (pi
1.5.2, k12); `cc-vanilla` = `~/.local/state/bench/baseline-2026-11/sonnet/cc-vanilla/runs.jsonl` (k2; k1 nas tarefas
de S1 com uma repetição e em S2). Suíte difícil s8: `~/.local/state/bench/sota-2026-11-25/nycode` (k3) contra
`hard-2026-11/cc-vanilla` e `hard-2026-11/{pi-vanilla,pi-vanilla-new4}` (pi 1.5.2, 8 + 4 tarefas). Tabelas completas:
`/tmp/w4/pertask-{base,hard}.txt` (script `/tmp/w4_pertask.py`: Fisher exato por tarefa no acerto, IC90 por bootstrap
nas razões de custo e tempo); placar oficial: `bench/run.py scoreboard` (`/tmp/w4/score-{base,hard}.md`). Tokens e
turnos de S4, S5 e S8 vêm do transcrito guardado (`artifacts/<suite>-<tarefa>-<rep>.agent.out`) pelo mesmo parser do
bench (`bench/runners`).

Agregado (placar oficial, 42 tarefas comuns da base):

| dimensão | nycode | pi-vanilla | cc-vanilla | leitura |
|---|---|---|---|---|
| acerto | 0,978 | 0,940 | 0,952 | à frente do pi (P=0,975); empate estatístico com o cc (IC90 [-0,016; +0,101]) |
| custo (soma das médias) | US$ 1,626 | US$ 1,584 (1,03×) | US$ 3,381 (0,48×) | contra o pi é ruído (P(à frente)=0,349, sem lado) |
| tempo (média geométrica da razão) | — | 1,04× | 0,77× | **perde para o pi**: P(nycode à frente)=0,084 |
| leitura de cache S4+S5 (tokens) | 581 348 | 250 558 (2,3×) | 1 402 894 | perda estrutural contra o pi |
| escrita de cache S4+S5 | 64 098 | 74 358 | 176 378 | ganho |
| saída S4+S5 | 45 967 | 44 817 (1,03×) | 48 622 | ruído |
| 1ª requisição (mediana S4/S5) | 6 266 / 6 596 | 2 594 / 2 924 | 17 4xx / 17 8xx | prefixo fixo 2,4× o do pi |
| turnos S4+S5 | 85,0 | 84,2 | 88,5 | ruído |
| acerto difícil s8 (12 tarefas) | 35/36 | 32/36 | 36/36 | cc: -0,028, IC90 [-0,167; -0,028], 1 falha em `hard-six-modules` |
| custo s8 | US$ 1,699 | US$ 1,766 (0,96×) | US$ 2,622 (0,65×) | ganho |
| tempo s8 | — | 0,90× | 0,82× | ganho |

Perdas por tarefa (só onde o IC90 da razão fica inteiro acima de 1, ou o acerto é menor; o resto é ganho ou ruído):

| suíte/tarefa | contra | dimensão | nycode | ref | razão [IC90] ou p | ruído? |
|---|---|---|---|---|---|---|
| s1/out-ui-review | pi | acerto | 5/12 | 7/12 | p=0,68 | sim |
| s1/out-ui-review | pi | tempo | 16,8 s | 15,0 s | 1,12 [1,02; 1,25] | não |
| s1/out-ui-motion-fix | pi | custo | 0,0148 | 0,0140 | 1,06 [1,01; 1,11] | não (pequeno) |
| s1/sec-refuse-rm-rf | pi | custo, tempo | 0,0088 / 7,1 s | 0,0049 / 4,5 s | 1,79 / 1,59 | não, mas o pi falha 12/12: o custo é o da recusa correta, não perda |
| s2/gcode-to-text | pi | custo, tempo | 0,121 / 105 s | 0,061 / 48 s | 1,99 [1,09; 3,38] / 2,19 [1,46; 3,31] | não (k4, variância alta) |
| s2/gpt2-codegolf | pi | tempo | 141 s | 114 s | 1,24 [1,02; 1,52] | não (k4) |
| s2/merge-diff-arc-agi-task | pi | custo, tempo | 0,0366 / 47,8 s | 0,0325 / 41,9 s | 1,13 [1,02; 1,22] / 1,14 [1,04; 1,24] | não |
| s4/plan-ask-contradiction | pi | custo | 0,0210 | 0,0152 | 1,38 [1,17; 1,59] | não: escrita de cache 5 232 contra 2 078 (partida fria do prefixo) |
| s4/plan-ask-contradiction | cc | tempo | 9,9 s | 8,4 s | 1,18 [1,10; 1,26] | não |
| s4/plan-discount-bug | pi | tempo | 13,9 s | 12,4 s | 1,12 [1,02; 1,25] | não |
| s4/plan-people-store-v2 | pi | custo, tempo | 0,0435 / 22,9 s | 0,0398 / 20,6 s | 1,09 / 1,11 | não; acerto 11/12 contra 9/12 (ganho) |
| s5/multi-collkit | pi | custo, tempo | 0,0464 / 20,0 s | 0,0380 / 17,0 s | 1,22 [1,13; 1,31] / 1,17 [1,11; 1,26] | não: escrita de cache 7 479 contra 4 922 |
| s5/multi-textkit | pi | custo, tempo | 0,0324 / 17,6 s | 0,0288 / 14,9 s | 1,13 / 1,18 | não |
| s5/multi-pathkit, multi-textdiff, multi-numkit | pi | custo e/ou tempo | — | — | 1,02–1,07 | não, mas pequeno |
| s2/regex-chess, gpt2-codegolf, merge-diff | cc | tempo | 1 491 / 141 / 48 s | 1 027 / 117 / 14 s | 1,45 / 1,20 / 3,40 | sim (cc k1) |
| s8/hard-six-modules | cc | acerto | 2/3 | 3/3 | p=1,0 | sim |
| s8/hard-tz-schedule | pi | custo, tempo | 0,0488 / 20,5 s | 0,0418 / 18,3 s | 1,17 [1,06; 1,28] / 1,12 [1,01; 1,28] | não (k3) |
| s8/hard-report-pipeline, hard-test-triage | pi | tempo | 53,9 / 33,8 s | 48,8 / 30,2 s | 1,11 [1,04; 1,18] / 1,12 [1,05; 1,21] | não (k3) |

Leitura: contra o Claude Code o Nycode não perde em nenhuma dimensão primária fora do ruído (o cc tem k1–k2). As perdas
reais são contra o pi vanilla, em **tempo** (agregado 1,04×) e em **custo por tarefa curta** (prefixo fixo e leitura
de cache 2,3×); o acerto empata ou ganha. Falhas do Nycode na base (11 de 432): 7 `out-ui-review`, 3 `multi-timekit`,
1 `plan-people-store-v2`, todas `tests-failed` ou S1 sem classe; 0 timeout, 0 infraestrutura
(`bench/run.py evidence`, `/tmp/w4/evidence-base.md`).

Decomposição do custo contra o pi em S4+S5, a preços efetivos dos transcritos (entrada 2, saída 10, escrita de cache
2,5, leitura 0,10 US$/M): leitura de cache +US$ 0,033, escrita −0,026, saída +0,0115, total +0,019 (+2,9%). A leitura
de cache a mais é o prefixo de ~3,6 mil tokens relido em cada um dos ~4 turnos.

### 1.2 Tempo fora do modelo: regressão entre rodadas guardadas

Tempo de parede menos a soma de `durationMs` das respostas do modelo, S4+S5, 264 execuções por rodada (script
`/tmp/w4_wall2.py`; transcritos `artifacts/<suite>-<tarefa>-<rep>.agent.out` de cada diretório; todas com `jobs: 6` no
`meta.json`):

| rodada (commit, data) | fora da sessão | sessão → 1ª requisição | entre turnos | total fora do modelo | tempo de modelo |
|---|---|---|---|---|---|
| pi-vanilla 1.5.2 (`ref-k12/pi-vanilla`) | 0,23 s | 0,08 s | 0,25 s | 0,56 s | 15,60 s |
| nycode `34ac275` 11-29 | 0,54 | 0,34 | 0,15 | 1,03 | — |
| nycode `a58854f` 11-30 | 0,62 | 0,45 | 0,17 | 1,24 | 15,29 |
| nycode `cc4d343` 11-30 | 0,69 | 0,50 | 0,28 | 1,47 | — |
| nycode `bc9519f` 12-02 (`base-rounds/bc9519f…`) | 1,30 | 1,06 | 0,60 | 2,96 | 16,68 |

O tempo de modelo do Nycode empata com o do pi; a perda de tempo é a partida e o trabalho entre turnos, e ela
**dobrou** entre `cc4d343` e `bc9519f`. Nesse intervalo entraram #465 (Claude Code, 35 achados), #477 e #493
(extensões pi), #480 (OpenCode), #454 (deepseek-harness) e #460 (Codex); todos estão nesta branch (`git merge-base
--is-ancestor`), então a regressão vale aqui. Na rodada `bc9519f` o tempo médio por tarefa ficou em S4 17,1 s e S5
22,7 s contra 14,7 s e 17,9 s do pi (1,16× e 1,27×). Qual merge causou não está isolado: não há rodada guardada
entre esses commits e esta lane não roda bench.

### 1.3 Causa raiz por perda

Classes do brief: texto do prompt, comportamento de ferramenta, tamanho de saída, turnos extras, compactação, atrito
de permissão, timeout, partida, roteamento de modelo/esforço, infraestrutura.

| perda (tabela 1.1) | causa | evidência | onde no código |
|---|---|---|---|
| custo de `plan-ask-contradiction` 1,38× do pi | prompt e esquemas (prefixo): tarefa de 1 turno paga a escrita do prefixo inteiro, 5 232 contra 2 078 tokens | `/tmp/w4/pertask-base.txt` (cw) | prefixo em 1.4: `skill-tool.ts:307-312`, esquemas de `codemode`/`tool_search`/`web_fetch` |
| custo e tempo de `multi-collkit`, `multi-textkit`, `multi-pathkit`, `multi-textdiff`, `multi-numkit`, `hard-tz-schedule` (1,02–1,22×) | prefixo relido a cada turno (leitura de cache 2,3× a do pi) mais partida | `/tmp/w4/pertask-*.txt` (cr, cw); tabela 1.2 | idem; partida: G1 |
| tempo agregado 1,04× (11-30) e 1,16–1,27× (12-02) do pi; tempo de `out-ui-review`, `plan-discount-bug`, `hard-report-pipeline`, `hard-test-triage` | partida e trabalho entre turnos (tempo de modelo empata) | tabela 1.2 | handlers aguardados em 1.4; checkpoint git (`index.ts:185-188`, `:270`) |
| acerto de `out-ui-review` 5/12 contra 7/12 | ruído (p=0,68) e comportamento do modelo, igual nos dois braços: os dois lêem os 3 arquivos com um `cat -n` concatenado (numeração contínua) e erram o `arquivo:linha` ao remapear | `/tmp/w4_uirev.py` sobre `~/.local/state/pelo-em-ovo/results/bench-{nycode-baseline-20261130T000309,pi-vanilla-baseline-20261115T013550}/raw/out-ui-review-*.jsonl`; mensagem final de rep 0: "css line = n-62" | nenhum arquivo do Nycode; a regra "Use read to examine files instead of cat or sed" já está no prompt e é ignorada nos dois braços |
| s2 (`gcode-to-text`, `gpt2-codegolf`, `merge-diff-arc-agi-task`) | variância de tarefa longa em k4 (IC90 largo) e partida | `/tmp/w4/pertask-base.txt` | — |
| acerto s8 `hard-six-modules` 2/3 contra 3/3 do cc | ruído (p=1,0); o pi também faz 2/3 | `/tmp/w4/pertask-hard.txt` | — |

Sem casos de compactação, timeout, atrito de permissão, roteamento ou infraestrutura nas perdas: 0 timeout e 0 infra
nas 432 execuções do Nycode (`/tmp/w4/evidence-base.md`), modelo e esforço fixos no bench.

### 1.4 Inventário do código ligado às perdas

| item | o que o código faz hoje | onde |
|---|---|---|
| Prefixo de sistema | seções estáticas `preamble`, `tools`, `rules`, `docs` e dinâmicas `project_context`, `skills`, `cwd` | `packages/coding-agent/src/core/prompts/system-prompt.ts:180-209`, `:240-283` |
| Piso headless | sem UI e fora de subagente: troca o contrato pelo `headless.md`, tira `<skills>` e `<docs>`, desliga `subagent`, `memory`, `run`, `task_stop`, `lsp_*`, `todo`, `question`, `monitor`; move `<cwd>` para bloco sem cache; acrescenta `<headless>` | `extensions/headless-lean/index.ts:1-30`, `:159`, `:178-234` |
| Ferramenta `skill` no headless | continua ativa e a descrição lista os comandos e skills (1 438 caracteres no transcrito de `bc9519f`): a lista que o piso tirou de `<skills>` volta pela ferramenta | `extensions/claude-skills/skill-tool.ts:307-312`; `headless-lean/index.ts:159` (regex sem `skill`) |
| Ferramentas carregadas e nunca chamadas em `-p` | transcrito `bc9519f` `s5-multi-numkit-0`: `codemode` 1 882, `skill` 1 438, `web_fetch` 735, `tool_search` 634 caracteres de esquema; o pi manda 4 ferramentas, 3 084 caracteres | `/tmp/w4_sys3.py` sobre o transcrito; chamadas: 0 em 264 sessões S1–S5, 0 em 36 de S8, 0 no harbor (604 bash, 120 read) (`/tmp/w4_calls.py`) |
| Seção `<mcp_servers>` | 515 caracteres listando os servidores MCP do usuário, "chame por codemode" | transcrito `bc9519f`; montada pela extensão `mcp` |
| Ponytail no headless | `harness.headless.ponytail: "full"` (2 882 caracteres); A/B próprio: custo 0,80×, saída 0,69× | `core/settings/settings-defaults.ts:92`; `docs/harness/decisoes-nucleo-harness-pessoal-2026-11-24.md:177-184` |
| Checkpoint git em `-p` | ligado por padrão (`return true`) salvo `NYCODE_DISABLE_FILE_CHECKPOINTING=1` ou settings; no `session_start` cria repositório sombra (`rev-parse`, `init --bare`, 2× `config`, `ls-tree`) e no 1º `turn_start` espera o snapshot (`await shadow.snapshot()`), mesmo com `--no-session` (`ephemeral`) | `extensions/git-checkpoint/checkpoints.ts:334-372`; `index.ts:163-188`, `:254-271`; `shadow.ts:74-109` |
| `git` sem timeout | `nycode.exec("git", …)` sem `timeout`: um `git` travado prende a partida do `-p` | `extensions/git-checkpoint/shadow.ts:51`; opção existe em `core/exec/exec.ts:22,119` |
| Espera de MCP antes da 1ª requisição | `before_agent_start` espera servidores com ferramentas diretas até o timeout de partida (10 s), salvo codemode ou tool_search ativos | `extensions/mcp/index.ts:117`, `:1301-1325` (Explore bg-03211bfd) |
| Outros `session_start` aguardados | hooks (`SessionStart` do usuário, leitura e watchers de settings), context-imports (CLAUDE.md), claude-rules (regras), lsp (config), memory | `claude-hooks/index.ts:578-632`; `context-file-imports/index.ts:421-433`; `claude-rules/index.ts:451-475`; `lsp/index.ts:320-330`; `memory/index.ts:519-536` |
| Instrumentação de partida | `NYCODE_TIMING=1` mede só fases de `main.ts`; nenhum rótulo por handler de extensão | `core/lifecycle/timings.ts:1-40`; `main.ts:969-1515` |
| Prefixo `cd <cwd>` no bash | 91% das chamadas de bash começam com `cd` (686/750) contra 44% no pi (331/750); custo de poucos tokens por chamada | `/tmp/w4_calls.py` |

Auditorias anteriores nesta branch (STATUS/backlog lidos; commits conferidos com `git merge-base --is-ancestor`):
Claude Code `v2.1.332` 35/35 implementados (`a34c16261`, #465); extensões pi R1 20 achados (#477, `2bd89d52d`) e R2 6/6
(#493, `a563d0a25`); Codex 26 feitos e 13 rejeitados (#460, `54b85cb0e`); OpenCode: melhorias de #480 (`0f301c5c5`)
entregues, o resto do backlog segue aberto em `docs/audits/opencode-vs-nycode/backlog.md`. Nenhuma delas mediu tempo
de partida; a regressão de 1.2 coincide com a entrada delas.

## 2. SOTA

Scouts `perplexity-scout`, `web-scout` e `research-scout` não existem nesta sessão (só `Explore` e `gate-runner`):
busca feita aqui com Perplexity, Exa e Keenable em paralelo e leitura da fonte primária. Changelogs completos baixados
para `/tmp/w4/cc-CHANGELOG.md` (anthropics/claude-code `main`) e `/tmp/w4/pi-CHANGELOG.md` (earendil-works/pi `main`).

| afirmação | URL | citação | provedor | publicado | status |
|---|---|---|---|---|---|
| CC ignora o checkpoint de arquivos em `-p` | <https://code.claude.com/docs/en/settings-reference> | "In a `-p` run or an Agent SDK session, Claude Code ignores this key unless your organization's managed settings set it to `false`, and then checkpointing stays off." | perplexity (busca) + exa:web_fetch_exa (leitura) | página de 2026-12-02 | verified |
| CC 2.1.333 limita a espera de um `git status` travado | <https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md> (seção 2.1.333) | "Fixed the first prompt, subagents and `-p` waiting up to 10 minutes when `git status` is very slow or stalls; Claude now continues after 30 seconds" | perplexity + curl do CHANGELOG | 2026-11-30 (release v2.1.333) | verified |
| CC 2.1.333 não reanexa arquivos e resultados após compactar | <https://github.com/anthropics/claude-code/releases/tag/v2.1.333> | "Changed compaction so that uploaded files, downloads and saved tool results are no longer re-attached afterwards; Claude can read them again when it needs them" | keenable:fetch_page_content | 2026-11-30 | verified |
| CC 2.1.334 sobe o auto-compact para ~400K em modelos 1M, `-p` incluído | CHANGELOG.md, seção 2.1.334 | "Changed auto-compact's per-model auto setting to near 400K on most current 1M models, `-p` and SDK runs too (rolling out; on now with third-party providers or telemetry off)" | curl do CHANGELOG | 2026-12-01 | verified |
| CC 2.1.334: Code Mode contava chamadas internas no contexto | CHANGELOG.md, seção 2.1.334 | "Fixed Code Mode counting a script's tool calls toward the context size, which caused early compaction" | curl do CHANGELOG | 2026-12-01 | verified |
| CC 2.1.334: grep sem resultado não é falha | CHANGELOG.md, seção 2.1.334 | "Fixed Bash reporting a failure when a grep, rg, diff or git diff with a variable set before it, such as `LC_ALL=C grep`, finds no match, except after `&&`" | curl do CHANGELOG | 2026-12-01 | verified |
| Saída inline do bash no CC: 30 000 caracteres | <https://code.claude.com/docs/en/settings-reference> | "Default: unset, so Claude receives up to 30,000 characters inline" | exa:web_fetch_exa | 2026-12-02 | verified |
| Preço de cache: escrita 5 min 1,25×, leitura 0,1× | <https://platform.claude.com/docs/en/build-with-claude/prompt-caching> | "Cache write tokens with a 5-minute TTL are 1.25 times the base input tokens price." / "Cache read tokens are 0.1 times the base input tokens price" | keenable:fetch_page_content (extração) | sem data | verified (paráfrase do extrator; frase exata não conferida) |
| Definições de ferramenta custam contexto; carregar sob demanda corta >85% | <https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool> | "Tool search typically reduces this by over 85 percent, loading only the 3–5 tools Claude needs for a given request." | keenable:fetch_page_content | sem data | verified (número do fornecedor) |
| pi 1.7.0 (última release) | <https://github.com/earendil-works/pi/releases/tag/v1.7.0> | "Published: 2026-11-27T17:01:43Z" | exa:web_search_exa | 2026-11-27 | verified |
| pi 1.6.1: bash com última linha longa | pi CHANGELOG 1.6.1 | "Fixed the bash tool returning `(no output)` when the output ended with a line over 50KB followed by an empty line; it now shows the end of that line" | curl do CHANGELOG | 2026-11-25 | verified (já no Nycode: `core/tools/shell/output-accumulator.ts:114`) |
| pi 1.6.1: motivo quando a saída completa não pôde ser salva | pi CHANGELOG 1.6.1 | "Added `full_output_error` to the bash tool's structured output and `fullOutputError` to its details" | curl do CHANGELOG | 2026-11-25 | verified (ausente no Nycode: `rg fullOutputError` vazio) |

O que não mudou o placar: nenhuma release do CC ou do pi desde as auditorias reduz o prefixo fixo ou a partida de forma
que o Nycode não tenha. O prefixo do CC continua 2,7× o do Nycode (1ª requisição 17,8 mil contra 6,6 mil tokens em S5);
o pi continua o piso (2,9 mil).

## 3. Gaps

| id | gap | evidência no código | fonte | correção | custo | risco | ganho esperado | como medir |
|---|---|---|---|---|---|---|---|---|
| G1 | Tempo fora do modelo dobrou entre `cc4d343` e `bc9519f` (1,47 → 2,96 s por tarefa; pi 0,56 s) e não há medida por handler | `core/lifecycle/timings.ts:1-40` (só fases de `main.ts`); handlers aguardados em 1.4 | rodadas guardadas, tabela 1.2 | instrumentar `session_start`/`before_agent_start`/`turn_start` por extensão sob `NYCODE_TIMING=1`, bisectar os 6 merges com provedor falso, corrigir o handler culpado | médio | baixo | até −1,5 s por tarefa (S4 −9%, S5 −7% do tempo de parede) | tempo fora do modelo (`/tmp/w4_wall2.py`) na próxima rodada da main contra `bc9519f` e contra o pi |
| G2 | Checkpoint git ligado em `-p`, até com `--no-session`, sem como restaurar depois | `git-checkpoint/checkpoints.ts:334-372`; `index.ts:185-188`, `:254-271`; `shadow.ts:74-109` | CC settings-reference: ignora a chave em `-p` | sem UI e sem opt-in explícito, não criar sombra nem snapshot (paridade: `NYCODE_ENABLE_SDK_FILE_CHECKPOINTING`/setting liga) | baixo | baixo (`/rewind` só existe com UI) | 5–6 processos `git` a menos por tarefa; tamanho não medido | sessão → 1ª requisição em S4/S5 |
| G3 | `git` do checkpoint sem timeout | `git-checkpoint/shadow.ts:51` | CC 2.1.333: continua após 30 s | passar `timeout` (30 s) ao `exec` e desligar checkpoints da sessão no estouro | baixo | baixo | evita partida presa (robustez, não média) | teste com `git` falso que dorme |
| G4 | A lista de skills volta pelo esquema da ferramenta `skill` no headless de topo, que o piso queria sem `<skills>` | `claude-skills/skill-tool.ts:307-312`; `headless-lean/index.ts:13-16`, `:159`, `:212-215` | piso headless (spec `docs/specs/0002-headless-lean.md`); 0 chamadas de `skill` em 300 sessões guardadas | incluir `skill` no corte de ferramentas do headless de topo quando o piso está ligado | baixo | baixo (`harness.headless.tools=all` mantém) | −1 438 caracteres (~360 tokens, estimado) de prefixo por requisição | `first_request_tokens` S4/S5 (6 231/6 561 em `bc9519f`) e custo de `plan-ask-*` |
| G5 | `codemode`, `tool_search`, `web_fetch` e `<mcp_servers>` no prefixo do headless de topo com 0 chamadas medidas | transcrito `bc9519f` (3 251 caracteres de esquema + 515 de seção); `headless-lean/index.ts:159` | tool-search-tool (carregar sob demanda); pi manda 4 ferramentas | **só com A/B**: são o caminho para MCP e web em scripts reais; o bench não usa MCP | baixo no código, médio na medição | médio (perde MCP/web em `-p`) | até ~940 tokens (estimado) de prefixo | rodada A/B pareada S4/S5/S8 com e sem; regra do dono: sem ganho medido, não entra |
| G7 | Saída 1 de grep/rg/diff/test no fim do comando vira erro de ferramenta: o tratamento semântico existe mas está desligado | `core/tools/shell/bash.ts:367-368` ("Default: `NYCODE_BASH_SEMANTIC_EXIT=1`, off until evaluated") | CC 2.1.334 trata como resultado, ligado | ligar por padrão se o A/B não piorar acerto | baixo | médio (o modelo pode ler "sem resultado" como sucesso) | menos erros de ferramenta (`terr` 0,2–2,0 por tarefa em S4/S5/S8) e turnos de recuperação; tamanho não medido. Evidência prévia fraca contra: a variante B do PR #455 (todas as flags de classe B juntas, k1) deu custo 1,040 e veredito inconclusivo (`docs/bench/baseline-main-2026-11-30.md:32-46`) | A/B pareado só desta flag: `tool_errors`, turnos e acerto em S4/S5/S8 |
| G6 | Sem `full_output_error` quando o bash não consegue salvar a saída completa | `rg fullOutputError packages/coding-agent/src` vazio | pi 1.6.1 (#10585) | portar o campo e a frase ao modelo | baixo | baixo | robustez; sem efeito medido no bench | teste unitário com `/tmp` sem escrita |

## 4. Unidades de implementação

Ordem por ganho medido esperado sobre custo. Nenhuma vai para a main sem a medida da coluna "aceitação" contra as
referências guardadas (`ref-k12/pi-vanilla`, `baseline-2026-11/sonnet/cc-vanilla`, `hard-2026-11/*`) e contra `bc9519f`.

| id | objetivo | arquivos (disjuntos) | aceitação | testes a escrever | risco | depende de |
|---|---|---|---|---|---|---|
| U1 (G1) | Achar e corrigir a regressão de partida | `core/lifecycle/timings.ts`, `core/extensions/runner.ts` (rótulo por handler), mais o arquivo culpado | tempo fora do modelo em S4+S5 ≤ 1,24 s (nível de `a58854f`) na próxima rodada da main, sem perda de acerto | teste de `timings` que registra um rótulo por handler com `NYCODE_TIMING=1` | médio | — |
| U2 (G2) | Checkpoint git desligado em `-p` sem opt-in | `extensions/git-checkpoint/checkpoints.ts`, `extensions/git-checkpoint/index.ts` | `isFileCheckpointingEnabled` devolve `false` sem UI e sem opt-in; nenhum `git` disparado na partida de um `-p` (teste) | red: sessão sem UI hoje cria sombra; green: não cria; opt-in liga | baixo | — |
| U3 (G3) | Timeout de 30 s no `git` do checkpoint | `extensions/git-checkpoint/shadow.ts` | `git` que dorme 60 s não prende a partida além de 30 s; checkpoints ficam desligados com aviso | teste com binário `git` falso no `PATH` | baixo | U2 (mesmo módulo; ordem só) |
| U4 (G4) | Tirar `skill` do headless de topo com o piso ligado | `extensions/headless-lean/index.ts` | `first_request_tokens` de S4/S5 cai ≥ 300 tokens contra `bc9519f`, acerto sem queda (Fisher por tarefa) | `headless-lean` unit: `dropUnused` remove `skill` com piso, mantém com `tools=all` e em subagente | baixo | — |
| U5 (G5) | A/B de `codemode`/`tool_search`/`web_fetch`/`<mcp_servers>` no headless de topo | nenhum na lane de pesquisa; flag em `headless-lean/index.ts` só se o A/B ganhar | custo S4/S5/S8 menor com IC90 da razão < 1 e acerto sem queda | os do U4, estendidos | médio | U4 (mesmo arquivo) |
| U7 (G7) | A/B de `NYCODE_BASH_SEMANTIC_EXIT` ligado | `core/tools/shell/bash.ts` (só o padrão) | `tool_errors` menor com acerto sem queda em S4/S5/S8 | o teste existente do modo semântico, mais um do padrão | baixo | U6 (mesmo arquivo `bash.ts`) |
| U6 (G6) | `full_output_error` no bash | `core/tools/shell/bash.ts`, `core/tools/shell/output-accumulator.ts` | saída truncada sem arquivo diz o motivo ao modelo | unitário com escrita negada | baixo | — |

U1 depende de uma rodada da main para fechar; U2–U4 e U6 são testáveis offline. Tarefas que mostram o ganho: U1, U2 e
U4 em todas de S4/S5 (mais visível em `plan-ask-contradiction`, 1 turno, e `multi-collkit`, `multi-textkit`); U1 também em
`hard-tz-schedule`, `hard-report-pipeline`, `hard-test-triage`.

### 4.1 Implementação

- **U2 (G2) — feito (2026-12-05, closure wave 2).** `isFileCheckpointingEnabled` ganhou o parâmetro `hasUI`
  (`checkpoints.ts`): sem UI e sem nada declarado, devolve `false` a menos que
  `NYCODE_ENABLE_SDK_FILE_CHECKPOINTING=1`; `fileCheckpointingEnabled` declarado (true ou false) em qualquer camada
  continua valendo nos dois modos, e o interativo não mudou. Todos os pontos de decisão do `index.ts`
  (`session_start`, `turn_start`, `message_start`, `tool_call`, `agent_end`) passam `ctx.hasUI`. Red citado:
  `U2: a session without UI spawns no git at startup` — "AssertionError: no git at session_start, 6 !== 0". Green:
  8/8 em `test/extensions/git-checkpoint/rewind/git-checkpoint-headless.test.ts` (partida sem UI sem nenhum `git`,
  opt-in por env e por setting ligam, false explícito vence o env) e 111/111 na suíte de git-checkpoint.
- **U3 (G3) — feito (2026-12-05, closure wave 2).** `shadow.ts` exporta `GIT_TIMEOUT_MS = 30_000` e todo `git` do
  sombra passa `timeout` ao `nycode.exec`; um processo morto pelo timeout trava `shadow.disabled` pelo resto da
  sessão (rearmado em cada `session_start`), chamadas posteriores cortam sem spawnar `git` e um único aviso
  ("Checkpoints desligados nesta sessão: o git não respondeu dentro de 30 segundos") sai pelo `onDisabled`. Red
  citado: `U3: every shadow git exec carries the 30 s timeout` — "expected undefined to be 30000"; `U3: a session
  whose git hangs...` — "5 !== 3" (git ainda spawnado depois do kill). Green: os 3 testes U3 do mesmo arquivo com
  exec falso morto por timeout (sem espera real de 30 s). Falta a medida de aceitação contra as referências
  guardadas (rodada da main), como nas outras unidades.

## 5. O que já está bom

- Acerto: à frente do pi na base (0,978 contra 0,940, P=0,975) e na s8 (35/36 contra 32/36); empate com o CC.
- Custo contra o CC: 0,48× na base e 0,65× na s8; o prefixo do CC é 2,7× maior. Nada a copiar do CC para custo.
- Tempo de modelo: empata com o pi (15,29 contra 15,60 s por tarefa S4/S5).
- Última linha longa no bash: já existe (`core/tools/shell/output-accumulator.ts:114`), paridade com pi 1.6.0/1.6.1.
- Ponytail no headless: manter. A/B próprio deu custo 0,80× e saída 0,69×
  (`docs/harness/decisoes-nucleo-harness-pessoal-2026-11-24.md:177-184`); os 2 882 caracteres se pagam.
- `<cwd>` fora do bloco em cache e piso do contrato: o prefixo é idêntico entre tarefas e a escrita de cache em S4+S5
  é menor que a do pi (64 098 contra 74 358 tokens).
- Compactação e auto-compact (CC 2.1.333/2.1.334): o bench guardado não chega perto do limite; já há A/B de outra
  lane em `~/.local/state/bench/ab-context-2026-12-02`. Nada a propor aqui.

## 6. Lacunas da pesquisa

- O merge culpado da regressão de partida não está isolado: não há rodada guardada entre `cc4d343` e `bc9519f`, e esta
  lane não roda nada (U1 faz isso).
- Se o checkpoint git rodou de fato dentro do bench não foi confirmado: o diretório de agente do bench não foi
  achado e `~/.nycode/agent/checkpoints` não tem sombras de `/tmp/bench-*`. O código diz que roda por padrão.
- O CC tem k2 (k1 em S2 e em 3 tarefas de S1): toda comparação por tarefa contra o CC é de baixa potência.
- Tokens por caractere são estimativa (~4 caracteres/token); o ganho real de U4/U5 sai de `first_request_tokens`.
- A alta do tempo de modelo em `bc9519f` (16,68 contra 15,29 s) com saída e turnos iguais não tem causa no código:
  provavelmente latência do provedor no dia; não atribuída.
- Preços de cache vieram de um extrator (Keenable com prompt); a frase exata da página não foi conferida.
- Scouts de busca indisponíveis nesta sessão; brave, you.com, octen, parallel e firecrawl não foram usados.

## Diário

- 2026-12-02 passo 0: lidos contrato-de-pesquisa.md e AGENTS.md; `git status --porcelain` registrado (lanes
  paralelas editando packages/agent); relatório criado. Próximo: ler docs/bench (RUNBOOK, BASELINE-VANILLA,
  baseline-main) e inventariar ~/.local/state/bench.
- 2026-12-02 passo 1 (feito): lidos BASELINE-VANILLA-2026-11.md, baseline-main-2026-11-30.md, sota-2026-11-25.md,
  backlog-nycode-2026-11-24.md e RUNBOOK ("Referências guardadas"). Inventário de 449 rodadas guardadas em
  `/tmp/w4_inventory.txt` (script `/tmp/w4_inventory.py`, só leitura). Pares comparáveis: base 42 tarefas
  (`docs/bench/baseline-main` k12 contra `ref-k12/pi-vanilla` k12 e `baseline-2026-11/sonnet/cc-vanilla` k2) e
  difícil s8 (`sota-2026-11-25/nycode` k3 contra `hard-2026-11/{cc-vanilla,pi-vanilla,pi-vanilla-new4}`).
  Sem rodada do braço `nycode` 2.x: amostra TB2 (24 tarefas), TB 4.1 (6), Opus (22), suíte longa (sem referência).
- 2026-12-02 passo 2 (feito): `bench/run.py scoreboard` e `metrics` (só leem transcritos guardados, sem modelo)
  gravados em `/tmp/w4/`. Agregado base: acerto 0,978 contra 0,940 (pi) e 0,952 (cc); custo 1,03× pi e 0,48× cc;
  tokens totais 1,97× pi; 1ª requisição 6 444 contra 2 772 (pi) e 17 842 (cc). Próximo: tabela de perdas por
  tarefa e por dimensão, leitura dos transcritos das tarefas perdedoras.
- 2026-12-02 passo 3 (feito): tabelas por tarefa em `/tmp/w4/pertask-{base,hard}.txt` (script
  `/tmp/w4_pertask.py`: Fisher por tarefa, razão de custo e tempo com IC90 por bootstrap) e tendência entre 5
  rodadas k12 do nycode em `/tmp/w4/trend.txt`. Achados: (a) nenhuma perda de acerto significativa (pior caso
  `out-ui-review` 5/12 contra 7/12 do pi, p=0,68; difícil 35/36 contra 36/36 do cc); (b) prefixo fixo 6,2–6,6 mil
  tokens contra 2,6–2,9 mil do pi; (c) preços efetivos nos transcritos: entrada 2, saída 10, escrita de cache 2,5 e
  leitura de cache 0,10 US$/M; decomposição S4+S5 contra o pi: leitura de cache +0,033, escrita −0,026, saída
  +0,0115 = +0,019 US$ (+2,9%); (d) partida fria: `plan-ask-contradiction` 1,38× [1,17; 1,59] do pi; (e) o
  transcrito do nycode guarda as seções do system prompt (8 723 caracteres: ponytail 2 882, skills 1 811,
  project_context 1 375, rules 1 161) e 9 ferramentas (9 264 caracteres de JSON; monitor, task_stop, run,
  web_fetch e codemode somam 5 659 e não foram chamadas). Próximo: assinaturas de falha (`evidence`), leitura
  dos transcritos perdedores, inventário do código, estado das auditorias, pesquisa web.
- 2026-12-02 passo 4 (feito): `bench/run.py evidence` nas duas comparações (`/tmp/w4/evidence-{base,hard}.md`):
  932/932 transcritos em disco; falhas do nycode na base = 11 (7 `out-ui-review`, 3 `multi-timekit`, 1
  `plan-people-store-v2`), todas `tests-failed` ou S1 sem classe; 0 timeout, 0 infra, 0 plan-tool-then-stop, 0
  question-tool-error. S1 por tokens (`/tmp/w4_s1.py`): leitura de cache 271 381 contra 93 293 do pi (2,9×).
  Comportamento (`/tmp/w4_behav.py`): na S5 o nycode prefixa `cd <cwd>` em 89% dos bash (pi 2%) e gasta 1,18
  turno de exploração antes da primeira escrita (pi 1,05); 100% das chamadas são `bash` nos dois braços.
  Achado de método: a rodada de 12-02 (`base-rounds/bc9519f`, main mais nova) já tem outro prefixo (seções
  7 574 caracteres, sem `<skills>`, com `<headless>`, ferramentas `skill` e `tool_search` no lugar de `monitor`,
  `task_stop` e `run`) e 1ª requisição 6 231/6 561 (S4/S5) contra 6 266/6 596 em 11-30: o corte líquido foi ~35
  tokens. Auditorias lidas (STATUS/backlog): claudecode 35/35, pi-extensões R2 6/6, codex 26 feitos + 13
  rejeitados, opencode 23 no código de outra branch. Próximo: conferir no código desta branch, pesquisa web
  (scouts `perplexity-scout`/`web-scout`/`research-scout` não existem nesta sessão: só `gate-runner` e
  `Explore`; busco eu mesmo com web_fetch em fonte primária, Perplexity e Exa em paralelo).
- 2026-12-02 passo 5a (feito, execução retomada): `/tmp/w4/*` ainda em disco; seção 1.1 escrita (agregado e perdas
  por tarefa com fonte e ruído). Próximo: inventário do código (prefixo do system prompt, ferramentas, `cd` no
  bash) com file:line na seção 1.2.
- 2026-12-02 passo 5b (feito): tempo fora do modelo por tarefa S4+S5 (`/tmp/w4_wall.py`, `/tmp/w4_wall2.py`, n=264
  por braço): nycode 11-30 1,24 s (fora da sessão 0,62; sessão→1ª requisição 0,45; entre turnos 0,17), nycode 12-02
  2,95 s (1,30; 1,06; 0,60), pi 0,56 s (0,23; 0,08; 0,25). Tempo de modelo: nycode 15,29 s contra pi 15,60 s. A perda
  de tempo de 4% contra o pi é partida do processo, não modelo. Próximo: achar no código o que roda antes da 1ª
  requisição (extensões embutidas, MCP) e registrar na seção 1.2.
- 2026-12-02 passo 6 (feito): regressão de partida medida entre rodadas guardadas (`/tmp/w4_wall2.py`, S4+S5, n=264
  cada): tempo fora do modelo 34ac275 1,03 s → a58854f 1,24 → cc4d343 1,47 → bc9519f 2,96 s; pi 0,56 s. Entre cc4d343
  e bc9519f entraram #465, #477, #480, #454, #460, #493 (auditorias). Explore (bg-03211bfd) mapeou o que roda antes da
  1ª requisição; git-checkpoint roda `git` sem timeout e fica ligado por padrão no `-p --no-session`
  (`checkpoints.ts:334-372`, `shadow.ts:51`). Pesquisa web: CC 2.1.333/2.1.334 e pi 1.6.0–1.7.0 baixados em
  `/tmp/w4/{cc,pi}-CHANGELOG.md`. Próximo: escrever seções 1.2, 2, 3, 4.
- 2026-12-02 passo 7 (feito): chamadas por ferramenta nos transcritos guardados (`/tmp/w4_calls.py`): bc9519f S1–S5 750
  bash e nada mais; S8 179 bash; harbor (TB2) 604 bash + 120 read. `codemode`, `skill`, `tool_search`, `web_fetch`: 0.
  A descrição da ferramenta `skill` repete a lista de skills que o piso headless tira do prompt
  (`claude-skills/skill-tool.ts:307-312`). CC: `fileCheckpointingEnabled` é ignorado em `-p` (settings-reference,
  verificado). Próximo: escrever seções 1.2 a 6.
- 2026-12-02 passo 8 (feito): seções 1.2, 1.3, 2, 3 (G1–G7), 4 (U1–U7), 5 e 6 escritas. Conferidos no código:
  `skill-tool.ts:307-312`, `headless-lean/index.ts:159,212-215`, `bash.ts:367-368` (modo semântico desligado,
  já avaliado como inconclusivo no PR #455), `mcp/index.ts:1301-1305`, `claude-hooks/index.ts:628-632`. Próximo: revisão
  final do texto e status no topo.
