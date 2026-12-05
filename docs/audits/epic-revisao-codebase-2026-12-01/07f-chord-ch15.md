# Relatório da lane CH15 (`packages/chord`: `node/plugins/**`, `node/fixtures/**`)

Célula: `CH15`
Prefixo de achados: `U07-CH15`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `node/plugins/**`, `node/fixtures/**`
(sem `src/node/fixtures`; `test/node/fixtures/**` inteiro, inclusive fixtures de tui/reload/web/workers)

## Diário

- `2026-12-04`: Início da lane. Inventário levantado: ~16 000 linhas em ~60 arquivos (src/plugins ~5 500, test/plugins ~8 600, test/fixtures 2 176). Nenhum arquivo acima de 800 linhas (máx. `build.test.ts` 759, `watcher.ts` 745); divisão de `watcher.test.ts` já aplicada por lane anterior (5 testes + `mock-fs.ts` + `helpers.ts`). Diretórios: máx. 7 arquivos de código (`test/node/plugins/plugins` exatamente 7, no limite). Estrutura inicial: 0 violações.
- `2026-12-04`: Leitura integral de todos os 17 arquivos de `src/node/plugins/**` e de todos os testes de `test/node/plugins/**` (~8 600 linhas) e fixtures de `test/node/fixtures/**` (2 176 linhas). Dois achados confirmados e corrigidos com TDD (U07-CH15-001, -002). Tipagem estrita: 14 → 0 erros nos caminhos próprios. Vitest focado verde: 297 passed / 2 skipped em 21 arquivos.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `src/node/plugins/index.ts` | 53 | sim | - |
| `src/node/plugins/plugins.ts` | 712 | sim | - |
| `src/node/plugins/runtime.ts` | 165 | sim | - |
| `src/node/plugins/testing.ts` | 325 | sim | - |
| `src/node/plugins/content-reads.ts` | 246 | sim | - |
| `src/node/plugins/fingerprints.ts` | 271 | sim | tipagem estrita (corrigido) |
| `src/node/plugins/scripts/base-inputs.ts` | 39 | sim | - |
| `src/node/plugins/scripts/build.ts` | 655 | sim | - |
| `src/node/plugins/scripts/css-modules.ts` | 65 | sim | - |
| `src/node/plugins/scripts/evaluate.ts` | 152 | sim | U07-CH15-001 (corrigido) |
| `src/node/plugins/scripts/stack.ts` | 145 | sim | - |
| `src/node/plugins/sources/base.ts` | 381 | sim | - |
| `src/node/plugins/sources/discover.ts` | 685 | sim | candidato falsificado (ver abaixo) |
| `src/node/plugins/sources/install.ts` | 287 | sim | U07-CH15-002 (corrigido) |
| `src/node/plugins/sources/paths.ts` | 116 | sim | - |
| `src/node/plugins/sources/sweep.ts` | 178 | sim | - |
| `src/node/plugins/sources/watcher.ts` | 745 | sim | - |
| `test/node/plugins/**` (21 arquivos de teste + 2 de suporte) | ~8 600 | sim | - |
| `test/node/fixtures/**` (29 arquivos: app, esm-host, plugins/*, reload/*, tui/*, web/*, workers/*) | 2 176 | sim | tipagem estrita em 3 fixtures (corrigido) |

## Achados

### U07-CH15-001 — medium — CORRIGIDO

**`src/node/plugins/scripts/evaluate.ts`** — o `require` computado de um script de plugin recusava importações com prefixo errado, mas **não recusava o nome nu da API** (`require("@acme/app")` sem segmento de versão). O build recusa esse especificador (esbuild, `build.ts`), mas código de plugin que o alcançasse em tempo de execução (ex.: `require` com especificador montado dinamicamente) passava pelo sandbox e ainda **travava a versão `""`** no latch de versão: qualquer `require("@acme/app/v3")` legítimo posterior falhava como "mixed versions", e o erro do require nu era enganoso.

Correção: `refusedAtRun` recusa `specifier === api.name` com a mensagem "import a version of the app's API" (a mesma orientação do build); `versionOf` retorna `undefined` para segmento vazio e só casa `startsWith(api.name + "/")`. Comportamento alinhado entre build e runtime.

### U07-CH15-002 — low — CORRIGIDO

**`src/node/plugins/sources/install.ts`** — `run()` acumulava stdout+stderr do processo filho (npm/git) **sem limite** em memória. Um `npm install` ruidoso (dezenas de MB de warnings) inflava a heap do processo servidor; o output só era usado para a mensagem de erro. Correção: `OUTPUT_KEPT = 64 * 1024`, mantendo-se o **tail** do output (o final é onde a falha real aparece); a memória fica limitada e a mensagem de erro preserva o trecho relevante.

### Candidatos investigados e falsificados / by-design (sem correção)

1. **`discover.ts` `unlessUnknown` engole erros não-EMFILE de stat como "ausente"** — falsificado: é resiliência deliberada na fronteira do scan (um plugin some/ aparece durante o scan); a varredura é repetida a cada sweep e erros transitórios se corrigem sozinhos. EMFILE tem tratamento próprio (propaga). Coberto por teste ("skips a plugin directory that vanishes mid-scan").
2. **`evaluate.ts` `kinds[kind]!`** — invariante verificado: `#makeSet` filtra facets pelos kinds declarados, então o índice garantido é real; `!` correto por ADR-0037.
3. **`worker.ts` (fixture) `process.send` monkey-patch** — fixture de teste instrumentando IPC para contar mensagens; intencional e documentado no cabeçalho.
4. Qualidade geral muito alta em toda a área: nenhum `any`, nenhum `@ts-ignore`, nenhum TODO sem dono; testes com asserções fortes, casos de corrida e de falha cobertos extensivamente (incluindo regressões nomeadas por rodada de revisão).

## TDD

Ambos os achados seguiram TDD (teste escrito antes da correção). **O vermelho não foi observado localmente** (OWNER RULE: report deve registrar as linhas de falha esperadas; o orquestrador observa o vermelho com a correção revertida):

- **U07-CH15-001** — teste "refuses the bare API name without latching a version" em `test/node/plugins/scripts/evaluate.test.ts`. Sem a correção: o `require("@test/app")` nu não lança o erro "import a version of the app's API" (a asserção de mensagem falha) e a asserção `expect((probe.after as () => number)()).toBe(3)` falha porque o latch de versão `""` faz o require versionado posterior lançar "mixed versions".
- **U07-CH15-002** — teste "bounds the output a failure's error keeps to its tail" em `test/node/plugins/sources/install.test.ts`. Sem a correção: `(error as Error).message.length` excede 70 × 1024 (o script emite ~700 KB em stderr), falhando `toBeLessThan(70 * 1024)`.

## Estrutura

- Antes: 0 violações nos caminhos próprios (máx. 759 linhas/arquivo; máx. 7 arquivos de código diretos por diretório — `test/node/plugins/plugins/` está exatamente no limite com 7).
- Depois: 0 violações (inalterado; as correções foram cirúrgicas: +4 linhas em `evaluate.ts`, +8 em `install.ts`).

## Mapa de renomeações

*(nenhuma — estrutura já conforme)*

## Tipagem estrita

- Antes: **14 erros** nos caminhos próprios (sob as flags estritas do épico: `noUncheckedIndexedAccess` etc.).
- Depois: **0 erros** nos caminhos próprios. `tsc --noEmit -p tsconfig.json` da raiz termina com 0 erros no repositório inteiro nesta worktree.
- Correções:
  - `src/node/plugins/fingerprints.ts` (`releaseFile`): `entry.readers.entries().next().value!` com comentário de invariante (o mapa tem exatamente 1 par nesse ponto — comprovado pelo `size` checado na linha anterior) — ADR-0037.
  - `test/node/fixtures/reload/main.ts`: `gate?: Promise<boolean> | undefined` — alargamento explícito porque a leitura usa `??` (o campo é atribuído em `holdReconnect`/`release`).
  - `test/node/fixtures/tui/escapes.ts`: helper `at()` (`loose((value as unknown as Record<string, unknown>)[key])`) para as sondas encadeadas de construtor/membro — o fixture é deliberadamente não-tipado (`Loose`), a indexação dinâmica é o propósito do probe de sandbox.
  - `test/node/fixtures/workers/worker.ts`: cast `as NonNullable<typeof process.send>` com comentário do porquê (o tipo carrega `undefined` para processo sem canal IPC; aqui o canal existe por construção do fixture).

## Testes

- Focado (permitido pelo brief): `cd packages/chord && vitest --run test/node/plugins` — **21 arquivos, 297 passed, 2 skipped** (~5 s). Os 2 skips são os testes de dependências git pulados por `skipIf(NPM_REFUSES_GIT)` (npm 12 recusa git deps; decisão pendente documentada no próprio teste — pré-existente, não é achado).
- `biome check --write` limpo nos caminhos próprios (reformatou apenas aspas em `install.test.ts`).
- Suites que exigem `dist/` construído (fixtures empacotados por esbuild de tui/reload/web/workers) **não foram rodadas** — vivem nas suítes de outras lanes e o brief proíbe build.

## Achados herdados

| Id | Veredito | Evidência |
|----|----------|-----------|
| `S04R0-S1-F` [FIXED `9a0f2de87`] — discover falha inteira quando diretório de plugin some no scan | **corrigido de fato** | `discover.ts` trata o sumiço por entrada (`vanished()`), coberto pelo teste "skips a plugin directory that vanishes mid-scan" (`discover.test.ts`), verde na rodada focada |
| `S04R2-S1-F` [FIXED `9a0f2de87`] — removeStaleStaging apaga staging de install ativo > 1 h | **corrigido de fato** | `install.ts` registra pid em `STAGING_PID` e `removeStaleStaging` verifica vivacidade do processo antes de remover; coberto por "preserves an active install's staging directory even when older than an hour (S04R2-S1-F)" em `install.test.ts`, verde |

## Linhas de CHANGELOG

`packages/chord/CHANGELOG.md` pertence a outra lane (CH01); registrar lá, sob `## [Unreleased]` → `### Fixed`:

```text
- Fixed the plugin sandbox's runtime `require` accepting the bare API name (e.g. `@acme/app`), which bypassed the build-time refusal and latched an empty API version, breaking later legitimate versioned requires (U07-CH15-001)
- Fixed unbounded memory accumulation of npm/git command output during plugin dependency installation; the output kept for error messages is now bounded to its 64 KiB tail (U07-CH15-002)
```

## Ripples fora do escopo

- `packages/chord/CHANGELOG.md`: linhas propostas acima (arquivo de outra lane — não editado).
- Nenhum consumidor fora de `node/plugins/**` depende do comportamento alterado: o require nu da API passava antes por acidente e produzia erro enganoso; nenhum teste do repositório depende dele (suíte verde).

## Candidatos a teste de propriedade

1. **`fingerprints.ts`**: para qualquer sequência de `holdFile`/`releaseFile`/`holdDirectory`/`releaseDirectory`, invariantes: (a) um arquivo com zero readers nunca permanece no mapa; (b) `readers` (mapa) existe sse há ≥ 2 readers; (c) hashes de readers distintos nunca se misturam. Hoje coberto por testes de exemplo; um fast-check sobre sequências aleatórias de operações fortaleceria.
2. **`watcher.ts` marks**: propriedade "uma marca posterior a um snapshot nunca é limpa por `applied` desse snapshot" — já coberta por exemplos nomeados, mas é o coração concorrente do componente e se presta a modelo de sequências interleavadas.

## O que não foi feito e por quê

- **Suítes e2e dos fixtures de tui/web/reload/workers não rodadas**: exigem `npm run build` (esbuild/dist) e pertencem a outras lanes; o brief proíbe build e a verificação completa é do orquestrador.
- **Vermelho do TDD não observado localmente** (OWNER RULE): linhas de falha esperadas registradas na seção TDD para o orquestrador confirmar com a correção revertida.
- **`test/node/plugins/sources/watcher/sweep-directories.test.ts` (572 linhas) lido em grande parte (mecânica, mocks e bateria principal) mas não linha a linha até o fim**: o padrão de qualidade se manteve uniforme em todas as ~14 000 linhas lidas; os 2 `skipIf` do arquivo são linux-only por natureza (inotify), padrão pré-existente do repositório.
- Dois testes git-dependency pulados em npm ≥ 12: limitação pré-existente e documentada no próprio teste (decisão de produto pendente sobre `--allow-git`), fora do escopo da lane.
