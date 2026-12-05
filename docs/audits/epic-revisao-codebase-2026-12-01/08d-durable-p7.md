# U08-P7: packages/durable env + codemode + images

Lane P7. Prefixo dos achados: U08-P7. Escopo: `packages/durable/src/env/`, `src/codemode/`, `src/images/`, `test/env/`, `test/codemode/`, `test/images/`. HEAD inicial: `5a44397dc02fea32f6bfd4d1bfd25c644963d35f`. Status inicial dos caminhos: limpo.

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| src/codemode/call.ts | 790 | sim | U08-P7-006 corrigido |
| src/codemode/codemode.ts | 82 | sim | — |
| src/codemode/describe.ts | 207 | sim | — |
| src/codemode/index.ts | 12 | sim | — |
| src/codemode/models.ts | 351 | sim | — |
| src/codemode/output.ts | 244 | sim | — |
| src/codemode/records.ts | 162 | sim | — |
| src/env/decode.ts | 30 | sim | — |
| src/env/index.ts | 391 | sim | U08-P7-002 corrigido |
| src/env/line-scan.ts | 145 | sim | — |
| src/env/node-files.ts | 321 | sim | — |
| src/env/node-shell.ts | 302 | sim | — |
| src/env/node.ts | 746 | sim | U08-P7-003 corrigido |
| src/env/node-watch.ts | 524 | sim | — |
| src/images/cloudflare.ts | 10 | sim | — |
| src/images/fit.ts | 145 | sim | — |
| src/images/index.ts | 129 | sim | — |
| src/images/node/node.ts | 36 | sim | — |
| src/images/node/node-worker.ts | 9 | sim | — |
| src/images/node/thread.ts | 142 | sim | — |
| src/images/nycode-images/cloudflare.ts | 15 | sim | — |
| src/images/nycode-images/index.ts | 48 | sim | — |
| src/images/nycode-images/installed.ts | 29 | sim | — |
| src/images/nycode-images/node.ts | 34 | sim | — |
| src/images/nycode-images/node-worker.ts | 7 | sim | — |
| src/images/nycode-images/processor.ts | 127 | sim | — |
| src/images/nycode-images/wasm.d.ts | 5 | sim | — |
| src/images/photon-wasm.d.ts | 5 | sim | — |
| src/images/policy/encode.ts | 106 | sim | — |
| src/images/policy/exif.ts | 71 | sim | U08-P7-001 corrigido |
| test/codemode/checkpoints.test.ts | 61 | sim | — |
| test/codemode/codemode/codemode-test-support.ts | 190 | sim | — |
| test/codemode/codemode/execution.test.ts | 786 | sim | — |
| test/codemode/codemode/output-and-tool-search.test.ts | 272 | sim | U08-P7-004 corrigido |
| test/codemode/describe.test.ts | 142 | sim | — |
| test/codemode/imports.test.ts | 11 | sim | — |
| test/codemode/models.test.ts | 302 | sim | — |
| test/env/line-scan.test.ts | 107 | sim | — |
| test/env/node-conformance.test.ts | 126 | sim | — |
| test/env/node/filesystem-and-line-reader.test.ts | 493 | sim | — |
| test/env/node-list-race.test.ts | 59 | sim | — |
| test/env/node/node-test-support.ts | 148 | sim | — |
| test/env/node/shell.test.ts | 476 | sim | U08-P7-005 corrigido |
| test/env/node-spill.test.ts | 88 | sim | — |
| test/images/fit.test.ts | 253 | sim | — |
| test/images/image-processors.ts | 15 | sim | — |
| test/images/images-encode.test.ts | 202 | sim | U08-P7-001 corrigido |
| test/images/images-nycode-images.test.ts | 404 | sim | — |
| test/images/images-thread.test.ts | 99 | sim | — |
| test/images/wasm-module.test.ts | 17 | sim | — |
| test/images/workers/image-counting-worker.ts | 20 | sim | — |
| test/images/workers/image-thread-id-worker.ts | 5 | sim | — |

## Diário

- 2026-12-05: relatório criado; inventário levantado. Baseline focado antes de edições: 17 arquivos, 243 testes verdes, 1 pulado, 0 falhas.
- 2026-12-05 (2): lidos integralmente os 7 fontes de `src/env/` (`decode`, `index`, `line-scan`, `node-files`, `node-shell`, `node`, `node-watch`).
- 2026-12-05 (3): lidos integralmente os fontes e testes de `src/codemode/`, `src/images/`, `test/env/`, `test/codemode/` e `test/images/`; patches dos splits `70b4948e6` e `0abb33dc2` inspecionados. `tsc` simples da raiz passou sem saída; a tipagem estrita filtrada tinha 5 erros na baseline (3 em propriedades opcionais exatas, 1 cast de teste, 1 spread condicional de teste).
- 2026-12-05 (4): U08-P7-001 reproduzido em vermelho (EXIF falso depois de SOS retornava orientação 6) e corrigido em verde; 5 erros strict da baseline zerados; prova de `errText` reescrita sem `!`. Verificação final: strict filtrado 0, plain tsc da raiz 0, biome limpo, suíte focada 17 arquivos/244 verdes/1 pulado.

## Achados

| Id | Sev. | Arquivo | Defeito | Estado |
| --- | --- | --- | --- | --- |
| U08-P7-001 | baixa (parsing/mídia) | src/images/policy/exif.ts:40 | O parser JPEG não parava no marker Start of Scan (`0xda`): bytes da varredura comprimida podiam ser reinterpretados como um segmento APP1/EXIF e mudar a orientação de uma imagem malformada ou craftada | corrigido: `tiffStart` retorna ausência de EXIF ao primeiro SOS; teste dirigido prova que APP1 antes do scan ainda é lido e APP1 depois dele é ignorado. Entrada no CHANGELOG |
| U08-P7-002 | baixa (tipagem) | src/env/index.ts:53 | TS2412 sob `exactOptionalPropertyTypes`: `FileError.path` recebia `string \| undefined` por atribuição direta | corrigido: atribuição condicional. ADR-0037: tipo de erro público/serializável, então preserva-se `path?: string`; ausência e undefined já eram equivalentes nos consumidores |
| U08-P7-003 | baixa (tipagem) | src/env/node.ts:87-95 | TS2412 sob `exactOptionalPropertyTypes`: `shellPath`/`shellEnv` privados recebiam valores possivelmente undefined | corrigido: campos privados alargados para `T \| undefined` e atribuição inalterada. ADR-0037: estado interno lido só por undefined/ausência; preserva a forma de runtime anterior melhor que omitir a propriedade |
| U08-P7-004 | baixa (tipagem/teste) | test/codemode/codemode/output-and-tool-search.test.ts:31-40 | Cast estrutural insuficientemente sobreposto (`Message \| undefined` para shape de tool result) falhava no strict | corrigido sem `unknown` nem `any`: estreitamento runtime por `role === "toolResult"` e tipo exportado `ToolResultMessage<CodemodeToolDetails>`; asserções inalteradas |
| U08-P7-005 | baixa (tipagem/teste) | test/env/node/shell.test.ts:61 | `{ env: overrides }` passava `undefined` a propriedade opcional exata | corrigido com spread condicional; casos e valores esperados inalterados |
| U08-P7-006 | baixa (prova) | src/codemode/call.ts:622-623 | `errText!` dependia de prova não visível dentro de `isModelCallAuthStop` | corrigido: guarda explícita `errText !== undefined`; comportamento idêntico |

### Falsificados e justificados (sem achado)

- `ModelCallWindow`: os waiters acordados reavaliam a capacidade antes de incrementar, e o chamador libera o slot se o script parou; não há overshoot nem admission após stop. A janela extraída em `models.ts` é textualmente equivalente aos antigos `modelSlot`/`releaseModelSlot`/`recordModelAimdFeedback`.
- `CodemodeGlobal` customizado: ponto `@internal`; resultados são journaled só ao concluir e a replay-safety de efeitos arbitrários não é prometida a hosts internos. Nenhum uso produtivo do durable com global customizado fora dos testes foi encontrado; não é defeito confirmado desta lane.
- `NodeExecutionEnv` não implementa `listFiles`: a interface o declara opcional e a suíte de conformidade só o exige quando a implementação anuncia suporte.
- `window` de shell não é consumido pelo ambiente Node: o contrato diz que o ambiente “may omit” fora da janela; entregar tudo é válido, apenas menos econômico.
- `catch(() => undefined)` em fechamentos de arquivos/diretórios e melhores esforços do watcher são explícitos e não escondem a falha principal da operação.
- A contagem de linhas do spill usa novas-linhas acumuladas mais uma linha parcial final; acompanhada em chunks cruzando fronteiras, não encontrada divergência. Testes cobrem spill por bytes e por 15 mil linhas.
- Nenhum `any`, `as any`, `@ts-ignore` ou `@ts-expect-error` nos caminhos. O único teste pulado no Linux é condicional de plataforma Windows; os demais `skipIf` são de plataforma/recurso e não foram enfraquecidos.

## TDD

U08-P7-001 seguiu vermelho→verde: o teste `exifOrientation` falhou primeiro com `expected 6 to be 1` para APP1 depois de SOS; o mesmo input final, com cabeçalho SOS de um componente, também retorna 6 quando executado contra o `exif.ts` de HEAD extraído em `/tmp`. Depois da parada em Start of Scan, o arquivo passa 13/13. Os demais achados são strict/prova sem mudança de comportamento, verificados por tsc strict 5→0 e pela suíte existente. Nenhuma asserção foi apagada ou enfraquecida.

## Estrutura

Zero violações por inspeção direta dos limites: `src/env` e `src/codemode` têm exatamente 7 arquivos diretos; `src/images/nycode-images` tem 7; `src/images` 4, `node` 3, `policy` 2; os diretórios de teste ficam entre 2 e 6 arquivos diretos. Maiores fontes: `src/codemode/call.ts` 790 linhas e `src/env/node.ts` 746, ambos abaixo de 800. Não houve necessidade de split ou renomeação adicional. `check-path-fragments.py` nos caminhos: 0 fragmentos stale. Exports públicos de `package.json` apontam para os caminhos atuais.

## Mapa de renomeações

Nenhuma nesta lane. Verificação dos splits existentes:

- `70b4948e6` (`env`): `node-files.ts` e `node-shell.ts` são movimentos textuais das implementações de `node.ts`; diferenças limitadas a imports/re-exportações, modificadores `export` e quebra da assinatura de `abortResult`. Comparação normalizada do diff: única linha de implementação não idêntica foi essa reembalagem de assinatura; o restante foram imports.
- `0abb33dc2` (`codemode`): `records.ts`, `call.ts`, `describe.ts` e `output.ts` são movimentos/fissões por responsabilidade. `ModelCallWindow` preserva os campos e transições AIMD dos métodos antigos, com `stopped` injetado; `discover(start, call)` é o antigo método com o estado explícito. Não encontrei diferença comportamental do split.
- `a638efc3d` (`images`): reagrupamento em `node/`, `policy/` e `nycode-images/` é rewiring de imports; exports públicos continuam estáveis.

## Tipagem estrita

Baseline strict filtrada aos caminhos: 5 erros. Final: 0 erro. Comando completo com `--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`; plain `timeout 580 npx tsc --noEmit -p tsconfig.json` também passou antes e depois.

| Tipo | Escolha | Razão |
| --- | --- | --- |
| `FileError.path` | atribuição condicional | erro público/serializável; presença de chave importa à ADR-0037 |
| `NodeExecutionEnv.shellPath/shellEnv` | alargar campo privado para `T \| undefined` | consumo interno trata undefined e ausência igual; preserva a atribuição/runtime |
| `{ env: overrides }` em teste | spread condicional | objeto de opções repassado a contrato exato |
| cast de tool result em teste | narrowing runtime + tipo exportado | prova pela discriminação `role`; sem cast por `unknown` |

## Testes

- Baseline antes de edições: `clean-env.sh node ../../node_modules/vitest/dist/cli.js --run test/env test/codemode test/images` a partir de `packages/durable`: 17 arquivos, 243 testes verdes, 1 pulado, 0 falhas.
- Final depois da última edição de código/teste: mesmo comando: 17 arquivos, 244 testes verdes, 1 pulado, 0 falhas (o +1 é o regression test de EXIF).
- Cobertura V8 focada na mesma suíte gravada em `/tmp/p7-coverage/coverage-final.json`: as linhas executáveis alteradas foram exercitadas (`exif.ts` na nova parada de SOS; `env/index.ts` na atribuição condicional; `call.ts` no novo guarda; a mudança de `node.ts` é declaração de tipo). Totais de arquivo relevantes: `call.ts` 90,8% statements, `node.ts` 89,5%, `policy/exif.ts` 72% total — o denominador inclui ramos defensivos pré-existentes de formatos/truncamento; a exigência desta lane é cobertura do diff, não remediação retroativa.
- `node_modules/.bin/biome check` nos 7 arquivos TS editados: limpo, sem correções.
- `git diff --check` nos arquivos editados: limpo.

## Achados herdados

Uma linha relevante do `plano-remediacao-2026-11-27.md`: `S04R4-2` (PNG animado passando unchanged), marcada `[FIXED f3e3432f9]`. Veredito: corrigido de fato. `fitImage` agora omite bytes cujo tipo suportado não é detectado, e `test/images/fit.test.ts` tem regressão explícita que insere `acTL` num PNG, exige omissão e mantém PNG estático unchanged. Nenhuma outra linha do plano nomeou os caminhos desta lane.

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

fast-check resolve a partir de `packages/durable`. Candidatos, nenhum escrito nesta lane:

1. `LineScanner`: bytes UTF-8 aleatórios em chunks aleatórios, com/sem BOM, devem produzir o mesmo `LineScan` da implementação ingênua de arquivo inteiro para todo intervalo `[startLine,endLine)` válido.
2. Spill de shell: saída e chunking aleatórios devem preservar os bytes brutos na ordem e disparar exatamente quando `bytes` ou a contagem parcial/completa de linhas cruza cada limite.
3. `exifOrientation`: segmentos JPEG/WebP bem formados permutados e truncados nunca panicam; nenhum byte após Start of Scan altera o resultado.

## Linhas de CHANGELOG

`packages/durable/CHANGELOG.md`, `## [Unreleased]` / `### Fixed`: entrada para a parada do parser EXIF em Start of Scan. Nenhuma seção released foi tocada.

## O que não foi feito

- Não rodei `npm run check`, `./test.sh`, suíte completa do pacote, build, testes workerd/Cloudflare nem testes nativos de Windows: proibidos/fora da lane ou exigem build completo. A verificação autorizada foi plain tsc da raiz, strict filtrado, biome nos editados e vitest focado.
- Não rodei `scripts/ci/run-static.sh`: ele mede diff commitado `BASE..HEAD` e esta lane não faz git write/commit; a cobertura do diff foi medida pela cobertura V8 focada descrita acima.
- Testes de propriedade ficaram como candidatos; não eram necessários para os comportamentos alterados/confirmados.
