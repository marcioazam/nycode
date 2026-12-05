# Relatório da lane CH14 (`packages/chord`: `node/http`, `node/tui`, `tui`)

Célula: `CH14`
Prefixo de achados: `U07-CH14`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `node/http/**`, `node/tui/**`, `tui/**`

## Diário

- `2026-12-04`: Início da lane CH14. Inventário: 53 arquivos, 10 700 linhas; nenhum arquivo acima de 800 linhas (máx. `test/node/tui/launcher.test.ts` 775). Lidos contrato de lane, chord-v2.md, partição e relatório modelo ch21.
- `2026-12-04`: Lidas na íntegra todas as fontes: `node/http` (http.ts, node.ts, router.ts, upgrades.ts, request/*, response/*), `node/tui` (launcher.ts, sandbox.ts, actions.ts, pipe.ts, credentials.ts, filter.ts) e `tui` (runtime.ts, scope.ts, theme.ts, terminal.ts, launcher-link/*).
- `2026-12-04`: Lidos na íntegra todos os testes da célula (24 arquivos). Código já passou por várias rodadas de auditoria (Fable, Opus, Sol, Astra); poucos achados reais restantes.
- `2026-12-04`: Corrigido U07-CH14-001 (whys em `!`/casts) e U07-CH14-002 (tipagem estrita: `listen` alargado por ADR-0037, narrowing no teste). Strict: 29+1 erros nos caminhos antes → 0 depois. tsc puro: 0 erros no repositório inteiro.
- `2026-12-04`: Adicionados testes de propriedade (fast-check, já resolvível no pacote) para `filterOutput`, `splitFrames` e o codec de frames do pipe: 3 testes novos, todos verdes. Suíte focada final: 159 passed, 20 skipped (integração TUI sem `node26`).

## Inventário

Todos os arquivos lidos na íntegra (lido = sim em todos). Fontes:

| Arquivo | Linhas | Achados |
|---------|-------:|---------|
| `src/node/http/http.ts` | 647 | U07-CH14-001, U07-CH14-002 |
| `src/node/http/index.ts` | 34 | nenhum |
| `src/node/http/node.ts` | 317 | U07-CH14-001 |
| `src/node/http/router.ts` | 437 | U07-CH14-001 |
| `src/node/http/upgrades.ts` | 259 | nenhum |
| `src/node/http/request/admission.ts` | 182 | nenhum |
| `src/node/http/request/authenticate.ts` | 54 | nenhum |
| `src/node/http/request/cookies.ts` | 84 | nenhum |
| `src/node/http/request/incoming.ts` | 43 | nenhum |
| `src/node/http/request/request.ts` | 153 | nenhum |
| `src/node/http/response/file.ts` | 226 | nenhum |
| `src/node/http/response/headers.ts` | 149 | nenhum |
| `src/node/http/response/response.ts` | 258 | nenhum |
| `src/node/tui/actions.ts` | 212 | nenhum |
| `src/node/tui/credentials.ts` | 71 | nenhum |
| `src/node/tui/filter.ts` | 75 | U07-CH14-001 |
| `src/node/tui/index.ts` | 8 | nenhum |
| `src/node/tui/launcher.ts` | 565 | nenhum |
| `src/node/tui/pipe.ts` | 132 | nenhum |
| `src/node/tui/sandbox.ts` | 458 | nenhum |
| `src/tui/index.ts` | 16 | nenhum |
| `src/tui/launcher-link/bridge.ts` | 71 | nenhum |
| `src/tui/launcher-link/channel.ts` | 163 | nenhum |
| `src/tui/launcher-link/frames.ts` | 51 | nenhum |
| `src/tui/runtime.ts` | 173 | U07-CH14-001 |
| `src/tui/scope.ts` | 206 | U07-CH14-001 |
| `src/tui/terminal.ts` | 45 | nenhum |
| `src/tui/theme.ts` | 44 | nenhum |

Testes: `test/node/http/` (support.ts, http-test-support.ts, node, router, upgrades, request/{admission,authenticate,cookies,request}, response/{file,headers,response}, http/{answers-gc-and-spans,cancellation,routes-and-reloads,startup-and-principals}), `test/node/tui/` (actions, credentials, filter, launcher, pipe, sandbox, harness/{proxy,support}), `test/tui/` (scope, launcher-link/frames) — todos lidos; achados só em `launcher.test.ts` (U07-CH14-002) e os acréscimos de propriedade em pipe/filter/frames.

## Suspeitos investigados e falsificados

1. `splitFrames` cortando dentro de control string C1 (0x9d…): falsificado — o resto cortado vira texto inerte no filtro (o byte inicial C1 já foi descartado); nenhuma sequência se forma. Coberto agora por teste de propriedade.
2. `credentials.ts` `pair()` sem validação de tipo do `token` da resposta: falsificado como achado — a fronteira é o próprio servidor, autoridade sobre o token; um token malformado só falha autenticação depois, sem efeito colateral.
3. `#requests` do launcher decrementado só quando `this.#sandbox === sandbox`: falsificado — o contador é zerado por geração em `#startSandbox`; o guard impede corrupção da geração nova. Correto.
4. `pump()`/`drain()` em node.ts vazando listeners ou memória: falsificado — listeners removidos ou `once`, drain limitado a 64 KiB com destroy além disso; coberto por teste de keep-alive.
5. `escapeAt` do filtro consumindo final byte errado: falsificado pelo traço completo dos três ramos e pelo teste de propriedade adicionado (invariantes de saída em 100 entradas aleatórias).
6. Heartbeat de `upgrades.ts` sem pong: falsificado — `ws` responde pings automaticamente; teste com `autoPong: false` cobre a terminação.
7. Cache de CSP (`DefaultHeaders`) crescendo sem limite: falsificado — chaves limitadas a loopback/hosts contribuídos; relayed nunca cacheia (comentário + teste).

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|----|-----------|---------------|-----------|----------|--------|
| U07-CH14-001 | low | `src/node/http/http.ts:624`, `src/node/http/router.ts:368,396`, `src/node/http/node.ts:178`, `src/node/tui/filter.ts:38`, `src/tui/scope.ts:64`, `src/tui/runtime.ts:71,84,100` | asserções não-nulas (`!`) e casts garantidos sem o "porquê" de uma linha que chord-v2/ADR-0037 pedem | comentário de uma linha em cada sítio explicando a garantia (sem mudança de código) | corrigido |
| U07-CH14-002 | low | `src/node/http/http.ts:51`, `test/node/tui/launcher.test.ts:483` | erros sob as flags estritas: 29× TS2375 (`{ listen: undefined }` em `Omit<HttpOptions>`) + 1× TS2532 | `listen?: ListenAddress \| undefined` (todo leitor trata undefined como ausente: `if (listen === undefined)` — regra ADR-0037; alargar tipo de entrada é retrocompatível) e narrowing por variável local no teste | corrigido |

Nenhum bug comportamental confirmado: o código desta célula já passou por quatro rodadas de auditoria anteriores e os achados delas estão corrigidos de fato (ver "Achados herdados"), cada um com teste de regressão.

## TDD

Sem bugs novos: nenhuma correção comportamental, logo nenhum ciclo red/green. Os dois achados são de estilo/tipagem. O esperado pelo orquestrador na verificação final: com U07-CH14-002 revertido, 29 erros TS2375 em `test/node/http` + 1 TS2532 em `test/node/tui/launcher.test.ts` sob o tsc estrito.

## Estrutura

- Antes: 0 violações nos caminhos próprios (máx. 775 linhas em `test/node/tui/launcher.test.ts`; diretórios no máximo em 7 arquivos — `src/node/tui` com exatamente 7).
- Depois: 0 violações (`structure.py` não imprime nada para os caminhos; `check-path-fragments.py` limpo).

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

`node_modules/.bin/tsc --noEmit --noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`:

- Antes: 30 erros nos caminhos próprios (29 TS2375 em testes de `node/http` + 1 TS2532 em `launcher.test.ts`).
- Depois: 0 erros nos caminhos próprios. Escolha por tipo (ADR-0037): `listen` alargado para `| undefined` porque seu único leitor (`http.ts`) trata undefined como ausente; no teste, narrowing real por variável local em vez de `sockets[0]!`.
- tsc puro (`-p tsconfig.json`): 0 erros no repositório inteiro, antes e depois.

## Testes

- Antes (árvore intacta no início da lane): mesmo conjunto, 156 executáveis sem `node26` — não medi separadamente porque a árvore estava limpa; a suíte focada final cobre o mesmo escopo.
- Depois: `vitest --run test/node/http test/tui test/node/tui` → **159 passed, 20 skipped, 0 failed** (22 arquivos). Os 3 testes de propriedade novos estão incluídos (pipe, filter, frames).
- Skips: `test/node/tui/sandbox.test.ts` (5) e 15 de `launcher.test.ts` exigem Node 26.5.1+ (`node26` no PATH ou `CHORD_TUI_NODE`); `node26` não existe nesta máquina. Esses testes também precisam de `dist/` construído (fixture empacota com esbuild/sobe processos Node) — `dist/` existe no worktree, mas sem `node26` não rodam. Registrado para o orquestrador.
- Cobertura: não medida — as mudanças em fontes são só comentários e um alargamento de tipo (sem código executável novo); a mudança em teste é coberta pelo próprio teste. Os testes de propriedade novos exercitam `filter.ts`, `frames.ts` e `pipe.ts` ainda mais.

## Achados herdados

| id | marca no plano | veredito | evidência |
|----|----------------|----------|-----------|
| S04G3R2-001 (redirects do fetcher) | FIXED e53e66b49 | corrigido de fato | `#get` usa `redirect: "manual"` e `terminalFile` valida `start.script`/`start.combined` (`launcher.ts:52,246-249`); testes "refuses 3xx redirects…" e "rejects cross-origin TuiStart…" verdes |
| S04G3R2-005 (Object.create mutável) | FIXED e53e66b49 | corrigido de fato | bootstrap captura `create = Object.create` antes de avaliar código baixado (`sandbox.ts` BOOTSTRAP); teste "ignores mutated Object.create and String" verde |
| S04G3R2-002 (socket ids duplicados) | FIXED bd84331d0 | corrigido de fato | `#openSocket` recusa duplicado com `finish(1)` e eventos verificam posse (`launcher.ts:354-384`); 2 testes S04G3R2-002 verdes |
| S04G3R2-003 (restarts não serializados) | FIXED bd84331d0 | corrigido de fato | `#restarting`/`#drainOutdated` serializam e `finish` cancela (`launcher.ts:485-518`); 2 testes S04G3R2-003 verdes |
| S04G3R2-004 (backpressure de saída) | FIXED 12ec167c2 | corrigido de fato | `MAX_OUTPUT_BUFFER` + `#armDrain` (`launcher.ts:322-351`); teste S04G3R2-004 verde |
| s04-001 (corrida de symlink em fileResponse) | FIXED f3e3432f9 | corrigido de fato | `probeInside`/`openVerified`/`verifyDescriptor` com O_NOFOLLOW e `/proc/self/fd` (`response/file.ts`); testes s04-001 (inclusive corrida com 40 leituras concorrentes) verdes |
| S04F-TOCTOU | FIXED 9a0f2de87 | corrigido de fato | `fstat` re-verifica dev/ino/tamanho no primeiro read (`response/file.ts:openUnconfined/openVerified`); teste "fails loud on first read" verde |
| T04R14-1 (sleeps como prova de ausência) | FIXED 9a0f2de87 | corrigido de fato | `scope.test.ts` usa `until`/`waitFor`/`delivered`/`flushed` com polling e assertions finais, sem sleeps de prova |

## Linhas de CHANGELOG

Nenhuma: nenhuma correção visível ao usuário (comentários, tipagem estrita e testes).

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

`fast-check` resolve no pacote, então os testes foram escritos nesta lane (não há candidatos pendentes): codec de frames do pipe, `filterOutput` e `splitFrames`. Candidatos futuros fora do escopo desta lane: parser de padrões do router (`router.ts`), parsing de cookies e de ranges — cobertos hoje por testes de exemplo densos; se o orquestrador quiser, ficam como sugestão, não como pendência.

## O que não foi feito e por quê

- Os 20 testes de integração TUI que exigem `node26` não rodaram (binário inexistente na máquina); `dist/` existe, logo o único bloqueio é o Node 26.5.1+. O orquestrador deve rodá-los na verificação final se tiver `node26`.
- Cobertura de linha dos arquivos alterados não medida: mudanças são comentários + tipos + testes; justificativa registrada acima.
