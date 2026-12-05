# Relatório da lane CH18 (`packages/chord`: `remote/consumer/**`)

Célula: `CH18`
Prefixo de achados: `U07-CH18`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `remote/consumer/**`

## Diário

- `2026-12-05`: início da lane. Árvore já reorganizada por lanes anteriores: os testes grandes da partição (`consumer.test.ts` 1184, `remote-object.test.ts` 2108) já estavam divididos em `consumer/` e `remote-object/`; fontes em 7 arquivos. Nenhum trabalho anterior de CH18 em disco (relatório inexistia, árvore limpa nos caminhos).
- `2026-12-05`: lidos na íntegra todos os 7 arquivos de `src/remote/consumer/` (2 113 linhas) e todos os 12 arquivos de teste de `test/remote/consumer/` (~4 500 linhas), inclusive os dois suportes. Verificados contra o estilo chord-v2, os eixos do contrato e o design (§7, §22, ERNDL-1242).
- `2026-12-05`: `tsc` simples: 0 erros nos caminhos; strict: 5 erros (1 em `consumer.ts`, 4 em testes) — todos corrigidos; strict final: 0. Vitest focado: 255/255 verdes antes da cobertura e depois das correções (as correções não mudam comportamento: verificação de codec abaixo). Cobertura dos fontes medida.
- `2026-12-05`: achado de estrutura `U07-CH18-001` (arquivo-suporte de um helper só) corrigido: conteúdo inline no único importador, arquivo removido.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `packages/chord/src/remote/consumer/bound.ts` | 232 | sim | nenhum |
| `packages/chord/src/remote/consumer/consumer.ts` | 594 | sim | `U07-CH18-002` |
| `packages/chord/src/remote/consumer/entries.ts` | 125 | sim | nenhum |
| `packages/chord/src/remote/consumer/events.ts` | 46 | sim | nenhum |
| `packages/chord/src/remote/consumer/follows.ts` | 92 | sim | nenhum |
| `packages/chord/src/remote/consumer/remote-object.ts` | 796 | sim | nenhum |
| `packages/chord/src/remote/consumer/replica.ts` | 228 | sim | nenhum |
| `packages/chord/test/remote/consumer/replica.test.ts` | 186 | sim | nenhum |
| `packages/chord/test/remote/consumer/consumer/consumer-test-support.ts` | 7 | sim | `U07-CH18-001` (removido) |
| `packages/chord/test/remote/consumer/consumer/events-and-cancellation.test.ts` | 303+8 | sim | `U07-CH18-003` |
| `packages/chord/test/remote/consumer/consumer/old-work.test.ts` | 143 | sim | nenhum |
| `packages/chord/test/remote/consumer/consumer/references-and-protocol.test.ts` | 461+3 | sim | ajuste de import (`-001`) |
| `packages/chord/test/remote/consumer/consumer/windows-and-limits.test.ts` | 359+7 | sim | `U07-CH18-003` |
| `packages/chord/test/remote/consumer/remote-object/drops.test.ts` | 436 | sim | nenhum |
| `packages/chord/test/remote/consumer/remote-object/follows-and-regrants.test.ts` | 549 | sim | nenhum |
| `packages/chord/test/remote/consumer/remote-object/holds.test.ts` | 667 | sim | nenhum |
| `packages/chord/test/remote/consumer/remote-object/remote-object-test-support.ts` | 123 | sim | nenhum |
| `packages/chord/test/remote/consumer/remote-object/shared-hold-events.test.ts` | 589 | sim | nenhum |
| `packages/chord/test/remote/consumer/remote-object/shared-hold-state.test.ts` | 624 | sim | nenhum |
| `packages/chord/test/remote/consumer/remote-object/spans.test.ts` | 74 | sim | nenhum |

## Achados

| id | severidade | file:line | evidência | fix | status |
|----|-----------|-----------|-----------|-----|--------|
| `U07-CH18-001` | low | `test/remote/consumer/consumer/consumer-test-support.ts` | arquivo de 7 linhas com um único helper exportado, usado por um único arquivo (`references-and-protocol.test.ts`); chord-v2 proíbe one-helper files | helper inline no importador (com import de `instancesOf` e `RemoteObject`), arquivo removido; comportamento idêntico (mesma instrumentação, mesmo processo de teste) | corrigido |
| `U07-CH18-002` | low | `src/remote/consumer/consumer.ts:353` | erro strict TS2412: `message.trace = trace` atribuía `TelemetryCarrier \| undefined` a propriedade opcional exata; o objeto é contrato de wire serializado | atribuição condicional `if (trace !== undefined)` (ADR-0037: espalhar condicionalmente em contrato serializado); comentário de custo atualizado. Verificado nos dois codecs: `binary.ts:68,74` e o codec de texto leem o valor de `message.trace` — `undefined` presente ou ausente produz exatamente os mesmos bytes (flag TRACE não ligada / chave omitida no JSON), então o wire não muda | corrigido |
| `U07-CH18-003` | low | `test/remote/consumer/consumer/events-and-cancellation.test.ts:40,46`, `windows-and-limits.test.ts:208,242` | 4 erros strict TS2379: objetos passando `compression: undefined` / `limits: undefined` explícitos para tipos com propriedades opcionais exatas | spread condicional nos call sites (ADR-0037); sem mudança de comportamento — nenhuma assertion tocada | corrigido |

### Suspeitos investigados e falsificados

1. **`entries.ts` `prepareEntry`: `restart()` muta o decoder durante o prepare** (antes do batch), violando "without changing anything yet" — falsificado: qualquer throw posterior no mesmo prepare ou fecha o link (erro de protocolo, nada mais importa) ou falha o hold inteiro como broken (`too_large` → `RemoteObject.tooLarge`, hold released, objeto sai da tabela); o retry privado faz fork das réplicas **sem** decoder. Em nenhum caminho a réplica volta a decodificar, logo o reset prematuro é inobservável.
2. **`fresh` de membro não-followed é descartado silenciosamente** em vez de erro de protocolo — falsificado como defeito: só membros `whileFollowed` recebem fresh starts de um provider conforme (`provider/binding.ts:335-336`); a cerca de ERNDL-1242 exige descartar starts de sets errados, e adicionar um throw seria código defensivo contra peer quebrado, que o chord-v2 veta.
3. **Membro presente em `members` e `failed` da mesma entry** não é recusado — falsificado: o provider nunca emite (por batch um membro ou tem ops ou falha), o schema não o proíbe e o resultado é determinístico (adopt, depois fail); nenhuma regra decidida é violada.
4. **`#events` conta mensagens, não entradas, no `ack` de eventos** — falsificado: é o comportamento decidido ("one event `ack` per inbound turn"), coberto por testes (`eventAcks` `[2]` para 2 mensagens/3 entradas, `[4]` para 4 mensagens).
5. **Casts** (`members as number[]`, `follows.told as number[]`, `parsePart(...) as JsonValue`, `window as CallWindow<C>`) — todos com comentário de justificativa (listas de mensagem tipadas mutáveis nunca escritas; JSON fresco do link nunca validado, §30; janela por origin). Conformes.

## TDD

Nenhum bug comportamental encontrado — os três achados são de tipagem estrita/estrutura, sem mudança de comportamento (wire verificado byte a byte no raciocínio dos codecs). Não há red/green a reportar; os testes existentes já cobririam regressão (`spans.test.ts` verifica `call.trace` igual ao carrier quando traced; passa verde).

## Estrutura

- Antes: 0 violações nos caminhos (máx. 796 linhas em `remote-object.ts`; 7 arquivos em `src/remote/consumer/`, 5 em `test/.../consumer/`, 7 em `test/.../remote-object/`).
- Depois: 0 violações (`structure.py` não imprime nada para os caminhos); com a remoção do one-helper file, `test/.../consumer/` fica com 4 arquivos.

## Mapa de renomeações

Nenhuma (nenhum arquivo movido ou renomeado; um arquivo removido por inlining, sem ripples — único importador nos meus caminhos).

## Tipagem estrita

- Antes: 5 erros nos caminhos próprios (`--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`).
- Depois: **0** (verificado com o mesmo comando). Escolhas ADR-0037: spread condicional em todos os 5 pontos — todos são objetos serializados/contratos públicos (mensagem de wire, `HostOptions`, `LinkOptions`, opções do `rawProvider`); nenhum alargamento de tipo fora dos meus caminhos, nenhum cast/`!` novo.
- `tsc --noEmit` simples: 0 erros nos caminhos, antes e depois.

## Testes

- Baseline: sem números verificados anteriores para CH18 em `progresso.md` (célula nunca rodada). As correções anteriores à primeira execução não mudam comportamento (tipagem e inline de import), então uma única execução serve de antes/depois.
- Depois: `clean-env.sh node ../../node_modules/vitest/dist/cli.js --run test/remote/consumer` — **11 arquivos, 255 testes, 255 passaram, 0 falharam** (2,04 s). A suíte inteira do chord depende de `npm run build` para os testes que sobem processos Node/esbuild (registrado na partição); os testes dos meus caminhos rodam sem build, como demonstrado.
- Cobertura (`--coverage.include='src/remote/consumer/**'`, linhas): `bound.ts` 100%, `consumer.ts` 97,8% (arquivo alterado — acima de 80%), `entries.ts` 100%, `events.ts` 100%, `follows.ts` 100%, `remote-object.ts` 90,8%, `replica.ts` 97,2%. Medida só com os testes do próprio caminho; o resto da suíte cobre mais.

## Achados herdados

`grep` de `plano-remediacao-2026-11-27.md` por `remote/consumer`, `remote-object`, `consumer`, `replica`, `follows`: nenhum achado de auditoria nomeia arquivos dos meus caminhos. A única menção é estrutural (linha 208: `remote-object.ts` com 1 119 linhas na época) — **corrigido de fato** por divisões anteriores: o arquivo tem agora 796 linhas e o conteúdo vive em `bound.ts`/`entries.ts`/`events.ts`/`follows.ts`/`replica.ts`.

## Linhas de CHANGELOG

Nenhuma: as correções não mudam comportamento visível ao usuário (conformidade de tipagem estrita e estrutura de testes; wire byte-idêntico). CH01/o orquestrador não têm nada a aplicar por esta lane.

## Docs a corrigir

Nenhuma: comentários e docs dos arquivos próprios conferem com o código; um comentário de custo em `consumer.ts` foi atualizado na mesma edição que o código.

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

Nenhum: não há parser/sanitizer/serializer próprio nos caminhos (a decodificação de partes e o schema de envelope vivem em `link/`, fora da célula). `fast-check` não foi verificado por não haver candidato.

## O que não foi feito e por quê

- A suíte completa do `chord` não foi rodada (depende de `npm run build`, que lanes não executam — regra da partição); os testes dos caminhos próprios rodam e passam sem build.
- Nenhuma renomeação de arquivo: os nomes atuais já são precisos e um conceito por arquivo é respeitado.
