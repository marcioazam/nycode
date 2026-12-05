# Progresso do épico (estado em disco)

Fonte de verdade para retomar depois de compactação ou nova sessão. Contrato das lanes: `contrato-de-lane.md`.

## Linha de base (2026-12-01, `a563d0a25`)

| Medida | Comando | Valor |
|--------|---------|------:|
| Estrutura | `structure.py --project-root . --json` | 327 (205 arquivos > 800 linhas, 122 diretórios > 7 arquivos) |
| `tsc --noEmit` (flags atuais) | `node_modules/.bin/tsc --noEmit` | 0 erros |
| `tsc` com as 4 flags extras | `tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch` | 6200 erros |
| só `noUncheckedIndexedAccess` | | 4109 |
| só `exactOptionalPropertyTypes` | | 2044 |
| só `noImplicitOverride` | | 16 |
| só `noFallthroughCasesInSwitch` | | 0 |
| dependency-cruiser 18.9.0 (ciclos) | config provisória, só 659 módulos percorridos | 271 (não confiável; lane T1 corrige a config) |
| knip | | pendente (lane T1) |
| `any` explícito (`: any`, `as any`, `<any>`, `any[]`) | `rg` em `packages apps scripts`, sem comentários | 1513 (coding-agent 1405, ai 60, agent 44) |
| `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` | `rg` | 173 |
| `TODO`, `FIXME`, `XXX`, `HACK` | `rg`, sem `.md` | 31 |

O Biome está com `noExplicitAny` desligado (`biome.json`); ligar a regra entra no fechamento, depois de zerar os usos.

Código próprio: cerca de 1,14 milhão de linhas em cerca de 5.500 arquivos (sem `bench/suites` e `models.generated.ts`).

Erros das 4 flags por unidade: agent 99, ai 944, chord 193, codemode 12, coding-agent 4232 (core 1015, extensions 889,
modes 321, cli 67, utils 50, testes 1682, resto 208), durable 104, env 3, evals 34, mcp 86, schema 83, telemetry 7,
tui 402, scripts 1.

## Decisões

- knip 6.50.0 (publicado em 2026-12-01) é recusado pelo `min-release-age=2` do `.npmrc`. O controle de cadeia de
  suprimentos não é contornado: usa-se 6.49.0 (2026-11-27) até a 6.50.0 passar da quarentena.
- `tsc` é um projeto único na raiz, então as 4 flags não ligam "pacote a pacote" no tsconfig: cada lane zera os erros
  dos seus caminhos (medidos pela linha de comando) e o `tsconfig.base.json` liga as flags num commit final.
- Lanes não editam arquivos fora dos seus caminhos: registram "ripples" no relatório e a sessão principal aplica
  antes do commit de checkpoint.
- Pacotes grandes passam por duas fases: layout (`contrato-de-layout.md`, uma lane move e renomeia sem mudar
  lógica) e depois revisão em lanes paralelas por subdiretório (`contrato-de-lane.md`). Motivo: num diretório plano
  com dezenas de arquivos, lanes paralelas que movem arquivos quebram os imports umas das outras.
- Os achados médios e baixos herdados (unidade 16) vão no brief de cada lane, por caminho, em vez de numa lane
  separada: quem revalida é quem leu o arquivo inteiro.
- Commits de checkpoint locais por onda. Nesta worktree o hook `pre-commit` NÃO está instalado (`.husky/_` só tem
  os 4 hooks do git-lfs, porque `npm ci --ignore-scripts` pula o `prepare` do husky): o orquestrador roda o corpo
  do hook à mão sobre o índice antes de cada commit (`bash scripts/harness/repo/pre-commit.sh`). Achado para a
  unidade do harness do repositório: clone ou worktree hidratado como o `AGENTS.md` manda commita sem o gate.
- `.leak-allow` é por caminho exato. Arquivo movido ou editado que já tinha ocorrência benigna (handle público do
  GitHub, caminho de máquina do autor do upstream, home falso de teste) precisa de entrada nova: classificar cada
  ocorrência (já estava na base ou é nova) e só então permitir, com regex estreita. Nunca afrouxar o scanner.
- Mapas de movimento que uma lane morta deixou escritos são aplicados pelo orquestrador com a ferramenta
  compartilhada (`apply-move-map.py`, `--dry-run` antes), num momento sem lanes.
- Teto de lanes: 5 vivas (pedido do dono em 2026-12-02, depois de mandar parar e salvar; substitui o teto de 10).
  Modelos permitidos pela política de roteamento desde 2026-12-02 21:04 (o dono tirou o Opus):
  `anthropic/claude-sonnet-5-5` e `anthropic/claude-haiku-5-5`, esforços até `max`; `swarm-worker`, `maxTurns: 200`.
  Sonnet com esforço `max` para segurança e estatística, `xhigh` para o resto. Haiku não é usado em revisão.
- Movimento só de layout é provado por três coisas juntas: `vitest-file-results.py compare` com `0 differences`,
  `audit-path-literal-rewrites.py` com cada linha `CHANGED bare` lida, e `audit-anchored-literals.py` sem linha
  `MOVED`. Comparação verde não mostra literal de dado reescrito nem caminho para diretório ignorado pelo git.
- Testes do `coding-agent` e do `ai` têm uma regra de lugar: o teste de `src/<caminho>/<arquivo>.ts` mora em
  `test/<caminho>/<arquivo>.test.ts` (subdiretório por comportamento quando passa de 7). `test/harness/` do
  `coding-agent` foi dissolvido no espelho; `test/suite/**` e `test/fixtures/**` ficam.
- Ponto de drenagem (nenhuma lane viva) é o único momento para: `npm run check` (o Biome regrava arquivos),
  `npm run build`, `rewrite-path-mentions.py`, commit de checkpoint, merge de `origin/main`. Com lanes vivas o
  orquestrador só roda o `tsc` do atalho e a ferramenta de movimento.
- Listas indexadas pelo NOME de um diretório (não pelo caminho) não são vistas por nenhuma ferramenta de reescrita:
  `EXTENSION_REQUIRES` e `LOW_LEVEL_AREAS` (`scripts/ci/lint/boundaries/layer_boundaries.py` e o espelho em
  `.dependency-cruiser.cjs`), `UI_EXTENSIONS` (`bench/classify/affects.py`), `scripts/harness/ui-gates/*`. O contrato
  de lane passou a exigir a ripple escrita ANTES do lote de movimento (a L02A morreu depois de renomear 13 extensões
  e sem relatar nenhuma: o linter de camadas ficou com 39 violações até a drenagem 4).
- Medida de estrutura: `structure.py` anda no disco e conta `dist/` de uma worktree construída. O número do épico é
  o de `structure-summary.py` (tira o que o git ignora); a prova final roda o `structure.py` num export limpo.
- `LOW_LEVEL_AREAS` é lista positiva (os 12 diretórios que eram `src/utils`), para a ripple do layout não mudar a
  cobertura da regra. Formular a regra fechada (tudo abaixo de `core`, `extensions` e `modes`) é achado para a lane
  de `scripts/ci`.
- Os alias de fonte do Vitest para `@nycode/ai/{api,utils}/*` derivam do `exports` de `packages/ai/package.json`
  (um dono); os `paths` dos 4 tsconfig continuam espelhados à mão, uma entrada por diretório de grupo.

## Frentes novas do dono (2026-12-02)

| Frente | Pedido | Primeiro passo | Relatório |
|--------|--------|----------------|-----------|
| W1 | Nomes claros para arquivos, funções e pastas (`apps/p2`, `p3`, `p2-mac` são codinomes) | auditoria de nomes, depois renomeações do grupo A | `01-nomes.md` |
| W2 | Tuning e correção dos comandos de SO em Windows, Linux e macOS | pesquisa (`contrato-de-pesquisa.md`), depois unidades | `docs/research/2026-12-02-tuning-comandos-so.md` |
| W3 | Observabilidade SOTA (eventos, métricas, debug, trace) | pesquisa, depois unidades | `docs/research/2026-12-02-observabilidade-sota.md` |
| W4 | Onde perdemos para Claude Code e pi vanilla | pesquisa nos runs guardados e na web, depois unidades | `docs/research/2026-12-02-gaps-claude-code-pi-vanilla.md` |

O texto do goal com essas frentes está em `GOAL.txt` (o hook da sessão ainda avalia o texto antigo; reenviar com `/goal`).

## Incidente da onda 1 (2026-12-01 à noite)

As 4 lanes morreram no limite de uso da conta, sem relatório, e deixaram edições não commitadas. Estado medido em
2026-12-02 06:50: `agent` com estrutura 0, mas `tsc` com 27 erros no pacote e 5 em `coding-agent`, e 17 de 19
arquivos de teste falhando; `telemetry`, `codemode` e `env` com `tsc` limpo, 0 erros nas flags estritas e testes
passando (`env` com 3 achados de estrutura no daemon Rust). Correção de processo: regra de checkpoint no contrato
(relatório criado nas primeiras 8 chamadas, diário a cada passo) e saídas de ferramentas em
`~/.local/state/nycode-epic/` em vez de `/tmp`. As lanes foram relançadas para retomar do disco.

## Incidente da onda 2 (2026-12-02 12:30): a máquina reiniciou por falta de memória

Cerca de 20 lanes rodavam; 11 fizeram `tsc --noEmit` do repositório inteiro ao mesmo tempo. Medido depois: um `tsc`
(TypeScript 7, binário nativo) chega a 4,3 a 5,5 GB. A máquina tem 30 GB, com cerca de 9 GB livres em repouso. O log do
kernel do boot anterior tem 283 linhas de OOM; todas as lanes morreram. Nada se perdeu em disco (857 caminhos
alterados, nenhum vazio ou truncado).

Guardas instaladas (fora do git, em `~/.local/state/nycode-epic/bin/`; os atalhos ficam no `node_modules` da worktree e
somem com `npm ci --ignore-scripts`, que é obrigatório antes do gate final):

| Peça | O que faz |
|------|-----------|
| `tsc-shared.py` (via `node_modules/typescript/lib/tsc.js`) | um `tsc` por vez na máquina, só começa com 5 GB livres, `GOMEMLIMIT=3GiB GOMAXPROCS=8` (9,9 s e 4,4 GB em vez de 6,7 s e 5,5 GB), reaproveita o resultado de uma execução que começou depois do pedido |
| `vitest-shim.js` (via `node_modules/vitest/dist/cli.js`) | 2 execuções por vez, só começa com 1,5 GB livres, `VITEST_MAX_WORKERS=3` |
| `slot.py <nome> <vagas> <MB livres> <comando>` | o mesmo portão para qualquer outro comando pesado (testes do `tui`) |
| `memory-watchdog.py` | se RAM livre + swap livre cair abaixo de 3 GB, encerra o maior `tsc` ou teste da worktree (nunca um agente) |
| `apply-move-map.py` | única forma de mover arquivo: trava global, `git mv`, reescreve imports e literais de caminho no repositório inteiro |
| `rewrite-path-mentions.py` | reescreve menções de caminho em docs, listas e configs depois de uma onda; roda só sem lanes |

Erro meu registrado: a primeira versão do `rewrite-path-mentions.py` lia a saída `-z` do git cortando em `\0R`; depois
do merge, `README.md` virou um par falso e `N/M` foi trocado por um caminho em texto visível ao modelo (7 arquivos).
Vi no diff antes do commit, reverti, corrigi o parser e pus o caso no autoteste (`--self-test`).

## Commits do ramo

| Commit | Conteúdo | Verificação |
|--------|----------|-------------|
| `d3fdec6b1`, `0e5dfadf3`, `6fe7959d5` | plano, goal, pesquisa, contratos (só docs) | sem gate (docs) |
| `bf03e74c3` | checkpoint 2: layouts de `tui` e `chord` (node, domínio, testes), revisões em andamento de agent, telemetry, codemode, env, schema, mcp, evals | varredura de vazamentos limpa, `npm run check` 0, check do `apps/p2` 0 |
| `a2224150a` | merge de `origin/main` (`b03c7d206`, 11 commits), sem conflito | `npm run check` 0, check do `apps/p2` 0 |
| `ab68d66dd` | checkpoint 3: 453 movimentos dos mapas deixados pelas lanes mortas (chord host/store/node, durable src, exemplos e `test/suite` do coding-agent) | `pre-commit.sh` 0 (vazamentos, `npm run check`, `apps/p2`) |
| `20d4ef2d9` | checkpoint 4: layouts de `coding-agent` (`src/core`, `src/{cli,modes}`, `src/utils` dissolvido em 12 áreas, 13 extensões renomeadas), de `ai` (`src/api/<grupo>`, `src/utils/<grupo>`, `auth/oauth/<fluxo>`, `catalog/providers/<grupo>`) e dos testes do `durable`; revisões completas de `agent`, `schema`, `mcp`, `telemetry`, `codemode`, `evals`; trabalho em curso de `tui` (editor, teclado, tela alternativa) e `env`; ripples da drenagem 4 | ver "Drenagem 4"; `pre-commit.sh` 0 (vazamentos limpos, `Checked 4070 files ... No fixes applied`, grafos de entrada, check do `apps/p2`, smoke do navegador) |
| `0ed4c70f8` | merge de `origin/main` (`ca986040f`, PR #503), 2 conflitos em blocos de import | ver "Depois da drenagem 4"; `pre-commit.sh` 0 (`Checked 4080 files ... No fixes applied`) |
| `5b5f692b1` | checkpoint 5 (a mensagem do commit saiu com o texto do checkpoint 4 por erro do orquestrador: o arquivo de mensagem não foi regravado; o conteúdo é o desta linha): fase 2 do `tui` (T1 a T6), layout dos testes do `coding-agent` (780 arquivos) e do `ai` (224), revisão do `env`, 15 extensões renomeadas, correção das ferramentas de movimento, trabalho parcial das 4 lanes interrompidas | ver "Drenagem 5"; `pre-commit.sh` 0 (`Checked 4165 files ... No fixes applied`) |
| `10721e2f5` | merge de `origin/main` `ab160f5f3` (com #531; lanes M1–M6), correções de tipo F1–F5, revisões CORE-CMP, CORE-MOD, CORE-REST-A, CORE-REST-B, EXT24, EXT25, EXT30, EXT38, orçamentos do `check-entry-graphs` recalibrados, bloco do `.leak-allow`, regra 10 do GOAL | `tsc --noEmit` 0 erros; `npm run check` 0 (`Checked 5342 files ... No fixes applied`, grafos dentro do orçamento); varredura de vazamentos staged rc=0; `./test.sh` ainda não rodou |
| `7b5b9c6ec`, `ccf965f04`, `d8e6f2a1e` | regra 10: H-061 (`check-leaks.sh` falha fechado), H-006 (Node 24 no `npm-audit`), inventários `erros-historico*.md`; import de `estimateTokens` em `scripts/context-cost-stats.ts` | selftest do scanner verde; `context-cost-stats.test.ts` 7/7 |
| `1cc756fae` | `env`: daemon volta a compilar após o merge (`operations::fsync_dir`, tipo do pid em `kill_tree`); teste de `flushDir` usa o daemon roteirizado `pre-features` | `cargo build` e clippy limpos; suíte do `env` verde |
| `a0883ea11` | 8 lanes de correção (TF-AI, TF-CHORD, TF-DUR, TF-CA-CORE, TF-CA-MODES, TF-EXT-A, TF-EXT-B) e revisão EXT28; H-043, H-044, H-045, L-011; `usage.mjs` regenerado; `COUNTS_COMPILES` testa reuso de statements (SQLite 3.54.1, nodejs/node#66800) | `tsc` 0, `npm run check` 0, `./test.sh` exit 0 (11 min) |
| `eecf17bb4` | revisão EXT23, EXT26, EXT27, EXT29 (87 achados); na integração: 23 erros de tipo dos testes das lanes, aviso de `sanitizeSubagentOutput` com tags cruas (fechava o envelope), arquivo de confiança do LSP recusado por symlink também na leitura | `tsc` 0, `npm run check` 0, `./test.sh` exit 0 (9 min), estrutura sem achado novo |
| `baccb1bba` | revisão EXT31, EXT33, EXT34, EXT35 (cerca de 54 achados; divisões de `plan-mode/utils.ts`, `subagent/core/run.ts`, `core/modes.ts` e `subagent/index.ts`); na integração: 12 erros de tipo dos testes das lanes, contagem de tokens negativa no rastreador da frota (agora 0), valor de `isolation:` com sequência OSC no aviso de descoberta (sanitizado antes das aspas JSON), três testes com fixture velha (caminho movido, `vi.spyOn` em namespace ESM, prompt que nunca era reconstruído) | `tsc` 0, `npm run check` 0, 110 arquivos de teste dos diretórios tocados verdes, estrutura sem achado novo, `./test.sh` em curso |
| `0dbe9b626` | re-exportações `// epic-integration:` removidas (44+ importadores reescritos) | `tsc` 0, `npm run check` 0, `./test.sh` exit 0 |
| `b7737278a` | revisão EXT36 pelo orquestrador (7 achados; 2 altos: nome/comando do `run` e argumentos do `todo` desenhados com sequências de terminal; U02-EXT36-005 pendente) | testes vermelho→verde, `transcript-rendering` 321 passed, `tsc` 0 |
| `6887dcf47` | revisão EXT37 pelo orquestrador (10 achados; 4 altos: padrão e pasta de grep/find, pasta do edit, etapas do plano e saída do `run` desenhados com sequências de terminal; 005, 009 (`progress-block.ts` morto, decisão do dono) e 010 pendentes) | testes vermelho→verde, `transcript-rendering` 324 passed, `tsc` 0 |
| `fb48d43cc` | revisão EXT39 pelo orquestrador: `ponytail` (escrita atômica do config, filho só leitura por `disallowedTools` sem as regras, frontmatter); varredura dirigida de `web`, `context-file-imports`, `memory`, `notify` sem achados | testes vermelho→verde, `ponytail` 34 passed, `tsc` 0 |
| `e270636d4` | revisão EXT40 pelo orquestrador (varredura dirigida; nenhum achado novo; 7 herdados confirmados) | só docs |
| `97923ea70` | revisões EXT43, EXT45 e EXT46 pelo orquestrador (varredura dirigida das fronteiras: compartilhamento de sessão, temas, RPC/ACP, `fs`, `process`); 1 achado baixo (U02-EXT45-001, `as never` do upstream) | só docs |
| `7624ec52b` | revisões EXT41 e EXT44 pelo orquestrador (varredura dirigida; sem achados) | só docs |
| `4da323e5d` | revisão EXT42 pelo orquestrador (varredura dirigida; sem achados) | só docs |
| `0639038e6` | revisões EXT47, EXT48 e EXT49 pelo orquestrador; U02-EXT48-001 corrigido (`agent-session-prompt.test.ts` 819 linhas dividido em dois); 2 achados baixos de tempo de parede registrados | os dois arquivos: 24 passed |
| `5a244d94f` | limite de 800 linhas no diff do épico: `tools.test.ts` (801, os testes da EXT37 vão para `tools-sanitize.test.ts`) e `settings-manager.test.ts` (816, as configurações de tela e shell vão para `settings-display.test.ts`, com diretório temporário próprio para rodar em paralelo). `structure_changed.py` sobre o diff do épico: 85 problemas (54 arquivos, 31 diretórios), fila na seção "Fila de estrutura do diff do épico" | os dois diretórios: 28 e 144 passed |
| `dde88063b` | chord, limite de 800 linhas: `ordered-window.test.ts` (as projeções vão para `ordered-projected.test.ts`, mesmo conceito ERNDL-1381), `declare.test.ts` (ticks D149 para `ticks.test.ts`), `read-index.test.ts` (as chaves de janela D61 para `read-index-window.test.ts`), `list-model.test.ts` (o mundo do teste diferencial para `fixtures/sessions-world.ts`) | os arquivos tocados: 93, 71 e 28 passed, mesma contagem de `it`; `tsc` 0 |
| `a29794d08` | limite de 800 linhas: `durable/src/storage/jsonl/storage.ts` (829 → 769; o plano de retenção da recuperação e a confirmação de registro vão para `retention.ts`); `env/daemon/src/sys/unix.rs` (813) vira `unix/mod.rs` com `unix/tests.rs` e `unix/drain_tests.rs`, como `sys/windows/`. Fora do escopo: `cargo fmt --check` acusa `src/agent/state.rs:46`; `cargo test` reordena `Cargo.lock` (o `--locked` aceita o arquivo atual, não commitado) | jsonl e read-only do durable: 120 passed; `cargo test sys::` 6 passed; `tsc` 0 |
| `7affeb834` | mcp, limite de 800 linhas: `client.test.ts` (984; o servidor em memória vai para `client/test-server.ts`, a revisão sem estado e as assinaturas para `client-stateless.test.ts`) e `streamable-http.test.ts` (1001; `startServer` e `RecordedRequest` para `http-test-server.ts`, a revisão sem estado para `streamable-http-stateless.test.ts`). Adiado: `env/test/agent.test.ts` (977), cujos `describe` dependem do agente que a matrícula do primeiro deixa rodando | `test/client` 43 e `test/transports/http` + `test/oauth` 99 passed, mesma contagem de `it` |
| `5c9d5c04f` | chord, limite de 800 linhas: `cached-table.test.ts` (os feeds de mudança e de commit para `cached-table-feeds.test.ts`), `queries/query-reader.test.ts` (a ativação, ERNDL-1242, para `query-reader-activation.test.ts`), `link/protocol/message.test.ts` (o codec binário para `message-binary.test.ts`, que agora liga `--expose-gc` por conta própria em vez de herdar de `support/links.ts`) e `admission/route-admission.test.ts` (a cerca e a readmissão para `route-admission-fence.test.ts`); declarações compartilhadas em `*-fixtures.ts` | os quatro: 33, 27 e 234 passed, mesma contagem de `it`; `tsc` 0 |
| `397c5c49d` | chord, limite de 800 linhas: `host/reference/reference.test.ts` (1336; membros com chave para `reference-keyed.test.ts`, vínculo e concessão para `reference-grants.test.ts`) e `store/reads/read-plan.test.ts` (1338; forma compartilhada e textos de statement para `read-plan-statements.test.ts`, limites de seek para `read-plan-seeks.test.ts`; o `store` do teste corrente passa a viver em `read-plan-fixtures.ts` com `useStore`, cada arquivo o fecha no seu `afterEach`) | 153 passed (45 + 50 `it`, a mesma contagem de antes, mais os arquivos irmãos já existentes); `tsc` 0 |
| `a8bc13fb2` | chord, limite de 800 linhas: `ordered-source.test.ts` (1688; entrada que muda e memória para `-changing`, relatórios ERNDL-1381 para `-reports`), `ordered-list.test.ts` (1761; entrada que muda e recusas para `-changing`, link, custo, memória e lista inteira para `-cost`) e `object/follow.test.ts` (2464), que vira o diretório `object/follow/` com `follow-changing`, `follow-retry`, `follow-registry` e `follow-idle` (para não levar `object/` acima de 7 arquivos); os três scripts de `fixtures/` que esses testes rodam em processo próprio citam o arquivo novo | 287 passed; `it` 61, 73 e 86, iguais ao HEAD; `tsc` 0 |
| `85c2dc238` | chord, limite de 800 linhas: `host/queries/list.test.ts` (3494) vira o diretório `queries/list/` (`list`, `list-more`, `list-runs`, `list-commit-queue`, `list-page-requests`, `list-windows` e `list-fixtures`); `host/routing/route.test.ts` (1429): o bloco único `forEachCodec` foi separado por `describe` em `route-suspend.test.ts` (suspend e recover) e `route-resolve.test.ts` (falhas, close, declaração, contexto, `opened`), cada um com seu `forEachCodec`. Adiado: `node/plugins/sources/watcher.test.ts` (2110), cujos `vi.hoisted` e `vi.mock` de `node:fs` teriam de ser copiados em cada parte junto com os helpers que os leem | `queries/list` 115 e `routing` 116 passed (231 no total); `it` 106 e 52, iguais ao HEAD; `tsc` 0 |
| `0f8ac5ec7` | chord, limite de 800 linhas: `test/host/grantable-model/runner.ts` (915 → 477): os tipos e contadores de uma execução (com `everyFollowed` e `delay`) vão para `run-state.ts`, as verificações após cada passo para `checks.ts`, sem ciclo de import; `generate.ts` importa `Failure` de `run-state.ts` | `grantable-model.test.ts` 33 passed; `tsc` 0 |
| `5333ce4ef` | durable, limite de 800 linhas: `src/testing/storage/storage-conformance.ts` (2065 → 19) monta os 33 casos, na mesma ordem, a partir de `testing/storage/conformance/` (`commits`, `scans`, `documents`, `addresses`, `batches` e `helpers` com a fachada de asserções e a checagem de recibos); a API pública `createStorageConformance` não muda | 5 suítes de conformidade (memória, JSONL, SQLite, IndexedDB, store) 322 passed, 1 skipped como antes; `tsc` 0 |
| `466c27717` | durable, limite de 800 linhas nos tipos públicos, sem fachada (cada importador aponta para o módulo dono; scripts `/tmp/move-decls.py` e `/tmp/regroup-imports.py`): `src/types.ts` (1495 → 744) cede o contrato da Session (`session-types.ts`), o de storage (`storage/types.ts`) e as definições e tokens de documento (`definitions/document-types.ts`); `src/harness/types.ts` (1240 → 772) cede as escolhas e configurações do agente (`harness/settings.ts`), o modelo de extensões (`harness/extensions/types.ts`) e os hooks da geração (`harness/model-requests/hooks.ts`). Ciclos só de tipo entre os módulos, que `no-runtime-circular` não conta. `./test.sh` em `5333ce4ef` (antes desta mudança): exit 0 | `tsc` 0; durable `test/session`, `test/storage`, `test/harness/submissions`, `test/codemode`: 881 passed, 2 skipped |
| `0abb33dc2` | durable, limite de 800 linhas: `codemode/codemode.ts` (1149 → 82, só a API pública `createCodemodeTool`/`createCodemodeExtension` e o desenho do replay) cede os documentos, a versão, as opções e os globais a `records.ts`, a execução (`CodemodeCall`) a `call.ts` (790), o resultado de uma chamada aninhada (`outcomeOf`) a `output.ts`, a janela AIMD de chamadas de modelo (agora a classe `ModelCallWindow`) a `models.ts` e `searchTools`/`describeTool`/`describeNamespace` (`discover`) a `describe.ts`. Sem ciclo de runtime novo: dependency-cruiser 18.9.0 sobre `packages/durable/src` não cita nenhum dos módulos tocados. Observação: `npx depcruise` sem `-p dependency-cruiser` baixa um pacote-isca de dependency confusion (só imprime um aviso); use o comando de `00-ferramentas.md` | `tsc` 0; `test/codemode` e telemetria: 91 passed |
| `70b4948e6` | durable, limite de 800 linhas: `env/node.ts` (1318 → 746) cede o acesso a arquivos (caminhos, info e erros de arquivo, leitores de linha, binário e diretório) a `node-files.ts` e os comandos (achar o shell, ambiente, processo filho e a árvore de processos) a `node-shell.ts`; só o que `node.ts` usa é exportado | `tsc` 0; `test/env` 112 passed, 1 skipped |
| `27a4d8ed9` | coding-agent, limite de 800 linhas: `package-manager-cli.ts` (1258 → 516, os handlers `handlePackageCommand`/`handleConfigCommand`) cede os argumentos e a ajuda dos comandos de pacote a `cli/args/package-commands.ts`, as instalações gerenciadas a `self-update/managed-install.ts` e a auto-atualização pelo gerenciador de pacotes a `self-update/self-update.ts`; `src/` continua com 7 arquivos | `tsc` 0; `test/entry-points/package-manager-cli` e `test/core/resources/package-manager`: 250 passed |
| `cde22c92b` | coding-agent, limite de 800 linhas: `main.ts` (1687 → 722) cede subcomandos (`auth`, pacotes, config, mcp, plugin, bg), worktree/background, flags de inicialização, entrada inicial, seleção de sessão e opções de sessão a `cli/startup/` (6 módulos); `main()` ganha `runToolCommand`, `enterWorktreeOrStartBackground`, `applyStartupFlags`. Lane L1 (Devin) achou o `return true` faltando após `process.exit` mockado | `tsc` 0; entry-points, cli, package-manager, discovery: 607 passed (L1) |
| `82277a413` | coding-agent exemplos (lane L6, Devin): `subagent/index.ts` 1336 → 729 (+formatting, results, runner); `games/tic-tac-toe.ts` e `overlays/overlay-qa-tests.ts` viram diretórios por conceito; docs e README dos exemplos repontados | games 10/10, subagent 25/25 (L6) |
| `bf6f86308` | chord, limite de 800 linhas (lanes L2–L5, Devin): `store/cache.ts` 1060 → 750 (+`cache/spec.ts`, `cache/handle.ts`), `store/store.ts` 881 → 664 (+`commit-step/steps.ts`), `reads/read-plan.ts` 1103 → 379 (+plan-uses, plan-bounds, plan-shape); `remote-object.ts` 1119 → 796 (+follows, bound, entries, events), `hold.ts` 1114 → 671 (+binding), `provider.ts` 864 → 721 (+window), `provider/calls.ts` → `remote/call-window.ts`; `node/app`, `node/workers`, `watcher.ts` sob 800; `jobs/runs/records.ts` 947 → 799 (+accepts, changes, restored), `link/codecs/binary.ts` 1040 → 359 (+format, writer, reader) | `tsc` 0; store 696 + reads 80, remote 693, host 1662, node 79+41+85+295, jobs/link 418 passed (lanes) |
| `a638efc3d` | durable (lane L7 e célula P4a, Devin): `src/images/` 9 → 4 diretos (`node/`, `policy/`), `test/` 12 → 3 (`images/`, `images/workers/`, `setup/`), `test/benchmarks/harness/` 8 → 4 (`scheduler/`, `nested/`); export `./images/node` aponta a `src/images/node/node.ts`, mapeado nos tsconfig da raiz, de p2 e dos exemplos e em `check-entry-graphs.mjs`. P4a: 5 achados baixos corrigidos (`08d-durable-p4a.md`), `telemetry/telemetry/` achatado | `tsc` 0; images 125 (L7), test/harness 1042 (P4a); check-entry-graphs ok; p2 `npm run check` 0 |
| `8169c40a5` | env (lane L8, Devin): `test/agent.test.ts` 977 → `test/agent/` (6 arquivos) + `test/fixtures/agent-shared.ts` (`enrolledAgent()` substitui a dependência de ordem entre describes) | 32/32 (mesma contagem de `it`) (L8) |
| `76aad3b8f` | p2 (lane L6, Devin): `plugins/sessions/tui.ts` 1223 → 143 (+tui-surface 751, tui-surface-render, tui-rows, tui-relocate); testes repontados. Testes de p2 não rodaram (exigem Node 26) | p2 `npm run check` 0 |
| `d2600a78c` | durable célula P4b (Devin): 8 achados em `test/harness/{submissions,run-control,failure-recovery}` corrigidos (1 alto: corrida de sleep de 50 ms; 1 médio: `.catch(() => {})` engolindo erro de close), `08d-durable-p4b.md`; a remoção de asserção U08-P4b-007 foi revertida pelo orquestrador (não era redundante) | 266/266 em 21 arquivos (rodado pelo orquestrador) |
| `315f26b46` | durable célula P5b (Devin): 5 achados baixos corrigidos (`08d-durable-p5b.md`): exemplos de `spec-usage.test.ts` sob `exactOptionalPropertyTypes` (espalhamento condicional, `delete`), aplicados também em `docs/spec.md` pelo orquestrador; comentários de prova em `!`; `deferred` duplicado centralizado. Orquestrador corrigiu o caminho velho `coding-agent/src/utils/shell.ts` → `process/shell.ts` em `env/node-shell.ts` | 128/128 (P5b); spec-usage e session/documents rodados pelo orquestrador |
| `5a44397dc` | chord (lane D4, Devin): `test/node/plugins/sources/watcher.test.ts` 2110 → `watcher/` (5 testes + `mock-fs.ts` + `helpers.ts`); cada parte registra os `vi.mock` com `vi.importActual` da fixture | 82 `it` = HEAD; 85/85 (rodado pelo orquestrador) |
| `d79c91333` | onda de diretórios (lanes D1, D2, D3, D5, Devin), só `git mv` e repontes: chord `src/contracts` 13 → 7, `src/host` 23 → 7, `src/store` 22 → 6; ai `src/` 21 → 6 (+ o gerado), `api/` 15 → 7, `providers/` 96 → 2 (famílias do catálogo e `providers/models/`), `utils/` 9 → 7, `test/` 17 → 0, gerador `catalog/generate.ts` e `scripts/model-data.ts` seguem o novo layout, 103 chaves de export novas no `package.json` do ai (nenhuma removida); coding-agent `modes/interactive` 8 → 6, `modes/rpc` 9 → 7, `test/` 31 → 0; `scripts/` 75 → 7 em 16 subdiretórios por conceito, `scripts/fork` 8 → 7, com package.json, workflows, hooks, knip, biome, bench e docs repontados | `npm run check` 0 (orquestrador); lanes: chord 997+1662+1114, ai 2559 (1 falha só por `dist/` velho: `models-entry`), coding-agent 176+239, scripts node 90 + pytest 112 + bench 77 |
| `336efa45e` | durable célula P6b (Devin): 5 achados (`08d-durable-p6b.md`); alto: cópia de documento com fonte persistida corrupta virava `refused` e comitava os lotes anteriores, agora rejeita a transação (contrato de `Storage`: só `StorageRequestError` falha só a leitura), com teste red/green; 16 erros strict sem casts; fachada morta `storage/sqlite/database.ts` removida; comandos de benchmark repontados; property test de round-trip JSON | test/storage 485 passed + 2 skipped (orquestrador); conformance env 51 + 58 (P6b) |
| `b7d7aea25` | durable célula P7 (Devin): splits de `env/node.ts` e `codemode` conferidos como movimentos sem mudança de comportamento (`08d-durable-p7.md`); EXIF de JPEG lia bytes comprimidos depois do SOS como metadados, agora para no SOS (teste red/green, CHANGELOG); 5 erros strict e um `errText!` removidos; CHANGELOG também registra a correção da P6b | env, codemode e images rodados pelo orquestrador |
| `b99356596` | chord (lanes T1–T4, H1, H2, Devin): `test/host` 27 → 5 (+ `fixtures/` 8 → 0, `reference/` 9 → 7), `test/store` 24 → 4, `test/` raiz 8 → 5 (`waiting/`), `test/bench` 16 → 0, `test/contracts` 9 → 4, `test/state` 8 → 5, `test/node/tui` 8 → 6, espelhando `src/`; livros HTML `dependencies` 2641, `tutorial` 2122 e `guide-plugins-hosts` 964 → `book.css`/`book.js` compartilhados e capítulos em subdiretórios por tema (texto visível idêntico, links e âncoras resolvem) | `tsc` 0; chord inteiro 5549 passed + 86 skipped (orquestrador, antes de H2/T4); T4 41 testes iguais |
| `db9187e32` | chord células CH09 e CH13 (Devin): CH09 (`host/members\|routines\|reload\|routing`, 38 arquivos) — fábrica de membro que devolve`undefined` dava `TypeError` cru, agora falha como membro quebrado (teste red/green), `!` de `events.ts`eliminado, ripple R1 (`gives` sob `exactOptionalPropertyTypes` em `contracts/contract/declare.ts`) passado à CH02; CH13 (`node/` raiz, `app`,`surfaces`,`react`) — sleep fixo de 200 ms como prova de ausência removido de`base-code.test.ts`; relatórios`07f-chord-ch09.md`,`07f-chord-ch13.md` | members + base-code rodados pelo orquestrador; CH09 305, CH13 265 (lanes) |
| `280eba86f` | chord células CH05, CH12, CH17, CH18 (Devin): CH12 médio — com um set de outra base o cliente chamava `outdated()` com o loop de conexão vivo, contra o contrato documentado; agora para o loop antes (teste red/green), property tests de `nearest256`/`matchLocale`; CH17 — `sameCause` compara `details` por valor (`sameJson`), `waitingFor` anda a cadeia de `cause` em vez de reparsear o texto, 19 erros strict → 0; CH05 — ping/pong do heartbeat contam em `chord.link.bytes` como a doc diz (red/green); CH18 — 5 erros strict → 0, helper de um uso só incorporado; relatórios `07f-chord-ch{05,12,17,18}.md` | remote, jobs, surfaces, data, registries, sqlite, telemetry-*, context, support, link, documents, node: 2378 passed + 75 skipped (orquestrador) |
| `ec7c9f21e` | chord células CH02 e CH14 (Devin): CH02 (`bench`, `contracts`, `web`) aplica o ripple R1 da CH09 (`gives` e as seções de `MembersShape` aceitam `undefined`, ADR-0037; 27 erros strict → 0), `web/page.ts` volta a ter a diretiva `/// <reference lib="dom" />` e valida a base lida do servidor; CH14 (`node/http`, `node/tui`, `tui`) — porquês em `!`/casts, `listen` aceita `undefined`, 30 erros strict → 0, 3 property tests (codec do pipe, `filterOutput`, `splitFrames`); relatórios `07f-chord-ch02.md`, `07f-chord-ch14.md` | contracts, members, node/http, node/tui, tui, web rodados pelo orquestrador; 20 testes TUI exigem node26 |
| `1f7e20468` | chord células CH01, CH07, CH15, CH16 (Devin), fecham a revisão do chord: CH07 médio — exemplo `60-session-sync` numerava mensagens fora da transação e perdia mensagens concorrentes; CH15 médio — `require` do sandbox aceitava o nome nu da API e travava versão vazia; baixo — saída de npm/git sem limite na instalação (cauda de 64 KiB); CH16 — README dos workers corrigido; CH01 — 111 caminhos velhos nas docs, `follow.test.ts` repontado, property tests, CHANGELOG do chord com as mudanças visíveis da revisão (status incompleto: `docs/*.md` varridos, não lidos linha a linha); relatórios `07f-chord-ch{01,07,15,16}.md` | vermelho das 3 correções (CH07, CH15) observado pelo orquestrador com a correção revertida; chord inteiro 5571 passed + 86 skipped, `tsc` 0 (orquestrador) |
| `1e1e1ce58` | frentes W2 e W3 (Devin, TDD red/green registrado em `docs/research/2026-12-02-{tuning-comandos-so,observabilidade-sota}.md`): W2 U1 grep devolve os matches com aviso quando o rg sai com 2; U2 `getToolPath` resolve o caminho absoluto fora do cwd sem sondar `--version` e memoiza, git dos rodapés pelo mesmo resolvedor (segurança); U3 parar um run mata a árvore no Windows (`taskkill /T`) e no macOS (`ps`); U4 exec, LSP e DAP por cross-spawn; U5 `windowsHide`; U6 `goal/verify` usa o shell configurado e mata o grupo no timeout; W3 U1 trilha com teto (`NYCODE_DIAG_TRACES_MAX_MB`) e hooks `Status` quietos só contados; U2 `cache_write`, `gen_ai.response.id`, `nycode.retry`, `prepare_ms`; U4 trace pai→filho→neto entre subagentes; U5 `stopCategory`/`traceId` no registro da frota; U7 minerador de trajetórias só-leitura (`scripts/harness/trajetorias.py`). Orquestrador: tmpdir dos testes de tools trocado por `mkdtempSync` (colisão de `Date.now()` entre arquivos paralelos) | tsc 0; coding-agent nas áreas tocadas 1529 passed, 10 falhas: 1 a colisão de tmpdir (corrigida, 124/124), 9 testes `section-nav/native` que lançam `dist/bundle/cli.js` velho (rodar após `npm run build`); pytest do minerador 5/5 |
| `9b096aa0c` | scripts (lanes L13A e L13B+C, Devin; relatórios `13a`, `13c`, `13b` fundido): L13A 8 achados (2 altos: `instruction_budget` passava a comparar com o baseline do próprio PR, agora o do commit-base, com `fetch-depth: 0` em `instruction-budget.yml`; `run-security.sh` não via `- { uses: ... }`, `on: [pull_request_target]`, `workflow_run`), `changed-files.sh` em repo de um commit, `structure_changed.py` só isenta os payloads de `bench/suites`; L13B+C 5 achados (alto: `context-cost-stats` só lia o diretório legado de sessões). Orquestrador: `seams.txt` K6 e K18 seguem os marcadores movidos pelos splits | seams 25/25 e `test_check_seams` ok (orquestrador); L13A pytest 184; L13B+C node 91/91, pytest 25 |
| `febcdabb4` | histórico de erros (regra 10, Devin): L-010 corrigido com TDD — erro da Anthropic sai como `<status> <tipo>: <mensagem>` com `request_id`, e diagnostics e auto-resume reconhecem o formato; L-003 e L-008 falseados com evidência; L-006, L-007, L-009, L-011 já corrigidos e verificados (`erros-historico-logs-locais.md`). L14A fechada (`14a-bench-core.md`: herdados verificados, S04 segue decisão do dono, sem código) | anthropic 187 + 32 skipped, diagnostics 27, auto-resume 30, retry/overflow 52 (lane); bench 238 (L14A) |
| `356dc388e` | gate final (orquestrador): `./test.sh` em `febcdabb4` teve 2 falhas, ambas de teste: a propriedade de ida e volta de `chord-error.test.ts` gerava `details: {"": -0}` (JSON devolve 0), agora o valor gerado passa por JSON como no fio; `codemode/test/dist-closure.test.ts` apontava `ai/dist/models.js`, que o split D2 moveu para `ai/dist/models/models.js` | chord-error 22/22, dist-closure 3/3; resto do `./test.sh` verde (coding-agent 1210 arquivos) |
| `ff1a1599f` | formatação (orquestrador): o `npm run check` do gate (biome `--write`) reformatou `test/node/fixtures/tui/escapes.ts` e `test/node/tui/pipe.test.ts`, commitados fora do formato; só quebra de linha | biome limpo (o próprio gate) |
| `71c89278d` | gate final 2 (orquestrador): `run-static.sh` com `BASE_SHA` exportado fazia 6 testes de `test_instruction_budget.py` lerem um commit inexistente nos repositórios temporários (a mudança L13A lê `BASE_SHA` do ambiente); o `setUp` agora isola o ambiente. `pipe.test.ts` volta à forma que o biome aceita (a de `ff1a1599f` ele recusa) | `test_instruction_budget` 15/15 com e sem `BASE_SHA`; ruff, mypy --strict ok; biome format limpo |
| `f06b33875` | ci-static no diff do epic (`run-static.sh` com `BASE_SHA=be9f19829`, 5684 arquivos tocados tornam o legado bloqueante): markdownlint em 126 documentos tocados (lanes Devin: `--fix` e correções manuais de H1, tabelas, code spans, URLs) e `chord/docs/tutorial/book.md` ignorado com motivo (cita as fontes byte a byte, tabs inclusos, verificado por `61-tutorial/tutorial.test.ts`); `bench/sota/reporting.py` segue o `trace.speed(tr, t0)` da L14B (sem `boot` quando desconhecido); 3 erros reais de mypy em testes do bench; `shfmt` do `doom/build.sh`; `residuo-allow` para `@earendil-works/gondolin` no ADR (nome de dependência); 4 refs dos relatórios. Decisão do dono (2026-12-05): a estrutura de `apps/p2`/`apps/p3` (14 problemas, legado de diretórios grandes e HTMLs de p3) fica para um PR separado antes do merge deste | markdownlint 0 em 126; mypy no venv do CI 0; tutorial 3/3; `test_interleave_and_report` 5/5; residuo, shfmt, check-refs ok |
| `d3d9adcd4` | achados do plan-reviewer (lanes Devin): (1) no win32 o estágio SIGINT do `run` usava `process.kill`, que é TerminateProcess: a raiz morria antes do `taskkill /T` e os netos sobreviviam; agora todo estágio no win32 chama `killProcessTree` (POSIX igual), teste `shell-stop-platform` reescrito para o contrato (vermelho observado: `[[4321,'SIGINT'],…]` esperado `[]`); (2) `erros-historico.md` reverificado contra o HEAD: abertos 40 → 20, corrigidos 18 → 26, decisão do dono 11 (H-043/H-044/H-045 corrigidos com teste). Decisão do dono (2026-12-05): abrir o PR agora e seguir o fechamento do GOAL em commits na mesma branch | `test/extensions/run` 49/49; tsc 0; biome limpo; markdownlint e check-refs limpos |
| `d996935ca` | entrega (orquestrador): o gitleaks do `git-deliver` barrou o push num JWT fabricado (`{"alg":"HS256"}`, `{"sub":"1234567890"}`, assinatura `abcdefghijklmnop`) de `ai/test/utils/redos-linear-guards.test.ts:193`, o caso que testa a própria redação (`sanitizeErrorText`); fingerprint no `.gitleaksignore`, como os 33 de fixtures já listados | gitleaks `origin/main..HEAD` limpo |
| `306daeb8b` | fechamento onda 1, W2 (lane Devin): U7 editor externo e `/memory edit` via cross-spawn sem shell, arquivo como um argv (vermelho: `Tests 4 failed`); U8 `mcp` stdio chama `%SystemRoot%\\System32\\taskkill.exe` (vermelho: `expected 'taskkill'`); U10 `searchV2` usa `--sort=path` (paginação sem ordem total duplicava/perdia: `[e,d,c,d,a]`; custo medido 5,3×, só no escopo experimental v2); U9 e U11 rejeitadas com motivo no doc W2 (U9 exige shutdown assíncrono fora do escopo; U11 muda telemetria do usuário, decisão do dono) | search/memory/external-editor/codemode 180/180, mcp transports 59/59; tsc 0; biome limpo |
| `921a223dd` | fechamento onda 1, ciclos (lane Devin): `jobs` importa dos módulos donos em vez dos barrels de `host`; `actingFor` vai para `remote/acting-for.ts`; `RUN`/`UNCHANGED` para `store/reads/refresh.ts`; `orderColumns`/`indexColumns` para `columns/columns.ts`. depcruise `no-runtime-circular` em chord 15 → 0 | store 696, remote 693, jobs 117, host 1663 passed (lane); tsc 0 |
| `65c704cf0` | fechamento onda 1, ciclos (lane Devin): `run.ts` não importa `generation.ts`; a definição de geração é parâmetro de `startRun`/`createGeneration`/`admitSubmission`, `Harness` injeta `GenerationTask` em `Submissions`. depcruise em durable 8 → 0 | model-requests/submissions/run-control/failure-recovery 448, workerd wake 3 (lane); check-entry-graphs dentro do orçamento |
| `22661fe6a` | fechamento onda 1, ciclos (lane Devin): `virtual-modules` deixa de importar `index.ts` (entries `cli/run.ts` e `rpc-entry.ts` registram o namespace antes de carregar extensões); codemode move constantes para `execute/store.ts` e `execute/declarations.ts`; `createAgentSessionFromServices` vai para `sdk.ts`. depcruise em coding-agent 21 → 0; no repo inteiro (4 pacotes TS) 44 → 0. Relatório `closure-wave-1-coding-agent-ciclos.md` | agent-session 297, extensions 4266, modes/entry/cli 1235 passed (lane); depcruise 0 em coding-agent, chord, durable e mcp; tsc 0 |
| `935ce4835` | fechamento onda 2, W4 (lane Devin): U2 sem UI e sem opt-in (`NYCODE_ENABLE_SDK_FILE_CHECKPOINTING=1` ou `fileCheckpointingEnabled: true`) não cria sombra nem dispara `git` (vermelho: `no git at session_start, 6 !== 0`); U3 todo `git` do checkpoint com `timeout` de 30 s, estouro desliga checkpoints da sessão com um aviso (vermelhos: `expected undefined to be 30000`, `5 !== 3`); doc `settings.md` e seção 4.1 do doc de gaps | git-checkpoint 111/111 (8 novos); tsc 0; biome limpo |
| `76a2eea24` | fechamento onda 2, inventário (lane Devin): H-049 `parseSessionEntryLine` descarta `message` sem objeto com `role` (vermelho: `bad1, bad2, bad3` contra `[m1]`; corrida do mirror-batcher não reproduzida, segue aberta); H-052 `NYCODE_GUARD_FAIL_OPEN` com dono único `permissions/guard/fail-open.ts` (sub-pontos de timeout e trust seguem abertos); H-048 `nycodeSameContextMessage` sem `any`; H-053 `Effect` do `question-nav` vira união etiquetada por `kind` | git-checkpoint/session/sdk/question/_shared ui/permissions/extensions 1674/1674; tsc 0 |
| `b9e886a2c` | fechamento onda 2, inventário (lane Devin): H-058 `isCurrentOnly` só em `storage/document-rules.ts` (cópia de `sqlite/schema/rows.ts` removida), cast aberto de `TaskId` no teste de recovery estreitado pelo `status`; H-057 a cópia de `edit-diff.ts` fica (durable roda em workerd/browser e não pode depender do coding-agent, que usa `fs`), cabeçalho nomeia o original e as divergências | durable storage + harness/tasks 669 passed, 2 skipped; tsc 0 |
| `7c6a273a8` | fechamento onda 2, inventário (lane Devin, refeita: a 1ª tentativa editou `~/source/nycode` por engano e foi desfeita edição por edição, contagem de arquivos alterados daquele checkout de volta a 147): H-025 `.nycode/extensions` no `tsconfig` e no Biome (handler de `session_switch`, evento inexistente, removido); H-026 `/ir` com URL de issue falha cedo e acionável sem `issue-analysis.yml` (vermelho: `resolveIssueGistId is not a function`, 3 falhas); H-027 `skills:` de subagente busca `.nycode/skills` do projeto confiável, mais próximo primeiro (vermelho: 4 falhas) | subagent + harness 623 passed, 1 skipped; tsc 0; biome limpo |
| (este) | fechamento onda 2, inventário (orquestrador): `erros-historico.md` marca H-025, H-026, H-027, H-048, H-057 e H-058 corrigidos com fix e teste; H-049, H-052 e H-053 abertos e parciais com o que falta | abertos 20 → 14, corrigidos 26 → 32 (contagem conferida por script nas linhas da tabela); markdownlint limpo |

Cota de Gemini esgotada nas duas contas: acp2 até 2026-12-10T19:27Z, acp com 2% semanais até 2026-12-11T03:52Z (as lanes EXT36, 37, 39 e 40 pararam por cota e deixaram relatórios parciais). As células restantes (EXT36, 37, 39, 40–49, core, AI, chord, durable) esperam as lanes; as re-exportações `// epic-integration:` (plan-mode, subagent core, settings-manager, resource-loader, package-manager) saíram: os 44 importadores apontam para o módulo dono (script `/tmp/epic-unfacade.py`).

Estrutura em `a0883ea11` (sem saída de build, 2026-12-04): 251 achados (134 arquivos acima de 800 linhas, 117 diretórios
acima de 7); por área: `apps/p3` 63, `apps/p2` 58, `chord` 44, `apps/p4` 43, `coding-agent` 11, `durable` 10, `ai` 5, outros 17.
A maior parte veio dos apps adicionados pela `main`.

Estrutura (sem saída de build): 327 (base) -> 275 -> 257 em `ab68d66dd` -> 236 na drenagem 4 (193 arquivos acima de
800 linhas, 43 diretórios acima de 7). Acima de 7 arquivos: `apps/p2` 29, `apps/p3` 6, `ai` 3 (`src` 22, `src/providers`
96, `test` 225), `scripts` 2 (`scripts` 81, `scripts/fork` 8), `coding-agent` 1 (`test` 356), `p2-mac` 1, `bench/suites` 1.
Acima de 800 linhas: `coding-agent` 47, `chord` 41, `durable` 33, `apps/p2` 27, `ai` 17, `tui` 14, `apps/p3` 13,
`scripts` 1. Depois do merge em `0ed4c70f8`: 236, igual (`ai/test` com 227 arquivos diretos, `coding-agent/test`
com 362).

## Fila de estrutura do diff do épico

`structure_changed.py` sobre `merge-base(origin/main)..HEAD` em 2026-12-05, depois das divisões acima: 48 arquivos acima de 800 linhas e 32 diretórios acima de 7 arquivos de código. O gate só olha arquivos tocados pelo PR, então todos bloqueiam o PR do épico. Os `.html` de `packages/chord/docs` e `apps/p3/docs` entram na conta porque `structure.py` lista `.html` como código.

Arquivos:

- `apps/p2/plugins/sessions/tui.ts`: 1223
- `apps/p3/docs/archive/coding-flow/index.html`: 2444
- `apps/p3/docs/archive/people/index.html`: 801
- `apps/p3/docs/archive/rundown/index.html`: 1925
- `apps/p3/docs/slices/01-base-and-sessions/walkthrough/index.html`: 2761
- `apps/p3/docs/slices/26-release/walkthrough/index.html`: 2992
- `packages/chord/docs/dependencies/index.html`: 2641
- `packages/chord/docs/guide-plugins-hosts/index.html`: 964
- `packages/chord/docs/tutorial/index.html`: 2122
- `packages/chord/src/jobs/runs/records.ts`: 947
- `packages/chord/src/link/codecs/binary.ts`: 1040
- `packages/chord/src/node/app/app.ts`: 1000
- `packages/chord/src/node/plugins/sources/watcher.ts`: 1237
- `packages/chord/src/node/workers/workers.ts`: 1219
- `packages/chord/src/remote/consumer/remote-object.ts`: 1119
- `packages/chord/src/remote/provider/hold.ts`: 1114
- `packages/chord/src/remote/provider/provider.ts`: 864
- `packages/chord/src/store/cache.ts`: 1060
- `packages/chord/src/store/reads/read-plan.ts`: 1103
- `packages/chord/src/store/store.ts`: 881
- `packages/chord/test/host/admission/route-admission.test.ts`: 1109
- `packages/chord/test/host/cached-table.test.ts`: 1035
- `packages/chord/test/host/grantable-model/runner.ts`: 915
- `packages/chord/test/host/object/follow.test.ts`: 2464
- `packages/chord/test/host/ordered-list.test.ts`: 1761
- `packages/chord/test/host/ordered-source.test.ts`: 1688
- `packages/chord/test/host/queries/list.test.ts`: 3494
- `packages/chord/test/host/queries/query-reader.test.ts`: 980
- `packages/chord/test/host/reference/reference.test.ts`: 1336
- `packages/chord/test/host/routing/route.test.ts`: 1429
- `packages/chord/test/link/protocol/message.test.ts`: 1166
- `packages/chord/test/node/plugins/sources/watcher.test.ts`: 2110
- `packages/chord/test/store/reads/read-plan.test.ts`: 1338
- `packages/coding-agent/examples/extensions/agent-workflows/subagent/index.ts`: 1336
- `packages/coding-agent/examples/extensions/games/tic-tac-toe.ts`: 1063
- `packages/coding-agent/examples/extensions/overlays/overlay-qa-tests.ts`: 1456
- `packages/coding-agent/src/main.ts`: 1687
- `packages/coding-agent/src/package-manager-cli.ts`: 1258
- `packages/durable/src/codemode/codemode.ts`: 1149
- `packages/durable/src/env/node.ts`: 1318
- `packages/durable/src/harness/types.ts`: 1240
- `packages/durable/src/storage/jsonl/storage.ts`: 829
- `packages/durable/src/testing/storage/storage-conformance.ts`: 2065
- `packages/durable/src/types.ts`: 1495
- `packages/env/daemon/src/sys/unix.rs`: 813
- `packages/env/test/agent.test.ts`: 977
- `packages/mcp/test/client/client.test.ts`: 984
- `packages/mcp/test/transports/http/streamable-http.test.ts`: 1001

Diretórios:

- `apps/p2/plugins/models/`: 14
- `apps/p2/plugins/prompt/`: 8
- `apps/p2/plugins/sessions/`: 20
- `apps/p2/src/hosts/`: 32
- `apps/p2/src/runtime/`: 70
- `apps/p2/src/tui/`: 9
- `apps/p2/src/tui/components/`: 16
- `apps/p2/test/p2/`: 292
- `apps/p3/test/`: 20
- `packages/ai/src/`: 21
- `packages/ai/src/api/`: 15
- `packages/ai/src/providers/`: 96
- `packages/ai/src/utils/`: 9
- `packages/ai/test/`: 17
- `packages/chord/src/contracts/`: 13
- `packages/chord/src/host/`: 23
- `packages/chord/src/store/`: 22
- `packages/chord/test/`: 8
- `packages/chord/test/bench/`: 16
- `packages/chord/test/contracts/`: 9
- `packages/chord/test/host/`: 19
- `packages/chord/test/host/fixtures/`: 8
- `packages/chord/test/state/`: 8
- `packages/chord/test/store/`: 25
- `packages/coding-agent/src/modes/interactive/`: 8
- `packages/coding-agent/src/modes/rpc/`: 9
- `packages/coding-agent/test/`: 31
- `packages/durable/src/images/`: 9
- `packages/durable/test/`: 12
- `packages/durable/test/benchmarks/harness/`: 8
- `scripts/`: 75
- `scripts/fork/`: 8

## Drenagem 4 (2026-12-02 à noite)

O dono mandou parar as lanes e salvar. Nenhuma lane viva; o que ficou em disco foi integrado e verificado:

| Verificação | Resultado |
|-------------|-----------|
| `npm run check` | 0 (Biome regravou 155 arquivos: ordem de imports depois dos movimentos) |
| `npm --prefix apps/p2 run check` | 0 |
| `npm run build` | 0 (`Built packages/coding-agent/dist/bundle (86 files, 12.9 MiB)`); `dist/bundle/cli.js --version` -> `2.0.3`; os 10 chunks preguiçosos (OAuth, Bedrock) importam com o export esperado |
| `python3 scripts/ci/lint/boundaries/layer_boundaries.py` | `1884 files checked, 0 violation(s)` (estava em 39) |
| `node scripts/check-entry-graphs.mjs` | `Entry point graphs are within budget.` |
| especificadores de `vi.mock` | 0 apontando para nada |
| `packages/tui` (node:test, pacote inteiro) | 1258 testes, 1256 passam, 2 pulados, 0 falham |
| `packages/env` daemon | `cargo check --locked` 0 (o split em `files/`, `programs/`, `watch/`, `sys/windows/` compila) |
| Vitest dirigido | coding-agent 6 arquivos / 43 testes; ai `stream-idle-wiring` 6; `apps/p2` `worker-base` e `worker-oauth` 5 |
| pytest dos 2 testes Python editados | 68 passam |

O que as lanes quebraram sem relatar e a drenagem consertou:

- Bundle do binário: os fluxos OAuth e o Bedrock são chunks preguiçosos nomeados por caminho; o layout do `ai` mudou
  os caminhos e `scripts/build-coding-agent-bundle.mjs` passou a gerar chunks que o carregador não acha. Corrigido
  (`lazyEntryPoints` por `<fluxo>/<provedor>`, `entryNames: "[dir]/[name]"`).
- Cobertura de tipos perdida: `packages/coding-agent/examples/tsconfig.json` incluía um teste pelo caminho antigo; o
  `include` não casava mais nada e o `tsc` passava calado. Caminho novo posto.
- Linter de camadas: 39 violações (chaves de `EXTENSION_REQUIRES` com os nomes antigos; regra de `src/utils` sem
  diretório). Chaves renomeadas, `LOW_LEVEL_AREAS` criada, espelho no `.dependency-cruiser.cjs`.
- Classificador do bench (`UI_EXTENSIONS`), gate de UI (`nycode-ui-final-gate.sh`), `knip.json`, `build:binary`,
  `build-binaries.sh`, `scripts/fork/rename.py`, 5 testes que nomeavam caminho de fonte movido,
  `.nycode/skills/add-llm-provider.md`, `packages/ai/README.md`, `docs/MEMORY.md`, `.nycode/skills/terminal-design.md`.

Ferramentas novas do orquestrador (`~/.local/state/nycode-epic/bin/`): `check-path-fragments.py [prefixo]` (fragmentos
de caminho que nomeavam algo na base e não nomeiam mais; 675 restantes, cerca de 650 em `.md`/`.html`, que vão para
uma lane de docs no fim), `check-config-globs.mjs` (padrões de config que não casam nada), `structure-summary.py`.

Arquivos de teste editados pelo orquestrador e por quê (nenhuma asserção removida ou afrouxada):
`stream-idle-wiring.test.ts`, `worker-base.test.ts`, `worker-oauth.test.ts`, `rpc-bidirectional.test.ts`,
`catalog.test.ts` (cada um nomeava um caminho de fonte que mudou); `test_layer_boundaries.py` (o diretório-chave da
regra, `utils`, deixou de existir: mesma asserção sobre a área nova); `test_affects.py` (chaves renomeadas e um caso
acrescentado).

Estado em disco das lanes que morreram sem handback (retomar pelo disco, não pelo Diário, que parou antes):

| Lane | Relatório | Em disco |
|------|-----------|----------|
| T1 editor | `09a` | `editor.ts` 2638 -> 702 linhas, dividido em `editing/`, `completion/`, `text/`, `editor-document.ts`; `editor.test.ts` dividido em 10 arquivos (o `D` do índice é esperado); 4 achados corrigidos por TDD (U09A-001, 002, 003, 008) |
| T2 markdown, entrada | `09b` | só inventário |
| T3 runtime, layout | `09c` | mapa `T3-1` aplicado (testes renomeados); só inventário no relatório |
| T4 tela alternativa | `09d` | testes novos `exit-paths` e `host-callbacks`; `tui-alt-screen.ts` ainda com 1873 linhas |
| T5 teclado, terminal | `09e` | `keys.ts` 1539 -> 33 linhas, dividido em `key-ids`, `key-matching`, `key-parsing`, `protocol/` |
| L03 env | `10c` | 8 achados corrigidos (U10C-001 a 008, TDD); split do daemon Rust feito e compilando; falta `cargo fmt`, testes hostis e o relatório. O `cargo test --locked` da última execução travou num impasse de buffer de pipe do binário de teste |
| L02A nomes das extensões | `02a` | 13 de 15 diretórios renomeados; faltam os lotes 04 (`diagnostico` -> `diagnostics`), 08 (`hooks` -> `claude-hooks`), 16 (nomes de arquivo em português) e 17 (`ui/btw` -> `ui/side-question`), com os mapas prontos em `layout-maps/L02A-*.tsv`; o orquestrador aplica |

## Depois da drenagem 4: vazamentos, merge e relançamento (2026-12-02, 18:00 a 19:00)

Varredura de vazamentos do checkpoint 4 (o `pre-commit.sh` barrou o commit três vezes; nada foi afrouxado):

- Defeito em `scripts/check-leaks.sh --staged`, corrigido por TDD. O trufflehog 3.99.9 só aplica `--exclude-paths`
  quando anda num diretório; com arquivos passados como argumento ele ignora a lista. Um arquivo de `TH_EXCL` era
  varrido no modo `--staged` e não no modo completo. `scan_trufflehog_files()` tira da lista os arquivos que casam
  `TH_EXCL` antes de chamar o trufflehog. Vermelho: `FAIL trufflehog skips an excluded named file (rc=1)`; verde:
  `selftest: PASS` (9 linhas `ok`); `shellcheck` e `shfmt -i 2 -d` limpos.
- `.gitleaks.toml`: uma allowlist nova, por caminho e regex de linha, para as duas chaves públicas ed25519 falsas do
  teste de injeção de linha em `known_hosts` (`packages/env/test/ssh/host-keys.test.ts`).
- `.leak-allow`: 26 entradas por caminho, com regex estreita. 78 ocorrências já estavam na base (o arquivo mudou de
  caminho ou foi editado) e 8 são links cuja parte de caminho mudou: handle público do GitHub, caminhos de máquina
  do autor do upstream, homes falsos de teste.
- `06a-ai-src-layout.md:264` citava o caminho real da worktree; reescrito para `<raiz da worktree>`.

Merge de `origin/main` (`ca986040f`, PR #503):

- Conflitos só em blocos de import de `core/agent-session/agent-session.ts` e `test/http-dispatcher.test.ts`
  (caminhos do ramo mantidos, nomes novos do main acrescentados).
- O main criou `src/utils/tool-result-cap.ts` num diretório que o épico dissolveu. Destino:
  `src/core/tools/tool-result-cap.ts` (política de tamanho da saída de ferramenta, ao lado de `truncate.ts`; 7
  arquivos diretos). A sugestão do git (`src/fs/`) deixaria 8 arquivos lá. Linha acrescentada em `applied-moves.tsv`.
- `repair-specifiers.py --apply`: 9 especificadores dos arquivos novos do main apontavam para caminhos de antes do
  layout (`observed-ceiling.ts`, 5 testes novos do `coding-agent`, `openai-codex-websocket-proxy.test.ts` do `ai`).
- Verificação na árvore do merge: `tsc --noEmit` 0 erros; `layer-boundaries: 1886 files checked, 0 violation(s)`;
  `Entry point graphs are within budget.`; estrutura 236; Vitest em ambiente limpo: `coding-agent` 11 arquivos / 61
  testes, `ai` 3 arquivos / 13 testes.
- Os documentos que vieram do main em `docs/audits/kimicode-vs-nycode/` têm 7 ocorrências da lista de
  identificadores. Permitidas por caminho e regex estreita (3 entradas) para o merge passar; é achado do main, não
  deste ramo (ver a seção seguinte).
- Arquivos de teste editados no merge e por quê (nenhuma asserção mexida): `http-dispatcher.test.ts` (conflito: o
  import novo do main com o caminho movido); `tool-result-cap.test.ts`, `main-startup-model-fallback.test.ts`,
  `observed-context-ceiling.test.ts`, `resume-retired-model.test.ts` e `openai-codex-websocket-proxy.test.ts`
  (especificadores de import de fontes movidas).
- O `dist/` de `ai` e `coding-agent` ficou velho em relação às fontes do merge: `npm run build` na próxima drenagem,
  antes dos testes que dependem de `dist/`.

Relançamento das lanes (teto de 5):

- A retomada (`subagent {resume}`) de T1, T3, T4 e L03 morreu no primeiro turno com `429 rate_limit_error`: limite de
  uso da conta `anthropic3`, espera pedida de 11090 s (volta por volta das 21:50). A retomada reusa os argumentos
  guardados da execução (o provedor antigo) e ignora o `model` passado na chamada e a política de roteamento atual,
  que só permite `anthropic/*`. Ids de execução em primeiro plano (`fg-...`) não são retomáveis.
- Saída: lanes novas na conta `anthropic`, cada uma com as notas recuperadas da transcrição da execução morta
  (`~/.local/state/nycode-epic/bin/recover-lane-notes.py`: arquivos lidos e escritos, suspeitas e planos que não
  chegaram ao relatório; os briefs dizem que são dicas não verificadas). Transcrições e notas em
  `~/.local/state/nycode-epic/recovered/`. Para saber por que uma execução morreu: últimos registros da transcrição
  (`/tmp/nycode-bg-session-*/*nycode-bg-<id>-*.jsonl`, campo `errorMessage`).
- Vivas desde 18:50: T5 `bg-4acd69fc`, T1 `bg-0d9ed015`, T3 `bg-2b80e429`, T4 `bg-9d564bf4`, L03 `bg-31d9d1ec`
  (Opus, esforço alto).

## Drenagem 5 (2026-12-02, 21:55 em diante)

O dono parou à mão as quatro lanes vivas (L14A, L14B, CH08, CH10) e trocou a política de roteamento. A sessão foi
reiniciada: as transcrições dessas quatro execuções sumiram e os ids antigos não são mais retomáveis; cada lane
recomeça do próprio relatório. Snapshot antes de mexer: `refs/epic-snapshots/20261202-215829` (`8c51d48e4`).

Entregue desde o checkpoint 4 (o que cada handback diz; a conferência contra o disco está na coluna da direita):

| Lane | Relatório | Entrega | Conferência do orquestrador |
|------|-----------|---------|-----------------------------|
| T1 editor | `09a` | 8 achados corrigidos, 1 falsificado; área 237/237 | feita (ripples de `keybindings.ts` esperam o dono) |
| T3 runtime, layout | `09c` | 5 defeitos por TDD; `tui.ts` dividido | feita (seção no relatório; 3 vermelhos reobservados) |
| T4 tela alternativa | `09d` | 5 defeitos por TDD; `tui-alt-screen.ts` 1873 -> 776 | feita (3 vermelhos reobservados) |
| T5 teclado, terminal | `09e` | 13 achados; U09E-010 espera o dono | feita (3 vermelhos reobservados) |
| T6 texto, imagem, autocomplete | `09f` | 8 achados por TDD | feita (seção no relatório; 10 vermelhos reobservados) |
| T2 markdown, entrada | `09b` | 27 achados, 25 corrigidos (U09B-027 incluído), 2 registrados | **pendente** |
| L03 env | `10c` | 6 defeitos por TDD; TS 145 + 1 pulado, cargo 28 | feita |
| L02A nomes das extensões | `02a` | 15 de 15 diretórios (os 4 lotes finais aplicados pelo orquestrador) | feita; falta fechar o relatório |
| L05C testes `core` | `05c` | 229 movidos; `compare` `0 differences` (3821/3/21) | **pendente** |
| L05D testes `extensions` | `05d` | 403 movidos; `compare` `0 differences` (3768/0/2) | **pendente** |
| L05E testes `modes`, `cli` | `05e` | 148 movidos; `compare` `0 differences` (1164/0/32) | **pendente** |
| L06B testes do `ai` | `06b` | 224 testes em 79 diretórios; `compare` `0 differences` (2125/0/880) | **pendente** |

Lanes interrompidas pelo dono (estado em disco; `tsc --noEmit` do repositório: 0 erros):

| Lane | Relatório | Em disco | Próximo passo |
|------|-----------|----------|----------------|
| L14A bench núcleo | `14a` | U14A-001 (posto do percentil do BCa) e U14A-003 (pontuação D7 sobre tarefas não pareadas) corrigidos por TDD em `bench/stats.py` | fechar as suspeitas S04 a S09; ler `gate.py` em diante |
| L14B bench contratos, métricas | `14b` | nenhum código alterado; 12 suspeitas (U14B-008 alta) | ler `bench/audit` e `bench/faults`; TDD das 12 |
| CH08 chord `host/*`, `queries` | `07f-chord-ch08.md` | U07-CH08-001 e 002 corrigidos; fontes lidos, testes não | ler os testes; dividir `host.ts` (2042) e `host.test.ts` (2067) |
| CH10 chord `host/object`, `status` | `07f-chord-ch10.md` | U07-CH10-001 corrigido; `object.test.ts` movido para `object/lifetime.test.ts` (2479 linhas, ainda inteiro) | suspeitas S2 a S4; dividir `attempt.ts`, `object.ts` e os dois testes |

Defeito das ferramentas de movimento, achado e fechado nesta drenagem:

- `apply-move-map.py` reescrevia literal relativo FORA de posição de import. Quatro linhas estragadas, uma delas
  código de produto: `normalizeExactPattern` em `core/resources/package-manager.ts` (o `./` de padrão exato virou
  outro texto no checkpoint 4). Restauradas; teste de regressão novo ("matches force-include and force-exclude
  patterns written with a ./ prefix": vermelho `expected false to be true`, verde 148/148). A ferramenta agora só
  mexe em literal de pontos (`./`, `../..`) quando a instrução cita o lugar do arquivo (`__dirname`,
  `import.meta`, `fileURLToPath` ou variável atribuída de um deles) e imprime `REVIEW` para cada literal fora de
  import que reescreve ou mantém. Ferramenta nova `audit-path-literal-rewrites.py` compara os literais com as bases.
- `rewrite-path-mentions.py` tinha o mesmo defeito na segunda passada: ia trocar `"../CHANGELOG.md"` (dado de teste
  do caso `changelogPath`) em `package-manager.test.ts:748`. Corrigido com a regra da ferramenta de movimento (uma
  dona: `statement_mentions_location` em `apply-move-map.py`); cada literal sai numa linha `REVIEW`, reescrito ou
  mantido. Autoteste cobre o caso.
- Caminho para diretório ignorado pelo git não é reescrito por nenhuma das duas:
  `packages/chord/test/contracts/schema/constructors.test.ts:124` apontava para `node_modules/typescript/bin/tsc`
  com um nível a menos desde o layout dos testes do chord (checkpoint 2) e o teste falhava só na suíte inteira
  (`expected [ '', 1 ] to deeply equal [ '', 0 ]`). Corrigido. Ferramenta nova `audit-anchored-literals.py`: 1 `MOVED`
  (este), 23 `MISSING` lidos (arquivos que o teste cria, saídas de build, caminhos relativos à raiz do pacote).

Listas por nome e por regex que nenhuma ferramenta vê, corrigidas à mão nesta drenagem:

- `docs/specs/0005-core-scope.md`: 15 linhas de extensão com os nomes de antes da L02A (`core_scope.py` falhava com
  15 `missing` e 15 `stale`; o teste `test_core_scope.py::test_real_repo` estava vermelho desde o checkpoint 4).
- `.gitleaks.toml` (5 caminhos em regex) e `scripts/check-leaks.sh` `TH_EXCL` (4): testes movidos.
- `knip.json` (2 entradas), `scripts/ci/stryker/vitest.stryker.config.ts` (3 caminhos), `AGENTS.md` (2),
  `scripts/fork/rename.py` (1), cabeçalhos de `resources/bin/usage.mjs` e do transcript do statusline.
- `scripts/ci/lint/structure_changed.py` `OWN_PREFIXES`: `test/harness/` deixou de existir; entram os diretórios de
  teste que espelham os prefixos próprios (`test/extensions/`, `test/core/permissions/`, `test/core/sandbox/`,
  `test/migrations/`, `test/resources/`).
- `residuo-allow.txt`: fixtures de hooks no caminho novo; `\pi` do LaTeX em `symbol-tables.ts` e
  `markdown-latex.test.ts` (a ripple R3 da T2 mandava apagar a linha; o caso de teste só mudou de arquivo);
  entradas novas para o diretório do épico, as duas pesquisas de 2026-12-02 e o nome de pacote em `knip.json`.
  `criterio2-allow.txt`: fixtures de hooks. `structure-upstream.txt`: saíram as duas linhas de `tui/src/markdown`.
- `.leak-allow`: 24 entradas por caminho com regex estreita (cada linha já estava na base: caminhos de máquina do
  autor do upstream, handle público, homes falsos de teste). Três relatórios de lane citavam o home real da máquina:
  reescritos para `~/.local/state/...`.
- `bench/tests/test_rounds.py::test_coverage_map_suggestions_ac8`: o dado de entrada nomeava `extensions/hooks`, que
  a L02A renomeou; passou a `extensions/claude-hooks` (a asserção não mudou). `test_affects.py:29`: caminho de exemplo.

Verificação do checkpoint 5 (árvore do commit `5b5f692b1`, nenhuma lane viva):

| Verificação | Resultado |
|-------------|-----------|
| `npm run check` | 0 (`Checked 4165 files in 9s. No fixes applied.`, grafos de entrada, install-lock, `tsc`, smoke do navegador) |
| `npm run build` | 0 (`Built packages/coding-agent/dist/bundle (86 files, 12.9 MiB)`; `cli.js --version` -> `2.0.3`) |
| `./test.sh` | saiu 1 por duas regressões do épico, corrigidas e rodadas de novo: chord `constructors.test.ts` (9/9) e coding-agent `tool-renderer-examples.test.ts` (3/3; procurava dois exemplos no diretório de antes do layout dos exemplos; a L05C tinha registrado as 3 falhas como "já existiam"). Demais números: scripts 96, agent 168, ai 2125 (880 pulados), chord 3830 (72 pulados), codemode 255, coding-agent 9350 (56 pulados), durable 2042 + 2042 + 555 + 38, env 145, evals 107, mcp 183, schema 8772, telemetry 77, tui 1653 |
| `node --test` do `coding-agent` (não rodou no `./test.sh` porque o Vitest falhou antes) | `tests 129 / pass 129` |
| `pytest bench scripts/ci scripts/fork/tests` | `791 passed, 6 subtests passed` |
| `core_scope.py`, `residuo.py`, `criterio2.py`, `check-refs.py`, `skill_lint.py`, `layer_boundaries.py` | todos 0 (`layer-boundaries: 1933 files checked, 0 violation(s)`) |
| Vermelho da T2 reobservado (`node-test-red-check.py`, 6 especificações U09B-001, 002, 003, 009, 019, 027) | `6 proven, 0 not proven` |
| Estrutura | 221 (179 arquivos acima de 800 linhas, 42 diretórios acima de 7); `packages/tui` com 0 |
| Varredura de vazamentos (`check-leaks.sh --staged`) | gitleaks, trufflehog e identificadores limpos |

Com isso a T2 passa a **verificada** e os layouts L05C, L05D, L05E e L06B ficam provados pela suíte inteira verde
(falta só a leitura integral dos relatórios `05d` e `06b` e a integração dos 72 arquivos).

Guarda nova do harness vista nesta rodada: com a trava de modelos ligada, o `bash` recusa comando que limpa o
ambiente (`env -i`). O ambiente limpo dos testes passou para `~/.local/state/nycode-epic/bin/clean-env.sh`, que tira
tudo menos `PATH` e a trava; o contrato de lane e o brief de scripts e bench foram atualizados.

## Drenagem 6 (2026-12-02, 22:25 em diante)

As 5 lanes relançadas depois do checkpoint 5 (L14A, L14B, F2-A, F2-D, F2-G, Sonnet) morreram em 7 a 11 turnos com
`429 rate_limit_error` da conta das lanes (espera pedida de cerca de 15 900 s; volta por volta das 02:50). Deixaram só
relatórios vazios (`06c-ai-f2-{a,d,g}.md`) e duas linhas de diário em `14a` e `14b`. Sem lane viva, o orquestrador fez
a integração:

- **L05F** (`05f-coding-agent-test-layout-remaining.md`, mapa `layout-maps/L05F-remaining.tsv`): os 72 testes do
  `coding-agent` que estavam fora do espelho, mais 4 que abriram espaço. `test/harness/` não existe mais; a raiz de
  `test/` não tem arquivo de código. Prova: suíte inteira do pacote igual à de antes (`Test Files 935 passed | 5
  skipped (940)`, `Tests 9353 passed | 56 skipped (9409)`; `node --test` 129/129); `tsc` do repositório e da config
  dos exemplos 0; `audit-anchored-literals.py` `0 MOVED`. Um literal de template corrigido à mão
  (`scripts/generate-schemas.test.ts:43`); o `include` de `examples/tsconfig.json` nomeava o teste do exemplo
  `subagent` pelo caminho velho e o tirava do `tsc` em silêncio (mesmo defeito da drenagem 4).
- Consumidores: `tsconfig.json`, `.leak-allow`, `scripts/check-leaks.sh:20`, `scripts/harness/ui-gates/*`, seção 5 de
  `.nycode/skills/add-llm-provider.md` e de `packages/ai/README.md` (ripples 7 e 8 da L06B). Commit `9ceda4e77`.
- **Integração do `tui`** (checkpoint 7): ferramenta nova `repoint-barrel-imports.py <barril> [--apply]`, que lê as
  reexportações temporárias de um arquivo dividido e aponta cada importador para o módulo dono de cada símbolo. Aplicada a
  `keyboard/keys.ts` (8 importadores; o arquivo foi apagado), `autocomplete/autocomplete.ts`, `markdown/markdown.ts` e
  `tui/tui.ts` (37 arquivos, entre eles `src/index.ts` e um teste do `coding-agent`). Saiu também o `export { visibleWidth }`
  de `tui.ts` (nenhum importador) e a cópia de `OSC133_ZONE_PREFIX` em `tui-alt-screen.ts` (ripple da T3; agora importa
  de `tui/component.ts`). Nenhum marcador `// epic-integration:` resta no repositório. CHANGELOG do `tui`: as linhas das
  lanes T1, T3, T4, T5 e T6 entraram em `[Unreleased]` (duas em `### Changed`: `getDefinition` lança; o editor tira
  bytes de controle de texto programático). Prova: `tsc` 0; pacote `tui` inteiro `tests 1411 / pass 1409 / fail 0 /
  skipped 2`; `node-test-red-check.py` com as 25 especificações: `25 proven, 0 not proven`; teste do `coding-agent`
  com import mudado 41/41.
- Ripples do `tui` decididos sem mudar código: (a) T1 pedia exportar `findPasteEndIndex` de `stdin-buffer.ts` para o
  Editor; falsificado como defeito: no caminho real o terminal reembrulha a colagem e `takePasteContent` tira os dois
  marcadores do conteúdo, então um marcador falso colado nunca chega ao Editor como fim de colagem. (b) T1 pedia
  `shift+backspace` e `shift+delete` como teclas padrão de `tui.editor.deleteChar{Backward,Forward}`: `shift+backspace`
  já é o padrão de `app.queue.drop` no `coding-agent` (`core/keybindings/keybindings.ts:89`), então o padrão novo
  cria conflito de atalho: decisão do dono, junto com `shift+space` (id novo). As três teclas fixas em `editor.ts`
  continuam e são achado aberto contra a regra do `AGENTS.md`. Commit `018d373b6`.
- `fast-check` declarado como devDependency fixa (4.11.0) em `agent`, `codemode`, `evals`, `mcp`, `schema`, `telemetry` e
  `tui` (ADR-0034; lockfile com só as sete entradas de workspace; install-lock sem mudança). Commit `598b5a56a`. As
  lanes desses pacotes passam a poder escrever testes de propriedade.

Código do orquestrador depois da regra do dono "só código agora, testes e gates no fim" (nada rodado; cada correção
com o teste escrito antes, vermelho e verde na verificação final):

- bench: L14B U14B-001 a 012 e L14A U14A-004 a 006 corrigidos; S04 da L14A vai ao dono (mínimo de tarefas pareadas);
  S07 e S08 falsificadas. Commits `94bcbb69a`, `c6b26d5f2`, `920797ae7`, `ac25f3ba0`, `d8431ffce`, `024231717` e os
  registros. Nenhuma suspeita aberta nos relatórios `14a` e `14b`; falta a leitura integral do resto dos arquivos.
- durable: `appendAssistant` e `convertPartial` saíram de `harness/model-requests/generation.ts` para
  `harness/model-requests/assistant-entries.ts` (o único escritor de entradas do assistente e o livro de uso).
  `documents/live.ts` deixa de importar `generation.ts`, o que quebra 4 dos 5 ciclos de runtime do `durable` no
  dependency-cruiser. Fica um: `generation.ts` -> `compaction.ts` -> `submissions.ts` -> `generation.ts` (`startRun`),
  para a lane do `durable`. Nenhum comportamento muda (mesmas funções, mesmo corpo).
- Os ciclos do `coding-agent` passam quase todos por `core/extensions/module-loading/virtual-modules.ts`, que importa
  `src/index.ts` do próprio pacote para entregá-lo às extensões: decisão de desenho do upstream, para a lane de `core`.
  Os outros dois: `extensions/codemode` (`execute.ts` -> `tool.ts` -> `execute.lazy.ts` -> `import("./execute.ts")`): a
  volta é um `import()` dinâmico de propósito (o runtime do sandbox carrega no primeiro script) e não cria ciclo de
  inicialização de módulo; decidir no fechamento se a regra `no-runtime-circular` do cruiser ignora arestas
  dinâmicas (com ADR) ou se o carregador muda. `extensions/subagent` (`nesting/limits.ts` -> `fleet/source.ts` ->
  `fleet/background.ts` -> `core/run.ts` -> `nesting/limits.ts`): `watchRun` chama `stopRun`; quebrar pede passar o
  `stopRun` como callback pelas opções da execução (`run.ts` também não pode importar `source.ts`), para a lane do
  `subagent`.

Medidas na árvore de `598b5a56a` (nenhuma lane viva):

| Medida | Comando | Valor (base) |
|--------|---------|--------------|
| Estrutura | `structure.py` + `structure-summary.py` | 220: 179 arquivos acima de 800 linhas, 41 diretórios acima de 7 (327) |
| `structure-upstream.txt` | `wc -l` | 56 linhas (precisa ir a 0 e sumir) |
| knip 6.49.0 (a 6.50.0 segue na quarentena do `.npmrc`) | `npx --yes knip@6.49.0 --no-progress` | 103 arquivos sem uso, 3+3 dependências sem uso, 22 não declaradas (7 depois do `fast-check`), 830 exports e 334 tipos exportados sem uso, 4 exports duplicados; saída em `~/.local/state/nycode-epic/t1/knip-cp7.txt` |
| dependency-cruiser 18.9.0 | `npx --yes -p dependency-cruiser@18.9.0 -p typescript@6.0.3 depcruise --config .dependency-cruiser.cjs --output-type err packages apps scripts` | 32 ciclos de runtime (`coding-agent` 18, `chord` 7, `durable` 5, apps 2), 0 violações de fronteira; 5554 módulos |
| `any` explícito | `rg` (`: any`, `as any`, `<any>`, `any[]`) em `packages apps scripts` | 1412 (1513) |
| `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck` | `rg` | 161 (173) |
| `TODO`/`FIXME`/`XXX`/`HACK` | `rg`, sem `.md` | 31 (31) |

Pendente da integração:
- `tui`: R2 (`src/index.ts`), ripples da T1, 37 linhas da T3, 8 da T5, R4 e R6 da T2, remoção das reexportações
  `// epic-integration:`, linhas de CHANGELOG das lanes.
- `ai`: seção 5 de `.nycode/skills/add-llm-provider.md` e de `packages/ai/README.md`; destino dos dois arquivos que
  não são teste.
- `scripts/fork/rename.py:40-41` nomeia `src/migrations/from-pi` e `test/harness/migrations/from-pi`, que não
  existem desde antes da base (achado para a lane L13C).

## Defeitos causados pelo próprio épico e corrigidos

- `doom.wasm` gravado como binário em vez de ponteiro LFS no checkpoint 3 (`ab68d66dd`); visto pelo aviso do
  `git archive` em 2026-12-03, regravado como ponteiro (mesmo `oid`), entrada em `docs/MEMORY.md`.
- U08-P1A-008: import de nome não exportado criado pela divisão da P1a; corrigido pela P1a-2; levou ao
  `check-named-imports.py`.
- Dois predicados de `retry.ts` expostos na raiz do `ai` pela F2-F (via `export *`); movidos para `error-text.ts`.

## Achados que já existiam na base (não causados pelo épico)

- `scripts/check-leaks.sh --staged` não honrava `TH_EXCL` (corrigido no checkpoint 4; ver a seção anterior).
- Documentos do PR #503 no main (`docs/audits/kimicode-vs-nycode/STATUS.md` e `implementacao.md`) têm ocorrências
  da lista de identificadores: o handle do GitHub em links de PR e, em `implementacao.md:190`, o nome do cofre de
  notas do dono com o caminho de uma nota. O `pre-commit` do próprio main barra o próximo commit que tocar esses
  arquivos. Decisão do dono: se o nome do cofre pode ficar num documento público.
- Suspeito, para a lane que revisar `src/extensions/subagent`: `resumeBackgroundRun` (`fleet/background.ts`) reusa
  `run.spawn.args` inteiro, então o `model` passado na retomada e a política de roteamento vigente não se aplicam.
  Visto em 2026-12-02: retomada pedida com `anthropic/claude-opus-5-5` rodou em `anthropic3` (provedor que a
  política já não permitia) e a ferramenta respondeu "Resumed". Confirmar com teste vermelho.

- `bash scripts/ci/seams/check-seams.sh` dava `seams 18/25` desde antes da base: K10, K17, K19, K20, K22 e K23 apontavam
  para `interactive-mode.ts`, que não tem nenhum marcador desde a divisão dele, e K11 listava o `index.ts` da extensão
  de hooks, sem marcador K11 já na base. **Corrigido na drenagem 6**: cada linha de `scripts/fork/seams.txt` nomeia os
  arquivos que têm o marcador hoje (`mode-ui/*`, `mode-actions/*`, `ui-controls`, `resume-divider`, `send-now`); a
  linha K11 perdeu a extensão de hooks. `seams 25/25`; autoteste `ok`.
- `.leak-allow` tinha 2 entradas de arquivos apagados (removidas em `bf03e74c3`).
- Testes de `agent`, `codemode`, `mcp` e `telemetry` importam `fast-check`, declarado só em
  `packages/coding-agent/package.json` (resolve por hoisting). Declarar em cada pacote num commit próprio, com
  lockfile (`NYCODE_ALLOW_LOCKFILE_CHANGE=1`), install-lock e linha no ADR.
- Trava vazia deixada pela queda no diretório git compartilhado:
  `refs/remotes/upstream/fix/11264-fullscreen-warnings.lock` (não removida; pode barrar `git fetch upstream`).
- Padrões de config que não casam nada (`check-config-globs.mjs`): `apps/p3/package.json` script `test` com
  `test/kit/*.test.ts`; `packages/env/package.json` `files` com `bin`; `packages/coding-agent/package.json` `files`
  com `containerization.md` (o arquivo é `docs/containerization.md`).
- `bench/classify/affects.py` `UI_EXTENSIONS` lista `sound-notify` e `avisos`, que não são diretórios de extensão.
- `scripts/check-entry-graphs.mjs` cita `storage/commit-batch.ts` num comentário; o arquivo não existe.
- `scripts/ci/run-static.sh` não verifica nada quando nada foi commitado (compara `BASE..HEAD`); o `mypy` local não
  tem `pytest`, então acusa erro falso em teste decorado (igual no `HEAD`).
- `packages/coding-agent/src/image/resize/image-resize.ts:102` tem `catch {}` vazio (herdado, na baseline do
  `check-empty-catch`).
- `packages/env/daemon/rust-toolchain.toml` fixa 1.96.0, que não está instalada (a efetiva é 1.100.0); o CI roda só
  `npm run build:daemon`, sem `cargo fmt` nem `clippy`.

## Ondas

| Onda | Lane | Caminhos | Relatório | Status |
|------|------|----------|-----------|--------|
| 1-2 | T1 | `knip.json`, `.dependency-cruiser.cjs` | `00-ferramentas.md` | entregue |
| 2 | W1 | auditoria de nomes | `01-nomes.md` | entregue (grupo A a aplicar, grupo B espera o dono) |
| 2 | W2, W3, W4 | pesquisa | `docs/research/2026-12-02-*.md` | entregue (unidades a implementar) |
| 2 | L07 | `packages/tui` layout | `09-tui-layout.md` | entregue (100 movimentos); fase 2 pendente (6 lanes) |
| 2 | L07B, L07C, L07D | `packages/chord` node, domínio, testes | `07b`, `07c`, `07d` | movimentos aplicados; relatórios incompletos |
| 2-3 | L07A | `packages/chord` host, store | `07a-chord-host-store-layout.md` | mapas aplicados pelo orquestrador; fase 2 pendente |
| 2-3 | L04B, L05B | exemplos e `test/suite` do coding-agent | `04b`, `05b` | mapas aplicados pelo orquestrador |
| 3 | L01 | `packages/agent` | `10a-agent.md` | **completa** (15 achados corrigidos: 2 altos, 6 médios, 7 baixos; estrutura 0; estrito 57 -> 0; 22 arquivos, 168 testes); `fast-check` declarado em `598b5a56a` |
| 3 | L02 | `packages/telemetry`, `packages/codemode` | `10b-telemetry-codemode.md` | **completa** |
| 3-5 | L03 | `packages/env` | `10c-env.md` | **verificada** (6 defeitos por TDD, 2 vermelhos reobservados; Windows e macOS não verificados; 3 ripples de CI e release para o dono) |
| 3 | L04 | `packages/schema` | `10d-schema.md` | **completa** |
| 3 | L05 | `packages/mcp` | `10e-mcp.md` | **completa** |
| 3 | L06 | `packages/evals` | `10f-evals.md` | **completa** |
| 3 | L01A | `packages/coding-agent/src/core` layout | `01a-coding-agent-core-layout.md` | entregue (fase 2: 11 grupos) |
| 3 | L03A | `packages/coding-agent/src/{cli,utils,modes}` layout | `03a-coding-agent-cli-utils-modes-layout.md` | entregue (fase 2: F2-1 a F2-7) |
| 3 | L06A | `packages/ai/{src,catalog}` layout | `06a-ai-src-layout.md` | entregue em parte: `src` (22) e `src/providers` (96) dependem de decisão do dono |
| 3 | L08 | `packages/durable` layout (testes; fonte já movida) | `08a`, `08b-durable-test-layout.md` | entregue (fase 2: P1a a P8) |
| 3-5 | L02A | `packages/coding-agent/src/extensions` nomes | `02a-coding-agent-extensions-names.md` | entregue: 15 de 15 diretórios (lotes 04, 08, 16 e 17 aplicados pelo orquestrador); relatório a fechar |
| 3-6 | T1 a T6 | `packages/tui` fase 2 | `09a` a `09f` | **verificadas e integradas** (checkpoint 7 `018d373b6`; 25 vermelhos reobservados; pacote 1409/1411, 2 pulados); ficam com o dono as teclas fixas de `editor.ts` e U09E-010 |
| 5-6 | L05C, L05D, L05E, L05F | testes do `coding-agent` (layout) | `05c` a `05f` | **provadas** pela suíte inteira (940 arquivos, 9353/56 antes e depois); L05F feita pelo orquestrador; `test/harness/` dissolvido |
| 5 | L06B | testes do `ai` (layout) | `06b` | **provada** pela suíte inteira (2125/880); ripples aplicados |
| 5-6 | L14A, L14B | bench núcleo; contratos e métricas | `14a`, `14b` | parciais (2 correções em `stats.py`; 6 + 12 suspeitas abertas); relançamento após a volta da conta |
| 5 | CH08, CH10 | chord `host` | `07f-chord-ch08.md`, `07f-chord-ch10.md` | parciais (3 correções; divisões por fazer); na fila |
| 6 | F2-A, F2-D, F2-G | fase 2 do `ai` | `06c-ai-f2-{a,d,g}.md` | morreram no 429 da conta das lanes com relatório vazio; relançamento após a volta da conta |

## Divisões de arquivos de teste pelo orquestrador (2026-12-02 23:20 a 2026-12-03)

Com as lanes paradas pela cota e a regra do dono de não rodar nada até o fim, o orquestrador dividiu por mecanismo
todo arquivo de teste acima de 800 linhas de `packages/chord`, `packages/durable`, `packages/coding-agent` e
`packages/ai` (79 arquivos) fora dos caminhos das lanes que voltam às 02:55, com ferramentas no diretório de estado
(`split-test-file.py`, `split-test-finish.sh`, `unwrap-describe.py`, `split-describe.py`,
`lift-describe-preamble.py`, `assignments-to-setters.py`, `move-lines.py`, `privatize-support-exports.py`,
`split-compare-files.py`, `split-ripples.sh`). Registros: `07f-chord-ch08.md`, `07f-chord-ch10.md`,
`07g-chord-divisoes-de-teste.md`, `08c-durable-divisoes-de-teste.md`, `06d-ai-divisoes-de-teste.md`,
`05g-coding-agent-divisoes-de-teste.md`. structure.py: 220 -> 153 achados. Ficam acima de 800 linhas em teste só
`chord/test/support/fixtures.ts` (1288, apoio do pacote inteiro), o worker de benchmark do chord (1147) e
`ai/test/api/openai/openai-completions/tools/openai-completions-tool-choice.test.ts` (1922, da lane F2-D). Prova sem rodar: os mesmos
testes e nomes, o multiconjunto das linhas de código igual (as diferenças estão listadas por arquivo) e o Biome
limpo (um corte no meio de um bloco seria erro de parse).

Achados no caminho: U07-CH12-T01 (cast mantendo vivo um import morto, corrigido); `vitest.store.config.ts` do durable
listava oito dos arquivos divididos (a execução sobre o store do Chord os teria perdido sem erro; agora globs);
`runStart` do app de chord e os `vi.mock` de hold e relay tinham caminhos relativos ao arquivo (rebaseados); referências
em comentários, num nome de teste e nas docs do pacote chord atualizadas. Ficam fora: `test/support/fixtures.ts` (1288,
módulo de apoio de todo o pacote) e `test/delta/benchmark/conversation-view-benchmark.worker.ts` (1147), para as lanes.

Mais ripples da segunda metade: a checklist de provedores do `ai` (README seção 5 e a skill `.nycode/skills/add-llm-provider.md`), um
comentário em `codemode/default-activation.test.ts`; corrigidos. O alias `StreamOptionsWithExtras` se repete em dez
arquivos de teste do `ai` (achado para as lanes do `ai`). Nas divisões de `coding-agent`, o preparo de um `describe`
externo foi para o módulo de apoio (ganchos de módulo e `let`s exportados como ligações vivas); o único caso de
reatribuição pelos testes (`package-manager`) usa setters; o único caso de duplicação (os `vi.mock` de
`rpc-prompt-response-semantics`, que o vitest aplica só no arquivo que os declara) está justificado no registro.

Suspeito de nomes para as lanes de extensões do `coding-agent` (regra 4 do goal e "code in English" do `AGENTS.md`):
identificadores em português no código, por exemplo `TODO_VERBO`, `verboTxt` e `acao` em
`src/extensions/transcript-rendering/motion/chrome.ts:74-96`. Uma busca por palavras comuns (acao, verbo, cartao,
moldura, linha, texto, cor, fundo, borda, titulo, rotulo...) acha centenas de ocorrências, concentradas em
`extensions/diagnostics/{panel,issue-log,doctor,index}.ts`, `extensions/transcript-rendering/**`,
`extensions/command-palette/{catalog,keybindings-editor}.ts`, `extensions/notify/turn-*.ts` e
`modes/interactive/notices/{reload,causes}.ts`; parte é texto de UI (que pode ser português por decisão), parte é
identificador. Separar os dois é trabalho da leitura integral de cada unidade.

Ripples fora do escopo, para as lanes do `coding-agent`: `test/extensions/transcript-rendering/tools/tools.test.ts`
tem comentários e nomes de teste em português (linhas 644-646 e outras; a regra do repositório pede inglês no código);
`src/core/session/session-manager.ts:582` diz "Exported for compaction.test.ts", e há oito arquivos com esse nome.

## Merge de `origin/main` `ab160f5f3` (2026-12-04)

Pedido do dono: "rebase da main atualizada" para continuar o épico. Feito como merge (o que este registro prescreve
num ponto de drenagem): o ramo tinha 116 commits locais, nunca publicados, e o PR final sai por squash; um rebase
reaplicaria os conflitos commit a commit.

- Antes do merge: commit de checkpoint `a33b036f3` com o trabalho das lanes CORE-RES e CORE-SET (completas) e
  CORE-CMP, CORE-MOD e CH21 (parciais, mortas em 2026-12-03 ~15:36Z); ref de backup
  `refs/epic-snapshots/pre-main-merge-2026-12-04`.
- A main andou 30 commits desde `ca986040f`, entre eles o #531 (sincronização com o upstream, 3396 arquivos,
  +426 mil linhas, parte grande no `chord`), mesclado em 2026-12-04T09:07Z apesar de o corpo dizer que precisava
  de decisão do dono. Achado de main (fora do escopo, reportado ao dono): o `ci-static` de `ab160f5f3` falha em
  `shellcheck (changed)`, `shfmt -d (changed)` e `markdownlint (changed)`, todos em arquivos vindos do upstream.
- Conflitos: 549 caminhos (451 UU, 75 DU, 11 UA, 9 UD, 1 DD, 1 AU, 1 AA). Resolvidos pelo orquestrador: os
  `package.json` (união de versões; `miniflare` fica em `5.20261123.0-beta`, ADR-0036), o `package-lock.json`
  (o da main, regerado com `npm install --package-lock-only --ignore-scripts`), os CHANGELOGs (união), arquivos da
  raiz e `docs/`. Um merge por tokens (`/tmp/epic-token-merge.py`: aplica as duas edições quando não tocam os
  mesmos tokens, registro em `/tmp/epic-token-merge.log.jsonl`) resolveu 345 dos 614 blocos.
- Numeração de ADR: a main publicou ADR-0020 a ADR-0033 enquanto o épico usava ADR-0020 a ADR-0025, inéditas. As da
  main ficam; as do épico viraram ADR-0034 a ADR-0039 no `docs/ADR.md`, nos registros deste diretório, nos
  comentários e testes que as citam e nos briefs. A main moveu `.claude/rules` para `.nycode/rules`; as citações da
  regra do Chord foram junto.
- `.leak-allow`: o slug `marcioazam/nycode` passou a `marcioazam/[Nn]ycode` nas entradas do épico, porque a main
  escreve o repositório como `Nycode` (ADR-0022).
- Especificadores de import: as linhas vindas da main nomeiam caminhos da main. A ferramenta nova
  `~/.local/state/nycode-epic/bin/fix-merge-specifiers.py` resolve cada especificador quebrado a partir do caminho
  do arquivo na main, segue o alvo pelo `applied-moves.tsv` e pela detecção de renomeação do git (movimentos
  anteriores ao registro) e reescreve; 1866 reescritos, 59 deixados para as lanes.
- O restante (269 blocos e os conflitos estruturais) foi para lanes de merge com contrato próprio
  (`~/.local/state/nycode-epic/briefs/merge-2026-12-04-common.md`, relatórios em `merge-2026-12-04/`): onda 1
  M1 `chord/src`, M2 `coding-agent/src`, M3 `ai`, M4 o resto; onda 2 M5 `chord/test`, M6 `coding-agent/test`.

## Lista de tarefas (atualizada em 2026-12-03 15:35Z)

Em curso:

- [ ] Baseline dos apps (`apps/p3` check e testes, `apps/p2` testes): run `rbf6w4`.
- [x] Onda de 2026-12-03 ~00:35 entregue e integrada no commit `2e7ce2a3a`: F2-A, F2-D, F2-G, L14A, L14B (entradas públicas
  `./api/openai-completions` e `./api/openai-responses-shared` preservadas; uma mudança de semântica da F2-D desfeita).
- [x] Onda unidade 16, F2-B, F2-C, F2-E, F2-F integrada em `5bd41bc6f`; F2-H, F2-I, CH08, CH10 (parcial) e a correção
  U16-001 em `79690cf42`. O commit `0641d1143` (duas renomeações de teste da F2-I, feitas por `git mv` com o índice
  sujo) saiu com a mensagem de `5bd41bc6f`: uma mensagem velha em `/tmp/epic-commit-msg.txt` foi reusada porque a
  escrita da nova falhou sem que eu conferisse. Regra desde então: `head -1` da mensagem antes de todo commit.
- [x] Onda 4 e seguintes integradas: `7510293cd` (CH08, F2-1, dono único de `NYCODE_OFFLINE`), `d6912cac4` (P1a,
  F2-3; CH10 por herança rejeitada), `4dfcc39c2` (F2-2, CH11), `1589f26dc` (CH10 por composição e ADR-0038, P1a-2,
  F2-1b; barrel `ai/src/types.ts` removido; dois predicados de `retry.ts` que vazavam na raiz do `ai` movidos para
  `error-text.ts`). Checagens novas: `check-named-imports.py` (0 faltas em 1124 arquivos) e `export-surface.py --rev`
  (137 entradas públicas e os curingas do `ai` sem perda contra `5b5f692b1`).
- [x] Na pausa da conta das lanes (05:29Z a ~08:00Z): F2-1c (`30b9bd248`) e o dono único de `NYCODE_OFFLINE` no `ai`
  com o ponteiro LFS do `doom.wasm` (`a21751e3a`) pelo orquestrador; durable P1b (`6213613fc`) por um fork da sessão
  principal. F2-7 e F2-6 feitas por forks e ainda sem commit: importam `mode-ui/display-text/sanitize-display-text.ts`
  da F2-4 (sem commit), então entram junto com a F2-4. O ripple 1 da F2-7 (`playArmin3d` com fallback em
  `commands.ts`) está anotado no relatório da F2-4; o ripple 2 (`environmentExternalEditorCommand`) foi aplicado.
  Ripples 1 a 4 da P1b (espera única e helpers em `test/support/`) vão para a P5b.
- [x] 2026-12-03 ~12:30Z: integradas F2-4, F2-5, F2-6, F2-7 (`coding-agent` modes/interactive e components), CH03
  (`chord/delta`: `tracker.ts` 2320 -> 261, `index.ts` 742 -> 88, ciclo de runtime quebrado), P2 (`durable` tool-calls e
  tools: `tool.ts` 1501 -> 505; `edit` corrompia arquivos não UTF-8 e reescrevia finais de linha) e P1a-3 (checkpoint
  que não é objeto). Renomes dos exports em português de `notices/` e `resume-divider/` aplicados em 11 importadores;
  barrels de `theme.ts` e `tool.ts` repontados e re-exports removidos; `check-named-imports.py` sem faltas em
  `coding-agent`, `durable`, `chord` e `apps/p2`; superfícies públicas iguais às de `5b5f692b1`; nenhuma asserção
  removida.
- [ ] Pendências abertas por esta onda: (1) [feito pelo orquestrador: `showTrustedStatus` só para texto montado
  aqui de partes saneadas; o `/share` saneia a URL e a envolve em OSC 8; testes do gist e do Radius, com uma URL
  carregando OSC 52] U03-INT-001, regressão: o saneador de `showStatus` (F2-4) tira o OSC 8 e o
  link do `/share` deixou de ser clicável; o link é nosso, só a URL precisa de saneamento (corrigir, não é decisão do
  dono); (2) P1a: checkpoints vindos de `definition.migrate` (`dispatch/resolution.ts:89`) e de `initial()`
  (`session/transaction.ts:508`) também precisam da validação de U08-P1A-009; (3) P2: `ToolControl` e o retorno de
  `prepareArguments` em `harness/types.ts` rejeitam `undefined` explícito (lane P4a); U08-ORQ-002 com proposta de dono
  único no relatório da P2 (o `edit` do durable recusa UTF-16, o do `coding-agent` edita UTF-16 LE); (4) `fast-check`
  não declarado no `package.json` do chord (decisão de dependência, ADR); (5) comentário em português em
  `test/modes/interactive/ui-controls/index.test.ts:229` e em `extensions/chat-margin/index.ts:138`; (6) dono: F2-6
  U03-F26-038 (regex do próprio usuário) e U03-F26-042 (cursor do renomear), F2-7 teclas fixas dos diálogos de extensão
  e "nycode" minúsculo no anúncio.
- [x] 2026-12-03 ~13:30Z: integradas CORE-AS (`agent-session.ts` 6096 -> 657 por composição, 84 membros públicos
  iguais, 4 defeitos), CORE-PERM (11 achados, 4 altos: `$'..'` e chaves escondiam comandos do guard, truncamento do
  classificador do modo auto, `notebook_edit` sem guard), CORE-TOOLS (6 defeitos, cabeçalhos dos renderers saneados,
  `edit-diff.ts` dividido), P3 (travamento de geração sem evento final, `generation.ts` 1352 -> 395) e CH19 (resposta
  tardia de chamada abortada, ordem dos acks do relay). Na integração: `generation.ts` da P3 tinha os 13 imports do topo
  com um `../` a mais (escritos como se estivesse em `generation/`), corrigidos; a causa raiz do travamento estava em
  `ai/src/api/lazy.ts` (`forwardStream` terminava sem mensagem final) e foi corrigida com teste; o ripple que alargava
  `CompactionSettings` foi recusado (ADR-0037: `documents/agent.ts:75` espalha sobre padrões) e o teste passou a usar
  `withUndefinedKey`, movido para `test/support/`; `seams.txt` K8, K9 e K11 apontam os arquivos novos.
- [ ] Pendências desta onda: CORE-TOOLS ripple 3 (`fs/atomic-write.ts` sem o fallback de diretório só leitura que a
  cópia morta `core/tools/file-mutation/atomic-write.ts` tem: levar o fallback ao dono e apagar a cópia) e ripple 4 (os
  renderers do subagent interpolam texto do modelo cru: lane de extensões); U01-AS-06 (`reload()` invalida o runner
  antes de recarregar settings e recursos: investigar, não decisão do dono) e U01-AS-07 (`any` em
  `nycodeSameContextMessage`); CORE-PERM leu só em parte `guard/powershell.ts`, `auto-classifier/cli.ts` e a maioria
  dos testes (lane de continuação) e deixou D1 a D11 para o dono (principal: D4, o classificador do modo auto lê
  `autoMode` de configuração de projeto, o Claude Code não); P3 leu em parte os testes de `generation`, compaction e
  context e não leu `test/tool-search/*` (continuação), e há um ciclo de runtime residual dentro do ciclo
  `compaction`/`submissions`/`generation`.
- [x] 2026-12-03 ~14:30Z: integradas CORE-PERM 2 (13 bypasses de PowerShell, `cmd /c`, `wsl`, `-EncodedCommand`,
  `[scriptblock]::Create`; `powershell.ts` dividido em `guard/ps/`), CORE-EXT (opções de extensão sobrescreviam campos
  do host, disposers que removiam registros mais novos, mensagens do worker isolado sem validação; `types.ts`,
  `runner.ts` e `loader.ts` divididos), CORE-SESS (`session-manager.ts` 3079 -> 795; ler sessão escrevia no arquivo,
  arquivos de sessão com o umask do processo, payload de outra entrada devolvido de cache), P5a (`session.ts` 2109 ->
  799, `transaction.ts` 1364 -> 359; `initial()` com checkpoint que não é objeto recusado) e CH20 (`store.ts` 1024 ->
  791; JSONL quadrático). Na integração: ADR-0039 (as fachadas `extensions/types.ts` e `session-manager.ts` ficam,
  pelo custo de sincronizar com o upstream); a regra "checkpoint é objeto JSON" tinha duas cópias e virou
  `nonObjectCheckpoint` em `definitions/tasks.ts`, agora também aplicada ao `migrate()` (teste vermelho escrito antes);
  um import quebrado de `context-projection.ts` corrigido; `ObservedCommit` repontado; mapa de cobertura do bench e docs
  de sessão atualizados.
- [ ] Pendências desta onda: o caminho da CLI que carrega extensões de projeto precisa ser conferido quanto ao trust
  (lane de `resources`; `discoverAndLoadExtensions` é um export do SDK sem trust, documentado para testes); handlers de
  extensão que não são `tool_call` sem timeout e `dispatchTieredToolCall` sem orçamento de tempo (CORE-EXT, para o
  dono decidir o limite); `createPrependPolicyGuard`, `canJumpTier`, `collectTieredHandlers` e o re-export
  `EXTENSION_TIERS` sem uso (remoção pede o dono, `AGENTS.md`); `gate.ts` lê `NYCODE_GUARD_FAIL_OPEN` por conta própria
  (duplica `runner/dispatch/tool-events.ts`); `core/resources/source-info.ts` grava `baseDir: undefined` (strict);
  CH20: `COLUMN_NAME` aceita `__proto__` e `Editor.add` grava `#schemas[name]` (suspeito para a CH21); `decodeJsonl`
  sem comprimento máximo de linha e `readHostArchive` lendo tudo em memória (dono); CORE-PERM D12 (alvos dinâmicos de
  PowerShell) com o dono; CORE-SESS U01-SESS-015 não reproduzível sem executar.
- [ ] 2026-12-03 ~14:10Z: bloqueio. A política de subagentes (`~/.nycode/agent/subagent-routing.json`, trocada às
  13:37Z) só admite `antigravity-acp/gemini-4-neon` e `gemini-4-carbon`; as quatro lanes CORE-RES, CORE-CMP, CORE-SET e
  CORE-MOD relançadas nesses modelos passaram 30 min em erro `ACP connection closed` (44 turnos cada, nada escrito) e
  foram paradas; uma sonda de 1 turno falha igual; o último log do servidor ACP é de 2026-12-02 19:13. Diagnosticar o
  provedor é peça do harness do dono, fora do escopo. Decisão do dono (14:15Z): nenhum Claude como subagente, fork incluído (o fork CORE-SET foi
  abortado antes de escrever). As lanes esperam o provedor ACP voltar.
  Resolvido às 15:00Z a pedido do dono: o binário `2.0.3-be0f055be-acp` não tinha `antigravity-acp/` (nem
  `builtin-styles/` e `builtin-agents/`) ao lado do executável, porque `scripts/build-binaries.sh` não os copiava;
  o spawn do supervisor falhava na hora. Instalação reparada e script corrigido no worktree próprio
  `~/source/nycode-binary-acp-assets`, branch `fix/binary-acp-assets`, commit `8b368950c` (sobre `be0f055be`). Lanes relançadas. O trabalho parcial das quatro lanes segue no disco, sem commit.
- [x] 2026-12-03 05:29Z: a conta das lanes bateu 429 (espera de ~8.980 s, volta ~07:59Z). Morreram F2-4 e CH03
  (trabalho parcial no disco: `mode-ui/helpers.ts` dividido em subdiretórios, `delta/tracker.ts` e `delta/index.ts`
  divididos; relatórios com diário) e F2-5, P2 e P1a-3 (quase nada escrito). Relançar as cinco às 08:03Z pela regra de
  checkpoint. Depois: F2-1c (escape de `</file>`, timeouts de extração, formas `--x=` na ajuda), F2-6, F2-7, core,
  extensões, chord restantes, durable P1b e P3 a P8, L13, W2 a W4.
- [ ] (histórico) Lanes relançadas em 2026-12-03 ~00:35 (a conta voltou antes do previsto, confirmado por uma sonda): L14A, L14B,
  F2-A, F2-D, F2-G (Sonnet, só código, textos em `briefs/relaunch-0255.md`). Próximas na fila: unidade 16 (`unit16.md`),
  F2-B/C/E/F/H/I, chord, durable, `coding-agent` fase 2, L13.

Fila de lanes (teto de 5 vivas, no máximo 4 escritores por lote; só os modelos da política de roteamento, nunca
Claude nem fork; medido em 2026-12-03 15:20Z, linhas de código e teste):

- [x] `ai` fase 2: F2-A a F2-I.
- [x] `agent`, `telemetry`, `codemode`, `env`, `schema`, `mcp`, `evals`, `tui` (fases 1 e 2).
- [x] `coding-agent` cli, modes e interativo: F2-1, F2-1b, F2-1c, F2-2 a F2-7.
- [x] `coding-agent` core: agent-session, permissions (2 rodadas), tools, extensions, session.
- [ ] `coding-agent` core em curso (Gemini, 15:00Z): CORE-RES (resources e prompts), CORE-CMP (compaction e cache),
  CORE-SET (sandbox, settings e keybindings; terminou, entrega na volta do lote), CORE-MOD (models, providers, auth e
  mcp). 53k linhas.
- [ ] `coding-agent` core "restantes" (plugins, background-sessions, worktree, lifecycle, exec, web, subagent, memory,
  side-question, lsp, goal, structured-read, codemode, plan, mermaid, content-safety, question, export-html,
  bug-report, http): 18k linhas, 2 lanes.
- [ ] `coding-agent/src/extensions/**`: 174k linhas, ~15 lanes (partição por `partition.py`); inclui os renderers do
  subagent que interpolam texto cru (ripple 4 da CORE-TOOLS).
- [ ] `coding-agent` testes soltos, `test/suite`, `examples`, `entry-points`: 49k linhas, ~4 lanes.
- [x] `chord`: CH03, CH08, CH10, CH11, CH19, CH20.
- [ ] `chord` em curso: CH21 (Gemini, 15:30Z; inclui o suspeito `__proto__` em `COLUMN_NAME`).
- [ ] `chord` restante: CH01, CH02, CH05, CH07, CH09, CH12, CH13, CH14, CH15, CH16, CH17, CH18 (~115k linhas).
- [x] `durable`: P1a (3 rodadas), P1b, P2, P3, P5a.
- [ ] `durable` restante: P4a, P4b, P5b (com os ripples de `test/support/` da P1b), P6a, P6b, P7, P8 (~57k linhas).
- [ ] bench: L14A e L14B parciais (fechar suspeitas e arquivos não lidos), L14C.
- [ ] scripts: L13A, L13B, L13C (~70k linhas de scripts e bench juntos).
- [ ] Continuações registradas: CORE-PERM (testes antigos de `guard/` lidos só por `rg`), P3 (`test/tool-search/*` e
  testes de generation e compaction lidos em parte), P2 (testes de `tool-calls` e `images` lidos por busca).
- [ ] Unidades das frentes W2 (comandos de SO), W3 (observabilidade), W4 (gaps contra Claude Code e pi vanilla).
- [ ] Apps (`apps/p2`, `apps/p2-mac`, `apps/p3`, 196k linhas): esperam a decisão do dono (remover ou revisar).
- [ ] Histórico de erros (pedido do dono, 2026-12-04; regra 10 do `GOAL.md`): ler issues do GitHub, execuções de CI
  com falha ou aviso, avisos de `npm run check`/`./test.sh`/build, todos os logs, traces e saídas de debug locais (`crashes.json`,
  `diag/*.jsonl`, `traces.jsonl`, `mcp.log`, sessões, `nycode-runs`, logs do épico e do bench), falhas do
  `docs/MEMORY.md` e todo item "Não resolvido"/"suspect"/pendência dos relatórios; corrigir cada um com teste ou
  registrar como falseado; inventário em `erros-historico.md`.

Do orquestrador, entre ondas:

- [ ] Integrar o lote em curso (CORE-RES, CORE-CMP, CORE-SET, CORE-MOD, CH21) com a lista de checagem: imports
  nomeados, superfícies públicas, re-exports temporários, asserções removidas, ripples, CHANGELOG, commit.
- [ ] Pendências das ondas anteriores (seções "Pendências" acima): `atomic-write` com um dono, `NYCODE_GUARD_FAIL_OPEN`
  lido duas vezes, U01-AS-06 (`reload()`), comentários em português em dois arquivos.
- [ ] Fechar o relatório da L02A; destino dos dois arquivos de `packages/ai/test` que não são teste.
- [ ] Merge de `origin/main` quando ele andar.
- [x] Fora do épico, a pedido do dono: correção do `build-binaries.sh` (assets do ACP, `builtin-styles`,
  `builtin-agents`) isolada em `~/source/nycode-binary-acp-assets`, branch `fix/binary-acp-assets` (`8b368950c`), sem
  push.

Fechamento:

- [ ] Estrutura 0 (110 em 2026-12-03 15:20Z: 69 arquivos acima de 800 linhas e 41 diretórios acima de 7 arquivos, 76
  deles nos apps; 153 em 2026-12-03 00:15Z; base 327); `structure-upstream.txt` já apagado (ADR-0035).
- [ ] knip 0 ou exports públicos documentados (hoje 103 arquivos, 830 exports, 334 tipos); dependency-cruiser 0 ciclos
  (hoje 32).
- [ ] 4 flags estritas em `tsconfig.base.json` (hoje 5499 erros: `coding-agent` ~3400, `ai` 945, `chord` 191, `durable`
  104; os outros pacotes estão em 0).
- [ ] `any` explícito (medido em 2026-12-03 pelo Biome, `lint/suspicious/noExplicitAny`, que lê a árvore e não conta
  comentários): 1.629, dos quais `coding-agent` 1.539 (1.323 em teste, quase todos `as any` para espiar métodos
  privados; 200 em `src` e 16 em `examples`), `ai` 60 (26 em `src`), `agent` 28 (23 em `src`), `schema` 1 (o mapeamento
  `Any: any` do TypeBox, justificado), `durable` 1, `chord` 0. `@ts-*`: 161, todos `@ts-expect-error` com o motivo na
  linha e todos em teste (testes de tipo negativos); nenhum `@ts-ignore` ou `@ts-nocheck` (critério do goal atendido
  pela evidência do `rg`; confirmar no fim). TODO: 12 reais (2026-12-03, `rg` de comentários TODO/FIXME/XXX/HACK
  fora de docs e de `bench/suites`), a dar dono, issue e prazo (`TODO(dono, #issue, AAAA-MM-DD)`): `apps/p2` 3
  (`voice-server/supertonic_helper.py:26`, `plugins/subagents/tools.ts:368`, `plugins/subagents/contract.worker.ts:70`;
  esperam a decisão sobre os apps), `ai/src/api/openai-codex/openai-codex-responses.ts:1525` (lane F2-C) e 8
  `FIXME(xiaomi)` em `ai/test/provider-conformance/{usage-and-limits/tokens,message-replay/image-tool-result}.test.ts`
  (defeitos do provedor; a issue é do upstream, o dono e o prazo de revisão são do dono do repositório). Ligar `noExplicitAny` e
  `useNodejsImportProtocol` no fechamento.
- [ ] Gate final: `npm ci --ignore-scripts`, `npm run check`, `./test.sh`, `apps/p2` check e testes, `apps/p3` testes,
  `scripts/ci/run-static.sh`; Stryker 10.1.1 nos módulos críticos; `doces-ou-travessuras` no diff.
- [ ] Vermelho e verde de cada correção feita sob a regra "só código" (teste escrito antes, nada rodado): bench
  U14B-001 a 012 e U14A-004 a 006, `structure_changed` (ADR-0035), durable U08-ORQ-001 (`test/truncate.test.ts`), e as
  dos handbacks seguintes; o `vitest.store.config.ts` do durable com os globs novos (25 padrões) roda também.
- [ ] Tetos de `scripts/check-entry-graphs.mjs` (medido em 2026-12-03 ~06:00Z, base `5b5f692b1` limpa; subir só pela
  contagem medida na verificação final, com o motivo no comentário, `forbid` intacto): `ai ./models` 20 -> 26
  (`model-runtime/*` da divisão F2-I e `utils/ids/hash.ts` do `sha256Hex` de `models-store.ts`); `ai
  ./utils/retry` 3 -> 5, `./utils/provider-retry` 3 -> 6 e `./utils/stream-replay-retry` 3 -> 7 (`error-text.ts` da
  divisão de `retry.ts`, `provider-env.ts` do dono único de `NYCODE_OFFLINE`, e `stream-replay-retry` agora classifica
  erros com `retry.ts`); `durable .` 123 -> 174 e `./images/fit` 100 -> 131 (divisões de `scheduler.ts`, de
  `chord/delta` pela CH03, ainda em curso, e o `assistant-entries.ts` que quebrou ciclos). Comparação de arquivos por
  `/tmp/epic-entry-graph-diff.mjs` contra a base extraída em `/tmp/eg-base-eD16`.
- [ ] ADR do épico (mapa de nomes, custo de sincronizar com o upstream, regra de lugar dos testes, regra `node:`).
- [ ] plan-reviewer `PLAN_REVIEW: complete`; apagar `refs/epic-snapshots/*`; push e PR via `git-delivery`; code review;
  bench-pr; nunca merge.

Decisões do dono pendentes: S04R2-2 (o `map()` do chord não valida valores sob chaves com terminador de linha; toda
correção muda a impressão digital dos contratos que usam `map()`, ver `16-plano-remediacao.md`); os dois diretórios do
`ai` que não chegam a 7 arquivos; remover `apps/p2`, `apps/p2-mac`
e `apps/p3/old/**` ou revisá-los; renomear `apps/p3`; as teclas fixas `shift+backspace`, `shift+delete` e `shift+space`
em `editor.ts`; U09E-010; release e CI do `env` (daemon fora do pacote, sem `cargo fmt`/`clippy` no CI); variáveis
novas de W2 e W3; reenviar `GOAL.txt` com `/goal`.
