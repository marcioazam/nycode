# Auditoria de `scripts/` (2026-12-02)

Pedido do dono: analisar todos os scripts em `scripts/`, decidir o que fica e o que sai e melhorar o que fica
("SOTA"). Plano aprovado: `~/.nycode/agent/plans/2026-12-02-01a23898.md`. Base: `5845b49b6` (HEAD destacado), 137
arquivos rastreados, cerca de 22 mil linhas.

"SOTA" aqui é um alvo observável: nenhum script morto, nenhum check que passa sem checar nada, nenhum defeito
conhecido de perda de dados, e todo shell e Python próprio limpo nos linters que o repositório já fixa
(`shellcheck`, `shfmt -i 2`, `ruff`, `mypy --strict`).

## Progresso

- [x] 1. Registro da auditoria
- [x] 2. Remover scripts mortos de origem upstream
- [x] 3. Remover `port-agents.py` e seu teste
- [x] 4. Falha na lista de arquivos bloqueia o gate
- [x] 5. Ligar `check-seams` e testes shell ao gate
- [x] 6. Ajustes em `local.sh` e `core_scope.py`
- [x] 7. `check-leaks.sh` com `pipefail` e sem exclusão morta
- [x] 8. `--force` de `package-artifacts` sem perda de dados
- [x] 9. `session-transcripts.ts` acha sessões atuais
- [x] 10. Bundle aborta sem fluxos OAuth detectados
- [x] 11. Lint do shell e Python próprios
- [x] 12. Gate final
- [x] 13. Revisão do plano executado

## Decisões

- D1. Removidos 3 scripts de origem upstream sem chamador: `preview-packages.mjs` e seu teste (o workflow
  `preview-packages.yml` foi removido no fork; `docs/fork/2026-11-20-fork-do-pi.md:73` já dizia "sem uso"),
  `update-source-imports-to-ts.sh` (migração única já aplicada; `check-ts-relative-imports.mjs` impede a volta),
  e `repro-5893-wsl-bash.mjs` (repro de uma issue do upstream). `stats.ts` estava na lista e ficou (D10).
- D2. Removidos `edit-tool-stats.mjs` e `read-tool-stats.mjs` (1.339 linhas): sem chamador, sem teste, e o filtro
  automático aponta para `~/.nycode/agent/extensions/edit.ts`, que não existe. Alternativa rejeitada: fundir os dois
  num módulo comum, o que seria refatorar código upstream sem uso.
- D3. Removidos `harness/port-agents.py` e `test_port_agents.py`: o script sobrescreve
  `packages/coding-agent/resources/agents/*.md`, que são mantidos à mão, e descarta `omitClaudeMd`. Supera o trecho
  da D-53 que o mantinha no repositório.
- D4. Todo o resto fica.
- D5. `scripts/fork/{all,post,post2}.sh`, `rename.py` e `update-lock.mjs` não são tocados: entram no hash
  `Rename-Pipeline` (`scripts/fork/image.sh`) e `test_reproduction.sh` prova que reproduzem `f523ebd25`.
- D6. Scripts de origem upstream só recebem correção de defeito real, sem refatoração (08 seção 7, regra 2), para
  não aumentar conflito nas syncs.
- D8. `--force` de `package-artifacts.mjs` usa uma lista fechada, mais estrita que o plano ("só apaga um
  conjunto de artefatos"): só substitui um diretório cujas entradas de topo sejam as que este script e
  `local-release.mjs` gravam (`manifest.json`, `tarballs`, `bun`, `node`, `bun-install`, `binary-build`) ou
  arquivos `nycode-*.tar.gz|zip`. Exigir `manifest.json` deixaria de fora uma execução interrompida (só
  `tarballs/`); a lista cobre os dois casos e recusa qualquer diretório alheio, como `~/Documents`.
- D9. `session-transcripts.ts` ordena as sessões pelo nome do arquivo (que começa com o timestamp), não pelo
  caminho completo: as sessões vêm de vários diretórios (com hash, legado, achadas pelo cabeçalho) e a ordem antiga
  era cronológica.
- D10. `stats.ts` fica. O plano o removia (base `5845b49b6`: sem teste, só o diretório legado `--slug--`), mas
  a `origin/main` o atualizou no #484 (soma o uso das entradas `compaction` e `usage`) e criou
  `scripts/session-core/stats.test.ts`. Remover código que o dono acabou de manter e testar é decisão dele; o defeito do
  diretório legado foi corrigido em 2026-12-03: `stats.ts` usa o `findMatchingSessionFiles` do `cost.ts`
  (diretório com hash, legado e cabeçalho `cwd`), com teste em `scripts/session-core/stats.test.ts`.
- D7. As decisões D1 a D3 foram tomadas sem pergunta (regra do dono: decidir e registrar) e aprovadas com o plano.

### Regra de sync para os arquivos upstream removidos

Seis arquivos removidos vêm do upstream: `scripts/preview-packages.mjs`, `scripts/preview-packages.test.mjs`,
`scripts/update-source-imports-to-ts.sh`, `scripts/repro-5893-wsl-bash.mjs`,
`scripts/edit-tool-stats.mjs` e `scripts/read-tool-stats.mjs`. Se o upstream alterar um deles, a
fusão da sync dá conflito modify/delete: resolve-se com `git rm <arquivo>`. `scripts/fork/post.sh:7` continua a
citar `preview-packages.test.mjs` de propósito, porque roda na árvore do upstream.

## Veredito por arquivo

Legenda: FICA, SAI, FICA+ (fica e recebe correção neste trabalho).

### Raiz de `scripts/`

| Arquivo | Veredito | Evidência |
|---|---|---|
| `agent-treeshake-smoke-entry.ts`, `browser-smoke-entry.ts`, `durable-browser-smoke-entry.ts` | FICA | entradas de `check-browser-smoke.mjs` |
| `auto-nycode.sh` | FICA | wrapper de desenvolvimento, ligado por symlink manual |
| `biome-check.mjs`, `biome/model-type-comparison.grit` | FICA | `npm run check`; plugin em `biome.json` |
| `build-binaries.sh`, `build-binaries.test.mjs` | FICA | `publish.yml`, `local-release.mjs` |
| `build-coding-agent-bundle.mjs` | FICA+ | `packages/coding-agent/package.json`; verificação de OAuth passava com zero ocorrências |
| `check-browser-smoke.mjs`, `check-entry-graphs.mjs`, `check-pinned-deps.mjs` (+teste), `check-runtime-deps.mjs` (+teste), `check-ts-relative-imports.mjs` | FICA | `npm run check` |
| `check-leaks.sh`, `fixtures/leak/clean.txt` | FICA+ | pre-commit e `run-security.sh`; sem `pipefail`, exclusão morta |
| `check-lockfile-commit.mjs` (+teste) | FICA | pre-commit |
| `check-model-catalog-compat.mjs`, `model-catalog-minimum-version.mjs`, `model-catalog-protocol.ts` (+teste) | FICA | gate manual de release do catálogo |
| `check-package-install.mjs` | FICA | `release.mjs` |
| `check-refs.py`, `refs-allow.txt`, `test_check_refs.py` | FICA | `run-static.sh` |
| `check-released-changelogs.mjs` (+teste) | FICA | `ci.yml` |
| `coding-agent-smoke.mjs` (+teste) | FICA | `local-release.mjs`, `check-package-install.mjs` |
| `cost.ts`, `cost.test.ts` | FICA+ | exporta o localizador de sessões para `session-transcripts.ts` |
| `create-source-archive.sh` | FICA | `publish.yml` |
| `diff-model-catalog.mjs`, `generate-thinking-capabilities.mjs` | FICA | `npm run diff:model-catalog` |
| `edit-tool-stats.mjs`, `read-tool-stats.mjs` | SAI | D2 |
| `generate-coding-agent-install-lock.mjs` | FICA | `npm run check` |
| `local-package-install.mjs` (+teste), `local-release.mjs`, `pack-packages.mjs`, `use-local-packages.mjs`, `package-artifact-cli.test.mjs` | FICA | caminho de release local |
| `npm-audit.mjs`, `npm-command.mjs` | FICA | `npm-audit.yml`; helper de quatro scripts |
| `package-artifacts.mjs` (+teste) | FICA+ | `--force` apagava qualquer diretório fora do repositório |
| `package-files.mjs` (+teste), `package-workspaces.mjs`, `release-packages.mjs` (+teste) | FICA | build e release dos pacotes |
| `preview-packages.mjs`, `preview-packages.test.mjs` | SAI | D1 |
| `profile-coding-agent-node.mjs` (+teste) | FICA | `npm run profile:tui`, `profile:rpc` |
| `release.mjs` (+teste), `release-notes.mjs` (+teste), `sync-versions.js` (+teste) | FICA | `npm run release:*`, `version:*`, `publish.yml` |
| `repro-5893-wsl-bash.mjs` | SAI | D1 |
| `run-static.test.mjs` | FICA+ | teste de `run-static.sh`; ganha o caso de base inalcançável |
| `session-context-stats.mjs` (+teste), `tool-stats.ts` (+teste) | FICA | têm teste e leem o formato atual |
| `session-transcripts.ts` (+teste) | FICA+ | montava só o diretório legado de sessões |
| `smoke-test-codemode-binary.mjs` | FICA | `publish.yml` |
| `stats.ts` | FICA | D10: a `main` o atualizou no #484 e criou `stats.test.ts` |
| `test_emoji_spans.py` | FICA | pytest de `run-static.sh`; testa `apps/p2/voice-server/emoji_spans.py` |
| `update-source-imports-to-ts.sh` | SAI | D1 |

### `scripts/ci/`

| Arquivo | Veredito | Evidência |
|---|---|---|
| `changed-files.sh`, `lint/test_changed_files.py` | FICA | lista de arquivos de todo check "changed" |
| `install-tools.sh`, `requirements-ci.in`, `requirements-ci.txt` | FICA | `ci-static.yml`, `ci-security.yml`, `local.sh`; tudo com versão e hash |
| `instruction_budget.py`, `instruction_budget.baseline.json`, `test_instruction_budget.py` | FICA | `instruction-budget.yml` |
| `lint/core_scope.py`, `lint/test_core_scope.py` | FICA+ | parâmetro `pending` nunca passado |
| `lint/criterio2/*`, `lint/residuo/*` | FICA | `run-static.sh` |
| `lint/skill_lint.py`, `lint/test_skill_lint.py` | FICA | `run-static.sh` |
| `lint/structure/*`, `lint/structure_changed.py`, `lint/structure-upstream.txt` | FICA | limite de 800 linhas e 7 arquivos |
| `local.sh` | FICA+ | validava as opções depois de baixar as ferramentas |
| `markdownlint.jsonc`, `markdownlint/package.json`, `markdownlint/package-lock.json` | FICA | `run-static.sh` |
| `merge-policy/merge-policy.sh`, `merge-policy/test_merge_policy.sh` | FICA+ | `merge-policy.yml`; o teste não tinha chamador |
| `osv-scanner.toml` | FICA | `run-security.sh`, `npm-audit.yml` |
| `release/release_changelog_diff.py` (+teste) | FICA | `ci.yml` |
| `run-security.sh` | FICA | gate obrigatório |
| `run-static.sh` | FICA+ | falha de `changed-files.sh` era ignorada; `check-seams` e testes shell sem chamador |
| `seams/check-seams.sh`, `seams/seam-files.sh`, `seams/test_check_seams.sh`, `seams/test_seam_files.sh` | FICA+ | `check-seams.sh` e os testes não tinham chamador |

### `scripts/fork/`

| Arquivo | Veredito | Evidência |
|---|---|---|
| `all.sh`, `biome.sh`, `post.sh`, `post2.sh`, `rename.py`, `update-lock.mjs` | FICA, intocado | D5 |
| `image.sh`, `test_reproduction.sh`, `tests/test_image.py`, `tests/test_rename.py` | FICA | sync com o upstream (08) |
| `seams.txt` | FICA | lido por `scripts/ci/seams/` |

### `scripts/harness/`

| Arquivo | Veredito | Evidência |
|---|---|---|
| `cache-misses.sh`, `test_cache_misses.py` | FICA | D-53; tem teste |
| `gen-code-blocks-languages.py` (+teste) | FICA | gerador de `code-blocks/languages.ts` |
| `port-agents.py`, `test_port_agents.py` | SAI | D3 |
| `ui-gates/README.md`, `ui-gates/lib.sh`, `ui-gates/nycode-ui-final-gate.sh`, `ui-gates/test_nycode_ui_final_gate.py`, `ui-gates/terminal-sota/e2e.sh`, `ui-gates/terminal-sota/gate.sh` | FICA | gate manual de UI; `terminal-design.md` cita `gate.sh` |

`scripts/harness/repo/` não está rastreado (trabalho de outra sessão) e ficou fora.

## Achados reportados, não corrigidos

- Pins de ferramentas (`install-tools.sh`, `requirements-ci.txt`, `.pre-commit-config.yaml`): todos fixos por
  versão e hash; não foi conferido se há versão mais nova.
- `scripts/ci/mutmut-baseline.json` não existe: o bloqueio por mutação nunca dispara
  (`07-ci-qualidade-seguranca.md:366`).
- `structure-upstream.txt`: 66 das 68 linhas parecem inertes pela ordem do filtro em `structure_changed.py:144`
  (hipótese, não testada).
- Duplicação entre `criterio2.py` e `residuo.py` (cerca de 100 linhas) e entre `check-pinned-deps.mjs` e
  `check-ts-relative-imports.mjs`.
- `.claude/settings.json` não rastreado: o hook `git_guard.py` só vale neste checkout.
- Sem teste: `generate-coding-agent-install-lock.mjs`, `build-coding-agent-bundle.mjs`, `check-entry-graphs.mjs`,
  `smoke-test-codemode-binary.mjs`.
- `stats.ts` monta só o diretório legado `--slug--` e não acha as sessões atuais (D10); a correção seria usar
  `findMatchingSessionFiles` de `cost.ts`, como em `session-transcripts.ts`.
- Scripts novos da `origin/main` que a auditoria não cobriu (a base era `5845b49b6`): `check-empty-catch.mjs`,
  `context-cost-stats.ts`, `ci/lint/boundaries/`, `ci/release/binary_headers.py`, `ci/stryker/`,
  `nycode-no-env.test.mjs`, `pre-commit-stdin.test.mjs`, `harness/repo/`.
- `release-notes.mjs:109-112` aceita a flag seguinte como valor; `:32` usa a tag `v0.74.0` do upstream como padrão.
- `check-model-catalog-compat.mjs` não é chamado por nenhum workflow.

## Surpresas

- `check-seams.sh --strict` falhava (18 de 25) desde o PR #412, que dividiu `interactive-mode.ts` em `mode/*` e
  `mode-actions/*`: os marcadores K10, K17, K19, K20, K22 e K23 foram junto, mas `seams.txt` continuou apontando
  para o arquivo antigo. K11 saiu de `extensions/hooks/index.ts` de propósito no #428 (o `guard.py` foi removido).
  Ninguém percebeu porque o check não tinha chamador. Correção: só as listas de arquivos de `seams.txt` (dado da
  CI, fora do hash `Rename-Pipeline`); agora `seams 25/25`, e o check roda em `run-static.sh`.
- O vermelho de `session-transcripts.test.ts` precisou de `npm run build`: os quatro testes do arquivo falhavam
  antes por `dist/` desatualizado (`parseOtelHeaders` ausente em `@nycode/telemetry`), não pelo defeito.
- O inventário de lint (tarefa 11) achou só um problema: `auto-nycode.sh` com tabs (corrigido com
  `shfmt -i 2 -w`). `shellcheck`, `ruff` e `mypy --strict` passaram nos 18 shell e 23 Python próprios.
- `printf | grep -Eq` em `check-leaks.sh` virou here-string: com `pipefail`, o SIGPIPE do `grep -q` podia
  fazer uma exceção de `.leak-allow` deixar de valer.
- O `rg` de referências a `port-agents` acha `packages/coding-agent/test/harness/hooks/fixtures/PostToolUse-Agent.json:512`:
  é um payload de hook gravado, que cita outro script (`~/.pi/.../port-agents.py`), e fica como dado de teste.
- Prova de vermelho executada com a correção revertida (cópia do arquivo de `HEAD`, depois restaurada): tarefa 4,
  `run-static.test.mjs` "fails when the changed-file list cannot be computed" falha com `changed files: 0`;
  tarefa 8, `package-artifacts.test.mjs` falha com `Missing expected exception` (a pasta alheia seria apagada);
  tarefa 9, "finds sessions in the hashed session directory" falha com `No sessions found`. Com as correções: 4/4
  e 10/10.
- `skill_lint.py` mantém `--allow-missing` (tem teste próprio); só o gate deixou de passar a flag.

## Resultado

Entrega: branch a partir de `origin/main` (`ca986040f`) com este diff, e PR aberto. Por ordem do dono
(2026-12-02: "nao executar CI, nem gates nem merge, trabalho finaliza com abertura de PR"), o gate final sobre a
árvore integrada não rodou. Também não rodaram a CI remota, o `bench-pr` e o `diff-cover`. Só roda o hook de
pre-commit do repositório (obrigatório).

Checks que rodaram durante o trabalho (base antiga `5845b49b6`, antes da integração):

- `pytest scripts`: 199 passaram (`/tmp/gate-pytest-scripts.log`).
- `check-leaks.sh --selftest`: PASS.
- `npm run build`: sem erro.
- `check:browser-smoke` e os passos de `npm run check` anteriores ao `tsc`: sem erro.
- `node --test` de `package-artifacts`, `package-artifact-cli`, `local-package-install`, `run-static`,
  `session-transcripts` e `cost`: verdes. O vermelho com a correção revertida está em `/tmp/red-green-4-8.log` e
  `/tmp/red-green-d9.log`.
- No `run-static.sh`, ambiente da CI:
  - seams `--strict` 25/25;
  - self-tests de seams, seam-files e merge-policy;
  - skill-lint sem `--allow-missing`;
  - ruff, structure, core-scope, criterio2 e bench oracles;
  - `residuo` com 0 problemas de lista.
- Lint da tarefa 11 (`/tmp/lint-scripts.log`, 18 shell e 23 Python próprios): shellcheck, `shfmt -i 2 -d`, ruff e
  `mypy --strict`, todos com rc=0. markdownlint dos 3 docs: rc=0.

Vermelhos vistos na base antiga, fora deste diff:

- `tsc` (58 erros) e `session-context-stats.test.mjs`: testes com ids de modelo retirados do catálogo.
  - A `origin/main` já corrigiu isso no #479 e no #481. A base local estava 37 commits atrás, e um diagnóstico
    anterior de "deriva do catálogo remoto" estava errado.
  - O `./test.sh` parou em `test:scripts`, então as suítes de `packages/*` não rodaram.
- shellcheck, shfmt e markdownlint "changed" (`.husky/pre-commit` e docs de pacotes), check-refs e `residuo`
  (`docs/audits/pente-fino-2026-11-26.md`, não rastreado), gitleaks (`.codegraph/codegraph.db`, local),
  osv-scanner (lockfiles não alterados), dois testes pytest de `bench/` e `session-transport`.

Integração com a `origin/main`:

- `check-leaks.sh` teve conflito: a `main` ampliou a lista de exclusões do trufflehog. Ficou a lista da `main`,
  sem a exclusão morta do `atualizador`.
- `stats.ts` deixou de sair (D10).
