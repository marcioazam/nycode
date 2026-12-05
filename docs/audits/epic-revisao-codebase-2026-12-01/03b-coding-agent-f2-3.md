# 03b F2-3: coding-agent modes (raiz), modes/acp, modes/rpc

Lane F2-3. Prefixo dos achados: U03-F23. Caminhos: `packages/coding-agent/src/modes/*.ts` (so os arquivos diretos), `src/modes/acp/**`, `src/modes/rpc/**` e o espelho em `test/modes/`.
OWNER RULE: nada foi executado (sem testes, tsc, build, estrutura). Baseline: ultimo verificado em progresso.md.

## Inventário

Linhas = depois das edições (antes entre parênteses quando mudou). Todos os arquivos foram lidos por inteiro.

| Arquivo | Linhas | Achados |
|---|---|---|
| src/modes/acp/acp-mode.ts | ~310 (293) | 002, 005 |
| src/modes/acp/acp-permissions.ts | ~72 (61) | 003 |
| src/modes/acp/acp-protocol.ts | ~241 (238) | 004 |
| src/modes/command-context-actions.ts | 31 (novo) | 016 |
| src/modes/diagnostics-stderr.ts | 12 | |
| src/modes/index.ts | 57 | |
| src/modes/json-event.ts | 269 | estrita |
| src/modes/print-mode.ts | 412 (436) | 016, estrita |
| src/modes/structured-output.ts | 313 (315) | 014, 015 |
| src/modes/rpc/frame-limit.ts | 55 (47) | 001 |
| src/modes/rpc/jsonl.ts | 105 (75) | 001 |
| src/modes/rpc/rpc-client.ts | 746 (847) | 011, 012, 017 |
| src/modes/rpc/rpc-control.ts | 584 (642) | 007, 008, 009 |
| src/modes/rpc/rpc-mode.ts | 334 (982) | 006, 010, 016, 017 |
| src/modes/rpc/rpc-types.ts | 537 | (so leitura; contrato publico) |
| src/modes/rpc/warm-client.ts | ~225 (214) | 013 |
| src/modes/rpc/client/callback-dispatcher.ts | 98 (novo) | 017 |
| src/modes/rpc/client/client-types.ts | 69 (novo) | 017 |
| src/modes/rpc/server/command-handler.ts | 407 (novo) | 010, 017 |
| src/modes/rpc/server/control-response.ts | 53 (novo) | 007 |
| src/modes/rpc/server/extension-ui-bridge.ts | 290 (novo) | 006, 017 |
| test/modes/** | 18 arquivos de teste + 1 suporte | ver TDD |

## Diário

- Leitura de todo o codigo-fonte do escopo concluida (rpc-mode, rpc-client, rpc-control, rpc-types, warm-client, jsonl, frame-limit, acp/*, json-event, print-mode, structured-output, index, diagnostics-stderr). Testes ainda por ler (so os que toco).
- Plano (ordem): 1) jsonl.ts limite de linha de entrada + rpc-mode/acp; 2) acp null/-32600, confirm vs abort, blocos nulos; 3) rpc-control control_response malformado (fail-closed) e codigo morto de getContextUsage; 4) rpc-client stderr limitado e espera do `close`; 5) dividir rpc-mode.ts (ponte de UI + tratador de comandos em rpc/server/) e rpc-client.ts (despachante de callbacks em rpc/client/); 6) structured-output EISDIR, flags estritas por leitura, `any` nos testes; 7) CHANGELOG/docs/relatorio.

- Feito: jsonl.ts (limite de linha + teste); frame-limit.ts (MAX_INPUT_LINE_CHARS); rpc-mode.ts reescrito (334 linhas) com rpc/server/command-handler.ts e rpc/server/extension-ui-bridge.ts novos; modes/command-context-actions.ts novo (compartilhado por rpc-mode e print-mode; print-mode ainda NAO migrado). Faltam: testes do rpc-mode (overflow, confirm nao booleano), acp, rpc-control, rpc-client, print-mode/structured-output, estrita, CHANGELOG.

- Feito (grupo 2): acp-mode/acp-protocol/acp-permissions (linha nao-objeto, overflow, bloco nulo, abort do confirm) + test/modes/acp/acp-mode-input.test.ts e 2 testes em acp-permissions.test.ts; rpc-control (control_response validado em rpc/server/control-response.ts, getContextUsage sem codigo morto); rpc-client dividido (rpc/client/client-types.ts, rpc/client/callback-dispatcher.ts; 847 -> ~746), stderr limitado a 64 KiB, rejeicao dos pendentes so apos `close` (ou 200 ms), `!` removidos; testes rpc/server/control-response.test.ts e rpc/rpc-client/stderr-and-drain.test.ts. Faltam: print-mode, structured-output, varredura estrita nos demais, `any` nos testes, tabelas deste relatorio.

## Achados

Severidade: alta = fecha a porta a DoS ou a decisao de permissao errada; media = comportamento errado visivel ao cliente; baixa = robustez ou codigo morto.

| id | severidade | arquivo | evidência | correção | status |
|---|---|---|---|---|---|
| U03-F23-001 | alta | rpc/jsonl.ts, rpc-mode.ts, acp-mode.ts | O leitor de linhas acumulava ate o LF sem limite: uma linha de stdin sem fim crescia a memoria ate matar o processo. | `attachJsonlLineReader(stream, onLine, {maxLineChars, onOverflow})`: descarta ate o proximo LF e avisa uma vez; limite `MAX_INPUT_LINE_CHARS` = 128 Mi (frame-limit.ts) so nos servidores (o leitor do cliente continua sem limite: `get_messages` nunca e cortado). RPC responde `parse` com erro; ACP responde -32600. | corrigido |
| U03-F23-002 | media | acp-mode.ts | `JSON.parse("null")` virava `message` e `message.method` lancava TypeError sem resposta. | Linha que nao e objeto responde `{id:null, error:-32600}` e o servidor segue. | corrigido |
| U03-F23-003 | media | acp-permissions.ts | `confirm` ignorava `opts.signal` apos enviar `session/request_permission`: uma chamada cancelada esperava para sempre um cliente mudo. | `denyOnAbort`: nega assim que o sinal aborta; a resposta do cliente vale se nao abortou. | corrigido |
| U03-F23-004 | baixa | acp-protocol.ts | `promptFromBlocks` lia `block.type` de entradas `null` (TypeError). | Parametro `readonly unknown[]`; entradas que nao sao objeto sao puladas. | corrigido |
| U03-F23-005 | baixa | acp-mode.ts | `loadSession` usava `params.sessionId as string` e `error as Error`. | Variavel tipada pelo `typeof` e mensagem de erro nao-Error tratada. | corrigido |
| U03-F23-006 | media | rpc-mode.ts (ponte de UI) | Resposta do cliente lida por truthiness: `{"confirmed":"yes"}` aprovava um `confirm`; `value` numerico virava resposta de `select`. | `confirmAnswer` so aprova com `confirmed === true`; `textAnswer` so aceita `value` string (senao cancela). | corrigido |
| U03-F23-007 | alta | rpc-control.ts | `handleControlResponse` repassava `response.response` sem checar: sem `response`, `kind` desconhecido ou `updatedInput` nao-objeto chegavam ao codigo de permissao (`applyUpdatedInput`). | `parseControlResponsePayload` (rpc/server/control-response.ts): payload invalido vira `{kind:"error"}` (negado por fail-closed). Campos opcionais ausentes continuam validos. | corrigido |
| U03-F23-008 | media | rpc-control.ts `setPermissionMode` | Sem controlador de modos, `fallbackModes["constructor"]` devolvia `Object` (truthy): `NYCODE_PERMISSION_MODE` virava o texto da funcao. | `Object.hasOwn` antes de ler a tabela. | corrigido |
| U03-F23-009 | baixa | rpc-control.ts `getContextUsage` | Ramo dinamico + ~50 linhas de fallback duplicando `AgentSession.getContextUsageBreakdown` (que existe). | Chama `session.getContextUsageBreakdown() ?? null`. | removido |
| U03-F23-010 | baixa | rpc-mode.ts | `case "control_cancel_request"` no tratador era codigo morto (a linha e tratada antes, fora do tratador). | Removido; o ramo vivo fica em `handleInputLine`. | removido |
| U03-F23-011 | media | rpc-client.ts | `stderr += data.toString()` sem teto: filho barulhento cresce o pai sem limite; multibyte partido entre chunks. | Cauda de 64 KiB (`MAX_STDERR_CHARS`) com `TextDecoder` em modo stream. | corrigido |
| U03-F23-012 | media | rpc-client.ts | No evento `exit` os pendentes eram rejeitados na hora, mas o pipe de stdout pode ainda ter a ultima resposta: resposta escrita logo antes do `exit` se perdia. | Rejeita os pendentes em `close` (stdout fechado) ou apos 200 ms (neto segurando o pipe); `exitError` continua imediato. | corrigido |
| U03-F23-013 | media | warm-client.ts `SpareRpcPool.prewarm` | `Promise.all` de spawns: se um falha, os que subiram ficam rodando, fora do pool e sem dono. | `allSettled`: os que subiram entram no pool e o primeiro erro e relancado. | corrigido |
| U03-F23-014 | media | structured-output.ts `readSchemaFile` | `--json-schema <dir>` dava EISDIR cru; dispositivo (`/dev/zero`, tamanho 0) passava na checagem de tamanho e a leitura nao terminava. | `stat.isFile()` obrigatorio: "Cannot read --json-schema file ...: not a regular file". | corrigido |
| U03-F23-015 | baixa | structured-output.ts `validateAgainstJsonSchema` | Ramo `{__nonObjectCandidate}` inalcancavel (o retorno antecipado vem antes). | Removido. | removido |
| U03-F23-016 | baixa | rpc-mode.ts, print-mode.ts | `commandContextActions` duplicado nos dois modos (com copia campo a campo de `navigateTree`). | `modes/command-context-actions.ts` compartilhado; `VerbatimPromptOptions` removido (`PromptOptions` ja tem `verbatim`). | centralizado |
| U03-F23-017 | media | rpc-mode.ts (982), rpc-client.ts (847) | Acima de 800 linhas. | Ver Estrutura. | corrigido |
| S01F-004 | media | rpc-mode.ts `editor()` | herdado | adiado (contrato publico de extensoes) | adiado |

### Observados e nao alterados (decisao do dono ou contrato publico)

- O1: stdin EOF dispara `shutdown()` na hora (cenario Paseo, coberto por testes). Respostas em voo podem se perder; mudar isso muda o contrato de fim de sessao.
- O2: `RpcClient.handleLine` entrega ao `onEvent` uma linha `response` sem pendente (resposta tardia apos timeout, ou `parse` sem id). Util para o `parse` de overflow; mudar altera o que ouvintes recebem.
- O3: `toJsonAssistantMessageEvent` lanca se `toolcall_start` aponta para indice que nao e tool call; o erro sobe pelo `subscribe` do modo. Invariante do agente, nao reproduzivel.
- O4: `applyUpdatedInput` atribui chaves do host (inclusive `__proto__`) ao objeto de argumentos daquela chamada; alcance limitado a esse objeto.
- O5: SIGINT no print-mode usa `forceExit` sem flush de stdout: o fluxo interrompido e parcial por definicao.
- O6: `--output-last-message` usa um `writeSync` sem laco para escrita parcial (arquivo regular: escrita completa na pratica).
- O7: `rpc-control` tem encadeamento opcional morto em membros tipados (`getActiveToolNames?.()` etc.), mantido para nao ampliar o diff.
- Falsificados: vazamento em ACP `openSession` quando `bindExtensions` lanca (erros de extensao vao para `onError`); ouvinte do RpcClient que lanca em `handleLine` (comportamento de EventEmitter).

## TDD

Nenhum teste foi executado (OWNER RULE). A coluna e a falha esperada com a correcao revertida, deduzida do codigo antigo.

| teste | falha esperada sem a correção |
|---|---|
| jsonl.test.ts "line length limit" (4) | o leitor antigo ignora o 3o argumento: `onOverflow` nunca roda e a linha grande e entregue |
| rpc-shutdown-and-frame-limit "limits the input line length..." | `rpcIo.readerOptions?.maxLineChars` e `undefined` |
| rpc/server/extension-ui-bridge.test.ts | `confirmed:"yes"`/`1` e `value:"yes"` aprovam; `select` com `value:42` devolve 42 |
| acp-mode-input "answers JSON that is not an object" | TypeError sem resposta; faltam os 4 erros -32600 |
| acp-mode-input "drops a line over the input limit" | resposta `-32700` (parse) em vez de `-32600`, ou nenhuma |
| acp-mode-input "promptFromBlocks ... not objects" | TypeError em entrada `null` |
| acp-permissions "denies at once when the dialog is aborted" | o `confirm` nunca resolve (timeout do teste) |
| rpc/server/control-response.test.ts (kind desconhecido, `updatedInput` string/array, `response` ausente) | o payload chega como o host mandou, nao como `{kind:"error"}` |
| rpc/rpc-control.test.ts "rejects the inherited name" | `setPermissionMode("constructor")` nao lanca e grava `NYCODE_PERMISSION_MODE` com o texto de `Object` |
| rpc-client/stderr-and-drain "keeps only the tail" | `getStderr().length` ~2 MiB |
| rpc-client/stderr-and-drain "delivers a large response..." | `Agent process exited (code=0 ...)` rejeita antes de a resposta de 1 MiB terminar de ser lida; depende de temporizacao (provavel, nao garantido) |
| warm-client "keeps the spares that started when another spawn fails" | `pool.size` e 0 (o spare que subiu ficou fora do pool) |
| structured-output "rejects a --json-schema path that is not a regular file" | EISDIR cru, sem "not a regular file" |

Refatoracoes sem teste novo (cobertas pelos existentes): divisao do rpc-mode e do rpc-client, `command-context-actions`, migracao do print-mode.

## Estrutura

- `rpc-mode.ts` 982 -> 334; novos `rpc/server/{command-handler,extension-ui-bridge,control-response}.ts`.
- `rpc-client.ts` 847 -> 746; novos `rpc/client/{client-types,callback-dispatcher}.ts`. Os tipos do cliente saem de `rpc-client.ts` (sem reexport: `modes/index.ts`, `warm-client.ts` e `bidirectional-protocol.test.ts` importam do novo arquivo).
- Diretorios: `src/modes` 6 arquivos de codigo (limite 7), `src/modes/rpc` 7, `rpc/server` 3, `rpc/client` 2, `acp` 3; `test/modes/rpc` 7, `test/modes/rpc/rpc-client` 7, `test/modes/rpc/server` 2.
- Maior arquivo da unidade: `rpc-client.ts` 746 linhas.

## Mapa de renomeações

Nenhuma (nenhum arquivo foi movido ou renomeado).

## Tipagem estrita

Antes/depois: nao medido (OWNER RULE: sem tsc; o orquestrador mede). Foi uma passada de leitura nos arquivos tocados; pode restar erro nao visto em trechos nao editados de `rpc-types.ts`, `command-handler.ts` e testes. Escolha por tipo (ADR-0037):

| tipo | escolha | motivo |
|---|---|---|
| `RpcResponse`, `RpcSessionState`, `RpcInitializeData`, `RpcSlashCommand`, `RpcCommand` (campos `?:`) | mantido `?:`; spread condicional nos produtores (`rpcSuccess`, `rpcError`, `get_state`, `initialize`, `collectSlashCommands`, comandos do `RpcClient`) | tipos de contrato publico, serializados |
| `PrintModeOptions` (9 campos) | `\| undefined` | so lidos por desestruturacao; `main.ts` repassa `undefined` sem ser editado |
| entrada de `buildPrintJsonResult` | `\| undefined` | lida por truthiness ou `!== undefined` |
| `AcpModeOptions.resourceLoaderOptions` | `\| undefined` | so lida |
| opcoes de `RpcControlPlane.sendControlRequest` | `\| undefined` | lidas com `?.` e `??` |
| mapa `originalHooksBySession` | `\| undefined` | so lido |
| `noUncheckedIndexedAccess` | `entries()`, `findLast`, `toReversed`, desestruturacao + guarda, `.at(-1)`, `filter` + `splice`; nos testes um leitor que lanca (`readSessionEntries`) e `?.` | sem `as` ou `!` |

`!` removidos: `childProcess.stdout!` (agora lanca se faltar o pipe) e `pendingRequests.get(...)!`.

## Testes

Nao executados (OWNER RULE). `any` explicito removido dos testes: `Model<any>` -> `Model<Api>` (rpc-mode-test-support), `Record<string, any>` -> interface `AcpMessage` (acp-permissions), `as any`/`(c: any)` -> narrowing por tipo (rewind-files). `rewind-files.test.ts` ganhou o leitor `readSessionEntries` no lugar de 4 copias do mesmo bloco (sem perder testes). Contagem de `test(`/`it(`: nenhum arquivo foi dividido.

## Achados herdados

| id | marca | veredito | evidência |
|---|---|---|---|
| S06R1-2 (rpc-client promptAndWait handled) | FIXED bd84331d0 | corrigido de fato | rpc-client.ts promptAndWait chama `collector.finish()` em disposition "handled"; teste test/modes/rpc/rpc-client/prompt-and-wait.test.ts |
| S01F-004 (rpc editor sem timeout) | ADIADO | ainda presente, adiado (contrato público de extensões) | rpc-mode.ts `editor()` usa `createDialogPromise(undefined, ...)`; sem sinal nem timeout na API `ExtensionUIContext.editor` |
| S06R0-6 (comando que lança pula checkShutdownRequested) | FIXED 1a5feb4f5 | corrigido de fato | rpc-mode.ts handleInputLine: `finally { checkShutdownRequested(); }`; teste "still triggers pending extension shutdown after a throwing RPC command" |

## Ripples fora do escopo

Nenhuma. Todas as edicoes ficaram nos caminhos da unidade. Dependencia de leitura: `main.ts` chama `runPrintMode` com campos que podem ser `undefined`; os tipos alargados aqui evitam editar `main.ts`.

## Linhas de CHANGELOG

Para `packages/coding-agent/CHANGELOG.md`, `## [Unreleased]` (nao editado: arquivo da raiz do pacote):

```text
### Fixed
- RPC and ACP modes cap one input line at 128 Mi characters: a longer line is dropped up to its next newline and answered with an error (RPC `parse` response, ACP `-32600`) instead of growing memory without bound
- ACP answers a JSON line that is not an object with `-32600` instead of throwing, denies a permission request at once when its tool call is cancelled, and skips prompt blocks that are not objects
- RPC approves a `confirm` only on `confirmed: true`; a malformed `control_response` (no `response`, unknown `kind`, an `updatedInput` that is not an object) resolves to an error and `can_use_tool` denies; `set_permission_mode` rejects names such as `constructor`
- `RpcClient` keeps only the last 64 KiB of the child's stderr and no longer drops a response the child wrote right before exiting; `SpareRpcPool.prewarm` keeps the spares that started when another one fails
- `--json-schema` pointing at a directory or a device reports "Cannot read --json-schema file ...: not a regular file"

### Changed
- The `RpcClient` option and handler types live in `src/modes/rpc/client/client-types.ts`; `PrintModeOptions` accepts `undefined` fields
```

## Docs a corrigir

- `docs/rpc.md` (perto da linha 81): documentar o limite de 128 Mi caracteres por linha de entrada e a resposta `parse` (`Command line exceeds ... characters and was dropped`).
- `docs/rpc-extension-ui.md`: `confirm` so e aprovado por `confirmed: true`; `value` de `select`/`input` deve ser string.
- `docs/rpc-commands.md`: `control_response` malformado vira `{kind:"error"}`.
- `docs/rpc.md:144` aponta para `rpc-client.ts` (continua valido); o tipo de opcoes agora esta em `rpc/client/client-types.ts`.
- Nao ha doc de ACP em `docs/`: o limite e o `-32600` ficam so no cabecalho de `acp-mode.ts`.

## Candidatos a teste de propriedade

`fast-check` resolve a partir da raiz do repositorio (`node_modules/fast-check`); nao foi usado nem declarado nesta unidade.

- `attachJsonlLineReader`: qualquer particao em chunks da mesma entrada produz as mesmas linhas, com e sem `maxLineChars`.
- `serializeLimited`: a saida nunca passa do limite e continua JSON valido.
- `parseControlResponsePayload`: nunca lanca; o resultado e a identidade (payload valido) ou `kind:"error"`.

## O que não foi feito e por quê

- Nada foi executado (OWNER RULE): sem testes, tsc, build, cobertura ou estrutura. Todo "vermelho esperado" acima e dedutivo.
- Erros de flags estritas nao medidos; ver Tipagem estrita.
- S01F-004 (timeout de `editor()` no RPC) adiado: exige mudar o contrato publico de extensoes.
- Observados O1 a O7 nao alterados (contrato ou decisao do dono).
- Testes de propriedade, CHANGELOG e docs listados mas nao escritos (arquivos fora da unidade ou sem dependencia declarada).
- Nao houve commit, nem subagente, nem comando git de escrita.

## Integração pelo orquestrador (2026-12-03)

- `confirmed` não booleano: o tipo do fio já era `confirmed: boolean` (`rpc-types.ts:530`,
  `docs/rpc-extension-ui.md`), então recusar outro valor é validação na fronteira, não mudança de contrato.
- Os tipos de `RpcClient` saíram de `rpc-client.ts`, mas a superfície pública (`src/index.ts`, `src/modes/index.ts`,
  `src/rpc-entry.ts`) é a mesma de HEAD (`export-surface.py`).
- CHANGELOG aplicado (5 linhas em Fixed, 1 em Changed); docs: limite de 128 Mi em `docs/rpc.md`, só `confirmed: true`
  aprova em `docs/rpc-extension-ui.md`; `control_response` não aparece em nenhum doc.
- Testes conferidos: nenhuma asserção removida sem equivalente (as de `rewind-files.test.ts` viraram exceções do
  helper `readSessionEntries`).
