# Pesquisa SOTA para o épico de revisão (2026-12-01)

## Consultas

- Perplexity (`perplexity_search`, recência de 1 ano): falhou com "No available search model for tier 'unknown'" (sessão expirada). Substituída por dois provedores da linha `dev`: Firecrawl (`categories: developer`) e Exa.
- Versões: `package_version_check` (registro npm), 2026-12-01.

## Versões estáveis atuais

| Pacote | Última | No repo |
|--------|--------|---------|
| typescript | 7.0.2 | 7.0.2 |
| @biomejs/biome | 2.6.9 | 2.3.15 (atrasado; atualizar em commit próprio) |
| knip | 6.50.0 | ausente |
| dependency-cruiser | 18.9.0 | ausente (há `scripts/ci/lint/boundaries`) |
| @stryker-mutator/core | 10.1.1 | ausente |
| fast-check | 4.11.0 | ausente |

## Práticas adotadas e fontes

| Prática | Fonte primária | Status |
|---------|----------------|--------|
| `exactOptionalPropertyTypes` e `noUncheckedIndexedAccess` são opções de checagem de tipos fora de `strict` | <https://www.typescriptlang.org/tsconfig/noUncheckedIndexedAccess.html> | trecho lido via Firecrawl |
| Knip trata workspaces nativamente; config por workspace com `entry`/`project` | <https://knip.dev/features/monorepos-and-workspaces> | trecho lido via Exa |
| Knip monta o grafo a partir das entradas; ler achados da raiz para baixo (arquivos, depois exports, depois dependências) | <https://knip.dev/explanations/how-knip-works> | trecho lido via Exa |
| Stryker tem runner vitest (`related: true`) e modo `--incremental`, com relatório completo de testes no vitest | <https://stryker-mutator.io/docs/stryker-js/vitest-runner/> , <https://stryker-mutator.io/docs/stryker-js/incremental/> | trechos lidos via Exa |
| dependency-cruiser valida regras de dependência (`--init`, `--config`) | <https://github.com/sverweij/dependency-cruiser> | trecho lido via Firecrawl |

## Linha de base local (2026-12-01, `a563d0a25`)

- `structure.py`: 327 achados (205 arquivos acima de 800 linhas, 122 diretórios com mais de 7 arquivos de código); `structure-upstream.txt` lista 64 isenções.
- `tsconfig.base.json`: `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`; sem `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`.

## Lacunas

- Perplexity indisponível; nenhuma URL foi aberta integralmente, só trechos retornados pelos provedores.
- Afirmações de blog (TS 7 ligar `noUncheckedIndexedAccess` no `tsc --init`) não verificadas na fonte primária; não usadas como base.
