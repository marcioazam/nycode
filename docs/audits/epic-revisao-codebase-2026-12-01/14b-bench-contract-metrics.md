# L14B - bench contract, metrics, audit, power, faults

Lane L14B do epico de revisao. Caminhos proprios: `bench/contract/**`, `bench/metrics/**`, `bench/audit/**`,
`bench/power/**`, `bench/faults/**`. Prefixo dos achados: U14B. Base: HEAD `0ed4c70f890d456c1d4c63c20951bd4d65749387`
(worktree `epic/codebase-review-2026-12-01`), `git status --porcelain -- bench` vazio no inicio.

## Inventario

Reescrito da arvore de hoje (2026-12-02). Contagem de linhas fisicas. "lido" = lido inteiro por esta execucao.

| arquivo | linhas | lido | achados |
| --- | --- | --- | --- |
| bench/audit/__init__.py | 1 | sim | - |
| bench/audit/judge.py | 227 | sim | - |
| bench/audit/run.py | 465 | sim | - |
| bench/audit/test_audit.py | 566 | sim | - |
| bench/contract/README.md | 112 | sim | - |
| bench/contract/check.py | 427 | sim | - |
| bench/contract/contract_rules.py | 527 | sim | - |
| bench/contract/fake_api.py | 258 | sim | - |
| bench/contract/speed.py | 313 | sim | - |
| bench/contract/test_contract_check.py | 483 | sim | - |
| bench/contract/test_contract_fake_api.py | 155 | sim | - |
| bench/contract/test_contract_rules.py | 340 | sim | - |
| bench/faults/README.md | 33 | sim | - |
| bench/faults/classify.py | 46 | sim | - |
| bench/faults/injector.py | 198 | sim | - |
| bench/faults/run.py | 173 | sim | - |
| bench/faults/test_classify.py | 29 | sim | - |
| bench/faults/test_injector.py | 161 | sim | - |
| bench/faults/test_run.py | 169 | sim | - |
| bench/metrics/README.md | 216 | sim | - |
| bench/metrics/__init__.py | 0 | sim | - |
| bench/metrics/classify.py | 147 | sim | - |
| bench/metrics/summary.py | 464 | sim | - |
| bench/metrics/test_classify.py | 249 | sim | - |
| bench/metrics/test_summary.py | 314 | sim | - |
| bench/metrics/test_trace.py | 513 | sim | - |
| bench/metrics/trace.py | 431 | sim | - |
| bench/power/__init__.py | 0 | sim | - |
| bench/power/midrange.py | 108 | sim | - |
| bench/power/sim.py | 189 | sim | - |
| bench/power/test_midrange.py | 149 | sim | - |
| bench/power/test_sim.py | 130 | sim | - |

Total 7593 linhas em 32 arquivos rastreados (apos as correcoes). Nenhum arquivo acima de 800 linhas; `bench/contract` tem 7 arquivos de
codigo (no limite).

## Testes dos modulos (modulo | arquivo de teste | lane dona)

(preenchido apos a busca `rg -l "bench\.(contract|metrics|audit|power|faults)" bench`)

## Achados

| id | sev | arquivo:linha | evidencia | correcao | status |
| --- | --- | --- | --- | --- | --- |
| U14B-001 | medium | bench/power/midrange.py:62 | `pool` descarta toda corrida com `error`, inclusive o timeout do agente que gastou dinheiro; `stats.excluded_run` (regra unica do gate) conta esse timeout como falha. Tarefa que o agente nao termina fica com taxa inflada ou some do filtro. | `stats.excluded_run` e `stats.agent_timeout` (uma dona da regra) | corrigido (orquestrador; teste `test_agent_timeout_with_spend_counts_as_failure`) |
| U14B-002 | medium | bench/metrics/summary.py:218 | `tokens_per_solved` = soma dos tokens das runs COM registro de tokens / TODAS as runs resolvidas: run resolvida sem registro de tokens entra so no denominador, o numero sai menor que a verdade. | denominador = resolvidas com tokens | corrigido (orquestrador; teste `test_tokens_per_solved_counts_only_runs_with_tokens`) |
| U14B-003 | medium | bench/metrics/trace.py:267 | `speed` devolve `boot` 0.0 quando nao ha t0 (nem janela do Harbor nem evento `session`): o desconhecido vira boot perfeito e entra na mediana `boot_med`/par. Tambem `total` nunca e lido (parametro morto). | omitir `boot` sem início; `total` removido; `speed_runs` conta `model_s` | corrigido (orquestrador; teste `test_speed_leaves_boot_out_without_a_start`) |
| U14B-004 | low | bench/metrics/trace.py:68 | `_iso` aceita timestamp sem fuso e o le no fuso LOCAL (TZ=America/Sao_Paulo da +3 h contra UTC): boot/janela mudam com a maquina. | tratar naive como UTC | corrigido (orquestrador; teste `test_naive_timestamp_is_utc`) |
| U14B-005 | medium | bench/metrics/trace.py:127,124 | Evento duplicado: `tool_execution_end` repetido soma o tempo duas vezes (provado: tool_s [1.0, 1.0]); `message_end` repetido duplica `prompt_tokens` e cria um turno ocioso. Fora de ordem: `speed` calcula `boot` e folgas na ordem de chegada, nao de tempo. | deduplicar tool_execution_end por toolCallId, ordenar model_iv; documentar o resto | corrigido (orquestrador): fim de ferramenta por `toolCallId`, resposta do assistente por (timestamp, duração), respostas em ordem de tempo (testes `test_duplicate_tool_end_and_out_of_order_replies` e `test_duplicate_assistant_reply_counts_once`) |
| U14B-006 | low | bench/metrics/trace.py:271 | `cc_session_speed` pareia a i-esima `api-request` com a i-esima mensagem assistant por posicao; `zip(strict=False)` descarta em silencio o excedente e uma requisicao a mais desloca todos os pares (model_s errado, sem aviso). | so calcular `model_s` quando as contagens batem | corrigido (orquestrador; `test_cc_session_timing`, caso com um pedido a mais) |
| U14B-007 | low | bench/metrics/summary.py:447,README.md:33,43-48 | texto de relatorio e README ainda dizem "80%" / `P >= 0,80` / prior Beta(0,5;0,5) apos a regra de 90% (AHEAD_P) e do prior EB (RUNBOOK 2026-12-01 / 2026-11-18). | usar `stats.AHEAD_P`; corrigir README | corrigido (orquestrador; só texto: o código já usava `stats.AHEAD_P`; README também dizia "Nycode pré-migração" onde é o braço em foco) |
| U14B-008 | high | bench/contract/contract_rules.py:379 | `rule_plan_no_write`: com `write`/`edit` declaradas em `--plan`, `result is None` (pi morreu ou estourou os 90 s e a escrita nunca foi tentada) e o alvo nao existe -> caso OK com "escrita recusada: sem tool_result". O gate passa sem prova. | FAIL "recusa não provada" quando não há tool_result | corrigido (orquestrador; `test_rule_plan_no_write`: a asserção antiga afirmava OK sem `tool_result`, contrato trocado) |
| U14B-009 | low | bench/contract/contract_rules.py:338 | `rule_basic` bash: `"ok" in result.text` aceita "token", "look", "broken". | palavra inteira `\bok\b` | corrigido (orquestrador; `test_rule_basic`) |
| U14B-010 | low | bench/contract/contract_rules.py:470 | `check_mcp`: `urlsplit` levanta ValueError em URL como `http://[x`; o verificador morre com traceback em vez de um caso `falha` "URL malformada". | capturar ValueError | corrigido (orquestrador; `test_check_mcp_malformed_url_is_a_failing_case`) |
| U14B-011 | low | bench/contract/check.py:78,367; speed.py:147 | `given_stage` testa o nome da FOLHA sem resolver: um link simbolico para `bench-xxx` (ou `..`) passa pela recusa do stage compartilhado e o `models.json` dele e sobrescrito; `--arm`/`--arms` viram caminho (`ARMS_DIR / nome`, `root / f"stage-{nome}"`) sem validar. | resolver antes de testar; validar nome de braco | corrigido (orquestrador: `check.arm_script` é a dona da regra, usada por `check.main` e `speed`; testes `test_shared_stage_behind_a_link_is_refused` e `test_arm_name_is_a_plain_file_name`) |
| U14B-012 | low | bench/contract/README.md:110 | README diz que a 1a requisicao de `speed.py` e "a primeira de qualquer tipo"; o codigo (`metrics`) usa a primeira do roteiro (`case == speed`). | corrigir README | corrigido (orquestrador; só texto) |
| U14B-013 | low | bench/audit/judge.py `validate` | `mode` nao-hashavel (lista, objeto) no JSON do juiz levantava `TypeError` na busca em `MODES`; o juiz paga por chamada e a corrida caia. | `isinstance(obj["mode"], str)` antes da busca | corrigido |
| U14B-014 | low | bench/audit/run.py `load_manual` | `key` repetido contava a mesma corrida duas vezes em `agreement`; linha que nao e objeto dava `AttributeError`. | `ValueError` para chave repetida, linha nao-objeto, `key`/`mode` que nao sao texto | corrigido |
| U14B-015 | low | bench/audit/run.py `find_rounds` | padroes relativo e absoluto juntos: `os.path.commonpath` levantava `ValueError`. | `Path(os.path.abspath(m))` | corrigido |
| U14B-016 | low-medium | bench/audit/run.py `main` | `a.out.mkdir` rodava depois das chamadas pagas do juiz: `--out` ruim jogava os rotulos fora. | `mkdir` antes de `judge_all` (depois do retorno de `--no-judge`) | corrigido |
| U14B-017 | low | bench/faults/run.py `arm_command` | `check.ARMS_DIR / arm`: nome hostil (`../evil`, caminho absoluto) executava qualquer arquivo. | `check.arm_script(arm)` (dona da regra, U14B-011) | corrigido |
| U14B-018 | low | bench/faults/injector.py `reply` | `bad-tool-json` e `unknown-tool` falhavam todo pedido de `turn == 0`, contra o README ("so o primeiro pedido"): um retry do 1o turno era falhado de novo, sem fim. | `if first and turn == 0 and ...` | corrigido |
| U14B-019 | medium | bench/power/midrange.py `pool` | worktrees do bench (`state/wt/*`) guardam copias de rodadas antigas; `pool` contava cada copia: no estado real 3207 linhas repetidas em 27004. Taxas e `runs` de `select-midrange` saiam errados. | `Counter` por arquivo; linha identica entre arquivos conta uma vez (multiplicidade do arquivo com mais copias) | corrigido |
| U14B-020 | low | bench/power/sim.py `shrunk_rates`, `run` | sem tarefa comum, ou k/n/sims <= 0: `ZeroDivisionError`. | `ValueError` com mensagem ("no task ran in both arms", "must be positive") | corrigido |
| U14B-022 | low | bench/metrics/trace.py `parse`, `cc_session_speed` | `message` que nao e objeto dava `AttributeError`; bloco `tool_use` sem `id` dava `KeyError`. | helper `_message(event)`; `str(b.get("id"))` | corrigido |
| U14B-023 | low-medium | bench/metrics/classify.py `prose` | apostrofo tipografico (`couldn’t`, `didn’t`) nao casava com os marcadores de apostrofo reto: bloqueio/ressalva perdidos, conclusao afirmada. | `.replace("\u2019", "'")` | corrigido |
| U14B-024 | low | bench/metrics/summary.py `_t0_total`, `_speed`, `record` | `_t0_total` exigia `finished_at` (sem ele o boot sumia) e devolvia `total` morto; `glob.glob` sem ordem escolhia a sessao do Claude Code por acaso; `record` lia o arquivo de eventos duas vezes. | `_agent_start` (so `started_at`), `sorted(glob.glob(...))`, uma leitura | corrigido |

U14B-021 nao foi usado (o diario antigo chamava de 021/022 o que esta tabela chama de 022/024).

## TDD

Correções do orquestrador na drenagem 6 (regra do dono: sem rodar nada até o fim). Cada teste foi escrito antes da
correção; vermelho e verde são observados na verificação final, com a correção revertida. Falha esperada sem a
correção:

| Achado | Teste | Falha esperada sem a correção |
| --- | --- | --- |
| U14B-001 | `bench/power/test_midrange.py::test_agent_timeout_with_spend_counts_as_failure` | linha `\| s \| t \| 5 \| 3 \| 0.600 \|` no lugar de `6 \| 3 \| 0.500` |
| U14B-002 | `bench/metrics/test_summary.py::test_tokens_per_solved_counts_only_runs_with_tokens` | `tokens_per_solved == 52.5` |
| U14B-003 | `bench/metrics/test_trace.py::test_speed_leaves_boot_out_without_a_start` | o dicionário traz `"boot": 0.0` |
| U14B-004 | `test_trace.py::test_naive_timestamp_is_utc` | `session_ts` deslocado pelo fuso da máquina (num fuso diferente de UTC) |
| U14B-005 | `test_trace.py::test_duplicate_tool_end_and_out_of_order_replies` | `tool_s == [1.0, 1.0]` e `boot` medido da resposta que chegou primeiro |
| U14B-008 | `bench/contract/test_contract_rules.py::test_rule_plan_no_write` | status `ok` sem `tool_result` |
| U14B-009 | `test_contract_rules.py::test_rule_basic` | `token`, `look`, `broken` aceitos como saída de `echo ok` |
| U14B-010 | `test_contract_rules.py::test_check_mcp_malformed_url_is_a_failing_case` | `ValueError: Invalid IPv6 URL` |
| U14B-005 (resposta repetida) | `test_trace.py::test_duplicate_assistant_reply_counts_once` | 2 turnos, `prompt_tokens == [10, 10]` |
| U14B-006 | `test_trace.py::test_cc_session_timing` (pedido extra) | `model_s` 3,0 pareado errado no resultado |
| U14B-011 | `bench/contract/test_contract_check.py::test_shared_stage_behind_a_link_is_refused` e `::test_arm_name_is_a_plain_file_name` | o link para `bench-*` é aceito; `check.arm_script` não existe (AttributeError) |
| U14B-013 | `bench/audit/test_audit.py::test_validate_rejects_an_unhashable_mode_instead_of_raising` | `TypeError: unhashable type: 'list'` |
| U14B-014 | `test_audit.py::test_load_manual_rejects_repeated_keys_and_non_object_rows` | sem `ValueError` para a chave repetida; `AttributeError` na linha `[1]` |
| U14B-015 | `test_audit.py::test_relative_and_absolute_run_patterns_can_mix` | `ValueError: Can't mix absolute and relative paths` |
| U14B-016 | `test_audit.py::test_unwritable_out_fails_before_any_paid_call` | juiz chamado 4 vezes (`calls["n"] == 4`) antes da falha |
| U14B-017 | `bench/faults/test_run.py::test_arm_name_cannot_leave_the_arms_dir` (e a de caracterizacao `test_hostile_scenario_id_stays_inside_the_scratch_dir`, verde antes e depois) | o arquivo `marker` e criado por `../evil` |
| U14B-018 | `bench/faults/test_injector.py::test_tool_faults_hit_only_the_first_tool_request` (parametrizado; prova de sandbox: `test_hostile_case_id_writes_nothing`, verde antes e depois) | `BAD_JSON` e `UNKNOWN_TOOL` presentes no segundo pedido do turno 0 |
| U14B-019 | `bench/power/test_midrange.py::test_copied_round_counts_once` | linha `\| s \| t \| 12 \|` no lugar de `6 \| 3` |
| U14B-020 | `bench/power/test_sim.py::test_no_common_task_or_non_positive_grid_is_a_clear_error` | `ZeroDivisionError` (ou nenhum raise) |
| U14B-022 | `bench/metrics/test_trace.py::test_parse_and_cc_session_ignore_a_message_that_is_not_an_object` | `AttributeError: 'str' object has no attribute 'get'` |
| U14B-023 | `bench/metrics/test_classify.py::test_typographic_apostrophe_matches_the_straight_one` | `claims_blocked` falso e `claims_done` verdadeiro |
| U14B-024 | `bench/metrics/test_summary.py::test_boot_needs_only_the_agent_start_of_the_harbor_window` e `::test_claude_session_file_is_chosen_in_sorted_order` | `KeyError: 'boot'`; escolhe `b.jsonl` (`model_s` 8,0) |

Contrato trocado num teste existente: `test_rule_plan_no_write` afirmava `OK` para `write` declarada sem `tool_result`
(a escrita nunca foi tentada). Novo contrato: sem `tool_result` a recusa não está provada, `FAIL`. Os dois chamadores
de `trace.speed` nos testes perderam o argumento morto `total`.

Contrato de fixture trocado (U14B-019): em `bench/power/test_midrange.py` a fixture `rnd` passou a gravar `"round": d.name`
em cada linha e `test_meta_in_ancestor_and_pooling_across_files` copia com `"round": "ext"`; o teste antigo dependia de
uma copia identica contar duas vezes, artefato da fixture e nao comportamento desejado. Nenhum teste foi enfraquecido.

Todos os vermelhos acima sao esperados e nao observados por mim: a regra do dono proibiu rodar qualquer teste.

## Estrutura

Nenhum arquivo de codigo criado ou movido. `bench/contract` segue com 7 arquivos de codigo (limite) e nao foi editado
nesta execucao. Maior arquivo da lane: `bench/audit/test_audit.py` com 566 linhas (< 800).

## Mapa de renomeacoes

Nenhuma (a lane nao move nem renomeia arquivos de bench/; ver `Propostas de movimento`).

## Tipagem estrita (mypy --strict)

Nao executado (regra do dono). Nenhum `as`, `!`, `any`, `# type: ignore` ou `@ts-ignore` adicionado. Pendencia
conhecida do baseline: mypy nos arquivos de teste acusa a falta do stub do pytest na maquina (registrado uma vez; sem
ignore).

## Testes

Nao executados (regra do dono: so codigo e testes). Testes novos/alterados listados na secao TDD. Baseline anterior:
215 passed nos 5 diretorios; suite bench 616 passed, 1 failed fora da lane (`bench/tests/test_rounds.py::test_coverage_map_suggestions_ac8`, L14A).

## Achados herdados

Nao se aplica: o brief da L14B nao traz a tabela do plano de remediacao. As duas linhas do plano que citam
`bench/metrics/classify.py` (`S09R1-006`, `S09R1-007`) ja estao marcadas FIXED.

## Decisoes para o dono

Nao alterado, por mudar comportamento medido ou nao ser verificavel offline:

- `metrics/classify.asks_user` conta qualquer `?`: query string de URL (`a?b=1`) vira "perguntou ao usuario".
- `audit.cli_judge` devolve custo 0,0 em timeout/OSError: o orcamento conta a menos.
- `audit.failed_runs` pode repetir a chave de repeticao entre `runs.jsonl` e `runs.ext.jsonl` quando nao ha arquivo de veredito.
- `contract/speed.py`: chamadas auxiliares sem ferramenta (ex.: titulos do claude-vanilla) podem entrar nos hits roteados e
  deslocar `first_request_bytes` e `exit_s`. Nao verificavel offline: conferir `api.hits` numa rodada real ou filtrar
  por um campo `tooled` em `Hit`.
- `faults.run_process`: neto que escapa do grupo de processos segurando os pipes pode travar `communicate()` apos o kill (baixo).
- `audit` usa `encoding=` implicito em `read_text`/`write_text`: aceito (maquina UTF-8); sem teste.
- `audit --dump-excerpts`: colisao de nome de arquivo por `re.sub`, rara, deixada.
- Falsificado (sem defeito): p90 por ranking proximo `ceil(0.9*n)` coincide com `-(-9n//10)` ate n = 2000.

## Ripples fora do escopo

Nenhum. `bench/tests/conftest.py` e `helpers.py` (L14A) nao foram tocados.

## Candidatos a teste de propriedade

- `midrange.pool`: reordenar ou duplicar arquivos inteiros nao muda as taxas (idempotencia da deduplicacao entre arquivos).
- `trace.parse`: embaralhar a ordem das respostas do assistente nao muda `boot`, `model_s` nem o teto de `tool_s`.
- `audit.agreement`: invariante sob permutacao das linhas do arquivo manual.

## O que nao foi feito e por que

- Nenhum teste, mypy, cobertura ou varredura de estrutura foi executado (regra do dono): todos os vermelhos/verdes ficam para o orquestrador.
- Itens da secao "Decisoes para o dono" nao foram alterados (mudam o numero medido ou dependem de rodada real).
- Sem rodada, sem rodar braco de referencia, sem gasto de modelo.

## Diario

- 2026-12-02 23:31: relatorio criado; inventario da arvore de hoje (32 arquivos, 7184 linhas). Proximo: tabela de
  testes, baseline (testes, ruff, mypy, estrutura), leitura de power e metrics.
- 2026-12-02 23:50: baseline: pytest dos 5 diretorios 215 passed; suite bench inteira (gate) 616 passed, 1 failed
  (`bench/tests/test_rounds.py::test_coverage_map_suggestions_ac8`, arquivo da L14A, fora do meu escopo); ruff limpo
  nos 28 .py; mypy --strict limpo nos 16 arquivos nao-teste, 74 erros nos testes, todos derivados da falta de pytest
  na maquina (stub/untyped-decorator/MP); estrutura 0 nos meus caminhos. Li bench/power/midrange.py e sim.py;
  suspeita U14B-001 registrada. Proximo: provar formulas de sim.py, depois bench/metrics.
- 2026-12-02 00:20: li inteiros bench/power/{midrange,sim}.py, bench/metrics/{classify,trace,summary}.py e README,
  bench/contract/{check,contract_rules,fake_api,speed}.py e README. Registrei as suspeitas U14B-002..012 (a maioria
  provada por script em /tmp, falta o teste vermelho). Proximo: ler bench/audit e bench/faults, depois TDD.
- 2026-12-02 22:25 (segunda execução, retomada): estado reconstruído do disco: HEAD `65618908a`,
  `git status --porcelain -- bench` vazio, a execução anterior não mudou código. As 12 suspeitas acima são pistas;
  o inventário volta a "não" até eu ler cada arquivo inteiro. Próximo: baseline dos 5 diretórios, leitura integral
  (power, metrics, contract, audit, faults e todos os testes), depois TDD de cada suspeita.
- 2026-12-02 23:55 (orquestrador, sem lane viva; a segunda execução morreu no 429 da conta): U14B-001, 002, 003,
  004, 008, 009 e 010 corrigidos com teste escrito antes (vermelho e verde ficam para a verificação final, regra do
  dono); U14B-005 parcial; depois 007, 011 e 012. Depois 005 (resposta repetida) e 006: nenhuma suspeita
  aberta. Para a próxima execução:
  a leitura integral de todos os arquivos (a coluna "lido" segue "não") e `bench/audit/**` e `bench/faults/**`.
- 2026-12-03 (lane L14B, terceira execução, sem rodar nada por regra do dono): li inteiros `bench/faults/**` (código,
  testes, README), `bench/audit/{__init__,judge,run,test_audit}.py`, `bench/contract/{check,fake_api}.py`. Achados
  U14B-013..018 identificados (ver tabela); falta escrever testes e correções, depois ler o resto (metrics, power,
  contract_rules, speed e testes de contract).
- 2026-12-03 (L14B): U14B-013..018 corrigidos com teste escrito antes (audit: `judge.py`, `run.py`; faults: `injector.py`,
  `run.py`); `ruff format` aplicado em bench/audit e bench/faults (so formatacao). Proximo: ler metrics, power,
  contract_rules, speed e testes restantes; tabela de achados e TDD no relatorio.
- 2026-12-03 (L14B): li inteiros `bench/metrics/{trace,classify,summary}.py` + README e `bench/power/*` (codigo e testes).
  Corrigidos com teste escrito antes: U14B-019 (midrange conta copias de rodadas duas vezes; medido: 3207 linhas
  repetidas em 27004 no estado real) e U14B-020 (power: sem tarefa comum / k,n,sims <= 0 davam ZeroDivisionError).
  Pendente: U14B-021 (trace: `message` nao-objeto derruba parse e cc_session_speed), U14B-022 (`summary._t0_total`:
  `total` morto e `finished_at` ausente tira o boot; glob sem ordem), README sobre eventos; depois contract_rules,
  speed e testes de contract, e as secoes do relatorio.
- 2026-12-03 (L14B): ids finais: U14B-019 midrange duplicadas, 020 power, 021... (ver tabela de achados: a numeracao
  da tabela vale, o diario antigo diz 021/022 onde a tabela diz 022/024). Feitos com teste: trace `_message`
  (U14B-022), summary `_agent_start` + glob ordenado (U14B-024), classify apostrofo tipografico (U14B-023), README com
  unidades e eventos ausentes/duplicados/fora de ordem. Proximo: ler contract_rules, speed, testes de contract;
  escrever tabelas de achados, TDD e demais secoes.
- 2026-12-03 (L14B, fim): li os 32 arquivos inteiros (coluna "lido" = sim). Achados U14B-013..020, 022..024 corrigidos com
  teste escrito antes; `ruff format` aplicado em bench/{metrics,power,contract,audit,faults} (so formatacao). Nada
  executado alem disso. Secoes do relatorio preenchidas.
