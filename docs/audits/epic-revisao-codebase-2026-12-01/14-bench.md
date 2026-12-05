# L14 — bench (exceto bench/suites)

Lane L14 do épico de revisão. Caminhos próprios: `bench/**` menos `bench/suites/**`. Prefixo dos achados: U14.
Base: `6fe7959d53c5272c92be9da2bb856ee4785732b5` (worktree `epic/codebase-review-2026-12-01`).

## Comandos de checagem (equivalentes Python/shell, de `scripts/ci/run-static.sh`)

Todos da raiz, offline, com HOME descartável:

- Testes: `env -i PATH="$PATH" HOME="$(mktemp -d)" TMPDIR=/tmp LANG=C LC_ALL=C TZ=UTC GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null python3 -m pytest bench -q -p no:cacheprovider --ignore=bench/suites`
- Testes de shell: `bash bench/tools/test_tools.sh`
- `ruff check --isolated --no-cache -- <py>`; `ruff format --isolated --check --no-cache -- <py>`
- `MYPYPATH=$(dirname f) mypy --strict --explicit-package-bases --follow-imports=silent -- <f>` (por arquivo, como `mypy_changed`)
- `shellcheck -x -- <sh>`; `shfmt -i 2 -d -- <sh>`
- Estrutura: `python3 ~/.nycode/agent/bin/structure/structure.py --project-root . --json`, filtrado por `bench/`

## Inventário

(preenchido conforme a leitura; ver tabela abaixo)

| arquivo | linhas | lido | achados |
| --- | --- | --- | --- |

## bench/suites (classificação, não editado)

- `run-static.sh:71-75` define `FIXTURE_RE='^bench/suites/[^/]+/[^/]+/(repo|hidden|oracle)/'`: `repo/` (stub dado ao
  agente), `hidden/` (testes ocultos) e `oracle/` (solução) de cada caso são dados de tarefa, sem lint, tipagem,
  limite de estrutura nem cobertura; `check_oracles.py` os valida (no-op falha, oracle passa).
- Arquivos soltos de `bench/suites` (`check_oracles.py`, `conftest.py`, `test_check_oracles.py`, `README.md`) e os
  `case.json` são código/contrato: revisão em lane posterior.

## Achados

| id | sev | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |

## TDD

## Estrutura

- Antes: 1 achado sob `bench/`: `over-7-code-files:bench/suites/behavior/beh-long-checklist/repo/inventory:9`.

## Mapa de renomeações

## Tipagem estrita (mypy --strict)

## Testes

- Antes: pytest `465 passed in 92.79s`; `bench/tools/test_tools.sh` `falhas: 0`.

## Achados herdados

## Decisões para o dono

## Ripples fora do escopo

## Candidatos a teste de propriedade

## O que não foi feito e por quê

## Diário

- 2026-12-01: relatório criado; inventário (98 arquivos rastreados fora de suites), baseline de testes 465 passed,
  test_tools.sh 0 falhas; estrutura: só o achado de suites. Próximo: lint/mypy baseline e leitura de stats/gate.
