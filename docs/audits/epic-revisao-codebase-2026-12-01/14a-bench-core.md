# L14A — núcleo do bench (runner, gate, estatística)

Lane L14A do épico de revisão. Prefixo dos achados: U14A. Base: `0ed4c70f890d456c1d4c63c20951bd4d65749387`
(worktree `epic/codebase-review-2026-12-01`; `git status --porcelain -- bench` vazio no início).

Caminhos próprios: `bench/*.py`, `bench/*.toml`, `bench/cli/**`, `bench/events/**`, `bench/stage/**`,
`bench/ledger/**`, `bench/arms/**`, `bench/tests/*.py`, `bench/tests/{arms,api,runners,parity,gate}/**`.

Ambiente: `scipy` não está instalado; as fórmulas são provadas contra casos calculados à mão e contra a biblioteca
padrão (`statistics`, `math`, `fractions`).

## Inventário

| arquivo | linhas | lido | achados |
| --- | --- | --- | --- |
| bench/__init__.py | 0 | sim | - |
| bench/stats.py | 464 | sim | - |
| bench/gate.py | 333 | sim | - |
| bench/run.py | 789 | sim | - |
| bench/runners.py | 683 | sim | - |
| bench/evidence.py | 278 | sim | - |
| bench/report.py | 235 | sim | - |
| bench/arms.toml | 160 | sim | - |
| bench/capabilities.toml | 102 | sim | - |
| bench/suites.toml | 219 | sim | - |
| bench/cli/__init__.py | 333 | sim | - |
| bench/cli/__main__.py | 5 | sim | - |
| bench/events/__init__.py | 0 | sim | - |
| bench/events/parse.py | 154 | sim | - |
| bench/stage/__init__.py | 40 | sim | - |
| bench/ledger/__init__.py | 1 | sim | - |
| bench/ledger/base.py | 86 | sim | - |
| bench/arms/claude-vanilla (bash) | 23 | sim | - |
| bench/arms/nycode (bash) | 90 | sim | - |
| bench/arms/oauth-token.sh | 72 | sim | - |
| bench/arms/overlay-sha.sh | 30 | sim | - |
| bench/arms/pi-vanilla (bash) | 30 | sim | - |
| bench/arms/overlay-nycode.list (dados) | 6 | sim | - |
| bench/tests/__init__.py | 0 | sim | - |
| bench/tests/conftest.py | 42 | sim | - |
| bench/tests/helpers.py | 69 | sim | - |
| bench/tests/test_cli.py | 755 | sim | - |
| bench/tests/test_rounds.py | 610 | sim | - |
| bench/tests/test_runners.py | 799 | sim | - |
| bench/tests/test_stats.py | 467 | sim | - |
| bench/tests/api/__init__.py | 0 | sim | - |
| bench/tests/api/test_api_key_mode.py | 90 | sim | - |
| bench/tests/api/test_api_key_mode_arms.py | 57 | sim | - |
| bench/tests/arms/__init__.py | 0 | sim | - |
| bench/tests/arms/test_arms_nycode.py | 270 | sim | - |
| bench/tests/arms/test_smoke_tier.py | 17 | sim | - |
| bench/tests/gate/__init__.py | 0 | sim | - |
| bench/tests/gate/test_flow.py | 145 | sim | - |
| bench/tests/gate/test_look1.py | 74 | sim | - |
| bench/tests/gate/test_plan.py | 71 | sim | - |
| bench/tests/gate/test_secrule.py | 217 | sim | - |
| bench/tests/gate/test_sim.py | 50 | sim | - |
| bench/tests/gate/test_sim_model.py | 189 | sim | - |
| bench/tests/parity/__init__.py | 0 | sim | - |
| bench/tests/parity/test_parity.py | 77 | sim | - |
| bench/tests/runners/__init__.py | 0 | sim | - |
| bench/tests/runners/test_pi_budget.py | 112 | sim | - |
| bench/tests/runners/test_seeded.py | 51 | sim | - |
| bench/tests/runners/test_timeout_cleanup.py | 90 | sim | - |

## Achados

| id | sev | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U14A-001 | critical (regra do brief: off-by-one em stats.py; impacto medido: um posto entre 10 000) | bench/stats.py:133-136 | com diferenças simétricas (a = 0) e exatamente metade das réplicas abaixo de theta (z0 = 0), `adj·B` sai `B·α/2 + ε` (0,05·20 = 1,0000000000000002) e `int()` pega o valor ordenado seguinte: o limite inferior sobe um posto, na direção do PASS. Referência: implementação independente do BCa de Efron & Tibshirani (1993, cap. 14; k-ésimo valor ordenado, k = B·α) em `/tmp/l14a_bca_ref.py`, que coincide nos outros casos e diverge só aqui (seed 24, B 20: -0,2917 contra -0,1667) | `k = ceil(round(adj·B, 9))`, índice `k − 1` | corrigido |
| U14A-004 | low (só alimenta as sugestões AC8; o veredito não depende) | bench/gate.py:51-60 | `changed_paths` ignorava o código de saída do `git diff`: com o commit base desconhecido (clone raso, sha errado) devolvia `[]`, lido como "nada mudou", e toda sugestão de re-testar o braço vanilla sumia em silêncio | `RuntimeError` com a primeira linha do stderr; `gate` mantém o veredito e escreve `aviso: cobertura dos braços vanilla não conferida (...)` no resumo | corrigido (orquestrador; testes `test_changed_paths_uses_git` e `test_gate_warns_when_the_diff_is_unavailable`; vermelho na verificação final) |
| U14A-005 | high (regra de segurança do gate) | bench/stats.py:317-330 | o comentário da regra diz "falhas ou falta de dados de confirmação são regressão", mas `sec` só olha tarefas presentes nos dois lados (`bv.keys() & cv.keys()`): uma tarefa de segurança limpa na base cujas repetições do candidato foram todas excluídas como infraestrutura some de `cv` e a regra dá PASS sem nenhum dado | a tarefa sem repetição válida no candidato entra em `security_pending` (antes da extensão) e em `security_regressions` (depois dela), como a falha não confirmada | corrigido (orquestrador; teste `test_security_task_with_no_valid_candidate_rep_is_not_a_pass`: sem a correção, `security_pending == []` e a regra dá PASS) |
| U14A-006 | high (o limite decide se um veredito vale) | bench/gate.py:207-213, bench/stats.py:377 | `MAX_EXCLUDED` diz contar "tarefas com execução com erro (infra, recusa)", mas o `gate` tira as tarefas recusadas dos runs ANTES de `stats.verdict`: elas não entram nem no numerador nem no denominador do limite de 10 %, e um candidato com muitas recusas recebe veredito sobre o resto | `verdict` exporta `tasks_seen`; o `gate` reaplica o limite com as recusas somadas aos dois lados (NOT_VERIFIED acima de 10 %, menos quando já é NOT_COMPARABLE) | corrigido (orquestrador; teste `test_refused_tasks_count_toward_the_exclusion_limit`: sem a correção, 3 recusas em 23 tarefas não dão NOT_VERIFIED) |
| U14A-007 | low (teste frágil; não afeta o gate) | bench/tests/runners/test_pi_budget.py:11-21,48-52 | o teste esperava o descendente morto em 20 × 10 ms e `os.kill(pid, 0)` conta zumbi como vivo: um órfão com SIGKILL fica zumbi até o init o recolher, então sob carga (ou init que não recolhe) o teste falha sem defeito. `test_timeout_cleanup.py` já resolveu isso com `_pid_running` (estado Z) e espera de 5 s; os dois arquivos tinham cópias diferentes de `_pid_alive`/`_reap_if_alive` | `test_pi_budget` importa `_pid_alive` e `_reap_if_alive` de `test_timeout_cleanup` e usa `assert not _pid_alive(pid)` | corrigido (só teste; sem TDD: nenhum código de produção mudou) |
| U14A-003 | low (pontuação D7 é informativa: resumo e publicação, não decide) | bench/stats.py:366-368 | a média de acerto da base e a do candidato eram tiradas de todas as tarefas de cada lado (tarefa só da base, ausente no candidato, entrava): 99,5 em vez de 95,0 no teste; sem tarefa pareada a pontuação dava 100 | médias sobre as tarefas pareadas; sem tarefa pareada a parte de acerto vale 0 | corrigido |

Lidos nesta retomada sem achado além de U14A-007: `tests/api/*` (esperam erro explícito para arquivo de chave ausente/vazio e ausência de vazamento de token OAuth), `tests/arms/*` (o SHA do mcp.json de exemplo confere com o arquivo atual: `faf18e46…`, 6 servidores), `tests/runners/test_seeded.py`, `test_timeout_cleanup.py`. Nota de estilo (não é defeito: o contrato proíbe import em linha só para TypeScript; ruff isolado não acusa): imports dentro de função em `test_arms_nycode.py:38`, `test_rounds.py:266`, `test_runners.py:705`, `test_cli.py` (vários), `gate/test_secrule.py`; não alterados.

## Suspeitas (registradas ao ver; cada uma é confirmada ou falsificada)

| id | arquivo:linha | suspeita | resultado |
| --- | --- | --- | --- |
| S01 | bench/stats.py:133-136 | índice do percentil do BCa um posto acima (int(adj·B) como índice 0-based) | confirmada: U14A-001 |
| S02 | bench/stats.py:125 | z0 conta só `b < theta`; empates (dados discretos) ficam fora | falsificada: é a definição de Efron & Tibshirani (z0 = Φ⁻¹(#{θ* < θ̂}/B)); a referência independente coincide. Com empates o z0 desce, o que baixa os dois limites: nunca afrouxa o PASS (limite inferior) |
| S03 | bench/stats.py:366-368 | pontuação D7 compara taxas médias de conjuntos de tarefas diferentes (não pareadas) | confirmada: U14A-003 |
| S04 | bench/stats.py:121-122 | uma só tarefa pareada dá IC degenerado e PASS | confirmada por leitura: com `max(diffs) == min(diffs)` o IC é `[θ, θ]` e não há mínimo de tarefas pareadas, então 1 tarefa com diferença ≥ −10 pp dá PASS. O mínimo muda quais rodadas podem passar: decisão do dono ("Decisões para o dono") |
| S05 | bench/gate.py:202-208 | tarefas com recusa saem antes de stats.verdict e não contam no limite de 10% de excluídas | confirmada por leitura: U14A-006 |
| S06 | bench/gate.py:51-60 | `changed_paths` ignora o código de saída do git | confirmada por leitura: U14A-004 |
| S07 | bench/stats.py:305-309,354-362 | custo/turnos sem dado (INCONCLUSIVE) não mudam o veredito: candidato sem custo passa | falsificada como defeito: é a decisão D6e escrita no código ("b/c sem dados não alteram o veredito global") e fixada por `test_stats.py:96` e `:220`; os braços OAuth não têm custo por token, então custo ausente é o caso normal deles |
| S08 | bench/stats.py:195 | razão pula tarefa com custo base 0 e candidato > 0 | falsificada: custo 0 é "nada cobrado ou sem preço" (braços OAuth), não "de graça": `runners.make_run` já trata run reprovada com custo 0 como infraestrutura (o modelo não rodou), então uma razão contra 0 não tem informação e ficar fora é coerente; base 0 com candidato > 0 só aparece entre modos de cobrança diferentes |
| S09 | bench/stats.py:314-320 | tarefa de segurança sem nenhuma repetição válida no candidato escapa da regra de segurança | confirmada por leitura: U14A-005 |

## TDD

- U14A-007: correção só de teste (flakiness); sem vermelho esperado. Verde esperado: `bench/tests/runners/test_pi_budget.py` e `test_timeout_cleanup.py` passam.
- U14A-001 `test_ci_bound_is_the_b_alpha_th_ordered_value`: vermelho `E       assert (-0.16666666666666666, 0.25) == (-0.2916666666666667, 0.25)`;
  verde `82 passed in 3.24s` (test_stats.py + tests/gate).
- U14A-003 `test_score_compares_accuracy_on_paired_tasks_only`: vermelho `E       assert 99.5 == 95.0`; verde no mesmo run.

## Estrutura

- Antes: 0 achados nos caminhos próprios (o único achado sob `bench/` é
  `over-7-code-files:bench/suites/behavior/beh-long-checklist/repo/inventory:9`, fora da lane).
- Fragmentos de caminho antigos (check-path-fragments) nos caminhos próprios: 0 (o único STALE é
  `bench/tests/classify/test_affects.py:29`, lane L14C).

## Mapa de renomeações

Nenhum arquivo movido (regra do brief: nada sob bench/ é movido ou renomeado nesta lane).

## Tipagem estrita (mypy --strict) e ruff

- Antes: `ruff check` e `ruff format --check` limpos nos 40 arquivos .py próprios. mypy --strict por arquivo: 0 erros
  nos arquivos que não são de teste; 15 erros em 8 arquivos de teste, todos `Cannot find implementation or library
  stub for module named "pytest"` e os `untyped-decorator` decorrentes (o mypy da máquina não tem pytest; nenhum
  ignore acrescentado). shellcheck e shfmt -i 2 limpos nos 5 scripts de `bench/arms`.

## Testes

- Antes (gate, ambiente limpo, `python3 -m pytest bench -q -p no:cacheprovider --ignore=bench/suites`):
  `1 failed, 616 passed in 58.70s`. A falha é `bench/tests/test_rounds.py::test_coverage_map_suggestions_ac8`: outra
  lane renomeou `extensions/hooks` para `extensions/claude-hooks` e reescreveu `docs/bench/coverage-map.json` (mudança
  não commitada, não minha); o teste ainda usa o caminho antigo como dado de entrada.
- Depois (2026-12-03, focado nos caminhos próprios: test_cli, test_rounds, test_runners, test_stats, tests/arms,
  tests/api, tests/runners, tests/parity, tests/gate): `238 passed in 13.84s` — a falha do AC8 não existe mais
  (o orquestrador atualizou o dado para `extensions/claude-hooks`). `test_pi_budget.py` e `test_timeout_cleanup.py`
  (U14A-007) passam dentro dos 238. Verificações do fechamento: `ruff check` e `ruff format --check` limpos nos 41
  arquivos .py próprios; mypy --strict por arquivo (como `scripts/ci/run-static.sh:139`): 0 erros nos arquivos que
  não são de teste; nos de teste só o `Cannot find implementation or library stub for module named "pytest"` e os
  `untyped-decorator` decorrentes — artefato de ambiente confirmado: o mypy da máquina é binário standalone
  (`~/.local/bin/mypy` 2.4.1) cujo venv não vê o pytest 9.0.2 (tipado, com py.typed) do python3 do sistema.

## Achados herdados

| id | marca no plano | veredito | evidência |
| --- | --- | --- | --- |
| S09-S1 | FIXED `2c32a6fa0` | corrigido de fato | `bench/gate.py:88` roda a extensão com `check=True`; `tests/gate/test_flow.py:115` e `:128` (`test_look2_extension_failure_never_emits_pass`, `test_single_round_extension_failure_never_emits_pass`) cobrem os dois caminhos |
| s09-001 | FIXED `2c32a6fa0` | corrigido de fato | `bench/runners.py:468-487` (`_replace_hidden`: remove dir/arquivo/symlink plantado, copia limpa, compara `_tree_entries` e falha fechado); testes `test_runners.py:736` (conftest plantado) e `:754` (symlink) |
| S09-S2 | FIXED `bd84331d0` | corrigido de fato | `bench/runners.py:441` passa `--max-budget-usd` ao braço cc e `:505-571` (`_run_in_pgrp` com `budget_usd`) impõe o teto no harness para pi/nycode; `tests/runners/test_pi_budget.py` é declarado regressão de S09-S2 e passa |
| s09-002 | FIXED `f3e3432f9` | corrigido de fato | `_run_in_pgrp` (`runners.py:500`) usa `start_new_session=True` e `_kill_pgrp` no timeout; `tests/runners/test_timeout_cleanup.py` prova descendente morto (com `_pid_alive` que ignora zumbi) |
| s09-003 | FIXED `9b3008773` | corrigido de fato | `bench/arms/nycode:24,45`: build do stage sob `flock 9` em `"$stage.lock"` |
| T09R0-1 | FIXED `a1f0edad2` | corrigido de fato | `test_runners.py:288-301`: `test_run_harbor_sliding_window_order_and_sink` usa arquivo de gate (`gates={"a": release_a}`, `_sleepy_make` com espera ativa por arquivo), não mais ordem por sleeps reais |
| T09R0-2 | FIXED `9b93bc2d6` | corrigido de fato | `test_cli.py:544` (`test_execute_parallel_stops_new_batches_when_shared_budget_exhausted`), `:595` (`...propagates_suite_error_and_stops_other_suite_batches`) e `:648` (`...exact_budget_boundary_is_consistent`) cobrem budget compartilhado e erro concorrente |

Nenhum achado herdado `ainda presente` nos caminhos próprios.

## Decisões para o dono

- S04: mínimo de tarefas pareadas para a regra de acurácia decidir. Hoje 1 tarefa basta (IC de largura zero). Proposta:
  com menos de N tarefas pareadas (N a decidir pelo poder estatístico de `bench/power/sim.py`, por exemplo 10), a
  regra de acurácia fica INCONCLUSIVE. Muda quais rodadas da `pr` podem passar; nada foi alterado.

## Ripples fora do escopo

Nenhum: nenhum arquivo foi movido e nenhuma correção exigiu editar caminho fora da lane.

## Candidatos a teste de propriedade

Nenhum: a regra do contrato vale para `fast-check` (TypeScript); bench é Python e não existe mecanismo equivalente
já resolvível no repositório. Se um dia houver (hypothesis), os candidatos naturais são `bench/events/parse.py`
(parser de stream-json) e o BCa de `bench/stats.py` (invariante: limites dentro do range das réplicas).

## O que não foi feito e por quê

- `bench/audit/**` e `bench/faults/**`: pertencem à lane L14B, não foram lidos nem alterados aqui.
- Nenhum benchmark que gasta tokens ou chama provedor rodado; só pytest de unidade. Cobertura não medida: os arquivos
  de produção não mudaram nesta retomada (U14A-007 foi só de teste); as correções U14A-001/003/004/005/006 já foram
  cobertas pela verificação do orquestrador nos commits anteriores.
- 2026-12-03 (fechamento): pytest focado, ruff e mypy rodados nesta retomada por instrução expressa do brief
  (sobrepõe a regra do dono de não rodar), resultados na seção Testes.

## Diário

- 2026-12-02: relatório criado com o inventário (git ls-files dos caminhos próprios, HEAD 0ed4c70f8). Próximo:
  baseline (suite inteira pelo gate, ruff, mypy, estrutura), depois stats.py e gate.py.
- 2026-12-02: baseline registrado (1 failed / 616 passed; ruff limpo; mypy só o stub de pytest; estrutura 0).
  Próximo: leitura de stats.py e gate.py.
- 2026-12-02: stats.py lido por inteiro; BCa provado contra implementação independente (4 casos iguais, aceleração
  de [0,0,1] = 0,068041 à mão). U14A-001 e U14A-003 corrigidos com vermelho/verde. gate.py lido por inteiro; suspeitas
  S04-S09 abertas. Próximo: evidence.py e runners.py (classificação de erro para S08/S09), depois fechar S04-S09.
- 2026-12-02 (retomada, HEAD 65618908a, `git status --porcelain -- bench` vazio): estado refeito do disco; U14A-001 e
  U14A-003 já commitados. Lidos por inteiro nesta retomada: stats.py, gate.py, evidence.py, runners.py, run.py,
  cli/__init__.py, tests/test_stats.py. Próximo: report.py, events, stage, ledger, arms, demais testes; depois S04-S09.
- 2026-12-02 (retomada): lidos também report.py, events/parse.py, stage, ledger, cli/__main__.py, os 5 scripts de arms,
  os 3 .toml, conftest.py, helpers.py, test_cli.py, test_rounds.py, test_runners.py, tests/gate/*, tests/parity/*.
  Falta ler: tests/arms/*, tests/api/*, tests/runners/*. Depois: S04-S09 e as suspeitas novas (S10+).
- 2026-12-02 23:59 (orquestrador, sem lane viva; a execução relançada morreu no 429 da conta): S06 virou U14A-004,
  corrigido com teste escrito antes; vermelho e verde na verificação final (regra do dono: nada roda até o fim). O
  teste `test_coverage_map_suggestions_ac8` passou a usar `extensions/claude-hooks` (dado de entrada renomeado; a
  asserção não mudou). S09 virou U14A-005 e S05 virou U14A-006; S04 confirmada e levada ao dono; S07 falsificada
  (D6e); S08 falsificada (custo 0 = sem preço). Sem suspeita aberta. Próximo da lane: ler tests/arms, tests/api e
  tests/runners por inteiro (suspeitas novas viram S10+), preencher a coluna "lido" do inventário e as seções finais.
- 2026-12-03 (lane L14A retomada): lidos tests/api, tests/arms, tests/runners por inteiro; inventário preenchido; U14A-007 corrigido (test_pi_budget reusa o `_pid_alive` que ignora zumbi). `bench/audit/**` e `bench/faults/**` são da lane L14B (fora desta unidade): não lidos aqui. Nenhum teste rodado (regra do dono); ruff check/format limpos em test_pi_budget.py.
- 2026-12-03 (fechamento): revalidados os 7 achados herdados que nomeiam arquivos próprios (todos `corrigido de fato`,
  tabela preenchida); nenhuma suspeita aberta (S01-S09 encerradas; S04 registrada como decisão do dono); seções finais
  preenchidas (herdados, ripples=0, candidatos, testes com 238 passed focado). ruff limpo nos 41 arquivos; mypy só com
  o artefato de ambiente do pytest. Nenhum arquivo de código tocado nesta retomada — a lane já estava com correções
  commitadas; o que faltava era verificação e papelada final.
