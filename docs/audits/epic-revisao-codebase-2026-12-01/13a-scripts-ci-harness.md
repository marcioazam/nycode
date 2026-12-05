# Lane L13A: scripts/ci e scripts/harness (sem scripts/harness/repo)

Prefixo dos achados: U13A. Base inicial do relatório: HEAD `6fe7959d53c5272c92be9da2bb856ee4785732b5`; árvore efetivamente revisada no fim: HEAD `1f7e20468c934a752bdc8edfe2ace06eed3a0814` mais o diff local desta lane.
Escopo: `scripts/ci/**` e `scripts/harness/**` exceto `scripts/harness/repo/**` (fora de escopo: hooks vivos).

## Diário

- 2026-12-01 (início): relatório criado; `git status --porcelain scripts/ci scripts/harness` vazio na partida.
- 2026-12-05 (retomada): estado reconstruído do disco; worktree limpo nos caminhos próprios. Baseline focado: 174 passed + 6 subtests no pytest dos testes próprios; selftests shell de seams e merge-policy verdes. Lidos integralmente `run-static.sh`, `local.sh`, `changed-files.sh`, `install-tools.sh`, `run-security.sh`, `instruction_budget*`, `core_scope*`, `skill_lint*` e testes associados.
- 2026-12-05 (2): lidos integralmente criterio2, residuo, structure/structure_changed, boundaries, release, merge-policy, seams, cache-misses, gen-code-blocks e ui-gates, com testes e configs pequenas. Lockfiles gerados ficaram fora da leitura linha a linha por serem artefatos de dependência. Baselines limpos: ruff/check+format, shellcheck, shfmt e mypy strict no venv pinado = 0.
- 2026-12-05 (3): red TDD observado: 5 falhas pretendidas em 4 achados (fallback de um commit de changed-files, roots múltiplos de skill_lint, exclusão ampla de bench/suites e newline em ui-gates). Correções aplicadas; verde focado 41 passed.
- 2026-12-05 (4): achado de orçamento confirmado com red próprio (`0 != 1` sem rótulo depois de atualizar o baseline) e corrigido contra o baseline do commit-base; selftest de run-security ampliado para formas YAML flow, primeiro red e depois verde; quoting do comando tmux corrigido. Verificação final focada registrada abaixo.

## Inventário

Arquivos rastreados por `git ls-files` no escopo. "lido" = lido por inteiro nesta lane; lockfiles gerados são artefatos de dependência e ficaram como n/a. `scripts/harness/port-agents.py` e `structure-upstream.txt`, presentes no inventário inicial obsoleto, não existem mais na árvore revisada.

| arquivo | linhas | lido | achados |
|---|---:|---|---|
| scripts/ci/changed-files.sh | 30 | sim | U13A-001 |
| scripts/ci/install-tools.sh | 51 | sim | nenhum |
| scripts/ci/instruction_budget.baseline.json (dados) | 28 | sim | nenhum |
| scripts/ci/instruction_budget.py | 265 | sim | U13A-005 |
| scripts/ci/lint/boundaries/layer_boundaries.py | 318 | sim | nenhum |
| scripts/ci/lint/boundaries/test_layer_boundaries.py | 110 | sim | nenhum |
| scripts/ci/lint/core_scope.py | 165 | sim | nenhum |
| scripts/ci/lint/criterio2/criterio2-allow.txt (dados) | 36 | sim | nenhum |
| scripts/ci/lint/criterio2/criterio2.py | 228 | sim | nenhum |
| scripts/ci/lint/criterio2/test_criterio2.py | 222 | sim | nenhum |
| scripts/ci/lint/residuo/residuo-allow.txt (dados) | 107 | sim | nenhum |
| scripts/ci/lint/residuo/residuo.py | 269 | sim | nenhum |
| scripts/ci/lint/residuo/test_residuo.py | 268 | sim | nenhum |
| scripts/ci/lint/skill_lint.py | 142 | sim | U13A-004 |
| scripts/ci/lint/structure/structure.py | 289 | sim | nenhum |
| scripts/ci/lint/structure/test_structure.py | 247 | sim | nenhum |
| scripts/ci/lint/structure_changed.py | 172 | sim | U13A-002 |
| scripts/ci/lint/test_changed_files.py | 170 | sim | teste de U13A-001 |
| scripts/ci/lint/test_core_scope.py | 283 | sim | nenhum |
| scripts/ci/lint/test_skill_lint.py | 300 | sim | testes de U13A-002/U13A-004 |
| scripts/ci/local.sh | 96 | sim | nenhum |
| scripts/ci/markdownlint.jsonc (config) | 27 | sim | nenhum |
| scripts/ci/markdownlint/package-lock.json (lock gerado) | 1411 | n/a | |
| scripts/ci/markdownlint/package.json (config) | 11 | sim | nenhum |
| scripts/ci/merge-policy/merge-policy.sh | 48 | sim | nenhum |
| scripts/ci/merge-policy/test_merge_policy.sh | 63 | sim | nenhum |
| scripts/ci/osv-scanner.toml (config) | 3 | sim | nenhum |
| scripts/ci/release/binary_headers.py | 178 | sim | nenhum |
| scripts/ci/release/release_changelog_diff.py | 167 | sim | nenhum |
| scripts/ci/release/test_binary_headers.py | 128 | sim | nenhum |
| scripts/ci/release/test_release_changelog_diff.py | 223 | sim | nenhum |
| scripts/ci/requirements-ci.in (dados) | 12 | sim | nenhum |
| scripts/ci/requirements-ci.txt (lock gerado) | 950 | n/a | |
| scripts/ci/run-security.sh | 203 | sim | U13A-006 |
| scripts/ci/run-static.sh | 340 | sim | nenhum |
| scripts/ci/seams/check-seams.sh | 63 | sim | nenhum |
| scripts/ci/seams/seam-files.sh | 10 | sim | nenhum |
| scripts/ci/seams/test_check_seams.sh | 48 | sim | nenhum |
| scripts/ci/seams/test_seam_files.sh | 23 | sim | nenhum |
| scripts/ci/stryker/package-lock.json (lock gerado) | 3811 | n/a | |
| scripts/ci/stryker/package.json (config) | 13 | sim | nenhum |
| scripts/ci/stryker/stryker.config.json (config) | 16 | sim | nenhum |
| scripts/ci/stryker/vitest.stryker.config.ts | 21 | sim | nenhum |
| scripts/ci/test_instruction_budget.py | 164 | sim | testes de U13A-005 |
| scripts/harness/cache-misses.sh | 41 | sim | nenhum |
| scripts/harness/gen-code-blocks-languages.py | 109 | sim | nenhum |
| scripts/harness/test_cache_misses.py | 144 | sim | nenhum |
| scripts/harness/test_gen_code_blocks_languages.py | 103 | sim | nenhum |
| scripts/harness/ui-gates/README.md (doc) | 56 | sim | U13A-008 |
| scripts/harness/ui-gates/lib.sh | 83 | sim | U13A-003, U13A-008 |
| scripts/harness/ui-gates/nycode-ui-final-gate.sh | 68 | sim | nenhum |
| scripts/harness/ui-gates/terminal-sota/e2e.sh | 204 | sim | U13A-007 |
| scripts/harness/ui-gates/terminal-sota/gate.sh | 62 | sim | U13A-008 |
| scripts/harness/ui-gates/test_nycode_ui_final_gate.py | 123 | sim | testes de U13A-003/U13A-007 |

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| U13A-001 | medium | `scripts/ci/changed-files.sh:13-21` | Num repositório de um commit, o fallback concatenava a saída do `git rev-parse HEAD~1` malsucedido com o id da árvore vazia e `git log` saía 128 (`fatal: ambiguous argument 'HEAD~1\n4b825...'`). | `--verify --quiet` para `HEAD~1`; quando a base é a árvore vazia (não commit), a procura da imagem upstream usa só `HEAD`. Teste de repositório com um commit. | corrigido |
| U13A-002 | medium | `scripts/ci/lint/structure_changed.py:26-28,121-129` | `EXCLUDED_PREFIXES=("bench/suites/",)` isentava até arquivos soltos de código. O comentário de `run-static.sh:80-82` só isenta payloads `repo/`, `hidden/`, `oracle/`; red: `bench/suites/loose.py` com 801 linhas produzia `[]`. | Exclusão passou a exigir `bench/suites/<suite>/<task>/<repo\|hidden\|oracle>/...`; arquivos soltos voltaram ao limite. | corrigido |
| U13A-003 | low | `scripts/harness/ui-gates/lib.sh:47-49` | O gate de UI lia `git ls-files` em linhas; um arquivo `scripts/harness/bad\nname.py` com 801 linhas não era detectado (rc 0 no red). | `git ls-files -z` alimentando `structure_changed.py -z`, o mesmo contrato NUL de `run-static.sh`. | corrigido |
| U13A-004 | low | `scripts/ci/lint/skill_lint.py:120-138` | Com vários `SKILLS_DIR`, uma raiz existente vazia ou uma raiz ausente passava se outra raiz tivesse uma skill válida, contradizendo o docstring; red: dois casos retornaram 0. | Validação por raiz: ausente falha sem `--allow-missing`; diretório existente sem `SKILL.md` sempre falha. | corrigido |
| U13A-005 | high | `scripts/ci/instruction_budget.py:83-218` | O gate comparava com o baseline já editado no PR. Red: depois de crescer as instruções e rodar `update`, `tokens: 376 (baseline 376, delta +0)` retornou 0 sem `budget-increase`; o rótulo era inútil. | O teto passa a ser o baseline do commit-base em PR/BASE_SHA; baseline aumentado sem crescimento medido falha; JSON valida total=soma e tipos; push/merge_group aceitam o baseline já aprovado porque não carregam rótulos. | corrigido; depende do ripple 1 |
| U13A-006 | high | `scripts/ci/run-security.sh:30-33,50` | As regexes ancoradas em início de linha perdiam formas YAML válidas: `- { uses: actions/checkout@v4 }`, `on: [pull_request_target]` e `on: workflow_run`. Red do selftest: as três formas não detectadas. | `uses:` e os gatilhos proibidos são reconhecidos como chaves/tokens em qualquer posição; pin SHA aceita delimitadores de flow mapping. Selftest ampliado, inclusive pinned flow sem espaço antes de `}`. | corrigido |
| U13A-007 | low | `scripts/harness/ui-gates/terminal-sota/e2e.sh:76-82` | O comando passado ao tmux interpolava `$CLI` e `$MODEL` sem escape; um checkout cujo caminho tenha espaço quebrava o comando antes do passo 0. | Caminhos, CLI e modelo são serializados com `printf '%q'` antes de entrar na string executada pelo shell do tmux. | corrigido |
| U13A-008 | low | `scripts/harness/ui-gates/README.md:40`, `lib.sh:25`, `terminal-sota/gate.sh:46,59` | Documentação e mensagens diziam que a árvore era provada só por `git status` e que faltas de UI eram "esperado: falta F7"; F7 já desembarcou e a prova real é `tree_digest`. | README e mensagens descrevem a falha real; parágrafo histórico obsoleto removido. | corrigido |

Nenhum suspeito restou aberto. Nenhuma assertion existente foi removida ou enfraquecida.

## TDD

- U13A-001/002/003/004, red combinado focado: `5 failed, 36 passed`. Falhas pretendidas: rc 128 com `fatal: ambiguous argument 'HEAD~1\n4b825...'`; `[] != ['bench/suites/loose.py: 801 lines > 800']`; `assert 0 == 1` no gate de estrutura com newline; dois `0 != 1` de roots de skill. Verde depois das correções: `41 passed in 0.23s`.
- U13A-005, red: `1 failed, 11 passed`; `AssertionError: 0 != 1` em `test_updated_baseline_does_not_bypass_the_label_gate`, com saída `tokens: 376 (baseline 376, delta +0)`. Verde: `14 passed in 0.04s` (depois da cobertura adicional do achado, o arquivo ficou com 15 testes dentro da suíte total).
- U13A-006, red 1: `selftest: flow-list pull_request_target not detected` e `selftest: scalar workflow_run not detected`, rc 1. Red 2: `selftest: flow-mapping unpinned action not detected`, rc 1. Red 3: `selftest: flow-mapping pinned action rejected`, rc 1. Verde final: `selftest: ok`, rc 0.
- U13A-007, red: `1 failed, 5 passed`; `assert 'printf -v cli_q' in text` falhou. Verde: `6 passed in 0.10s`. O teste é um guarda estático porque o e2e real exige build, tmux e credenciais; a construção `%q` foi revisada no código.
- U13A-008: documentação/mensagens; sem TDD por não alterar comportamento executável.

## Estrutura

Antes: não houve corrida estrutural separada antes do primeiro edit nesta retomada; o inventário inicial tinha todos os arquivos abaixo de 800 linhas e os diretórios próprios dentro de 7 arquivos por contagem. Depois: `structure.py --project-root . --json` saiu 1 por violações pré-existentes fora da lane (apps/packages), mas `structure-summary.py --list | grep -E 'scripts/(ci|harness)'` não imprimiu nada: 0 violações próprias. Não houve split nem rename.

Fragmentos de path: `check-path-fragments.py scripts/ci scripts/harness` imprimiu apenas `STALE scripts/ci/lint/test_skill_lint.py:217: scripts/ci/lint/structure-upstream.txt`. É proposital: o teste `test_the_upstream_exemption_list_is_gone` afirma que esse arquivo histórico não existe.

## Mapa de renomeações

Nenhum.

## Tipagem estrita e lint

Antes (venv pinado de `requirements-ci.txt`): ruff check 0, ruff format 0, shellcheck 0, shfmt 0, mypy strict 0 em 24 arquivos Python próprios. Uma primeira corrida com o `mypy` do `~/.local/bin` falhou só por ambiente (pytest/types-PyYAML fora daquele venv); a corrida configurada usa o venv pinado e passou.

Depois:

- `ruff check --isolated --no-cache`: exit 0, `All checks passed!` em 24 arquivos.
- `ruff format --isolated --check --no-cache`: exit 0, `24 files already formatted`.
- `mypy --strict --explicit-package-bases --follow-imports=silent` por arquivo com `MYPYPATH`: exit 0 em 24/24.
- `shellcheck -x`: exit 0 em todos os `.sh` próprios.
- `shfmt -i 2 -d`: exit 0 em todos os `.sh` próprios.
- `git diff --check` nos arquivos da lane: exit 0.

## Testes

Antes: `174 passed, 6 subtests passed` no pytest focado; `test_check_seams.sh`, `test_seam_files.sh` e `test_merge_policy.sh` verdes.

Depois: `184 passed, 6 subtests passed in 0.88s` no mesmo conjunto ampliado. Shell: os três selftests de seams/merge-policy verdes e `run-security.sh --selftest` verde (`selftest: ok`).

Cobertura focada dos Python de produção alterados, medida com coverage no venv pinado (`51 passed` na corrida de cobertura):

- `scripts/ci/instruction_budget.py`: 90% linhas.
- `scripts/ci/lint/skill_lint.py`: 95% linhas.
- `scripts/ci/lint/structure_changed.py`: 95% linhas.

`node --test`: não aplicável; não há `*.test.mjs/cjs/js/ts` no escopo. O único TypeScript é `scripts/ci/stryker/vitest.stryker.config.ts`, configuração copiada pelo modo `mutation-ts` e não executável como teste.

## Achados herdados

| id | marca no plano | veredito | evidência |
|---|---|---|---|
| S09R1-011 | `[FIXED 9b3008773]` medium | corrigido de fato | `tree_digest` inclui diffs binários e conteúdo de não rastreados (`lib.sh:63-82`); testes provam digest diferente com status igual em tracked sujo e untracked sujo. |
| s09-004 | `[FIXED 9b3008773]` medium | corrigido de fato | `changed-files.sh` emite NUL; testes de filename com newline e do bloco de seleção de run-static passam (`test_changed_files.py:86-153`). |
| S09R0-8 | `[FIXED a1f0edad2]` low | corrigido de fato | criterio2/residuo separam path por NUL e têm testes parametrizados rg/git para `evil:foo.ts`. |
| S09R1-009 | `[FIXED a1f0edad2]` low | corrigido de fato | `rg_allow_empty` aceita rc 1 e propaga rc operacional (`cache-misses.sh:8-12`); testes de diretório vazio e erro rc 2 passam. |
| s09-006 | `[FIXED a1f0edad2]` low | corrigido de fato | `run-static.sh:244-248` remove cada scratch de mutmut depois de `mutate_file` e limpa `MUTATION_SCRATCH`. |

## Ripples fora do escopo

1. `.github/workflows/instruction-budget.yml` | texto antigo exato:

   ```yaml
        with:
          persist-credentials: false
      # Fails when always-loaded instructions grow past the baseline, unless the PR carries `budget-increase`.
   ```

   texto novo exato:

   ```yaml
        with:
          fetch-depth: 0
          persist-credentials: false
      # Fails when always-loaded instructions grow past the baseline, unless the PR carries `budget-increase`.
   ```

   Motivo: U13A-005 precisa ler `git show <pull_request.base.sha>:scripts/ci/instruction_budget.baseline.json`; o checkout atual é shallow (`fetch-depth` padrão 1), então o commit-base não está garantido localmente.

## Candidatos a teste de propriedade

`fast-check` não se aplica aos Python/shell do escopo e não há Hypothesis pinado em `requirements-ci.in`; nenhuma dependência foi adicionada. Candidatos caso uma propriedade seja decidida em outra lane/épico: parsers das allowlists de criterio2/residuo, `changed_lines` de `release_changelog_diff.py` e precedência de `build_catalog` de `gen-code-blocks-languages.py`.

## O que não foi feito e por quê

- `run-static.sh` inteiro, `run-security.sh` inteiro, mutation/mutation-ts, build e e2e tmux não foram executados: o brief proibiu o gate inteiro e/ou são corridas pesadas com Docker, rede, build e credenciais. Foram executados os linters individuais e selftests autorizados.
- Os lockfiles gerados (`requirements-ci.txt`, dois `package-lock.json`) não foram lidos linha por linha; são artefatos de dependência gerados. Os manifests pequenos e `requirements-ci.in` foram lidos.
- `scripts/harness/trajetorias.py` e `scripts/harness/test_trajetorias.py` apareceram como untracked durante a lane, depois do inventário, escritos por outra sessão; não foram tocados nem revistos para não apropriar trabalho alheio. Eles não entram no pytest final acima porque a lista de arquivos foi explícita.
- Cobertura de shell não foi medida: não há instrumentation de shell neste harness; os shell selftests relevantes passaram.
