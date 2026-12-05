# Unidade 10B: packages/telemetry e packages/codemode

Lane L02 (retomada pela quarta vez: runs 1 e 2 morreram por limite de uso da conta, o run 3 pelo reboot das 12:30 de
2026-12-02). Prefixos de achado: `U10B-TEL`, `U10B-CM`. HEAD base: `6fe7959d5`; edicoes dos runs 1-3 em `bf03e74c3` e
`ab68d66dd`, run 4 sobre `ab68d66dd`.

## Resumo

- Achados: 30 (1 high, 12 medium, 17 low), todos corrigidos com teste; 3 suspeitas falsificadas (CM-018 a CM-020).
- Estrutura (packages/telemetry e packages/codemode): 5 achados antes (telemetry 1, codemode 4), 0 depois.
- tsc estrito: 19 erros antes (telemetry 7, codemode 12), 0 depois; tsc plano: 0 antes e depois; biome limpo (53 arquivos).
- Testes: telemetry 8 arquivos / 60 passed antes, 9 arquivos / 77 passed depois; codemode 8 arquivos (1 skipped) /
  236 passed + 3 skipped antes, 13 arquivos (1 skipped) / 252 passed + 3 skipped depois.
- Ripples: 0 obrigatorios (ver "Ripples fora do escopo").

## Diario

- 2026-12-01 (run 3, inicio): estado reconstruido do disco. `git status --porcelain`: telemetry 12 caminhos
  (CHANGELOG, src/index, memory, otlp, render, 6 testes movidos/alterados), codemode 25 caminhos (src 12, testes 13,
  6 novos nao rastreados). Relatorio criado. Proximo: ler diffs de cada arquivo alterado, ler todos os arquivos,
  tabela de inventario e achados.

## Inventario

Todos os arquivos versionados dos dois pacotes (codigo, testes, exemplos, configuracao, docs do pacote). "read" = lido em
inteiro por esta lane (runs 3 e 4). Contagem de linhas no disco, depois das edicoes.

| arquivo | linhas | read | achados |
|---------|--------|------|---------|
| `packages/codemode/CHANGELOG.md` | 142 | sim | - |
| `packages/codemode/examples/cloudflare/agent/src/index.ts` | 50 | sim | - |
| `packages/codemode/examples/cloudflare/agent/wrangler.jsonc` | 15 | sim | - |
| `packages/codemode/examples/cloudflare/README.md` | 31 | sim | - |
| `packages/codemode/examples/cloudflare/sandbox/src/index.ts` | 7 | sim | - |
| `packages/codemode/examples/cloudflare/sandbox/wrangler.jsonc` | 13 | sim | - |
| `packages/codemode/package.json` | 75 | sim | - |
| `packages/codemode/README.md` | 374 | sim | - |
| `packages/codemode/src/cloudflare-modules.d.ts` | 19 | sim | - |
| `packages/codemode/src/cloudflare.ts` | 75 | sim | - |
| `packages/codemode/src/declarations.ts` | 356 | sim | CM-001, CM-002, CM-011, CM-015 |
| `packages/codemode/src/index.ts` | 68 | sim | CM-007, CM-014 |
| `packages/codemode/src/portable.ts` | 54 | sim | CM-007, CM-014 |
| `packages/codemode/src/runtime/execution.ts` | 634 | sim | CM-003, CM-005, CM-010, CM-011, CM-016, CM-018 |
| `packages/codemode/src/runtime/host.ts` | 88 | sim | CM-005 |
| `packages/codemode/src/runtime/inline.ts` | 127 | sim | - |
| `packages/codemode/src/runtime/quickjs/prelude-source.ts` | 573 | sim | CM-013 |
| `packages/codemode/src/runtime/quickjs/protocol.ts` | 93 | sim | CM-012 |
| `packages/codemode/src/runtime/quickjs/vm.ts` | 346 | sim | CM-006 |
| `packages/codemode/src/runtime/remote.ts` | 282 | sim | CM-004, CM-016, CM-019 |
| `packages/codemode/src/runtime/sandbox-api.ts` | 262 | sim | CM-014, CM-016 |
| `packages/codemode/src/runtime/tool-identifier.ts` | 15 | sim | CM-011 |
| `packages/codemode/src/runtime/worker.ts` | 37 | sim | CM-006 |
| `packages/codemode/src/source.ts` | 129 | sim | CM-005, CM-017 |
| `packages/codemode/src/wasm.ts` | 35 | sim | - |
| `packages/codemode/test/declarations.test.ts` | 430 | sim | CM-001, CM-002, CM-015 |
| `packages/codemode/test/deterministic-forbid.test.ts` | 96 | sim | - |
| `packages/codemode/test/deterministic.test.ts` | 430 | sim | CM-010 |
| `packages/codemode/test/dist-closure.test.ts` | 112 | sim | CM-009 (skips: ver Testes) |
| `packages/codemode/test/fixtures/raw-worker.ts` | 8 | sim | - |
| `packages/codemode/test/fixtures/worker-process-exit.ts` | 51 | sim | - |
| `packages/codemode/test/portable.test.ts` | 193 | sim | CM-004, CM-016 |
| `packages/codemode/test/sandbox/backends.ts` | 60 | sim | - |
| `packages/codemode/test/sandbox/escape-hatches.test.ts` | 129 | sim | - |
| `packages/codemode/test/sandbox/limits-and-lifetime.test.ts` | 169 | sim | CM-003, CM-016 |
| `packages/codemode/test/sandbox/script-execution.test.ts` | 222 | sim | - |
| `packages/codemode/test/sandbox/store.test.ts` | 69 | sim | - |
| `packages/codemode/test/sandbox/tools-and-globals.test.ts` | 223 | sim | - |
| `packages/codemode/test/sandbox/worker-host.test.ts` | 65 | sim | - |
| `packages/codemode/test/source.test.ts` | 115 | sim | propriedade |
| `packages/codemode/test/worker-lifetime.test.ts` | 234 | sim | CM-009 |
| `packages/codemode/tsconfig.build.json` | 11 | sim | - |
| `packages/codemode/vitest.config.ts` | 11 | sim | - |
| `packages/telemetry/CHANGELOG.md` | 116 | sim | - |
| `packages/telemetry/package.json` | 54 | sim | - |
| `packages/telemetry/README.md` | 616 | sim | - |
| `packages/telemetry/src/index.ts` | 778 | sim | TEL-001, TEL-002, TEL-003 |
| `packages/telemetry/src/memory.ts` | 528 | sim | TEL-010, TEL-011, TEL-013 |
| `packages/telemetry/src/metrics.ts` | 146 | sim | - |
| `packages/telemetry/src/noop.ts` | 37 | sim | - |
| `packages/telemetry/src/otlp.ts` | 320 | sim | TEL-007, TEL-008, TEL-009 |
| `packages/telemetry/src/render.ts` | 91 | sim | TEL-004, TEL-005, TEL-006 |
| `packages/telemetry/src/testing/conformance.ts` | 386 | sim | - |
| `packages/telemetry/src/testing/index.ts` | 6 | sim | - |
| `packages/telemetry/src/testing/types.ts` | 21 | sim | - |
| `packages/telemetry/test/conformance.test.ts` | 49 | sim | - |
| `packages/telemetry/test/metrics.test.ts` | 165 | sim | - |
| `packages/telemetry/test/operational-spans.test.ts` | 223 | sim | TEL-001, TEL-002, TEL-003 |
| `packages/telemetry/test/propagation/propagation.test.ts` | 139 | sim | TEL-012 (movido) |
| `packages/telemetry/test/propagation/propagation-worker.ts` | 6 | sim | TEL-012 (movido) |
| `packages/telemetry/test/render/otlp.test.ts` | 302 | sim | TEL-007, TEL-008, TEL-009 |
| `packages/telemetry/test/render/render-properties.test.ts` | 101 | sim | propriedade (TEL-004/006/007) |
| `packages/telemetry/test/render/render.test.ts` | 205 | sim | TEL-004, TEL-005, TEL-006 |
| `packages/telemetry/test/store-conformance.ts` | 229 | sim | TEL-011 |
| `packages/telemetry/test/store.test.ts` | 142 | sim | TEL-010, TEL-013 |
| `packages/telemetry/test/telemetry.test.ts` | 186 | sim | - |
| `packages/telemetry/tsconfig.build.json` | 9 | sim | - |

## Achados

Provas de red: ver "TDD". Severidades: critical | high | medium | low.

| id | sev | arquivo | evidencia | fix | status |
|----|-----|---------|-----------|-----|--------|
| U10B-TEL-001 | medium | src/index.ts (SENSITIVE_OPERATIONAL_KEY_PATTERN) | `recordStructuredSpan` descartava `http.response.status_code`, `sandbox.exit_code` (atributos dos proprios builders) por conterem `code`; teste "keeps the numeric status and exit codes..." vermelho no base | lookbehind `(?<!(?:status\|exit)[._-])code`; `code`, `tool.code`, `auth.code` seguem descartados | corrigido |
| U10B-TEL-002 | medium | src/index.ts `sanitizeOperationalLabel` | C1 (U+0080-009F, ex. CSI U+009B) passava, tambem dentro de arrays de atributos; o corte em 256 podia partir um par substituto; testes vermelhos no base | itera por code point, remove DEL e C1 | corrigido |
| U10B-TEL-003 | low | src/index.ts `recordStructuredSpan` | `id`/`traceId`/`parentId` vazios apos sanitizacao viravam id vazio; teste vermelho | `sanitize(x ?? "") \|\| randomUUID()`; parentId vazio omitido | corrigido |
| U10B-TEL-004 | medium | src/render.ts `formatAttributes` | JSON escapa so C0: DEL e C1 em valores de atributo chegavam crus ao terminal (injecao de sequencia de controle); teste vermelho | `escaped(JSON.stringify(value))` | corrigido |
| U10B-TEL-005 | low | src/render.ts | atributo `undefined` renderizava `key=undefined`; teste vermelho | filtra `undefined` | corrigido |
| U10B-TEL-006 | medium | src/render.ts `renderTrace` | spans de um ciclo de pai (self-parent, a->b->a) sumiam da saida; teste vermelho | renderiza do span mais antigo do ciclo, com `Set` de renderizados | corrigido |
| U10B-TEL-007 | medium | src/otlp.ts `msToUnixNano` | truncava a ms inteiros; `StoredSpan` tem resolucao de microssegundo; teste vermelho | `Math.round(ms*1000)*1000n` | corrigido |
| U10B-TEL-008 | medium | src/otlp.ts `toAnyValue`, `buildNumberDataPoint` | inteiro fora da faixa segura virava `intValue: "1e+21"` (int64 invalido) e `asInt` idem; teste vermelho | `Number.isSafeInteger` decide int x double | corrigido |
| U10B-TEL-009 | medium | src/otlp.ts `buildHistogramDataPoint` | histograma sem `bucketCounts` exportava fronteiras com a contagem toda no bucket de overflow (distribuicao inventada); contagens nao finitas; teste vermelho | sem contagens por bucket que caibam em fronteiras finitas: um bucket `(-inf,+inf)`; contagem nao finita ou negativa vira "0" (`countString`) | corrigido |
| U10B-TEL-010 | low | src/memory.ts `findTraces` | `limit: 0` lancava TypeError (`last` indefinido); teste vermelho | `last` opcional, sem cursor | corrigido |
| U10B-TEL-011 | low | src/memory.ts, test/store-conformance.ts | tipagem estrita (baseline 7 erros): 6 `!` e `cursor` explicito `undefined`; sem cast novo: `InMemoryCarrier` exato, filtro por `endedMs`, controle de fluxo explicito, `...(cursor === undefined ? {} : { cursor })` | idem | corrigido |
| U10B-TEL-012 | low | test/ | estrutura (baseline 1: 9 arquivos no diretorio): `propagation/` e `render/` | idem | corrigido |
| U10B-TEL-013 | medium | src/memory.ts `findTraces` (parseCursor) | cursor que a loja nao emitiu (`"null"`, `"[]"`, `"[1]"`, `""`, `"not json"`) lia como "sem cursor" (primeira pagina de novo: um cliente que repete o cursor nao termina) ou como pagina vazia; teste vermelho | `parseCursor` valida a forma `[number, string]` e lanca `Invalid trace cursor` | corrigido |
| U10B-CM-001 | medium | src/declarations.ts `resolveSchemaRef` | `key in current` alcancava o prototipo: `#/__proto__`, `#/$defs/constructor/prototype` resolviam para membros de `Object.prototype`; teste vermelho | `Object.hasOwn` + `isJsonObject` (remove 7 casts) | corrigido |
| U10B-CM-002 | low | src/declarations.ts `objectType` | assinatura de indice multilinha nao era indentada; teste vermelho | membros como `{comment,text}`, indice indentado como propriedade | corrigido |
| U10B-CM-003 | medium | src/runtime/execution.ts | `timeoutMs` NaN ou -Infinity nao armava timer (execucao nunca terminava); > 2^31-1 disparava apos 1 ms; teste vermelho nos 3 backends | `timeoutError`: rejeita no construtor, `execute` e `start` | corrigido |
| U10B-CM-004 | high | src/runtime/remote.ts `serveCodemodeRemote` | `memoryLimitBytes` 0, NaN, 0.5 ou negativo no pedido (QuickJS le 0 como sem limite) anulava o limite do remoto; teste vermelho | so conta como pedido o que `isMemoryLimit` aceita (ver CM-016); Infinity: ver CM-020 | corrigido |
| U10B-CM-005 | low | execution.ts, host.ts, source.ts | tipagem estrita (baseline 12 erros): `Promise.withResolvers` no lugar de `resolveResult!`, spreads condicionais para `exactOptionalPropertyTypes`, `head` indefinido em `checkGlobals`, `lines[0]` (ver CM-017) | idem | corrigido |
| U10B-CM-006 | low | worker.ts, quickjs/vm.ts | mensagem de crash duplicada: `crashMessage` exportada de vm.ts | idem | corrigido |
| U10B-CM-007 | low | src/ | estrutura (baseline 4): `runtime/quickjs/` (prelude-source, protocol, vm), `identifier.ts -> runtime/tool-identifier.ts`, `types.ts -> runtime/sandbox-api.ts` (CM-014) | idem | corrigido |
| U10B-CM-008 | low | test/sandbox.test.ts (887 linhas) | > 800: dividido em `test/sandbox/` (6 arquivos + `backends.ts`); verificado como movimento puro (multiconjunto de linhas: so 24 linhas de andaime diferem) e por paridade de nomes de teste (0 perdidos) | idem | corrigido |
| U10B-CM-009 | low | test/dist-closure, worker-lifetime | `!` e indice sem checagem trocados por checagem explicita | idem | corrigido |
| U10B-CM-010 | low | src/runtime/execution.ts `start()` | o fix de tipagem estrita do run 1/2 trocou o snapshot dos handlers por `control: options` (os handlers passariam a ser lidos do objeto vivo do chamador). Regressao introduzida e corrigida DENTRO desta branch (o base ja guardava o snapshot): sem linha de CHANGELOG | `control` monta `{ onCall, ...onStarted, ...onIdle }` no momento do start; teste em deterministic.test.ts guarda o contrato (passa no base, falharia com `control: options`) | corrigido |
| U10B-CM-011 | low | execution.ts, declarations.ts | regex `IDENTIFIER` duplicada nos dois arquivos | um dono: `runtime/tool-identifier.ts` | corrigido |
| U10B-CM-012 | low | runtime/quickjs/protocol.ts | guardas `isWorkerToHostMessage`/`isHostToWorkerMessage` usavam `(value as { type?: unknown })` | `"type" in value` (entrada desconhecida, fronteira de confianca) | corrigido |
| U10B-CM-013 | low | runtime/quickjs/prelude-source.ts | o doc comment de `PRELUDE_SOURCE` estava acima de `MAX_STORE_VALUE_CHARS` (doc de constante errada) e descrevia 4 parametros do prelude quando sao 5 (`forbidNondeterministic`) | constantes primeiro, doc comment junto de `PRELUDE_SOURCE`, assinatura e `forbidNondeterministic` documentados | corrigido |
| U10B-CM-014 | low | src/types.ts | nome generico (`types.ts`) para o contrato publico do sandbox (opcoes, resultado, erros, ferramentas) | `runtime/sandbox-api.ts`; exports do entry point inalterados | corrigido |
| U10B-CM-015 | medium | src/declarations.ts `schemaToType` | schema aninhado ~10k niveis (vindo de tool MCP ou servidor externo) estourava a pilha (`RangeError: Maximum call stack size exceeded`) em `renderDeclarations`; teste vermelho | `MAX_SCHEMA_DEPTH = 64`: alem disso o tipo vira `unknown` | corrigido |
| U10B-CM-016 | medium | src/runtime/execution.ts (construtor), remote.ts | SONDA (/tmp/u10b/mem-probe.mts, backend inline): `memoryLimitBytes` 0, 0.5, -1, NaN, Infinity e 2**32 rodavam o script de 40 MiB SEM limite; 2**32+1000 virava limite de 1000 bytes (QuickJS toma um size de 32 bits). Teste vermelho nos 3 backends | `isMemoryLimit` (>= 1 e <= 0xFFFFFFFF), exportado de execution.ts e usado tambem por remote.ts; o construtor lanca `memoryLimitBytes must be a number of bytes from 1 to 4294967295`; README, `sandbox-api.ts` e CHANGELOG atualizados | corrigido |
| U10B-CM-017 | low | src/source.ts | `isSafeInteger` tambem exigia `>= 0` (nome mentia) e `lines[0]` indefinido sob `noUncheckedIndexedAccess` | `isNonNegativeSafeInteger`; primeira linha por `indexOf("\n")` | corrigido |
| U10B-CM-018 | - | src/runtime/remote.ts:161 | suspeita: `message as WorkerToHostMessage` e um cast sem checagem. Falsificada: o launcher em-thread so entrega as mensagens de vm.ts, que sao `WorkerToHostMessage` por construcao; o cast tem comentario de uma linha com a invariante | mantido | falsificado |
| U10B-CM-019 | - | src/runtime/execution.ts `handleCall` | suspeita: `JSON.parse(message.args)` dentro do try devolve o SyntaxError ao script como erro de ferramenta, enquanto `forwardCall` lanca `BridgeError` para o mesmo JSON invalido. Falsificada como defeito: o prelude captura `JSON.stringify` e congela os built-ins (teste "ignores patches to built-ins"), entao `args` vindo do VM e sempre JSON valido; a ferramenta nunca roda com argumento invalido e o erro e explicito | mantido | falsificado |
| U10B-CM-020 | - | src/runtime/remote.ts | suspeita: pedido com `memoryLimitBytes: Infinity` levanta o limite do remoto. Falsificada: `Math.min(Infinity, maxMemory)` e `maxMemory`; sem `maxMemoryLimitBytes` o remoto nao tem limite proprio a levantar (e o `Infinity` ja e recusado no cliente por CM-016) | mantido | falsificado |

## TDD

Red medido hoje (2026-12-02) com o `src` do base `6fe7959d5` extraido para /tmp (`git archive`), os testes do disco e
dois atalhos `export *` para os caminhos novos (`runtime/sandbox-api.ts`, `runtime/quickjs/prelude-source.ts`), contra o
mesmo conjunto no disco:

- telemetry, base: `Test Files  5 failed | 4 passed (9)`, `Tests  15 failed | 62 passed (77)` (os 15 sao os testes de
  TEL-001 a TEL-010 e TEL-013; um deles de propriedade). Disco: `Test Files  9 passed (9)`, `Tests  77 passed (77)`.
- codemode, base: `Test Files  3 failed | 9 passed | 1 skipped (13)`, `Tests  10 failed | 242 passed | 3 skipped (255)`:
  declarations (CM-001, CM-002, CM-015), portable (CM-004), limits-and-lifetime x3 backends (CM-003) e
  limits-and-lifetime x3 backends (CM-016: `AssertionError: 0: expected [Function] to throw an error`).
  Disco: `Test Files  12 passed | 1 skipped (13)`, `Tests  252 passed | 3 skipped (255)`.
- CM-016 passo a passo (run 4): teste novo sem o fix -> `Tests  3 failed | 39 passed (42)` (limits-and-lifetime,
  portable); com o fix -> `Tests  42 passed (42)`.
- CM-010 nao tem red no base (regressao interna da branch, ver tabela): o teste e uma guarda.
- CM-005/006/007/008/009/011/012/013/014/017, TEL-011/012: refatoracao, tipagem, estrutura e nomes, sem comportamento novo;
  cobertos pela suite inteira (paridade de nomes de teste: 0 perdidos nos dois pacotes).

## Estrutura

- Antes (base): telemetry 1 (test/ com 9 arquivos), codemode 4 (src/ e src/runtime/ com mais de 7 arquivos, test/ com mais de 7
  e `sandbox.test.ts` com 887 linhas).
- Depois: 0 para os dois pacotes (`structure.py`, filtrado por `:packages/codemode` e `:packages/telemetry`: nenhuma linha).
  Maior arquivo: `telemetry/src/index.ts` com 778 linhas; maior diretorio: `codemode/test/` com 7 arquivos de codigo.

## Mapa de renomeacoes

As movimentacoes dos runs 1-3 foram feitas com `git mv` ANTES de o contrato passar a exigir a ferramenta de movimento
(nao ha como refaze-las: a ferramenta recusa origem inexistente). Este run nao moveu nenhum arquivo; nao ha
`layout-maps/L02-*.tsv`. Imports reescritos a mao e conferidos: `rg` no repositorio inteiro nao acha nenhum importador de
fora dos pacotes para os caminhos antigos, e `scripts/check-entry-graphs.mjs` passa ("Entry point graphs are within budget").

codemode:
- `src/identifier.ts -> src/runtime/tool-identifier.ts`
- `src/types.ts -> src/runtime/sandbox-api.ts`
- `src/runtime/prelude-source.ts -> src/runtime/quickjs/prelude-source.ts`
- `src/runtime/protocol.ts -> src/runtime/quickjs/protocol.ts`
- `src/runtime/vm.ts -> src/runtime/quickjs/vm.ts`
- `test/sandbox.test.ts -> test/sandbox/{backends.ts, escape-hatches, limits-and-lifetime, script-execution, store, tools-and-globals, worker-host}` (divisao, CM-008)

telemetry:
- `test/propagation.test.ts -> test/propagation/propagation.test.ts`
- `test/propagation-worker.ts -> test/propagation/propagation-worker.ts`
- `test/otlp.test.ts -> test/render/otlp.test.ts`
- `test/render.test.ts -> test/render/render.test.ts`

Caminhos de `package.json` `exports`, `tsconfig.json` `paths`, `vitest.base.ts`, `examples/tsconfig.json` e de
`packages/chord/test/telemetry-sqlite/store.test.ts` (`../../../telemetry/test/store-conformance.ts`) nao mudaram.

## Tipagem estrita

`tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`
filtrado por `packages/telemetry` e `packages/codemode`: antes 19 erros (telemetry 7, codemode 12), depois 0 (medido hoje,
o resto da saida sao erros de outras lanes). `tsc --noEmit` plano: 0 antes e depois. `: any`, `as any`, `@ts-ignore`: 0;
os 25 `@ts-expect-error` de telemetry/test sao testes de tipo, cada um com a razao na mesma linha. `biome check` limpo
(53 arquivos), `node scripts/check-ts-relative-imports.mjs` sem saida.

## Testes

- Antes (base `6fe7959d5`, medido hoje): telemetry 8 arquivos / 60 passed; codemode 7 arquivos + 1 skipped / 236 passed + 3 skipped.
- Depois: telemetry 9 arquivos / 77 passed; codemode 12 arquivos + 1 skipped / 252 passed + 3 skipped.
- Cobertura de linhas (v8, `--coverage.include='src/**'`), arquivos alterados: telemetry index.ts 98%, memory.ts 99%,
  otlp.ts 100%, render.ts 100%, metrics.ts 100%; codemode declarations.ts 100%, source.ts 100%, execution.ts 97%,
  remote.ts 95%, host.ts 100%, inline.ts 97%, vm.ts 94%, prelude-source.ts 100%, protocol.ts 100%, tool-identifier.ts 100%.
  Nao medidos: `runtime/worker.ts` (executa dentro de uma worker thread, que o v8 do vitest nao mede; coberto pelos testes
  de worker real), `cloudflare.ts` (importa `cloudflare:workers`, so existe no runtime da Cloudflare; nao alterado),
  `index.ts` e `portable.ts` (so re-exports), `sandbox-api.ts` (so tipos).
- 3 skipped, todos `it.skipIf(!distBuilt)` em `test/dist-closure.test.ts` (ja no base): verificam o fechamento ESM do `dist/`
  compilado e so tem o que verificar depois de `npm run build`, que esta fora do que a lane pode rodar; o CI as executa.
  Nenhum skip foi introduzido por esta lane. Os testes de processo com Bun rodam (Bun disponivel).

## Achados herdados

`grep -n -i 'packages/codemode\|packages/telemetry' docs/audits/plano-remediacao-2026-11-27.md`: 0 linhas; `codemode` e
`telemetry` so aparecem em `S04R4-1` (`packages/chord/src/web/page.ts`, fora desta unidade). Nenhum item herdado para estes
arquivos.

| id | marca no plano | veredito | evidencia |
|----|----------------|----------|-----------|
| (nenhum) | - | - | o plano nao cita arquivos de packages/telemetry nem de packages/codemode |

## Ripples fora do escopo

Nenhum obrigatorio. Conferido no disco (todos `aplicado`, nada `pendente`):

| ripple | estado |
|--------|--------|
| importadores de fora de `packages/codemode` para `types.ts`, `identifier.ts`, `runtime/{vm,protocol,prelude-source}.ts` | nenhum existe (`rg` no repositorio inteiro); entry points `@nycode/codemode*` inalterados |
| `scripts/check-entry-graphs.mjs` (limites de arquivos e `forbid` de codemode) | nenhuma mudanca necessaria: o conjunto de arquivos de cada entry e o mesmo; o script passa |
| `packages/chord/test/telemetry-sqlite/store.test.ts` importa `telemetry/test/store-conformance.ts` | caminho mantido |
| `fast-check` como devDependency | `pendente` (do orquestrador): os testes de `packages/telemetry` e `packages/codemode` (`source.test.ts`, `declarations.test.ts`, `operational-spans.test.ts`, `render/render-properties.test.ts`) importam `fast-check`, que hoje resolve por hoisting (declarado so em `packages/coding-agent/package.json`, 4.11.0) |
| `packages/coding-agent/src/extensions/codemode/**`, `packages/durable/src/codemode/**` | nao precisam de mudanca: todos os chamadores passam `memoryLimitBytes` constante valida (64 a 256 MiB) e `timeoutMs` validos |

## Candidatos a teste de propriedade

`fast-check` resolve da raiz (`require.resolve` ok em ambos os pacotes), entao os property tests foram escritos:
`parseCodemodeSource`, `schemaToType`, `resolveSchemaRef`, `toCodemodeIdentifier` (codemode); `renderTrace`,
`parseOtelHeaders`/`parseOtelResourceAttributes`, tempo OTLP, rotulos operacionais (telemetry). Sem candidatos pendentes.

## O que nao foi feito e por que

- Os testes dos dois pacotes ainda usam `!` e `let x!: T` em ~35 pontos (`traces[0]!`, `a!.id`, ...), todos logo depois de a
  propria prova esperar o elemento; se o elemento faltar, o teste falha na mesma linha com `TypeError`, de forma
  deterministica. Trocar por um helper seria so rotatividade; nenhum esta em `src/`.
- `serveCodemodeRemote` ignora (nao rejeita) um pedido de memoria invalido: e o limite do proprio remoto que vale, e uma
  excecao no meio do RPC deixaria a execucao do cliente sem resposta.
- `interruptBudget` NaN ou negativo (cliente ou opcao do `InlineCodemodeSandbox`) falha a execucao na hora como timeout (falha
  segura, nao levanta limite); nao e tratado.
- Build e `npm run check` nao rodados (fora do que a lane pode rodar): a verificacao de `dist-closure` e do pacote compilado
  fica para o gate do orquestrador.

## Diario (continuacao)

- 2026-12-01 run3 passo 2: lidos src de telemetry (index, memory, otlp, render, metrics, noop, testing/*) e os diffs de
  telemetry. package.json de ambos os pacotes sem alteracao (exports intactos; tsconfig paths e vitest.base intactos).
  Paridade de nomes de teste (script /tmp/u10b-names.mjs, HEAD x disco): telemetry 0 perdidos, 10 adicionados;
  codemode 0 perdidos, 4 adicionados. Unicos modificadores: 3 `it.skipIf` de dist-closure.test.ts, presentes no HEAD
  (pulam sem `dist/`), nenhum skip introduzido pelas execucoes anteriores. fast-check resolve da raiz (4.11.0, fixado so
  em coding-agent): property tests permitidos. Proximo: diffs do codemode, leitura completa, medicoes, fixes.

- 2026-12-01 run3 passo 3: medicoes no disco (estado dos runs 1 e 2): tsc plano 0, tsc estrito 0, biome limpo (52 arquivos),
  structure 0, relative-imports ok; testes telemetry 8 arquivos/70 passed (cobertura: index 90% linhas, memory 99, otlp 100,
  render 100); codemode 12 arquivos+1 skipped/242 passed+3 skipped (skips = `it.skipIf` do dist-closure, sem `dist/`, ja
  no HEAD). Prova de red dos fixes dos runs 1-2 feita (ver Achados). Achados herdados: o plano 2026-11-27 nao cita
  nenhum arquivo de packages/telemetry nem packages/codemode (rg: 0). Proximo: confirmar suspeitas (cursor invalido,
  Infinity de memoria, profundidade de schema, parse de args no handleCall, `control: options`), corrigir, testes de
  propriedade (fast-check resolve da raiz), CHANGELOG do codemode, inventario final.
- 2026-12-01 run3 passo 4: telemetry: findTraces rejeita cursor invalido (TDD vermelho->verde, memory.ts parseCursor), testes de array de atributos e de propriedade (fast-check: renderTrace, parsers OTel, tempo OTLP, rotulo) -> 9 arquivos/77 passed, tsc/strict/biome limpos. Falta (telemetry): red-check final dos testes novos, CHANGELOG do cursor, inventario. Proximo: codemode (profundidade de schema, memoria 0<x<1, control snapshot, IDENTIFIER, protocol casts, doc do prelude, rename types.ts, CHANGELOG, propriedades).
- 2026-12-01 run3 passo 5: codemode editado: depth guard em declarations (MAX_SCHEMA_DEPTH 64), remote memoria >= 1, control snapshot (regressao do run anterior), IDENTIFIER unico, protocol sem casts, doc do prelude, git mv runtime/types.ts -> runtime/sandbox-api.ts, testes novos (vermelhos confirmados: profundidade, 0.5, snapshot) + propriedades. Falta: rodar suite codemode, CHANGELOG codemode/telemetry(cursor), red-check final, inventario final e relatorio completo.
- 2026-12-02 run4 (retomada apos reboot de 12:30): estado reconstruido do disco: `git status` limpo para os dois pacotes; edits dos runs 1-3 estao em bf03e74c3/ab68d66dd. CHANGELOG de codemode e telemetry (cursor incluido) ja estao no HEAD. Suite codemode rodada primeiro: 12 arquivos passed + 1 skipped, 249 passed + 3 skipped (os 3 skips sao `it.skipIf` de dist-closure, sem `dist/`). Proximo: diff de codemode src (reconstruir achados CM-010+), red-check final, medicoes (tsc, strict, biome, structure), inventario, ripples, relatorio completo.
- 2026-12-02 run4 passo 2: lido codemode src inteiro (execution, remote, host, inline, worker, quickjs/vm, quickjs/prelude-source, protocol, sandbox-api, declarations, source, wasm, cloudflare, tool-identifier, index, portable). Achado novo confirmado por sonda (/tmp/u10b/mem-probe.mts): `memoryLimitBytes` 0, 0.5, -1, NaN, Infinity, 2**32 no construtor do sandbox rodam o script SEM limite; 2**32+1000 vira limite de 1000 bytes (CM-016). TDD: teste vermelho nos 3 backends, fix em execution.ts (`isMemoryLimit`, usado tambem por remote.ts), verde (42 passed em limits-and-lifetime + portable). README, sandbox-api.ts e CHANGELOG atualizados. Proximo: ler testes de codemode e telemetry, medicoes finais, red-check final, relatorio completo.
- 2026-12-02 run4 passo 3: medicoes finais no disco: biome limpo (53 arquivos); structure 0 para os dois pacotes; tsc plano 0; tsc estrito 0 para os dois pacotes; testes telemetry 9/77 e codemode 12+1/252+3; red-check contra o `src` do base feito (15 e 10 falhas); baseline do base medido (60 e 236+3). Ajustes: CHANGELOG do codemode sem a linha de `start()` (a regressao nunca foi lancada), `execution.ts` cita `quickjs/protocol.ts`. Relatorio completo. Nada pendente.
