# 00 - Ferramentas de análise (knip e dependency-cruiser)

Lane T1, retomada (duas execuções anteriores morreram por limite de uso e deixaram só os dois arquivos de configuração).
Os números abaixo são um instantâneo provisório; a medição final é refeita no fim do épico.

## Diário

- 2026-12-02 12:10 - Retomada. Li `knip.json` (169 linhas) e `.dependency-cruiser.cjs` (191 linhas) por inteiro. O cruiser já traz o guard de TypeScript, `tsPreCompilationDeps: false` e as regras espelhadas do `layer_boundaries.py`. Próximo: validar as regras contra o `.py`, rodar as duas ferramentas.
- 2026-12-02 12:10 - Rodando dependency-cruiser 18.9.0 (+typescript 6.0.3 ao lado, exigido pelo guard) com a config herdada.
- 2026-12-02 12:12 - depcruise rodou (69 s, exit 0 em --output-type json): 5403 módulos, 23616 dependências, 32 ciclos, 0 violações de fronteira. JSON em ~/.local/state/nycode-epic/t1/depcruise-base.json. Falta: cobertura contra o disco, não resolvidos (92), sanity das regras.
- 2026-12-02 12:12 - Config do cruiser validada: (a) cobertura 5281/5281 arquivos TS/JS de packages, apps e scripts (git ls-files -co) estão no grafo; (b) fixture em /tmp/t1-fix (descartável) prova que as regras package-requires, src-not-to-test, utils, core, seam, extension-requires, extension-isolation e ciclos disparam, que um ciclo com aresta 'import type' NÃO é reportado, e que ciclo via import() dinâmico é; (c) layer_boundaries.py dá 0 violações em 1867 arquivos, igual ao cruiser (0).

## dependency-cruiser (resultado, instantâneo de 2026-12-02 12:11, árvore em movimento)

Comando (exato, da raiz; o `typescript@6.0.3` ao lado do cruiser é obrigatório, ver "Limites"):

```sh
npx --yes -p dependency-cruiser@18.9.0 -p typescript@6.0.3 depcruise --config .dependency-cruiser.cjs \
  --output-type err packages apps scripts          # exit 0 = sem violações; exit N = N violações
# linha de base em JSON: --output-type json > ~/.local/state/nycode-epic/t1/depcruise-base.json
```

Tempo: 69 s (JSON). Versões: dependency-cruiser 18.9.0, typescript 6.0.3 (só para o cruiser; o repositório usa 7.0.2).

| Medida | Valor |
|--------|------:|
| Módulos no grafo (inclui built-ins e pacotes externos) | 5403 |
| Dependências percorridas | 23616 |
| Arquivos TS/JS próprios em `packages`, `apps`, `scripts` (git ls-files -co) | 5281 |
| Desses, ausentes do grafo | 0 |
| Violações | 32 (todas `no-runtime-circular`) |
| Violações de fronteira (`package-requires/*`, `coding-agent-*`, `extension-*`, `src-not-to-test`) | 0 |
| Imports não resolvidos | 92 (ver abaixo) |

Confere com `scripts/ci/lint/boundaries/layer_boundaries.py`: 0 violações em 1867 arquivos.

Ciclos por pacote: coding-agent 18, chord 7, durable 5, apps/p2 1, apps/p3 1. Os demais pacotes e `scripts`: 0.
Ciclos por unidade (um ciclo conta em cada unidade que ele toca): 1 core 16, 2 extensions 2, 3 modes 5,
4 cli/utils/resto 15, 7 chord 7, 8 durable 5, 11 p2 1, 12 p3 1; unidades 5, 6, 9, 10, 13, 14: 0.

Ofensores principais: `core/extensions/loader.ts`, `core/extensions/virtual-modules.ts` e `index.ts` de
coding-agent participam de 14 ciclos cada (virtual-modules.ts importa o `index.ts` público do pacote, o que fecha o
laço com todo o core); `core/resource-loader.ts` 9; `core/agent-session-services.ts` 7; `main.ts` 6;
`durable/src/harness/generation.ts` 5. Quebrar `virtual-modules.ts -> index.ts` elimina de uma vez 14 dos 18 ciclos
de coding-agent.

Imports não resolvidos (92, nenhum entra em ciclo): 55 em `packages/chord/test` e 5+1+1 em durable/codemode
(`cloudflare:workers`, `cloudflare:test`, módulos virtuais do runtime); 13 em `packages/evals` (`vitest-evals` não
está em `node_modules` desta árvore); **17 em `apps/p3/old`** (`../plugins/sessions/contract.js` e outros:
alvos inexistentes, código morto para a lane de p3).

### Ciclos de execução (todos, por unidade)

- unidade 1,4 (3 módulos): ca/core/settings-manager.ts -> ca/core/model-resolver.ts -> ca/cli/args.ts
- unidade 1 (3 módulos): ca/core/sdk.ts -> ca/core/agent-session-runtime.ts -> ca/core/agent-session-services.ts
- unidade 1,4 (4 módulos): ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/core/extensions/index.ts
- unidade 1,4 (4 módulos): ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/core/resource-loader.ts
- unidade 1,4 (5 módulos): ca/core/extensions/index.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/core/agent-session.ts
- unidade 1,4 (5 módulos): ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/core/sdk.ts
- unidade 1,4 (6 módulos): ca/core/agent-session.ts -> ca/core/extensions/index.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/core/sdk.ts
- unidade 1,4 (6 módulos): ca/core/agent-session-services.ts -> ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/main.ts
- unidade 1,4 (6 módulos): ca/package-manager-cli.ts -> ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/main.ts
- unidade 1,4 (7 módulos): ca/core/agent-session-services.ts -> ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ca/core/sdk.ts -> ...
- unidade 1,4 (7 módulos): ca/main.ts -> ca/core/agent-session-runtime.ts -> ca/core/agent-session-services.ts -> ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ...
- unidade 1,3,4 (7 módulos): ca/modes/index.ts -> ca/modes/acp/acp-mode.ts -> ca/core/agent-session-services.ts -> ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ...
- unidade 1,3,4 (8 módulos): ca/modes/index.ts -> ca/modes/acp/acp-mode.ts -> ca/core/agent-session-services.ts -> ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ...
- unidade 1,3,4 (8 módulos): ca/modes/interactive/interactive-mode.ts -> ca/modes/interactive/mode-actions/chat.ts -> ca/core/agent-session.ts -> ca/core/extensions/index.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ...
- unidade 1,3,4 (9 módulos): ca/modes/interactive/mode-actions/chat.ts -> ca/core/agent-session.ts -> ca/core/extensions/index.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ca/index.ts -> ...
- unidade 1,3,4 (10 módulos): ca/modes/interactive/mode-actions/commands.ts -> ca/core/agent-session-runtime.ts -> ca/core/agent-session-services.ts -> ca/core/resource-loader.ts -> ca/core/extensions/loader.ts -> ca/core/extensions/virtual-modules.ts -> ...
- unidade 2 (3 módulos): ca/extensions/codemode/execute.ts -> ca/extensions/codemode/tool.ts -> ca/extensions/codemode/execute.lazy.ts
- unidade 2 (4 módulos): ca/extensions/subagent/nesting/limits.ts -> ca/extensions/subagent/fleet/source.ts -> ca/extensions/subagent/fleet/background.ts -> ca/extensions/subagent/core/run.ts
- unidade 7 (2 módulos): chord/src/delta/index.ts -> chord/src/delta/diff.ts
- unidade 7 (2 módulos): chord/src/delta/tracker.ts -> chord/src/delta/index.ts
- unidade 7 (2 módulos): chord/src/remote/relay.ts -> chord/src/remote/hold.ts
- unidade 7 (2 módulos): chord/src/store/table.ts -> chord/src/store/column-set.ts
- unidade 7 (5 módulos): chord/src/jobs/internal.ts -> chord/src/jobs/job.ts -> chord/src/host/index.ts -> chord/src/host/host.ts -> chord/src/host/attempt.ts
- unidade 7 (5 módulos): chord/src/host/object.ts -> chord/src/jobs/internal.ts -> chord/src/jobs/job.ts -> chord/src/host/index.ts -> chord/src/host/host.ts
- unidade 7 (6 módulos): chord/src/host/attempt.ts -> chord/src/jobs/internal.ts -> chord/src/jobs/job.ts -> chord/src/host/index.ts -> chord/src/host/host.ts -> chord/src/host/object.ts
- unidade 8 (2 módulos): durable/src/harness/live.ts -> durable/src/harness/generation.ts
- unidade 8 (3 módulos): durable/src/harness/live.ts -> durable/src/harness/generation.ts -> durable/src/harness/compaction.ts
- unidade 8 (3 módulos): durable/src/harness/submissions.ts -> durable/src/harness/generation.ts -> durable/src/harness/compaction.ts
- unidade 8 (3 módulos): durable/src/harness/tool.ts -> durable/src/harness/live.ts -> durable/src/harness/generation.ts
- unidade 8 (4 módulos): durable/src/harness/live.ts -> durable/src/harness/generation.ts -> durable/src/harness/compaction.ts -> durable/src/harness/submissions.ts
- unidade 11 (2 módulos): apps/p2/plugins/chat/tui.ts -> apps/p2/plugins/chat/tui-commands.ts
- unidade 12 (2 módulos): apps/p3/src/api/v1/index.ts -> apps/p3/plugins/sessions/contract.ts
- 2026-12-02 12:13 - Seção do cruiser gravada. Próximo: knip.
- 2026-12-02 12:13 - knip@6.50.0 recusado pelo npm (ETARGET, min-release-age=2: aceita só versões publicadas antes de 2026-11-30 12:13). Uso 6.49.0.
- 2026-12-02 12:13 - knip 6.49.0 rodou (12 s, exit 1 = achados): 103 arquivos, 840 exports, 327 tipos exportados, 6+5 deps, 15 unlisted, 11 binários unlisted, 1 hint. Saídas: knip-base.json e knip-base.txt em ~/.local/state/nycode-epic/t1/. Próximo: auditar falsos positivos.
- 2026-12-02 12:14 - Auditoria de arquivos: dos 37 não-p3/old, FPs por falta de entry: terminals/main.ts (spawn por caminho), p2-sandbox.mjs (copiado ao host), public/sw.js (servido), scripted-daemon.ts (spawn por caminho), *.bench.ts do chord; hint de old-daemon.ts (arquivo removido por lane). Deps FP: elanor-fonts (CSS @import), tree-sitter-wasm (createRequire), brace-expansion (pin de segurança), coverage-v8 (--coverage), biome CLI. Binários unlisted: todos do sistema. Falta: amostra de exports, depois editar knip.json.
- 2026-12-02 12:15 - knip.json ajustado (ignoreBinaries, ignoreDependencies, entries p2/env/chord, entry stale de env corrigido). Nova rodada: 98 arquivos, 3+3 deps, 9 unlisted, 839 exports, 326 tipos.
- 2026-12-02 12:16 - Amostra de 40 exports/tipos (seed 7) + 141 de pacotes não grandes cruzados com rg: todos verdadeiros positivos (o que o rg achou fora era colisão de nome ou reexport redundante, 10 conferidos à mão). Config final: 98 arquivos (68 em apps/p3/old), 841 exports, 326 tipos.
- 2026-12-02 12:16 - biome.json exclui knip.json e .dependency-cruiser.cjs (files.includes); formatados com as mesmas opções do repositório numa cópia em /tmp (sem diferenças). Rodando o comando de aceite do cruiser (--output-type err) e o literal sem typescript.

## knip (resultado, instantâneo de 2026-12-02 12:35, árvore em movimento)

Comando (exato, da raiz; nada é instalado no repositório):

```sh
npx --yes knip@6.49.0 --no-progress                       # exit 1 = há achados
npx --yes knip@6.49.0 --no-progress --reporter json       # linha de base: ~/.local/state/nycode-epic/t1/knip-base.json
```

Versão: knip 6.49.0. A 6.50.0 foi tentada e o npm a recusa (`ETARGET ... com data anterior a 30/11/2026 12:13`,
`min-release-age=2`); o controle não foi contornado. Tempo: 5 a 12 s por rodada (workspaces separados, sem
`--production`). Saídas completas: `knip-base.txt` e `knip-base.json` no mesmo diretório.

Tipos de achado e totais: arquivos não usados 98 (68 em `apps/p3/old`), dependências 3, devDependencies 3, não
listadas 8, exports não usados 841, tipos exportados não usados 326, exports duplicados 4, peer opcional referenciado 1
(`esbuild` em chord, informativo). Dicas de configuração do knip: 0 (a 1ª rodada trazia uma, `test/old-daemon.ts`,
arquivo que uma lane removeu; a entry foi trocada).

### Por workspace

| Workspace | arquivos | deps | devDeps | unlisted | exports | tipos | duplicados | peer opc. |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| apps/p2 | 9 | 1 | 0 | 0 | 196 | 41 | 0 | 0 |
| apps/p3 | 68 | 2 | 2 | 0 | 2 | 0 | 0 | 0 |
| packages/ai | 3 | 0 | 1 | 1 | 5 | 4 | 0 | 0 |
| packages/env | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 |
| packages/mcp | 0 | 0 | 0 | 0 | 8 | 1 | 0 | 0 |
| packages/tui | 6 | 0 | 0 | 0 | 5 | 5 | 0 | 0 |
| packages/agent | 0 | 0 | 0 | 3 | 4 | 1 | 0 | 0 |
| packages/chord | 2 | 0 | 0 | 1 | 27 | 23 | 0 | 1 |
| packages/evals | 0 | 0 | 0 | 0 | 0 | 7 | 0 | 0 |
| packages/schema | 0 | 0 | 0 | 0 | 17 | 1 | 0 | 0 |
| packages/durable | 1 | 0 | 0 | 0 | 24 | 4 | 0 | 0 |
| packages/codemode | 0 | 0 | 0 | 0 | 1 | 2 | 0 | 0 |
| packages/coding-agent | 5 | 0 | 0 | 2 | 550 | 237 | 4 | 0 |
| raiz (scripts, .nycode) | 4 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| **total** | 98 | 3 | 3 | 8 | 841 | 326 | 4 | 1 |

### Por unidade do épico (o código de cada lane recebe a sua fatia)

Unidade 4 = `coding-agent` fora de `src/{core,extensions,modes}` e dos testes; 10 = `agent, codemode, env, evals, mcp,
schema, telemetry`; 12 = `apps/p3` (todo o achado é `apps/p3/old`); 13 = `scripts/`. As unidades 14 (`bench/`, Python) e
15 (harness do repositório) não passam pelo knip (o 15 só em `.nycode/**/*.ts`, 0 achados).

| Unidade | arquivos | deps | devDeps | unlisted | exports | tipos | duplicados | peer opc. |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 0 | 0 | 0 | 140 | 135 | 0 | 0 |
| 2 | 0 | 0 | 0 | 0 | 308 | 66 | 2 | 0 |
| 3 | 0 | 0 | 0 | 0 | 51 | 30 | 0 | 0 |
| 4 | 0 | 0 | 0 | 0 | 36 | 5 | 2 | 0 |
| 5 | 4 | 0 | 0 | 2 | 15 | 1 | 0 | 0 |
| 6 | 3 | 0 | 1 | 1 | 5 | 4 | 0 | 0 |
| 7 | 2 | 0 | 0 | 1 | 27 | 23 | 0 | 1 |
| 8 | 1 | 0 | 0 | 0 | 24 | 4 | 0 | 0 |
| 9 | 6 | 0 | 0 | 0 | 5 | 5 | 0 | 0 |
| 10 | 0 | 0 | 0 | 3 | 32 | 12 | 0 | 0 |
| 11 | 9 | 1 | 0 | 0 | 196 | 41 | 0 | 0 |
| 12 | 68 | 2 | 2 | 0 | 2 | 0 | 0 | 0 |
| 13 | 4 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| **total** | 98 | 3 | 3 | 8 | 841 | 326 | 4 | 1 |

Fatia concreta, por unidade (arquivos não usados e dependências; os exports e tipos saem de `knip-base.json`, filtrando
por caminho):

- 1: `coding-agent/src/core/index.ts` (sem importador).
- 5: 4 scripts manuais em `coding-agent/test/` (`rpc-example.ts`, `sdk-codex-cache-probe-tool-loop.ts`,
  `streaming-render-debug.ts`, `test-theme-colors.ts`); `@earendil-works/gondolin` importado por 2 testes sem estar no
  `package.json` do pacote (a dependência é do workspace do exemplo).
- 6: `ai/scripts/generate-test-image.ts` e `canvas` (devDependency só usada por esse script), `ai/test/scratch.ts`,
  `ai/test/codex-websocket-cached-probe.ts`; `@smithy/types` importado em `src/api/bedrock-converse-stream.ts` sem estar listado.
- 7: `chord/src/delta/revision-validator.ts` (só citado como string no benchmark), `chord/test/schema/write-stored.ts`
  (gerador de fixtures, roda à mão); `miniflare` não listado em `test/bench/sync-memory.ts`.
- 8: `durable/src/storage/sqlite/database.ts`.
- 9: 6 arquivos de `tui/test/{bench,manual}`, sem script no `package.json`.
- 10: `@nycode/mcp` e `@nycode/codemode` importados por `agent/examples/mcp-codemode` sem estar no `package.json` de agent.
- 11: `p2/docs/p3-reviews/session-sync-prototype/{demo,store}.ts`, exemplo `counter` de `writing-p2-plugins` (4),
  `p2/scripts/{cloud-bundle,traces}.ts` (rodam à mão, o cabeçalho traz o comando), `p2/src/web/anchor.ts`; dependência
  `@earendil-works/design-tokens` (só citada num comentário de CSS).
- 12: os 66 arquivos de `apps/p3/old` (código morto: 17 imports apontam para alvos que não existem) mais as dependências
  `@nycode/{schema,telemetry}` e devDependencies `@nycode/{ai,durable}`, usadas só ali.
- 13: `scripts/{edit-tool-stats,read-tool-stats,repro-5893-wsl-bash}.mjs`, `scripts/stats.ts` (rodam à mão); `chalk` importado
  por `scripts/session-transcripts.ts` sem estar no `package.json` da raiz.

### Verificação por amostragem (critério 2)

Arquivos: 37 dos 103 da 1ª rodada (todos fora de `apps/p3/old`) conferidos com `rg` pelo caminho e pelo nome.
Falsos positivos por falta de entry, 5: `apps/p2/plugins/terminals/main.ts` (spawn por caminho em `detached.ts`), `apps/p2/plugins/envs/sandbox/p2-sandbox.mjs` (copiado ao host remoto),
`apps/p2/public/sw.js` (servido como `/sw.js`), `packages/env/test/daemon/scripted-daemon.ts` (spawn por caminho) e
`apps/p2/plugins/terminals/envs.ts` (importado por `main.ts`). Corrigidos na config (103 para 98 arquivos); os 32 restantes são verdadeiros
positivos ou "script manual sem registro" (decisão da lane: apagar ou virar script do `package.json`). Dos 66 de
`apps/p3/old` não conferi um a um: o diretório inteiro é órfão (nenhum import de fora e imports internos quebrados).

Exports e tipos: amostra aleatória de 40 (semente 7) mais os 141 dos pacotes que não são coding-agent nem p2,
cruzados com `rg -w` fora do arquivo definidor: 40 de 40 verdadeiros positivos; dos 141, 33 tinham o nome citado
noutro pacote e os 10 que conferi à mão eram colisão de nome (`isLoopbackHost`, `CODEMODE_TOOL_NAME`, `addUsage`...) ou
reexport redundante num barril (`visibleWidth` em `tui/src/tui/tui.ts`, `PartLimits` em `chord/src/link/internal.ts`).
Classes dos positivos: nome exportado e usado só no próprio arquivo, reexport de barril sem consumidor, constante
interna exportada.

Dependências: FPs corrigidos com `ignoreDependencies` e motivo: `@vscode/tree-sitter-wasm` (createRequire),
`brace-expansion` (pin de segurança), `@earendil-works/elanor-fonts` (`@import` de CSS), `@biomejs/biome`,
`@vitest/coverage-v8`, pacotes virtuais dos exemplos do chord; 11 binários do sistema em `ignoreBinaries`.

## Configurações: o que cada uma garante e seus limites

### `.dependency-cruiser.cjs`

- Graph: `tsPreCompilationDeps: false` com `verbatimModuleSyntax` (herdado do `tsconfig.base.json`) deixa só os imports
  que o Node executa; um ciclo só aparece se nenhuma aresta dele for `import type` (fixture provou). `import()`
  dinâmico conta.
- Resolução: `tsConfig` = `apps/p2/tsconfig.json` (o cruiser aceita um só; ele repete os `paths` da raiz e acrescenta
  `@p2/app/v1`). Falta só o que a raiz tem de `@acme/app/*`, `@notes/app/*`, `@board/app/*`, `@chat/app/*`,
  `@tally/app/*` (exemplos do chord): esses imports ficam "não resolvidos" e não entram em ciclos.
- O `typescript@6.0.3` ao lado é obrigatório: o cruiser 18.9.0 aceita TS `<7.0.0 || >=7.1.0`; sem compilador ele
  cruza só `.js` e mede 659 módulos com ciclos falsos. O guard no topo da config falha em voz alta nesse caso.
- Regras de fronteira espelham `layer_boundaries.py` (`PACKAGE_REQUIRES`, isolamento de core e utils, seams,
  `EXTENSION_REQUIRES`, isolamento de extensão) mais `src-not-to-test`. As duas listas têm de mudar juntas. Diferença:
  o `.py` não vê `.tsx` nem imports não resolvidos por regex; o cruiser vê o grafo resolvido. Não replica a checagem de
  "núcleo puro" de `packages/schema/src` (eval, fetch, Math.random), que fica só no `.py`.
- Exclui `node_modules`, `dist`, `coverage` e `packages/ai/src/providers/data/` (gerado, ignorado pelo git).
- Caminhos de regra e de fronteira dependem da árvore: o layout das lanes move arquivos; reruns no fim do épico.

### `knip.json`

- Workspaces: os 12 pacotes, 2 apps e 4 workspaces de exemplo; entries a partir de `exports`/`bin` (que apontam para
  `dist/`, por isso as fontes estão listadas), scripts que rodam arquivos, runners (vitest automático; `node --test`
  em tui e p3 listados à mão, plugin `node` desligado para não transformar todo arquivo de `test/` em entry).
- `ignore*`: `ignoreBinaries` (programas do sistema), `ignoreDependencies` por workspace (acima), `ignore` em
  `coding-agent` (bibliotecas minificadas e build emscripten) e em `p2` (`p2-sandbox.mjs`, roda num host remoto que
  instala o Gondolin). Todos têm motivo de uma linha no arquivo.
- Limite: entries com caminho exato envelhecem quando uma lane move o arquivo; o knip avisa em "Configuration hints"
  (padrão sem correspondência). Reler os hints a cada rodada. `bench/` e os harnesses `.claude/` não são cobertos.
- Exports usados só no próprio arquivo contam como não usados (nenhum `ignoreExportsUsedInFile`): é o que o critério
  "0 exports não usados" pede, e a maior parte dos 841 é isso.

## Como medir de novo (fim do épico)

1. `npx --yes -p dependency-cruiser@18.9.0 -p typescript@6.0.3 depcruise --config .dependency-cruiser.cjs --output-type err packages apps scripts` (esperado 0).
2. `npx --yes knip@6.49.0 --no-progress` (ou a 6.50.0 quando o `min-release-age` a liberar; esperado exit 0).
3. Conferir "Configuration hints" e os não resolvidos do cruiser; recomparar com esta linha de base.

## Não feito

- Revisão item a item dos 66 arquivos de `apps/p3/old` e das fatias de exports de coding-agent e p2 (cobertas só por amostra).
- `bench/` (Python) e `.claude/`/`.github/` fora das duas ferramentas.
- Nenhum arquivo fora de `knip.json`, `.dependency-cruiser.cjs` e deste relatório foi alterado; nada foi commitado.
- 2026-12-02 12:18 - Relatório completo gravado (cruiser: exit 32 em --output-type err, 49 s, 5410 módulos, 23635 dependências; knip: 98 arquivos, 841 exports, 326 tipos). Falta só a conferência final.
