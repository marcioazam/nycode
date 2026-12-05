# Relatório da lane CH16 (`packages/chord`: `node/workers`, `node/reload`, `node/web`, exemplos 35/37–42/44–52/54/55/57/58/76)

Célula: `CH16`
Prefixo de achados: `U07-CH16`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `node/workers/**`, `node/reload/**` (só testes), `node/web/**` (só testes), `test/examples/` 35, 37–42, 44–52, 54, 55, 57, 58, 76.

Nota de mapeamento: no tree atual `src/node/reload` e `src/node/web` não existem — esses diretórios existem apenas sob `test/node/` (o código sob teste vive em `src/web`, `src/node/http`, `src/node/app` etc., de outras células). `workers.ts` (1000) e `workers.test.ts` (986) da partição já tinham sido divididos antes desta lane: `src/node/workers/workers.ts` tem 204 linhas e o teste virou o diretório `test/node/workers/workers/`.

## Diário

- `início`: lidos contrato de lane, chord-v2.md, partição (linha CH16), relatório-modelo `07f-chord-ch21.md`. Inventário levantado. Achados herdados localizados: `S04R3-3` e `T04R17-5`.
- Leitura integral de `src/node/workers/**` (13 arquivos + README), `test/node/workers/**` (12), `test/node/reload/**` (8), `test/node/web/**` (5) e todos os ~90 arquivos dos exemplos próprios (incluindo `package.json`, dados e assets triviais). Verificações de suspeitas contra `src/store/store.ts` (`settled` nunca rejeita) e `src/host/routing/route.ts` (`recover` síncrono, não lança).
- biome limpo nos caminhos próprios (39 + 98 arquivos); estrutura sem violações; zero fragmentos de caminho obsoletos.
- `tsc` plano: exit 0 no repo inteiro antes das edições. Strict (4 flags): 3 erros nos caminhos próprios → corrigidos → 0.
- Fix do achado U07-CH16-001 (README drift). Adicionado teste de propriedade fast-check do crossing de erros. Testes focados rodados (ver "Testes").

## Inventário

Todos os arquivos lidos integralmente. Fonte: `src/node/workers/` `base.ts` (234), `child.ts` (24), `component/component.ts` (671), `component/records.ts` (162), `component/rollout.ts` (220), `component/state.ts` (58), `coordination/control.ts` (127), `coordination/lock.ts` (186), `index.ts` (13), `main.ts` (307), `process.ts` (120), `runs.ts` (52), `workers.ts` (204), `README.md` (187). Testes: `test/node/workers/` `base.test.ts` (297), `child.test.ts` (87), `coordination/control.test.ts` (55→118), `coordination/lock.test.ts` (124), `main.test.ts` (178), `process.test.ts` (132), `runs.test.ts` (77), `support.ts` (189), `workers/lifecycle.test.ts` (354), `workers/rollout-exit-and-fixes.test.ts` (522), `workers/rollout-recovery.test.ts` (504), `workers/stop-and-close.test.ts` (412), `workers/workers-test-support.ts` (181); `test/node/reload/` `base.test.ts` (90), `contracts.test.ts` (154), `failed.test.ts` (172), `pure.test.ts` (134), `restart.test.ts` (134), `rollout/jobs.test.ts` (69), `rollout/rollout.test.ts` (185), `web.test.ts` (131); `test/node/web/` `browser.ts` (192), `language.test.ts` (67), `page.test.ts` (382), `styles.test.ts` (368), `support.ts` (82). Exemplos: 35, 37–42, 44–52, 54, 55, 57, 58, 76 completos (~90 arquivos, a maioria fixtures minúsculos de plugin).

Achados por arquivo: `README.md` → U07-CH16-001; demais arquivos de fonte → nenhum; testes → erros strict em `stop-and-close.test.ts` e `web/support.ts` (corrigidos); exemplo `40-http` → erro strict (corrigido).

## Achados

| id | severidade | arquivo:linha | evidência | fix | status |
|----|-----------|---------------|-----------|-----|--------|
| U07-CH16-001 | low | `src/node/workers/README.md:69,89,184-187` | O README dizia "with inline source maps, forked with `--enable-source-maps` ahead of the app's `execArgv`" (2×), contradito por `base.ts` (`sourcemap: "linked"`, mapas ao lado dos arquivos) e pela decisão explícita em `component/component.ts:366-369` (sem `--enable-source-maps`, pelo custo de heap; o app pode passar o flag em `execArgv`). A seção "Inside the directory" listava `control.ts`/`lock.ts` no topo (movidos para `coordination/` pelas lanes de layout) e omitia `index.ts` e `component/`. | README corrigido nos três pontos, descrevendo o comportamento real e o layout atual. | corrigido |

Suspeitas investigadas e falsificadas (nenhuma virou achado):

1. **`settled()` do store podendo rejeitar** (rejeição não tratada em `component.ts:495` deixaria a saída do worker nunca publicada): falsificado — `store.ts:331-337` documenta e garante "the tail never rejects"; `settled` resolve também com store parada ou fechada.
2. **`rollout.ts` `recover()` sem try/finally em `routed.recovering`**: falsificado — `RouteHandle.recover` (`route.ts:197`) é síncrono e não lança (só `retry` condicional).
3. **Spin infinito em `lockAt`/`waitWhileHeld` com erros exóticos de connect**: falsificado na prática — os erros realistas (ECONNREFUSED, ENOTSOCK) estão cobertos (há teste com arquivo regular, que "once made the taker spin" e foi corrigido); qualquer espera residual é limitada pelo start timer de 60 s do worker.
4. **`pid` −1 em fork falho (`process.ts:60`) vazando para o `state` público**: falsificado como bug — no máximo transiente e cosmético num estado `starting` antes do evento de erro; nenhum consumidor usa o pid de um fork falho (kill usa `child.pid` real com guardas).
5. **Travessia de path via `:name` decodificado no exemplo 40-http**: falsificado — `router.ts:344-380` (`lookup`/`safe`) rejeita parâmetros que decodificam para `/`, `\`, NUL, `.` ou `..` (`bad_path`).
6. **Plugin forjando mensagens de controle pelo IPC do worker**: fora de achado — `controlOf` documenta a fronteira ("both ends are the app's processes"); plugins rodam no processo do worker com privilégios totais por decisão de design.
7. **`child.reloaded` sem `runs` em `#ended`**: falsificado — o tipo `ReloadReply` não tem `runs`; é a forma local de término, não a mensagem do worker.
8. **Sleeps fixos como prova de ausência** (ex.: `stop-and-close.test.ts`, `lifecycle.test.ts:164,214`): analisados um a um — todos são provas de ausência em que código correto nunca falha (sem flakiness) ou esperas de propagação com latch; o padrão nocivo removido pela CH13 não se repete aqui em forma flaky.

## TDD

Sem bugs novos corrigidos (o único achado é documentação). Os erros strict corrigidos são de tipagem, sem mudança de comportamento: `{}` ≡ `{ log: undefined }` porque `behaviours.set` substitui a entrada inteira do Map e os leitores testam `!== undefined`; os spreads condicionais em `web/support.ts` são a mesma forma de objeto sob `exactOptionalPropertyTypes`; o `!` do exemplo 40-http não muda runtime. O teste de propriedade novo passa (6/6 no arquivo, verde na primeira execução após correção de uma premissa vacuosa do próprio teste — string vazia sempre satisfeita por `includes`; registro: `Property failed after 5 tests, Counterexample: ["",""]`, corrigido para asserção estrutural `Object.keys().length === 1`).

## Estrutura

- Antes: 0 violações nos caminhos próprios (máx. 671 linhas; `src/node/workers` com exatos 7 arquivos de código diretos, no limite).
- Depois: 0 violações (`structure-summary` não imprime nada para os caminhos próprios). Nenhuma divisão necessária.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

- Antes: **3 erros** nos caminhos próprios (`web/support.ts` spread de opcionais, `stop-and-close.test.ts` `{ log: undefined }`, exemplo `40-http` `params.name` possivelmente undefined sob `noUncheckedIndexedAccess`).
- Depois: **0 erros** (verificado com a segunda execução do comando strict completo; exit 1 vem só de erros de outras células no repo).
- Escolhas por tipo (ADR-0037): `stop-and-close.test.ts` — simplificado para `{}` (mesmo comportamento, entrada substituída); `web/support.ts` — spread condicional por chave (objeto espalhado sobre defaults); exemplo 40-http — `!` com o porquê curto no comentário da rota (regra do chord para índice garantido: o handler só roda com o param capturado).
- `tsc` plano final: os únicos erros do repo estão fora dos meus caminhos (`test/sync/lines.test.ts`, trabalho em voo de outra lane — ignorado conforme contrato).

## Testes

Execuções focadas pela lane (autorizadas pelo brief), com `clean-env.sh`:

| escopo | resultado |
|--------|-----------|
| `test/node/workers/` inteiro (11 arquivos) | **122 passed, 0 failed** (depois das edições; antes seriam 119 — as 3 property tests são novas) |
| `test/node/reload/` + `test/node/web/` | 1 passed (startPage telemetry cleanup, sem browser), **46 skipped** |
| `test/node/workers/coordination/control.test.ts` isolado | 6 passed |

Os 46 skips são os testes de browser: precisam de `CHROMIUM_BIN` ou `chromium-docker` no PATH (o clean-env não tem nenhum; nesta máquina há `/usr/bin/google-chrome` mas a variável está unset — comportamento intencional do `skipIf`). Não precisam de `dist/`: os workers são empacotados pelo esbuild da própria suíte a partir das fontes com `--conditions=source` — confirmado rodando verde sem build. Os exemplos são scripts executáveis de referência (não testes vitest); não foram executados pela lane — nenhuma edição comportamental os tocou (a única edição em exemplo é o `!` de tipagem no 40-http).

Cobertura dos arquivos alterados: **não medida** (sem `--coverage` pela lane; as alterações em código de teste/README não exigem, e não houve mudança em `src/` exceto o README).

## Achados herdados

| id | marca no plano | veredito | evidência |
|----|----------------|----------|-----------|
| `S04R3-3` | [FIXED `6ac2b7b09`] | corrigido de fato | `process.ts:103-119`: `#killGroup` retorna false sem pid positivo inteiro (`undefined`, não-inteiro, ≤ 0), `kill()` sai cedo; teste de regressão presente e verde: `process.test.ts:100` "never signals PID 1 or any positive PID when fork fails with pid undefined (S04R3-3)" — rodado nos 122 passed. |
| `T04R17-5` | [FIXED `9a0f2de87`] | corrigido de fato | `test/node/reload/failed.test.ts` lido integralmente: nenhum sleep fixo como prova de ausência; o arquivo usa latches, `browser.wait` e `page.waitText`. |

(`s08-p3-worker-no-process-lock` cita o `processLock` do chord mas seu arquivo é `apps/p3`: fora do escopo.)

## Linhas de CHANGELOG (para CH01/orquestrador aplicar em `packages/chord/CHANGELOG.md`)

- `### Fixed`: "workers: the README described inline source maps and a default `--enable-source-maps` fork flag; the build writes linked maps beside the bundle and workers fork without the flag by design (documented as it behaves)."

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

`fast-check` é resolvível a partir de `packages/chord` — e o teste já foi adicionado nesta lane: round-trip `crossed`/`uncrossed` (mensagens arbitrárias com code/reason válidos), robustez de `uncrossed` para qualquer forma cruzada (nunca lança, cai em `Error` simples) e ausência de stack/cause no crossing, em `test/node/workers/coordination/control.test.ts` ("crossing properties", 3 testes). Sem outros parsers/serializers próprios candidatos (o envelope é uma checagem de chave única; `startSetOf`/`sameStart`/`runsAll` já têm cobertura comportamental completa).

## O que não foi feito e por quê

- Cobertura de linha dos arquivos alterados não medida (a lane não roda coverage; o orquestrador mede na verificação final se necessário — as mudanças em `src/` são só o README).
- Testes de browser (46) não executados: sem `CHROMIUM_BIN`/`chromium-docker` no ambiente limpo; compilam e importam sem erro (1 teste não-browser do mesmo diretório passa).
- Exemplos não executados: scripts de referência manuais; nenhuma mudança comportamental os afetou.
- Nenhuma renomeação/divisão: estrutura já conforme (as divisões grandes da partição tinham sido feitas antes desta lane).
