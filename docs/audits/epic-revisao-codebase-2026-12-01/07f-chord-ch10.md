# CH10: revisão de `host/object/**` e `host/status/**` (packages/chord)

Lane CH10 da fase 2 do épico. Base: `0ed4c70f8`. Prefixo dos achados: `U07-CH10`. Mapas: `layout-maps/CH10-<lote>.tsv`.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| packages/chord/src/host/object/attempt.ts | 1661 (agora 499, fachada) | sim | |
| packages/chord/src/host/object/attempt/{state,declarations,members,lifecycle,parking,activation}.ts | novos (321, 395, 252, 180, 230, 315) | escritos a partir do original e relidos | |
| packages/chord/src/host/object/attempt/self.ts | novo (221) | sim | |
| packages/chord/src/host/object/deadline.ts | 47 | sim | |
| packages/chord/src/host/object/dependencies.ts | 207 | sim | |
| packages/chord/src/host/object/follow.ts | 248 | sim | |
| packages/chord/src/host/object/native.ts | 189 | sim | |
| packages/chord/src/host/object/object.ts | 1603 (agora 669, fachada) | sim | |
| packages/chord/src/host/object/object/{internals,serving,outcomes,restarts,ending}.ts | novos (318, 246, 248, 310, 143) | escritos a partir do original e relidos | |
| packages/chord/test/host/object/encapsulation.test.ts | novo | teste novo, não rodado | |
| packages/chord/src/host/object/object/{holder,served}.ts | novos (48, 58) | sim | |
| packages/chord/src/host/object/retry-on.ts | 55 | sim | |
| packages/chord/src/host/status/activity.ts | 56 | sim | |
| packages/chord/src/host/status/presence.ts | 132 | sim | |
| packages/chord/test/host/object/attempt.test.ts | 1123 | só títulos (dividido em `attempt/`) | |
| packages/chord/test/host/object/deadline.test.ts | 42 | sim | |
| packages/chord/test/host/object/dependencies.test.ts | 437 | só títulos | |
| packages/chord/test/host/object/follow.test.ts | 345 | sim | |
| packages/chord/test/host/object/native.test.ts | 333 | sim | |
| packages/chord/test/host/object/object.test.ts | 2421 | só títulos (dividido em `object/`); `reload/restart-edges` e `object-test-support` por inteiro | |
| packages/chord/test/host/object/retry-on.test.ts | 225 | sim | |
| packages/chord/test/host/status/activity.test.ts | 174 | só títulos | |
| packages/chord/test/host/status/presence.test.ts | 360 | sim | |

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|----|-----------|---------------|-----------|----------|--------|
| U07-CH10-001 | low | src/host/object/deadline.ts:39 | teste novo `an expired deadline stays expired...`: depois de expirar, `pause()` + `resume()` arma um segundo timer de 0 ms e `expired` roda 2 vezes, contra o doc "calling `expired` once". Em `Attempt` o caminho existe (deadline expira durante a carga, a tentativa estaciona: `#park` pausa e retoma); `abandon` é idempotente e `activate` limpa o timer, então hoje não há efeito visível | o disparo chama `clear()` antes de `expired` | corrigido |
| U07-CH10-002 | low | src/host/host.ts:~1033 (`#startFate`) -> src/host/object/object.ts (`#restart`, `#retryReloaded`) | S2 confirmado por rastreio de código: `#commit` -> `#startFates` inicia os destinos em sequência, síncrono. Código de plugin rodado por um destino anterior (listeners de abort disparados por `stopRoutines`/`seal`, watchers de presença depois de `object.remove` -> `host.unreferenced`) pode soltar a última referência de um objeto de destino posterior. O objeto `ended` chega em `ChordObject.reload`: `#restart` trata o estado como `live` (cast) e `#retryReloaded` faz `this.attempt()!` com `undefined`: TypeError depois do commit, com os destinos restantes sem iniciar. Variante: objeto `live` que cai para `failed` antes do restart, também não tratado | ripple em `host.ts` (abaixo): `#startFate` devolve `{ object, kind: "ended" }` quando `object.state.kind === "ended"`. Sem teste: exige código de plugin reentrante e não pude validar sem rodar | corrigido pela CH08 (`7510293cd`) |
| U07-CH10-003 | info | src/host/object/attempt.ts, object.ts, follow.ts (asserções `!`) | S4 falsificado como bug: cada `!` é um índice ou campo garantido (`#decision!` em `#admissionMoved`, `#activation!` em `activated`, `#abandoned!` depois de `#nextChange`, `handles[0]!` em `#prepareTables`, `#members!`, `claimTable`/`claimDocuments` com store); `follow.ts` não tem nenhum | comentários curtos com o porquê (ADR-0037); `dropVersion` reescrito sem `!` | corrigido (doc) |
| U07-CH10-004 | info | src/host/object/object.ts `#flushHeld` | S3 falsificado nos caminhos alcançáveis: `restart-edges.test.ts:141` ("leaves no timer behind when its object ends while a flush of held state is storing") já cobre o intercalamento e estava verde na linha de base; todo fim passa por `#seal` -> `attempt.seal` -> `Job.seal`. O mecanismo exato que esvazia ou bloqueia o estado preso não foi localizado | nenhuma mudança de código | falsificado (sem mudança) |

## TDD

| id | teste | vermelho | verde |
|----|-------|----------|-------|
| U07-CH10-001 | `test/host/object/deadline.test.ts` | `AssertionError: expected "vi.fn()" to be called 1 times, but got 2 times` (Tests 1 failed \| 3 passed) | `Tests 4 passed (4)` |
| U07-CH10-002 | nenhum | n/a: precisa de código de plugin reentrante num destino de reload; não validável sem rodar | n/a |
| U07-CH10-003, -004 | nenhum | n/a: comentários e achado falsificado (a cobertura existente é `restart-edges.test.ts:141`) | n/a |

## Estrutura

Antes (structure.py, filtrado para os caminhos da célula):

```text
over-800-lines:packages/chord/src/host/object/attempt.ts:1853
over-800-lines:packages/chord/src/host/object/object.ts:1687
over-800-lines:packages/chord/test/host/object/attempt.test.ts:1123
over-800-lines:packages/chord/test/host/object/object.test.ts:2421
```

Depois da divisão do teste de `object.ts` (orquestrador, 2026-12-02 à noite, com a lane parada pelo dono): sai a linha
de `test/host/object/object.test.ts` (2421 linhas, já movido pela lane para `object/lifetime.test.ts`). Ficam as três de
`src/host/object/{attempt,object}.ts` e de `test/host/object/attempt.test.ts`.

Depois da divisão de `test/host/object/attempt.test.ts` (1123 linhas, orquestrador, mesma noite): sai a linha dele.
Ficam só as duas de `src/host/object/{attempt,object}.ts` (a divisão delas é código de produção e volta para a lane).

Depois desta lane (terceira execução, 2026-12-03, composição; sem rodar o `structure.py`, contagem por `wc -l`): nenhum
arquivo passa de 800 linhas. A divisão por herança das execuções anteriores foi rejeitada (ver "Rejeição da divisão por
herança") e refeita por composição.

| Arquivo | Antes | Depois | Conteúdo |
|---------|------:|-------:|----------|
| `src/host/object/attempt.ts` | 1661 | 499 | fachada `Attempt`: um campo `#state`, cada método entrega o estado a uma função; reexporta `notLive` |
| `src/host/object/attempt/state.ts` (novo) | - | 321 | `AttemptState` (todos os campos, métodos pequenos sobre os próprios campos) e tipos `Work`, `Activation`, `AttemptTrace`, `Activated`... |
| `src/host/object/attempt/declarations.ts` (novo) | - | 395 | `declare*`: o que a fábrica declara (`self`) |
| `src/host/object/attempt/members.ts` (novo) | - | 252 | membros do contrato, mapeamentos por versão (Q10), chamadas, pins |
| `src/host/object/attempt/lifecycle.ts` (novo) | - | 180 | `goLive`, rotinas, dreno, seal, close, detach, release |
| `src/host/object/attempt/parking.ts` (novo) | - | 230 | ativação, estacionamento, retry das dependências, primeira checagem |
| `src/host/object/attempt/activation.ts` (novo) | - | 315 | `activate`, admissão, passos, contribuições; `notLive` |
| `src/host/object/attempt/self.ts` | - | 221 | `Self`, `StoreSelf`, `Factory`... (já existia) |
| `src/host/object/object.ts` | 1603 | 669 | fachada `ChordObject`: um campo `#internals`; campos públicos iguais e na mesma ordem; `callAs`, `#openerGate`, `waitEdges`, `assertNoCycle`, `pathTo` ficam aqui (tocam o `#internals` de outra instância) |
| `src/host/object/object/internals.ts` (novo) | - | 318 | `ObjectInternals` (campos e métodos sobre eles), `ObjectState`, `Teardown`, `Ending`, constantes |
| `src/host/object/object/serving.ts` (novo) | - | 246 | portão, `followed`, listas, registros de job, holders |
| `src/host/object/object/outcomes.ts` (novo) | - | 248 | tentativa nova, retry, sinais de despertar, vida, falha, `failLive`, estacionamento |
| `src/host/object/object/restarts.ts` (novo) | - | 310 | mudança de admissão, restart e retry de reload |
| `src/host/object/object/ending.ts` (novo) | - | 143 | `idle`, `end`, `stop`, `remove`, seal e teardown |
| `src/host/object/object/{holder,served}.ts` | - | 48, 58 | `Holder`, `Removal`; `Served*` (já existiam) |

Contagem de arquivos de código por diretório: `src/host/object/` 7, `object/attempt/` 7, `object/object/` 7,
`src/host/status/` 2; `test/host/object/` 6 (com `encapsulation.test.ts`).

Decisão (a registrar em ADR): composição pelo padrão de `durable/src/harness/scheduling/scheduler.ts`. `Attempt` e
`ChordObject` guardam todo o estado num único campo `#state` / `#internals` (instância de uma classe de estado que só
tem métodos sobre os próprios campos) e entregam esse objeto a funções de módulo, uma por trabalho. Esses módulos são
os colaboradores; nenhum membro interno é propriedade do `self`. O estado guarda uma referência à fachada
(`AttemptState.attempt`, `ObjectInternals.object`), porque o host, os documentos e os registros comparam `Attempt` e
`ChordObject` por identidade; o ciclo de importação é só de tipos. Os nomes exportados das funções diferem dos nomes
dos métodos da fachada (`failLiveAttempt`, `readmitAttempt`...) para não sombrear. Os chamadores internos continuam
passando pelos métodos públicos que os testes espionam (`o.object.attempt()`, `attempt.retryDependencies(walk)`).

## Como se verificou que nenhum membro interno virou público

Sem rodar nada (regra do dono), por leitura e `rg`/script estático:

1. Membros de instância de `Attempt` e `ChordObject` (métodos, getters, acessores) extraídos de `git show HEAD:...` e dos
   arquivos novos pelo mesmo script: a diferença simétrica é vazia (61 nomes em `Attempt`, 61 em `ChordObject`). `Attempt`
   não tem campo público; `ChordObject` tem os mesmos 10 campos públicos, na mesma ordem de declaração.
2. Em `attempt.ts` e `object.ts` o único campo de instância não público é `#state` / `#internals`.
3. Checagem estática de que todo `o.x` / `s.x` dos módulos existe em `ObjectInternals` / `AttemptState`, e de que toda
   importação relativa resolve e é usada.
4. Teste novo `test/host/object/encapsulation.test.ts` (não rodado): compara os nomes do protótipo e `Reflect.ownKeys` de
   um `ChordObject` e de um `Attempt` vivos com listas fixas. Os nomes próprios do `ChordObject` são os 10 campos
   públicos; os do `Attempt`, nenhum.

## Mapa de renomeações

Nenhum arquivo foi renomeado ou movido com a ferramenta de mover: a divisão de `attempt.ts` e `object.ts` é por
extração dos campos para uma classe de estado e do corpo dos métodos para funções de módulo (composição, ver
"Estrutura"). Nenhum símbolo exportado mudou de nome nem de caminho de importação (`Attempt`, `notLive` por re-export,
`ChordObject`, `ReloadFate` seguem nos mesmos arquivos); `AttemptTrace` e `Activated` não são mais exportados por
`attempt.ts` e ninguém os importava. Os mapas de teste abaixo são os do orquestrador.

`test/host/object/object.test.ts` -> `test/host/object/object/lifetime.test.ts` (mapa `layout-maps/CH10-tests.tsv`,
aplicado pela lane) e depois dividido por mecanismo, pelo orquestrador, com o script `/tmp/epic-split-object-test.py`
(corta nas fronteiras de `describe`, leva para um módulo de apoio exportado o que mais de uma parte usa e dá a cada
parte só os imports que ela usa):

| Arquivo | Linhas | `it(` | Conteúdo |
| --- | ---: | ---: | --- |
| `object/object-test-support.ts` | 173 | 0 | fixtures e ajudantes usados por mais de uma parte |
| `object/lifetime.test.ts` | 190 | 10 | identidade, vida, chamadas por referência, retentativas |
| `object/parked-dependencies.test.ts` | 217 | 7 | estacionado nas dependências, checagem de ciclo |
| `object/gc.test.ts` | 143 | 5 | GC: referências soltas, objetos falhos, cadeia estacionada |
| `object/retry-and-linger.test.ts` | 198 | 10 | `ref.retry()` e `linger` |
| `object/cross-host-cycles.test.ts` | 160 | 8 | ciclos entre hosts |
| `object/failures.test.ts` | 213 | 6 | limpeza de ativação falha, objeto vivo falhando |
| `object/reload/reload-fates.test.ts` | 486 | 14 | reload: destino de cada objeto, prontidão, tentativa velha drenando |
| `object/reload/reload-old-work.test.ts` | 574 | 19 | reload: trabalho velho no código velho, limite do dreno, GC, troca |
| `object/reload/restart-edges.test.ts` | 198 | 4 | reloads seguidos, referência soltando, falha viva, estado de job preso |

`test/host/object/attempt.test.ts` -> `test/host/object/attempt/`, com o script geral
`split-test-file.py` (configuração `/tmp/epic-split-attempt.json`, a mesma lógica do script acima, com os specifiers
relativos rebaseados para o diretório de cada saída):

| Arquivo | Linhas | `it(` | Conteúdo |
| --- | ---: | ---: | --- |
| `attempt/attempt-test-support.ts` | 15 | 0 | `objects`, `List`, `Page` |
| `attempt/failures-and-ending.test.ts` | 389 | 12 | tipos de falha, fim |
| `attempt/declarations-and-calls.test.ts` | 222 | 9 | declarações, chamadas, custo do caminho de chamada, variantes remotas |
| `attempt/tables-and-migrations.test.ts` | 281 | 5 | tabelas, migrações ansiosas na ativação |
| `attempt/parked-and-spans.test.ts` | 237 | 7 | tentativas estacionadas, spans de ativação |

Prova da divisão de `attempt.test.ts`: 33 testes antes e depois, mesmos nomes, mesmas linhas de código (só `List`
quebrada pelo Biome). `test/host/object/` passou a ter 5 arquivos de código (6 com `encapsulation.test.ts`) e os diretórios `object/` e `attempt/`.

Prova da divisão sem rodar nada (regra do dono): 83 `it(` antes e depois, os mesmos nomes (`diff` vazio), e o
multiconjunto das linhas de código do original igual ao das partes (só uma linha quebrada pelo Biome depois do
`export`). `test/host/object/object/` tem 7 arquivos de código e `reload/` 3. A suite roda na verificação final.

## Tipagem estrita

Antes: tsc plano 0 erros; tsc estrito 2 erros:

```text
packages/chord/test/host/object/attempt.test.ts(254,24): error TS2345 ('{ aborted: boolean | undefined; error: unknown; }' não atribuível)
packages/chord/test/host/object/dependencies.test.ts(392,42): error TS2379 (readyTimeout: number | undefined com exactOptionalPropertyTypes)
```

Escolha por tipo (ADR-0037, regra da flag estrita): nada de `any`, `@ts-ignore`, `!` novo nem cast novo; os `!` e o cast
que existiam foram levados junto com o comentário do porquê (`s.members`, `s.abandoned`, `o.wakes`, `object.principal`,
`host.store`, `o.object.attempt()!`, `o.state as Extract<ObjectState, ...>` em `restart`). A divisão por composição não
usa `abstract` nem `protected`. Esperado: 0 erros estritos; quem confirma é o `tsc` do gate.

Depois (não rodado, regra do dono): o primeiro erro foi corrigido pelo orquestrador no teste dividido
(`aborted`); o segundo aqui: `viewOverParent(readyTimeout?: number)` espalha `...(readyTimeout === undefined ? {} :
{ readyTimeout })` e a chamada passa `50`. Esperado: 0 erros estritos. Quem confirma é o `tsc` do gate.

## Testes

Antes (`test/host/object test/host/status`, ambiente limpo): 9 arquivos, 203 testes, 203 passaram.

Depois: não rodado (regra do dono: só escrever código e testes). A mudança de `dependencies.test.ts` é de tipo;
`dropVersion` foi reescrito sem `!` (variável local `mappings`), a única mudança com lógica. As divisões por composição
movem os mesmos corpos (`this.#x` -> `s.x` / `o.x`) e só o `tsc` e a suite confirmam; os testes de `test/host/object` e
`test/host/status` cobrem os caminhos movidos pelo comportamento. Teste novo: `test/host/object/encapsulation.test.ts`
(nomes do protótipo e `Reflect.ownKeys` de `Attempt` e `ChordObject`); a regra "um teste por arquivo" de chord-v2 fica
para a integração.

## Testes que carregam dist/

Nenhum: `grep -rln "spawn\|fork(\|esbuild\|dist/"` nos testes da célula não acha nada; todos rodam da fonte.

## Achados herdados

| id | marca no plano | veredito | evidência |
|----|----------------|----------|-----------|

Nenhum: `plano-remediacao-2026-11-27.md` não cita nenhum arquivo da célula, nem pelos caminhos de antes da fase 1
(`src/host/{object,attempt,deadline,dependencies,retry-on,native,follow,activity,presence}.ts`).

## Ripples fora do escopo

Formato: `caminho | texto antigo | texto novo | por quê`.

1. `packages/chord/src/host/host.ts` (`#startFate`, ~linha 1033; agora no `host.ts` dividido pela CH08; os métodos de `object` citados em U07-CH10-002 são `restart` e `retryReloaded`, em `src/host/object/object/restarts.ts`) | `const attempt = object.reload(fate.served, fate.kind, fate.requests);` | antes dela, acrescentar
   `// An earlier fate ran plugin code (abort listeners, watchers) that may have released this object's last reference.` e
   `if (object.state.kind === "ended") return { object: object.label, kind: "ended" };` | corrige U07-CH10-002 (o tipo de retorno de `#startFate` deve aceitar o resultado `ended`; confirmar a forma no host).

Re-export `epic-integration` deixado em `attempt.ts` (`notLive`, que agora mora em `attempt/activation.ts`):

1. `src/host/hosting/placement.ts:15` e `src/host/hosting/publication.ts:16` | `import { notLive } from "../object/attempt.ts";` | `import { notLive } from "../object/attempt/activation.ts";` | depois disso o re-export sai de `attempt.ts`.

`AttemptTrace` e `Activated` deixaram de ser exportados por `attempt.ts` (moveram para `attempt/state.ts`); `rg` não acha
importador fora de `attempt.ts`. Nenhum outro símbolo exportado mudou de caminho (`Attempt`, `ChordObject`, `ReloadFate`
ficam). Os re-exports `epic-integration` da divisão por herança (itens 2 a 14 da execução anterior) não existem mais.

## Linhas de CHANGELOG

Nenhuma: sem mudança visível ao usuário (U07-CH10-001 só afeta um caminho sem efeito observável hoje; as divisões são internas).

## Docs a corrigir

- `docs/ADR.md`: nova entrada registrando a composição de `Attempt` e `ChordObject` (estado num único campo `#`, funções
  de módulo sobre um objeto de estado explícito, como `scheduler.ts` do durable), com a consequência: nenhum membro
  interno é propriedade do `self` que o plugin recebe, e o teste `encapsulation.test.ts` guarda isso. Fora do escopo da
  lane (`docs/ADR.md` não é da célula).

## Candidatos a teste de propriedade

## O que não foi feito e por quê

- **Nada foi rodado**: nem `tsc`, nem `vitest`, nem o `structure.py`, nem a checagem de fragmentos de caminho (regra do
  dono); só `biome check --write` nos arquivos editados, `wc -l` e scripts estáticos de leitura. As duas divisões nunca
  foram compiladas; pontos a olhar primeiro no gate: estreitamento de `o.state` / `s.moved` / `s.admitted` depois de
  atribuição (o original tinha os mesmos padrões), `#openerGate` (`opener.#internals`), a assinatura `<const S ...>` de
  `declareDerive`, o `fail` do construtor de `Documents`, ciclos de importação só de tipos.
- Carregados do original, com os comentários: os `!` em `s.members`, `s.abandoned`, `o.wakes`, `object.principal`,
  `host.store`, `o.object.attempt()!`, e o cast de `o.state` em `restart`. Nenhum `!` ou cast novo.
- Sem teste novo além de `encapsulation.test.ts`: a divisão é mecânica e os testes existentes a cobrem.
- Testes de `dependencies`, `activity`, `object/**` e `attempt/**` lidos só pelos títulos (nas execuções anteriores);
  fontes `deadline`, `dependencies`, `follow`, `native`, `retry-on`, `status/*` lidas nesta.
- Sem ADR (fora da célula; ver "Docs a corrigir"). U07-CH10-001 já está em `79690cf42`; U07-CH10-002 foi da CH08.

## Diário

- 2026-12-02: relatório criado; contrato, brief, regras chord-v2 e linha CH10 da partição lidos. Próximo: baseline
  (testes, tsc plano e estrito, estrutura).
- 2026-12-02: baseline feito (203/203 verdes, tsc plano 0, estrito 2, 4 arquivos acima de 800). Sem testes de dist/,
  sem achados herdados. Próximo: leitura integral, começando pelos arquivos pequenos de src, depois object.ts e attempt.ts.
- 2026-12-02: lidos por inteiro todos os 9 arquivos de src (object.ts e attempt.ts inteiros) e presence.test.ts,
  deadline.test.ts. U07-CH10-001 corrigido (TDD). Suspeitos abertos: S2 `reload()` de um objeto que terminou
  sincronamente durante `#startFates` (cast em `#restart`, `attempt()!` em `#retryReloaded`); S3 `#flushHeld` rearma o
  timer de primeiro plano depois do fim do objeto (await no meio); S4 asserções não nulas (`!`) em object.ts
  (`store!`, `reads!`, `#wakes!`) e attempt.ts (`#members!`, `principal!`, `#decision!`, `#abandoned!`, `#activation!`,
  `handles[0]!`, `#adapted!`), follow.ts (`#value!`). Falsificados: rejeição de `host.ending` (todas as peças do
  teardown capturam: `writeAtClose`/`flushHeld` em jobs/runs/records.ts:556-597, `#closeWithin` em native.ts,
  `drained` usa `allSettled`, `host.report` captura `onError`). Próximo: ler os testes restantes.
- 2026-12-03 (retomada): estado reconstruído do disco (`git status` limpo nos caminhos da célula; split dos testes e
  U07-CH10-001 já commitados). Feito, sem rodar nada (regra do dono): tipos de `attempt.ts` (`Self`, `StoreSelf`,
  `Factory`, `ListHandle`, `BuiltQuery`, `QueryBuilder(s)`, `PinnedKey`) movidos para `src/host/object/attempt/self.ts`
  (attempt.ts 1853 -> 1663, com re-export `epic-integration`); tipos de `object.ts` (`Served*`, `Holder`, `Removal`,
  `LocalContract`, `RemoteContract`) para `src/host/object/object/{served,holder}.ts` (object.ts 1688 -> 1604, re-export
  `epic-integration`); `presence.ts` reescrito para o novo caminho. O diretório `src/host/object/` já tem 7 arquivos de
  código: toda peça nova vai para os subdiretórios `attempt/` e `object/`.
- 2026-12-03 (retomada, fim): S4 documentado (comentários e `dropVersion` sem `!`); S3 falsificado (cobertura em
  `restart-edges.test.ts:141`); S2 confirmado, correção só por ripple em `host.ts`. `dependencies.test.ts`: erro
  estrito corrigido. Relatório fechado: `incomplete`, `difficulty`, porque `attempt.ts` e `object.ts` seguem acima de
  800 linhas.

## Integração pelo orquestrador (2026-12-03)

Ripples 2 a 14 aplicados por `repoint-barrel-imports.py`; os re-exports temporários de `attempt.ts` e `object.ts` saíram.
Ficam para a continuação da célula: o ripple 1 (U07-CH10-002, em `#startFate`, agora no `host.ts` dividido pela CH08) com
o teste vermelho antes, e a divisão de `attempt.ts` (1672) e `object.ts` (1606) pelo plano de decomposição deste relatório.
- 2026-12-03 (continuação 2, lane CH10): decisão de projeto para as divisões, sem rodar nada: classes em cadeia
  (`extends`), um arquivo por camada, estado compartilhado como `protected` (o `self` da fábrica tem de ser o próprio
  `Attempt`, e `ChordObject` é comparado por identidade; colaboradores por closure não chegam a 800 linhas porque os
  `docs` dos métodos públicos ficam). Gerador em `/tmp/ch10/gen_attempt.py` (extrai membros por faixa de linhas do
  original, `#x` -> `x` só nos membros que cruzam camadas). `attempt.ts` gerado: `attempt/{declarations,members,parking,work}.ts`
  - `attempt.ts` (622). Próximo: ler os arquivos gerados, depois `object.ts` (camadas `object/{view,serving,outcomes,restarts,state}.ts`).
- 2026-12-03 (continuação 2, lane CH10, fim): camadas de `attempt.ts` relidas e corrigidas (import de `Activated` em
  `parking.ts`, docs, ordem dos imports pelo Biome; nenhum `this.#x` sobrando de membro que virou `protected`).
  `object.ts` gerado por `/tmp/ch10/gen_object.py` (`object/{state,view,serving,outcomes,restarts}.ts` + topo com 230
  linhas), tudo relido por inteiro; `this` passado ao host/store/`new Attempt` virou `this.self`. Maior arquivo: `view.ts`
  (586). Diretórios dentro do limite (7, 7, 5, 2). Relatório fechado: `complete` para a divisão; ficam o ripple 1
  (U07-CH10-002, da CH08, com teste vermelho antes) e a verificação do orquestrador.

## Rejeição da divisão por herança (orquestrador, 2026-12-03)

A divisão desta execução (`Attempt` e `ChordObject` como cadeias de classes abstratas, estado `protected`) foi
revertida e guardada em `~/.local/state/nycode-epic/rejected/ch10-inheritance/`. Motivo: a fábrica do plugin recebe o
próprio `Attempt` como `self` (`attempt.ts`, `served.factory(params, ..., this)`). Antes, todo o estado ficava em
campos `#` privados, invisíveis em tempo de execução. Com `protected`, 85 membros viram propriedades comuns do `self`:
`self.abort.abort()`, `self.token`, `self.object` (o `ChordObject`, também aberto) ficam ao alcance do código de
plugin, que o brief do Chord trata como fronteira de confiança, e `Object.keys(self)` os lista. Regra para a próxima
execução: composição. O `Attempt` e o `ChordObject` continuam as únicas classes que saem para fora e guardam seus
colaboradores em campos `#`; cada colaborador é uma classe ou um módulo de funções sobre um estado explícito (o padrão
de `durable/src/harness/scheduling/`: fachada com `#state`), sem que um membro interno vire propriedade pública do
`self`. A U07-CH10-001 (corrigida com TDD na execução anterior) está no commit `79690cf42`; a U07-CH10-002 foi
corrigida pela CH08 (`7510293cd`).

## Terceira execução (composição, 2026-12-03)

- Diário: lane CH10 (terceira execução) iniciada. Estado do disco: `attempt.ts` 1661 e `object.ts` 1603 linhas (a cadeia de classes foi revertida pelo orquestrador); `attempt/self.ts`, `object/holder.ts`, `object/served.ts` existem. Plano: `Attempt` e `ChordObject` guardam um único campo `#state` / `#internals` (estado em objeto explícito, classe só com métodos pequenos sobre os próprios campos); a lógica vai para módulos de funções sobre esse objeto, em `attempt/{state,declarations,members,lifecycle,parking,activation}.ts` e `object/{internals,serving,outcomes,restarts,ending}.ts`. Nenhum membro interno vira propriedade do `self`. Restrição extra vista nos testes: `Attempt.prototype.retryDependencies` e `ChordObject.prototype.{attempt,hold,pinKey}` são espionados, então os chamadores internos seguem passando pelos métodos públicos.
- 2026-12-03 (terceira execução, 1): `Attempt` refeito por composição, sem rodar nada: `attempt.ts` agora é só a fachada (campo único `#state`, cada método entrega o estado à função que trabalha); novos `attempt/{state,declarations,members,lifecycle,parking,activation}.ts` (`AttemptState` guarda todos os campos e só tem métodos que tocam os próprios campos). `notLive` mora em `attempt/activation.ts` e `attempt.ts` o reexporta (comentário `epic-integration`, ripples em `hosting/placement.ts` e `hosting/publication.ts`); `AttemptTrace` e `Activated` passaram para `attempt/state.ts` sem reexport (ninguém fora de `attempt.ts` os importa). Próximo: `object.ts` (`object/{internals,serving,outcomes,restarts,ending}.ts`), depois conferência de membros públicos e do teste de encapsulamento.
- 2026-12-03 (terceira execução, 2): `ChordObject` refeito por composição, sem rodar nada: `object.ts` é a fachada (`#internals`, campos públicos iguais); novos `object/{internals,serving,outcomes,restarts,ending}.ts`. `callAs`, `#openerGate`, `waitEdges`, `assertNoCycle` e `pathTo` ficam na fachada porque leem o `#internals` de outra instância. Biome `check --write` nos 16 arquivos: sem diagnósticos restantes; todos abaixo de 800 linhas (maior: `object.ts`, 669). Paridade dos membros públicos conferida contra `HEAD` (diferença vazia); importações relativas e acessos `o.x`/`s.x` conferidos por script. Teste `encapsulation.test.ts` escrito (não rodado). Relatório fechado.

## Integração da terceira execução (orquestrador, 2026-12-03)

Conferido por script: os membros de `Attempt` e `ChordObject` são os mesmos de HEAD e nenhum `protected` existe em
`host/object/**`; o estado fica em `AttemptState` e `ObjectInternals`, guardados em campos `#`. Ripple de `notLive`
aplicado e o re-export saiu; os importadores de `reference.ts` dentro desta célula também foram repontados e os
re-exports de `reference.ts` saíram. Regra registrada como ADR-0038.
