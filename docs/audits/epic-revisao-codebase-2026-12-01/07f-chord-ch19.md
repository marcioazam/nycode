# Lane CH19 (packages/chord: `remote/*`, `remote/provider/**`)

Prefixo dos achados: U07-CH19. Regra do dono ativa: só escrever código e testes; nada foi executado (nem testes, nem tsc, nem estrutura). Só `biome check --write` nos arquivos editados.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---|---|---|---|
| src/remote/host-link.ts | 250 | sim | nenhum |
| src/remote/internal.ts | 8 | sim | nenhum |
| src/remote/path.ts | 233 | sim | nenhum |
| src/remote/README.md | 263 | sim | drift do relay corrigido (U07-CH19-002) |
| src/remote/provider/calls.ts | 84 | sim | nenhum |
| src/remote/provider/hold.ts | 775 | sim | nenhum |
| src/remote/provider/provider.ts | 849 -> 764 | sim | U07-CH19-001, -002, -003 |
| src/remote/provider/relay.ts | 388 | sim | nenhum |
| src/remote/provider/events.ts (novo) | 97 | n/a | extraído de provider.ts |
| src/remote/provider/served-call.ts (novo) | 78 | n/a | extraído de provider.ts |
| test/remote/host-link.test.ts | 561 | sim | U07-CH19-004 (cabeçalho) |
| test/remote/path.test.ts | 231 | sim | U07-CH19-004 (cabeçalho) |
| test/remote/provider/calls.test.ts | 99 | sim | U07-CH19-004 (cabeçalho) |
| test/remote/provider/hold/* | 2.263 (6 arquivos) | sim | nenhum |
| test/remote/provider/provider/* | 1.710 (5 arquivos) | sim | teste novo de 001 |
| test/remote/provider/relay/* | 1.479 (4 arquivos) | sim | teste novo de 002 |

## Diário

- Relatório criado; lidos todos os fontes e todos os testes da lane.
- Suspeitas S1 e S2 confirmadas por traço de código; testes escritos primeiro, depois a correção.
- provider.ts dividido: janela de eventos (`events.ts`) e execução de chamada servida (`served-call.ts`).
- Formatação com biome nos arquivos editados (sem erros). Nada executado além disso.

## Achados

| Id | Sev. | Onde | Achado | Estado |
|---|---|---|---|---|
| U07-CH19-001 | média | provider.ts `#run` (agora `runServed` + `ProviderSide.answer`) | O resultado/erro tardio de um handler cuja chamada foi abortada (ou liberada) respondia por `this.reply(id, ...)` sem checar que `#calls.get(id)` ainda era a mesma chamada. Se o par reusa o id (call 0, abort 0, call 0), a resposta velha apagava a chamada NOVA da tabela e era enviada como resposta dela: a nova passava a rodar sem contar na janela de N chamadas, sem ser abortada por `abort` e sem ser abortada no fechamento do link. Só um par hostil/defeituoso reusa ids (o consumidor usa contador), mas é a fronteira de confiança. | corrigido: `answer` só responde se `#calls.get(id) === call` |
| U07-CH19-002 | média | provider.ts `forward`, casos `bound`/`state` | Uma mensagem `bound`/`state` que ficava sem entradas após o filtro era confirmada (`ack`) ao link de origem na hora, furando a ordem FIFO dos acks: o `#sent` a montante consome o ack mais antigo, então o ack adiantado derrubava a cerca de um `bound` anterior ainda não aplicado a jusante. Chamadas feitas com os índices antigos eram então decodificadas pelos nomes novos (método errado ou erro de protocolo). Eventos já usam tickets pelo mesmo motivo (design.md, regra de relay). | corrigido: o `Sender` ganhou `owed`; o ack vazio vai logo após o ack da última mensagem anterior do mesmo link ainda em voo, ou na hora se não há nenhuma |
| U07-CH19-003 | baixa (estrutura) | provider.ts | 849 linhas (limite 800) e duas responsabilidades extras (janela de eventos; execução de chamada servida). | corrigido: 764 linhas |
| U07-CH19-004 | baixa | host-link.test.ts, path.test.ts, calls.test.ts | Sem comentário de primeira linha exigido pela regra chord-v2. | corrigido |

Revisado e não é defeito: reentrância de `Path` pelo gate; `HostLink.closed`/`drop`; ciclo de vida de `Hold` (start, end, release, drop, cercas); `CallWindow` com `calls` 0 (só trava o próprio par); `reply()` de chamadas relayed; `#eventAck` é limitado (o laço acaba quando os tickets acabam).

## TDD

| Achado | Teste (novo) | Falha esperada sem a correção |
|---|---|---|
| U07-CH19-001 | `test/remote/provider/provider/holds-calls-and-races.test.ts`: "the late result of an aborted call neither answers nor removes a new call that reused its id" | `peer.kinds()` é `["hello","result"]` (a resposta velha foi enviada) em vez de `["hello"]`; e `signals[1].aborted` é `false` depois do segundo `abort` (a chamada nova foi apagada da tabela) |
| U07-CH19-002 | `test/remote/provider/relay/calls-windows-and-drops.test.ts`: "acknowledges a message left empty after the earlier ones of its worker, never before" | a lista de acks do worker é `["ack"]` antes do `tab.ack()` (esperado `[]`) |

O teste existente "drop entries, notices and replies..." (acks `["ack","ack"]` de `two`) continua válido: nada anterior de `two` estava em voo.

## Estrutura

- provider.ts: 849 -> 764 linhas (só `wc -l`; o scan de estrutura não foi rodado por regra do dono).
- Novo `events.ts`: classe `EventWindow` (composição, estado em campos `#`): `#events`, `#tickets`, `#inFlight`. `ProviderSide` mantém `queueEvent` e `sendEvents` como delegados (o host e os testes espiam o protótipo).
- Novo `served-call.ts`: `runServed`, `ServedCall`, `Reply`, `ServedSide` (movido `#run`/`#result`).
- Diretório `provider/`: 6 arquivos de código (limite 7). Nenhum arquivo de teste passou de 800 linhas.
- Exports de provider.ts inalterados (`ProviderSide`); `RunningCall`, `Sender`, `EventTicket` não eram exportados. Sem re-export `// epic-integration` necessário.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Não rodado (regra do dono); conferência por leitura das quatro flags:
- `Sender.owed: number` é obrigatório e mutável (não é opcional): fora de `exactOptionalPropertyTypes`.
- `findLast` com type guard `Relayed` (sem `as` nem `!`); `findLastIndex` já é usado no pacote, então a lib o cobre.
- `this.#relay!.origin` mantém o `!` existente (um relay está implícito quando há remetente relayed).
- `EventWindow.ack` devolve `Map | undefined`, consumido com `?? []`.
- `served-call.ts`: nenhum tipo opcional novo; o spread condicional de `segments` foi mantido.
- Testes: `signals[1]?.aborted`, `gates[0]!` (índice garantido pelo `toHaveLength(2)` anterior).
- Nenhum tipo público mudou, então nenhuma decisão de alargar `x?: T | undefined`.

## Testes

Não rodados (regra do dono). Contagem de `it(`: host-link 24, path 10, calls 7 (inalterados); holds-calls-and-races +1; calls-windows-and-drops +1. O orquestrador deve observar vermelho (correções revertidas) e verde.
Nenhum teste desta lane carrega `dist/` nem esbuild (`rg` sem resultados).

## Achados herdados

Nenhuma linha de `docs/audits/plano-remediacao-2026-11-27.md` nomeia estes arquivos.

## Ripples fora do escopo

| Caminho | Texto antigo exato | Texto novo exato | Por quê |
|---|---|---|---|
| packages/chord/docs/design.md (~linha 546, "Forwarding down") | `left with none, it is acknowledged to that link at once.` | `left with none, it is acknowledged to that link at once, or right after the ack of the last earlier message of that link still in flight downstream (acks answer in order).` | U07-CH19-002 (dono: CH01) |

## Docs a corrigir

- `packages/chord/docs/design.md` | `left with none, it is acknowledged to that link at once` | `left with none, it is acknowledged to that link at once, or right after the ack of the last earlier message of that link still in flight downstream` | ver ripple acima.
- `packages/chord/src/remote/README.md` (meu): já corrigido (parágrafo do relay).

## Linhas de CHANGELOG

Para o dono do CHANGELOG (CH01), em `packages/chord/CHANGELOG.md`, `### Fixed`:
- A relay acknowledged a `bound`/`state` left without entries before the earlier unacknowledged messages of the same upstream link, so a worker could drop a binding fence early and decode calls by the new binding too soon.
- A late result of an aborted call no longer answers, nor removes from the call table, a new call that reused its id (which ran uncounted and unabortable).

## Candidatos a teste de propriedade

Nenhum.

## O que não foi feito e por quê

- Nada foi executado (testes, tsc, estrutura): regra do dono; o orquestrador roda tudo no fim.
- `host-link.test.ts` "call windows by trust" repete parte de `provider/windows-and-origins.test.ts`: não apaguei (nenhum teste removido); fica como nota.
- `path.test.ts` usa fakes `as unknown as Upstream/HostLink`: deixados como estão.
- A correção 002 muda a ordem de um ack no protocolo (não o formato); cobre só mensagens vazias com mensagem anterior do mesmo link em voo.
