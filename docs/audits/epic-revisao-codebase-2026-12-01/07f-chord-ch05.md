# Relatório da lane CH05 (`packages/chord`: `documents/**`, `link/**`)

Célula: `CH05`
Prefixo de achados: `U07-CH05`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `documents/**`, `link/**`

## Diário

- `2026-12-04`: Início da lane CH05. Inventário levantado: 53 arquivos, 11 956 linhas. Nenhum arquivo acima de 800 linhas nos caminhos próprios (maior: `test/documents/transactions/transaction.test.ts` 763; o `test/documents/keyed/keyed-slot.test.ts` 863 da partição já foi dividido em `keyed-slot/`). Nenhum diretório com mais de 7 arquivos de código.
- `2026-12-04`: Lidos na íntegra todos os 31 arquivos de `src/`: `link/` inteiro (`link.ts`, `channel.ts`, `telling.ts`, `codecs/*`, `protocol/*`, `transports/*`, `internal.ts`, `index.ts`, README) e `documents/` inteiro (`definition.ts`, `documents.ts`, `handles.ts`, `slot.ts`, `keyed/*`, `persistence.ts`, `transactions/*`, `internal.ts`, `index.ts`, README). Confirmado que o mecanismo `held`/D8 pertence a `jobs/persistence/run-states.ts` (fora da célula): os slots de documentos de usuário ignoram o `CommitPersistence` de propósito (deferred só existe para run states; armazenar imediato é mais forte que deferred, então ignorar é seguro).
- `2026-12-04`: Lidos na íntegra todos os 22 arquivos de teste da célula (incluindo fixtures `socket-link.ts`, `stall.ts`, `ipc-echo.ts` e o suporte `keyed-slot-test-support.ts`). Confirmado `U07-CH05-001` (bytes de ping/pong do heartbeat fora de `chord.link.bytes`). TDD: teste escrito, red observado com a correção revertida, correção aplicada, green observado. Corrigidos 5 erros de tipagem estrita (4 flags) em `transaction.test.ts` e `message.test.ts` com spread condicional (ADR-0037; os tipos de destino ficam em `test/support/hosts.ts`, da CH17, e `Message` é contrato de wire). Suíte da célula verde: 22 arquivos, 428 testes.

## Inventário

Todos os 53 arquivos do inventário foram lidos na íntegra (coluna "Lido": sim para todos). Contagens na tabela original deste relatório (primeira versão); resumo:

| Grupo | Arquivos | Linhas | Achados |
|-------|---------:|-------:|---------|
| `src/link/**` (13 fontes + README) | 14 | 2 797 | `U07-CH05-001` em `channel.ts` |
| `src/documents/**` (13 fontes + README) | 14 | 2 772 | nenhum |
| `test/link/**` | 12 | 2 970 | caso novo p/ `-001` em `channel.test.ts` |
| `test/documents/**` | 13 | 3 417 | spreads strict em `transaction.test.ts` |

## Achados

| id | severidade | file:line | evidência | fix | status |
|----|-----------|-----------|-----------|-----|--------|
| `U07-CH05-001` | low | `src/link/channel.ts:174,222` | O ping do heartbeat (`tick`) e o pong de resposta (`#handle`) eram enviados com `this.#link.send(this.#codec.encode(...))` direto, sem `#bytes.add` — enquanto o ping de `fence` passa por `send()` e é contado. A doc do arquivo e do instrumento dizem "the bytes of **every** message it encodes and receives are counted" / "Bytes of encoded messages on this host's links": ping e pong de heartbeat são mensagens codificadas no link. Métrica `chord.link.bytes` subcontava o tráfego de heartbeat, de forma inconsistente com o ping de fence. | `tick` e `#handle` passam a usar `this.send({ kind: "ping" })` / `this.send({ kind: "pong" })` (mesmo caminho do fence: codifica, conta e envia; nos dois pontos o estado é sempre `open`, então o comportamento de enfileiramento não muda). | corrigido |

Suspeitos investigados e falsificados:

1. **`held`/D8 ignorado pelos slots** (`SingletonSlot.stage`, `KeyedSlot.stage` não consomem o `persistence` da transação): falsificado — o consumidor é `jobs/persistence/run-states.ts` (fora da célula), que implementa `PersistedSlot` próprio e produz `StoredChange` `held`; documentos de usuário nunca são deferred, e armazenar imediato é mais forte que deferred.
2. **`#loadShared` (keyed-slot) tokens selados durante a carga**: o snapshot de `refused` ao tomar a linha é o desenho decidido (comentário em `SharedLoad`); um token selado depois disso lê da memória, o que handles selados podem fazer ("a sealed handle reads cached documents"). Sem violação da regra 4.
3. **`AddressSource.written` sobrescreve `#ops` em vez de concatenar**: falsificado — dentro de um batch só há os writes de um commit (cada adoção de transação é seu próprio `batch.commit`); retire+recreate no mesmo commit é o caso coberto pelo flag `retired` (testado em `address-source.test.ts`).
4. **`SingletonSlot.adopt` zera `#stored` quando `stored` é undefined**: falsificado — para slot persistido `stored` é sempre definido (commit sempre chama `persisted.stage`); para não-persistido `#stored` é irrelevante.
5. **Varint do reader com valores perto de 2^53**: aritmética exata enquanto ≤ 2^53 (bits não sobrepostos); acima o check `MAX_SAFE_INTEGER` rejeita. Ids reais são contadores pequenos. Não é achado.
6. **`TellingLink.close` não limpa `#listener`**: o close do inner dispara o callback que limpa tudo; o contrato de `Link` garante o `onClose`. Coberto pelos testes de GC em `telling.test.ts`.

## TDD

`U07-CH05-001`: teste `counts the heartbeat's pings and pongs in chord.link.bytes, as every encoded message` em `test/link/channel.test.ts` (describe "the heartbeat").

- **Red** (correção revertida ao HEAD, `-t` no teste): `Test Files 1 failed (1)`, `Tests 1 failed | 43 skipped (44)` — a asserção `expect(sent() - before).toBe(pingBytes)` falha porque o ping do heartbeat não era contado (0 ≠ 1).
- **Green** (com a correção): `test/link/channel.test.ts (44 tests)` — `Tests 44 passed (44)`.

## Estrutura

- Antes: 0 violações nos caminhos próprios (maior arquivo 763 linhas; `src/documents` tem exatamente 7 arquivos de código diretos; demais diretórios abaixo).
- Depois: 0 violações (nenhum arquivo movido ou dividido; não havia o que dividir).

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

`node_modules/.bin/tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`, filtrado aos caminhos próprios:

- Antes: **5 erros** — 3× TS2379 em `test/documents/transactions/transaction.test.ts` (`{ telemetry }` e `{ store, telemetry }` com `telemetry` possivelmente undefined para propriedade opcional exata; o tipo de destino é de `test/support/hosts.ts`, CH17) e 2× TS2322 em `test/link/protocol/message.test.ts` (`segments` possivelmente undefined; `Message` é contrato de wire).
- Depois: **0 erros**. Correção por spread condicional nos call sites (`...(x === undefined ? {} : { x })`), conforme ADR-0037 (sem cast, sem `!`, sem alargar o tipo público `Message`; os tipos dos helpers de `test/support` são da CH17). `tsc` plain também limpo nos caminhos próprios.

## Testes

- Baseline "before": não rodada pela lane (OWNER RULE; últimos números verificados em `progresso.md`). Os testes desta célula não dependem de `npm run build` (o fork do stall e do ipc-echo roda com `--experimental-strip-types` da fonte).
- After (lane, `clean-env.sh node ../../node_modules/vitest/dist/cli.js --run test/documents test/link`): **22 arquivos, 428 testes passed, 0 failed** (427 antes + 1 novo do `U07-CH05-001`).
- Cobertura dos arquivos alterados: não medida (medição de cobertura é da verificação final do orquestrador). `src/link/channel.ts` é intensamente coberto pelos 44 testes do próprio arquivo, incluindo os caminhos de heartbeat alterados (o novo teste exercita exatamente as duas linhas mudadas).
- `biome check --write` nos 4 arquivos tocados: limpo, sem fixes.

## Achados herdados

| id | marca no plano | veredito | evidência |
|----|----------------|----------|-----------|
| `S04R2-4` | [FIXED `f3e3432f9`] | corrigido de fato | `src/documents/persistence.ts:137-151` (`checkHost`: host-keyed exige `host === key` e o kind declarado); teste "refuses a host-keyed record whose host differs from its document key or host kind (S04R2-4)" em `persistence.test.ts`, verde na rodada da célula |
| `S04R3-5` | [FIXED `9a0f2de87`] | corrigido de fato | `src/documents/definition.ts:79` (`Number.isSafeInteger(version) && version >= 1`); teste "refuses a version that is not a positive safe integer (S04R3-5)" em `definition.test.ts`, verde |

## Linhas de CHANGELOG

Para a CH01/orquestrador aplicar em `packages/chord/CHANGELOG.md`, `## [Unreleased]`, `### Fixed`:

```text
- Counted the heartbeat's ping and pong bytes in `chord.link.bytes`, as the instrument documents for every encoded message (they were the only messages sent uncounted, unlike fence pings)
```

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

`fast-check` não resolve a partir de `packages/chord` (dependência a adicionar pelo orquestrador). Candidatos:

1. **Round-trip dos codecs** (`binaryCodec`/`textCodec`): encode→decode de mensagens arbitrárias dentro do schema (varints grandes, strings com surrogates/lone surrogates, textos nos limites ASCII_UNITS/LONG/prefixo de 5 bytes) — os testes atuais cobrem muitos limites à mão, mas a matriz densidade-de-texto × tamanho × posição no buffer é ampla.
2. **`resolveSegments`/`payloadPart`**: round-trip de payloads JSON arbitrários com `Uint8Array` embutidos, incluindo chaves `__proto__` e `$bytes` legítimos em modo não-bytes.
3. **`storedText` nas chaves** (`key()` do keyed slot): strings arbitrárias com lone surrogates e NUL — a regra memória==store é um invariante ideal para propriedade.

## O que não foi feito e por quê

- Nenhuma divisão de arquivo: a célula já estava dentro dos limites de estrutura (o `keyed-slot.test.ts` da partição já fora dividido antes desta lane).
- Nenhum teste de propriedade escrito: `fast-check` não é dependência do pacote (regra da lane: candidatos listados, a dependência entra em commit do orquestrador).
- Cobertura por arquivo não medida: a medição com `--coverage` faz parte da verificação final do orquestrador.
- A suíte completa do pacote (fora da célula) não foi rodada: fora do escopo e dependente de build em parte.
