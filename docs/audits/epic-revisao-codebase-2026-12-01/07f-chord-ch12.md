# Relatório da lane CH12 (`packages/chord`: `jobs/**`, `surfaces/**`, `react/**`)

Célula: `CH12`
Prefixo de achados: `U07-CH12`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `jobs/**`, `surfaces/**`, `react/**`

## Diário

- `2026-12-04`: Início da lane CH12. Inventário: 67 arquivos rastreados. Nota: `test/jobs/job.test.ts` (1499) e `test/jobs/persistence/persisted.test.ts` (1144) citados na partição já foram divididos por corrida anterior (`test/jobs/job/*`, `test/jobs/persistence/persisted/*`). `src/jobs/runs/records.ts` está com 799 linhas (limite 800). `test/react/` não existe — os testes de `src/react` vivem em `test/node/react/` (célula CH13, browser Chromium + loja sem React); cobertura existe, fora do espelho estrito. `test/surfaces/live.test.ts` já trazia modificação em working tree da ferramenta de move (import de `../waiting/wait-for.ts`, correto); mantida.
- `2026-12-04`: Lidos na íntegra todos os 34 arquivos de fonte (`src/jobs/**`, `src/surfaces/**`, `src/react/**`) e os 33 arquivos de teste espelhados. Confirmado `U07-CH12-001` (outdated sem parar o loop no caminho do set). Herdados revalidados.
- `2026-12-04`: TDD de `U07-CH12-001`: teste escrito primeiro, red observado sem a correção (`outdated (connected)`/loop aberto), correção aplicada, green. Flags estritas: 9 erros nos caminhos próprios, todos corrigidos por alargamento documentado ou spread condicional (ADR-0037); recontagem: 0. Testes de propriedade (fast-check, já resolvível) adicionados para `terminalColor`/`nearest256` e `matchLocale`. Vitest focado: `test/jobs` 117/117, `test/surfaces` 115/115. Biome limpo nos 9 arquivos editados; tsc simples e estrito sem erros nos caminhos próprios; zero fragmentos de path obsoletos; estrutura sem violações.

## Inventário

Todos os arquivos lidos na íntegra (sim = lido):

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `src/jobs/definition.ts` | 163 | sim | nenhum |
| `src/jobs/index.ts` | 13 | sim | nenhum |
| `src/jobs/internal.ts` | 4 | sim | nenhum |
| `src/jobs/job.ts` | 543 | sim | nenhum |
| `src/jobs/persistence/persisted.ts` | 108 | sim | nenhum |
| `src/jobs/persistence/run-states.ts` | 284 | sim | nenhum |
| `src/jobs/persistence/stored.ts` | 106 | sim | estrito (ver Tipagem) |
| `src/jobs/runs/accepts.ts` | 56 | sim | nenhum |
| `src/jobs/runs/changes.ts` | 54 | sim | estrito (ver Tipagem) |
| `src/jobs/runs/records.ts` | 799 | sim | nenhum |
| `src/jobs/runs/restored.ts` | 98 | sim | nenhum |
| `src/jobs/runs/running.ts` | 123 | sim | nenhum |
| `src/jobs/runs/run.ts` | 262 | sim | nenhum |
| `src/react/hooks.ts` | 159 | sim | nenhum |
| `src/react/index.ts` | 16 | sim | nenhum |
| `src/react/stores.ts` | 47 | sim | nenhum |
| `src/surfaces/client.ts` | 392→404 | sim | `U07-CH12-001` |
| `src/surfaces/connection.ts` | 213 | sim | nenhum |
| `src/surfaces/index.ts` | 76 | sim | nenhum |
| `src/surfaces/languages/active-language.ts` | 99 | sim | nenhum |
| `src/surfaces/languages/format.ts` | 67 | sim | nenhum |
| `src/surfaces/languages/language.ts` | 170 | sim | nenhum |
| `src/surfaces/languages/messages.ts` | 191 | sim | nenhum |
| `src/surfaces/languages/translations.ts` | 122 | sim | nenhum |
| `src/surfaces/live.ts` | 27 | sim | nenhum |
| `src/surfaces/page-state.ts` | 56 | sim | nenhum |
| `src/surfaces/plugin-scripts/loaded.ts` | 162 | sim | nenhum |
| `src/surfaces/plugin-scripts/registered.ts` | 77 | sim | nenhum |
| `src/surfaces/plugin-scripts/scripts.ts` | 59 | sim | nenhum |
| `src/surfaces/preferences/locale-choice.ts` | 19 | sim | nenhum |
| `src/surfaces/preferences/preference.ts` | 86 | sim | nenhum |
| `src/surfaces/preferences/theme-choice.ts` | 26 | sim | nenhum |
| `src/surfaces/themes/active-theme.ts` | 72 | sim | nenhum |
| `src/surfaces/themes/themes.ts` | 136 | sim | nenhum |
| `test/jobs/definition.test.ts` | 129 | sim | nenhum |
| `test/jobs/job/*` (6 arquivos, 1532 linhas) | — | sim | estrito em `gc-and-spans` |
| `test/jobs/persistence/persisted/*` (6 arquivos, 1215 linhas) | — | sim | estrito em 2 arquivos |
| `test/jobs/runs/*` (3 arquivos, 633 linhas) | — | sim | nenhum |
| `test/surfaces/client.test.ts` | 533→549 | sim | teste novo p/ `-001` |
| `test/surfaces/connection.test.ts` | 259 | sim | nenhum |
| `test/surfaces/languages/*` (5 arquivos, 1021+30 linhas) | — | sim | propriedade em `language` |
| `test/surfaces/live.test.ts` | 61 | sim | nenhum |
| `test/surfaces/page-state.test.ts` | 72 | sim | nenhum |
| `test/surfaces/plugin-scripts/registered.test.ts` | 57 | sim | nenhum |
| `test/surfaces/preferences/*` (2 arquivos, 269 linhas) | — | sim | estrito em `preference` |
| `test/surfaces/themes/*` (2 arquivos, 401+55 linhas) | — | sim | propriedade em `themes` |

Os `README.md` dos três diretórios de fonte foram lidos; documentação coerente com o código.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|----|-----------|---------------|-----------|----------|--------|
| `U07-CH12-001` | medium | `src/surfaces/client.ts` `#apply` | O contrato documentado de `ClientOptions.outdated` ("the loop has stopped") e o comentário do harness de teste ("the loop has stopped (`waiting`) before the app starts over") são violados no caminho em que o **set** traz outra base: `outdated()` era chamado com o loop de conexão ainda vivo (a reconexão só parava no caminho `canRetry`). Sem a correção, o teste novo falha com `outdated (connected)` em vez de `outdated (waiting)` e o socket permanece aberto — um cliente cuja base nunca mais combina continua conectado a um servidor de protocolo incompatível | `Updates` recebe `stopConnection` (o stop do loop, ligado em `startClient`) e o chama antes de `outdated()`; dois testes novos | corrigido |

Suspeitos investigados e falsificados durante a leitura (não viraram achados):

1. `records.ts` `owner.store!` / `persistence!` / `run.invocation!` e os `!` de `accepts.ts`/`restored.ts`: invariantes decididas documentadas nos tipos (`RecordsOwner.store` "when the object may persist (P3)"; `takes` garante o adaptador; um run invocado tem invocação). chord-v2 permite `!` para invariantes decididas.
2. `running.ts` `remove`/`#replaced` com `indexOf` potencialmente -1: as entradas são guardadas em `run.entry` pela própria `JobRecords` e só removidas/substituídas uma vez (a remoção zera `entry`); invariante interna de módulo, sem fronteira de confiança.
3. `#active`/`countRuns` em `drop` sem decremento: `drop` só se aplica a runs já `blocked`, cujo contador já foi decrementado no `block`; verificado contra os testes de keep-alive (`host.activity.value.jobs` chega a 0).
4. `messages.ts` `renderKey` com `source.first[key]!` para `t(key)` de plugin JS maltipado: erro de programação do próprio plugin na mesma máquina; a fronteira wire (`t.render`/`renderMessage`) é validada com `Object.hasOwn` e `Array.isArray` (teste "reads own keys only" cobre `constructor`).
5. `reportOnce` colapsando relatórios com mesmo kind/namespace/locale/key mas `used`/`plugin` diferentes: comportamento documentado ("once per distinct report (by kind, namespace, locale and key)").
6. Race `updates.stop()` sem aguardar `#applying` em `stop()`: o abort é verificado antes de cada apply e após `styles.prepare`; a janela restante é uma reload em voo durante `host.close`, serialização que pertence ao kernel do host (fora do escopo e sem repro provável).
7. `followActiveTheme`/`followActiveLanguage` com `changed` que lança durante o start: rejeição antes de qualquer recurso adquirido; coberto por teste ("writes nothing after").
8. `nearest256`/`terminalColor`: verificados por teste de propriedade novo (cores exatas do cubo e da rampa de cinzas, índice sempre em 16–255, truecolor exato).

## TDD

- `U07-CH12-001`: teste `outdated clients > calls outdated for a set with another base: the loop stopped first, as at a reconnect` (mais `opens no new socket after a set with another base made the client outdated`).
  - Red (correção removida manualmente): `× calls outdated for a set with another base: the loop stopped first, as at a reconnect` — `Test Files 1 failed (1)`, `Tests 1 failed | 1 passed | 17 skipped (19)`. Sem a correção a asserção `["outdated (waiting)"]` quebra porque o estado final é `connected` e o link não fecha.
  - Green (correção aplicada): `test/surfaces/client.test.ts (19 tests)` — `Test Files 3 passed (3)`, `Tests 31 passed (31)` na rodada com `themes`/`language`; suíte completa de surfaces depois: `Tests 115 passed (115)`.

## Estrutura

- Antes: 0 violações nos caminhos próprios (nenhum diretório com mais de 7 arquivos de código diretos; maior arquivo `records.ts` com 799/800 linhas).
- Depois: 0 violações (mesma medição; nenhum arquivo criado ou movido — nenhum split necessário).

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

`node_modules/.bin/tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`, filtrado aos caminhos próprios:

- Antes: 9 erros (2 em `src`, 7 em `test`).
- Depois: 0. tsc simples também limpo nos caminhos próprios.
- Escolhas por tipo (ADR-0037):
  - `StoredFields.blocked`/`outcome` (`stored.ts`): alargados para `T | undefined` — todo leitor trata `undefined` como ausente (desestruturação + spread condicional em `storedRun`; o `undefined` explícito de `unblock` é de fato necessário para sobrepor o valor anterior no merge). Isso também cura `changes.ts`.
  - `client.ts` `createHost({ telemetry })`: spread condicional (o objeto é um options de contrato público do host).
  - Testes (`gc-and-spans`, `persisted-test-support`, `preference`): spread condicional nos options de `createHost`/`loaded`.
  - `seals-and-loading.test.ts`: alargado o tipo local do helper (`abortSignal?: AbortSignal | undefined`) — o leitor usa `?.`.

## Testes

- Baseline: sem números por-arquivo em `progresso.md` para estes caminhos; a suíte completa do chord exige build (o orquestrador a executa).
- Depois (execuções focadas da lane, `clean-env.sh` + vitest gated): `test/jobs` 14 arquivos, **117/117 passed**; `test/surfaces` 14 arquivos, **115/115 passed** (inclui os 2 testes novos de outdated e os 2 blocos de propriedade). `test/node/react/` (fora dos caminhos, cobre `src/react`) não rodado — depende de Chromium para hooks; `src/react` não foi alterado.
- Cobertura das mudanças: `client.ts` — o ramo alterado (base divergente) é exercido e afirmado pelos dois testes novos; `stored.ts` — mudança exclusivamente de tipos (apagada em runtime). Cobertura percentual não medida pela lane (medição final do orquestrador).

## Achados herdados

| id | marca no plano | veredito | evidência |
|----|----------------|----------|-----------|
| `S04R4-3` | [FIXED `9a0f2de87`] | corrigido de fato | `src/surfaces/languages/language.ts` tem tabela `RTL_SCRIPTS` completa (35 escritos, incl. `Phnx`, `Xpr`/`Prti`, `Palm`, `Sarb`…) mais `getTextInfo`/`textInfo`; `test/surfaces/languages/language.test.ts` "marks right-to-left scripts outside the modern subset as rtl… (S04R4-3)" testa os dois caminhos (com e sem a API do runtime) |
| `T04R13-1` | [FIXED `9a0f2de87`] | corrigido de fato | o caso citado (`client.test.ts` da reconexão) foi reescrito com timers manuais e `transported()` (diff de `9a0f2de87` inspecionado); os sleeps curtos que restam no arquivo são provas de negativo pontuais (idioma da suíte, com waits dirigidos por estado `until()` para o positivo) |
| `T04R17-4` | [FIXED `9a0f2de87`] | fora do escopo | `test/node/react/hooks.test.ts` pertence à célula CH13 (`node/react`); registro aqui só para não cair entre células |

## Linha de CHANGELOG (para CH01/orquestrador aplicar)

`packages/chord/CHANGELOG.md`, `## [Unreleased]`, `### Fixed`:

```text
Fixed the client update path calling `outdated` with the connection loop still running when a scripts set with another base arrived; the loop now stops first, as documented and as the reconnect path already did
```

## Ripples fora do escopo

Nenhum. Todas as edições ficaram dentro dos caminhos próprios; nenhum símbolo exportado mudou de nome ou assinatura (o construtor de `Updates` é interno ao módulo).

## Candidatos a teste de propriedade

`fast-check` 4.11.0 é resolvível no pacote, portanto os testes foram escritos (não há candidatos pendentes):

- `test/surfaces/themes/themes.test.ts`: propriedades de `terminalColor`/`nearest256` (índice sempre em 16–255; cores exatas do cubo 6×6×6 e da rampa de cinzas mapeiam para o seu índice exato; truecolor exato para qualquer `#rrggbb`).
- `test/surfaces/languages/language.test.ts`: propriedades de `matchLocale` (o match é sempre um dos `offered`; tag exata oferecida casa consigo mesma; sem match nenhum preferido tem parente de língua entre os oferecidos).

## O que não foi feito e por quê

- Suíte completa do pacote (incl. testes que sobem processos/esbuild): exige `npm run build`, reservado ao orquestrador; rodei todos os testes dos caminhos próprios que rodam sem build — todos verdes.
- Cobertura percentual por arquivo: medição final do orquestrador.
- `test/react/` inexistente: não é lacuna — `src/react` é coberto por `test/node/react/` (Chromium); nada a mover nesta fase.
