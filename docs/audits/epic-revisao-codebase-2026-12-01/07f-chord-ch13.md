# Relatório da lane CH13 (`packages/chord`: `node/*`, `node/app/**`, `node/surfaces/**`, `node/react/**`)

Célula: `CH13`
Prefixo de achados: `U07-CH13`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): arquivos diretos de `node/`, `node/app/**`, `node/surfaces/**`, `node/react/**`.

Observação de mapeamento: `src/node/react/` não existe na árvore atual — os testes `test/node/react/` (meus) testam `src/react/` (de CH12) e usam suporte de `test/node/web/` (de CH16); revisei os arquivos de teste como arquivos meus, sem tocar no código de outras células. Não há `src/node/reload` nem `src/node/web` na célula (são de CH16 na partição atual).

## Diário

- `2026-12-04`: início. Inventário: 79 arquivos, 11 834 linhas; nenhum arquivo > 800 linhas na árvore atual (o `app.ts` 982 e o `app.test.ts` 1086 da partição já foram divididos na fase 1: hoje `app.ts` 651 e três testes de até 639).
- `2026-12-04`: leitura integral de todos os 28 arquivos fonte (incl. 2 READMEs) e dos 33 arquivos de teste da célula. Achados herdados revalidados (todos corrigidos de fato). Um achado baixo confirmado e corrigido (sleep fixo desnecessário em `base-code.test.ts`). Uma suspeita falsificada (convites não varridos). Nenhum defeito de código fonte: a célula já passou por várias rodadas de revisão (testes de regressão citam "review M1", "recheck N1-N5", "Astra round 2", "Opus L4-L8", "S04R3-1", "S04R4-4", "ERNDL-1243").

## Inventário

Fonte (`src/node`): `compression.ts` 25, `esbuild.ts` 28, `app/README.md`, `app/app.ts` 651, `app/index.ts` 39, `app/info.ts` 55, `app/layout.ts` 119, `app/sync-directory.ts` 42, `app/worker.ts` 109, `app/files-entry.ts` 19, `app/archive/archive.ts` 243, `app/archive/data.ts` 50, `app/archive/tar.ts` 181, `app/auth/ephemeral-sign-ins.ts` 80, `app/auth/owner.ts` 122, `app/auth/pairing.ts` 237, `app/auth/secrets.ts` 77, `app/auth/sign-ins.ts` 278, `app/files/blobs.ts` 69, `app/files/files-copy.ts` 93, `app/files/files-index.ts` 703, `app/files/files.ts` 430, `app/files/folder-views.ts` 79, `app/files/uploads.ts` 182, `app/optional-plugins/ephemeral-login.ts` 43, `app/optional-plugins/invite.ts` 77, `app/optional-plugins/users.ts` 68, `app/running/running-app.ts` 359, `surfaces/README.md`, `surfaces/base-child.ts` 31, `surfaces/base-process.ts` 87, `surfaces/index.ts` 25, `surfaces/node-base.ts` 127, `surfaces/serving/bundle.ts` 161, `surfaces/serving/current.ts` 45, `surfaces/serving/published.ts` 176, `surfaces/serving/served.ts` 53, `surfaces/surface-build.ts` 163, `surfaces/tui.ts` 100, `surfaces/web.ts` 199 — todos lidos na íntegra.

Testes (`test/node`): `compression.test.ts` 39, `esbuild.test.ts` 120, `js-literal.ts`/`js-literal.test.ts` 14+14, `pipes.ts` 132, `app/support.ts` 271, `app/worker.test.ts` 48, `app/sync-directory.test.ts` 30, `app/info.test.ts` 56, `app/layout.test.ts` 73, `app/app/app-test-support.ts` 81, `app/app/base-code.test.ts` 639, `app/app/installs-and-transfer.test.ts` 293, `app/app/lifecycle-and-workers.test.ts` 289, `app/archive/archive.test.ts` 169, `app/archive/tar.test.ts` 107, `app/auth/ephemeral-sign-ins.test.ts` 51, `app/auth/owner.test.ts` 167, `app/auth/pairing.test.ts` 224, `app/auth/secrets.test.ts` 87, `app/auth/sign-ins.test.ts` 227, `app/files/blobs.test.ts` 47, `app/files/files-copy.test.ts` 133, `app/files/files-index.test.ts` 31, `app/files/files.test.ts` 605, `app/files/folder-views.test.ts` 89, `app/files/uploads.test.ts` 46, `app/optional-plugins/ephemeral-login.test.ts` 55, `app/optional-plugins/invite.test.ts` 61, `app/optional-plugins/users.test.ts` 42, `react/hooks.test.ts` 199, `react/stores.test.ts` 112, `surfaces/base-process.test.ts` 102, `surfaces/node-base.test.ts` 156, `surfaces/published.test.ts` 102, `surfaces/serving/bundle.test.ts` 158, `surfaces/surface-build.test.ts` 195, `surfaces/tui.test.ts` 60, `surfaces/web.test.ts` 437 — todos lidos na íntegra.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|----|-----------|---------------|-----------|----------|--------|
| `U07-CH13-001` | low | `test/node/app/app/base-code.test.ts:596` | prova de ausência com sleep fixo de 200 ms (classe `T04R6-1`). O sleep é desnecessário: a própria `applyChanges` varre e compara os arquivos base antes de responder — provado pelo teste "answers a base file saved with no event-loop turn before the apply" no mesmo arquivo (o `mark` é anulado por espião e mesmo assim `restartNeeded` responde o arquivo). Uma regressão que desmarcasse o arquivo apareceria deterministicamente na resposta do apply. | sleep removido, com comentário explicando a determinação; nenhuma asserção alterada | corrigido |

Suspeitas falsificadas:

1. **Convites expirados nunca varridos do mapa em memória (`invite.ts`)** — falsificado: a criação de convites é restrita ao dono (o principal mais privilegiado do app), que já pode emitir sign-ins de dispositivo sem nenhum limite por `SignIns.issue` (também sem cap). Cada convite são ~200 bytes e morre com o processo; nenhum limite de confiança é cruzado, os caps do design existem para endpoints anônimos/públicos. Sem defeito.
2. **Handles de arquivos em `archive.ts` `filesOf` podem vazar se o tar falhar no meio** — falsificado: as entradas são abertas preguiçosamente uma a uma; se `writeTar`/`pipeline` falha, o `for await` desmonta os geradores e o `createReadStream` do handle corrente é destruído (fecha o descritor); no máximo um handle fica para o GC, sem acúmulo.
3. **`tar.ts` `header()` calcula `split` antes de checar `at < 0`** — falsificado: `at < 0` entra na condição de erro com curto-circuito e a função lança; o cálculo extra é morto mas inócuo.
4. **`sign-ins.ts` `authenticate`: `JSON.parse` do principal pode lançar** — falsificado: o valor é escrito apenas por `issue` com `JSON.stringify` (invariante interno do mesmo objeto); não é fronteira de confiança.

## TDD

Sem correção de bug de comportamento (nenhum achado de código fonte). `U07-CH13-001` é higiene de teste (remoção de sleep desnecessário), não correção de bug; não se aplica red-green. O orquestrador deve observar os testes de `test/node/app/` verdes sem alteração de contagem.

## Estrutura

- Antes e depois: 0 violações nos caminhos próprios. Maior arquivo fonte: `files-index.ts` 703; maior teste: `base-code.test.ts` 639 (após a edição, 640 comentário incluído). Diretórios no limite mas dentro: `src/node/app` 7 arquivos, `src/node/surfaces` 7, `src/node/app/files` 6, `test/node/app/files` 6. Nenhuma divisão necessária.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Toda cast/`!`/`as` da célula já carrega justificativa em comentário (`principal as unknown as JsonValue` — "principals are JSON (they cross links)"; `kit.principal as unknown as P` — "the server made these with its `principal` options"; `options.principal.worker as ...` — "`AppOptions` admits worker kinds only with `principal.worker`"; `#reader!` em `folder-views.ts` — ordem de bind documentada; `#set!` em `published.ts` — "after the first publish"). Um `@ts-expect-error` em `lifecycle-and-workers.test.ts` é o próprio teste de tipo (documentado). Execução do tsc estrito: ver "Testes e verificações" abaixo.

## Achados herdados

| id | marca no plano | veredito | evidência |
|----|----------------|----------|-----------|
| `S04R4-4` | [FIXED `f3e3432f9`] | corrigido de fato | `layout.ts` `encodedSegment` (`workerDirectory`/`workerBaseDirectory`) percent-encoda `.`, `/` e maiúsculas; `layout.test.ts:459` testa kinds `../x`, `a/..`, `.` sem escape nem colisão |
| `S04R3-1` | [FIXED `9a0f2de87`] | corrigido de fato | `pairing.ts:89-104` máquina `waiting → approving → approved` com `claim`/`release`; `pairing.test.ts:71` dispara duas aprovações concorrentes com `issue` comportado e prova 1 só sign-in |
| `T04R17-4` | [FIXED `9a0f2de87`] | corrigido de fato | `hooks.test.ts` (useEvents) não usa mais sleep fixo: `browser.wait` por comprimento da lista e `requestAnimationFrame` duplo para flushing |
| `T04R6-1` | [FIXED `9a0f2de87`] | corrigido de fato após `U07-CH13-001` | restava um sleep fixo de 200 ms como prova de ausência em `base-code.test.ts` — removido nesta lane; os demais sleeps do diretório são laços de polling com condição (`while (!done)`, `untilHeld`) ou fixtures de pipe, não provas por tempo |

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

`fast-check` no pacote: a verificar pelo orquestrador. Candidatos: `tar.ts` (round-trip writer/reader de headers e caminhos), `layout.ts` `encodedSegment` (nunca escapa do diretório, nunca colide case-insensitive), `files-index.ts` `listCursor`/`checkPath` (nunca aceita segmento vazio, `.` ou `..`).

## Linhas de CHANGELOG

Nenhuma: nenhuma correção visível a usuário (só higiene de teste).

## Docs a corrigir

Nenhuma: os dois READMEs da célula descrevem o código atual com precisão.

## O que não foi feito e por quê

- Testes que sobem processos Node com `--conditions=source` ou empacotam com esbuild: rodam da fonte; os que dependem de pacotes do workspace em `dist/` podem falhar sem build — registrado na seção de verificação com o resultado exato.
- `test/node/react/hooks.test.ts` precisa de Chromium (`CHROMIUM_BIN`); sem ele o arquivo é skipado inteiro.

## Testes e verificações

- `node_modules/.bin/biome check --write packages/chord/src/node packages/chord/test/node`: `Checked 229 files ... No fixes applied`, limpo.
- `timeout 580 node_modules/.bin/tsc --noEmit -p tsconfig.json` (raiz): saída vazia, 0 erros no repositório (0 nos caminhos próprios). Flags estritas (passo 9 do contrato) ficam para a verificação final do orquestrador — análise manual por arquivo na seção "Tipagem estrita".
- Vitest focado (`clean-env.sh node ../../node_modules/vitest/dist/cli.js --run`), `packages/chord`, quatro rodadas, todas verdes, 0 falhas:
  - unitários (auth, archive, files, sync-directory, info, layout, optional-plugins, compression, js-literal, published, react/stores): 23 arquivos, **114 passed**;
  - `test/node/app/app/base-code.test.ts` (o arquivo editado): **20 passed** (20 antes da edição — mesma contagem, mesmas asserções);
  - `installs-and-transfer`, `lifecycle-and-workers`, `worker`, `files.test`, `esbuild`: 5 arquivos, **55 passed**;
  - `test/node/surfaces` inteiro + `auth/owner,pairing,sign-ins` + `optional-plugins`: 13 arquivos, **71 passed**;
  - `test/node/react/hooks.test.ts` com `CHROMIUM_BIN=/usr/bin/google-chrome`: **5 passed**.
  - Total: **265 passed, 0 failed**. Os testes que sobem processos ou empacotam (`base-code`, `web`, `bundle`, `esbuild`…) passaram com o `dist/` presente nesta worktree — sem build próprio da lane.
- Cobertura: nenhum arquivo fonte alterado (só teste), então nada a medir; não medida.
- Contagem de testes antes/depois: sem baseline próprio (OWNER RULE); as suítes da célula passam com a mesma contagem de `it` do HEAD — a edição não adiciona nem remove teste nem asserção.

`git status --porcelain` final dos caminhos próprios: `M packages/chord/test/node/app/app/base-code.test.ts` (única alteração de código da lane) e o presente relatório.
