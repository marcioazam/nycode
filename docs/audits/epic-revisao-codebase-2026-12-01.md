# Épico: revisão ponto a ponto da codebase (2026-12-01)

Branch `epic/codebase-review-2026-12-01`, worktree `~/source/nycode-epic-codebase-review`, base `origin/main` `a563d0a25`.

## Objetivo

Revisar toda a codebase, unidade por unidade, e registrar cada achado com evidência (arquivo:linha, reprodução ou trace), severidade e correção proposta. Cada unidade só fecha com o status preenchido na tabela abaixo.

## Linha de base

- Pente-fino de 2026-11-26 (`pente-fino-2026-11-26.md`, fora do main; plano em `plano-remediacao-2026-11-27.md`): 425 achados; os 63 altos estão marcados como corrigidos. Os médios e baixos das tabelas compactas do plano entram como entrada desta revisão: revalidar cada um contra o código atual (corrigido, ainda presente, obsoleto).
- Auditorias comparativas em `docs/audits/*-vs-nycode/` não são refeitas aqui; só se cruzam quando tocam a mesma unidade.

## Método por unidade

1. `codegraph explore` da unidade; leitura completa dos arquivos (não trechos).
2. Eixos: correção, segurança (fronteiras de confiança, sanitização de terminal, shell, segredos), ciclo de vida de processos e recursos, erros explícitos, tipagem (regras do `AGENTS.md`: sem `any`, sem `in` em uniões, sem checagens redundantes), estrutura (≤ 800 linhas, ≤ 7 arquivos por diretório), testes (cobertura, determinismo, flakiness) e docs.
3. Cada achado é confirmado ou falsificado antes de entrar no relatório; suspeita sem prova fica como "suspeita".
4. Correções: só após o relatório da unidade; bug fix com TDD (vermelho, depois verde). Verificação completa (`npm run check`, `./test.sh`, p2/p3) uma vez, no fim do épico.

## Unidades

Contagens: arquivos de código versionados (fonte / teste) em 2026-12-01.

| # | Unidade | Fonte | Teste | Status |
|---|---------|------:|------:|--------|
| 1 | `packages/coding-agent/src/core` | 273 | — | pendente |
| 2 | `packages/coding-agent/src/extensions` | 501 | — | pendente |
| 3 | `packages/coding-agent/src/modes` | 104 | — | pendente |
| 4 | `packages/coding-agent/src/{cli,utils}` + restante | ~215 | — | pendente |
| 5 | `packages/coding-agent` testes | — | 990 | pendente |
| 6 | `packages/ai` (api, auth, providers, utils) | 279 | 225 | pendente |
| 7 | `packages/chord` (host, node, store, surfaces) | 316 | 570 | pendente |
| 8 | `packages/durable` | 109 | 181 | pendente |
| 9 | `packages/tui` | 51 | 72 | pendente |
| 10 | `packages/{agent,codemode,env,evals,mcp,schema,telemetry}` | 166 | 104 | pendente |
| 11 | `apps/p2` (hosts, runtime, tui, web) | 629 | 308 | pendente |
| 12 | `apps/p3` + `apps/p2-mac` | 70 | 56 | pendente |
| 13 | `scripts/` (ci, harness, fork) | 106 | 27 | pendente |
| 14 | `bench/` (sem `suites/` de dados) | ~ | 103 | pendente |
| 15 | Harness do repo (`.nycode/`, `.claude/`, `.github/`) | — | — | pendente |
| 16 | Médios/baixos herdados do plano de remediação | — | — | em andamento (`16-plano-remediacao.md`: abertos classificados; revalidação dos FIXED na fila) |

Status: `pendente`, `em revisão`, `relatório pronto`, `corrigido`, `verificado`.

## Achados

Um arquivo por unidade em `docs/audits/epic-revisao-codebase-2026-12-01/NN-<unidade>.md`, com: id, severidade, arquivo:linha, evidência, correção proposta, status.
