# Revisão 02b — coding-agent Extensions EXT28 (`devin`, `git-checkpoint`, `model-identity`)

- **Unidade / Lane**: U02 — `EXT28` (`packages/coding-agent/src/extensions/{devin,git-checkpoint,model-identity}` + testes correspondentes)
- **Data**: 2026-12-04
- **Prefixo de achados**: `U02-EXT28`
- **Escopo**:
  - `packages/coding-agent/src/extensions/devin/**` (42 arquivos `.ts` + `LICENSE`)
  - `packages/coding-agent/test/extensions/devin/**` (22 arquivos `.ts` incluindo `hardening.test.ts` novo + 3 fixtures `.json`)
  - `packages/coding-agent/src/extensions/git-checkpoint/**` (6 arquivos `.ts`)
  - `packages/coding-agent/test/extensions/git-checkpoint/**` (9 arquivos `.ts`)
  - `packages/coding-agent/src/extensions/model-identity/**` (1 arquivo `.ts`)
  - `packages/coding-agent/test/extensions/model-identity/**` (1 arquivo `.ts`)
- **Regra do dono (2026-12-02) + exceção autorizada no prompt**: nenhum `tsc`, `npm run check`, `npm run build` ou `structure.py` foi rodado; apenas `biome check --write` nos diretórios da lane e a única execução autorizada de `vitest` sobre `test/extensions/git-checkpoint/hardening.test.ts` (antes: `1 failed | 13 passed`; depois: `15 passed (15)`).

## Inventário

| Arquivo (`packages/coding-agent/`) | Linhas | Lido por inteiro | Achados |
| --- | ---: | :---: | --- |
| `src/extensions/devin/LICENSE` | 22 | sim | — |
| `src/extensions/devin/auth/cli.ts` | 80 | sim | — |
| `src/extensions/devin/auth/credentials.ts` | 83 | sim | tipagem estrita |
| `src/extensions/devin/auth/desktop-auth.ts` | 78 | sim | — |
| `src/extensions/devin/auth/host.ts` | 55 | sim | — |
| `src/extensions/devin/auth/identity.ts` | 53 | sim | — |
| `src/extensions/devin/auth/jwt.ts` | 153 | sim | U02-EXT28-010, S02R6-2 (herdado), tipagem estrita |
| `src/extensions/devin/auth/login/exchange.ts` | 52 | sim | — |
| `src/extensions/devin/auth/login/flow.ts` | 91 | sim | — |
| `src/extensions/devin/auth/login/loopback.ts` | 77 | sim | — |
| `src/extensions/devin/auth/login/pkce.ts` | 27 | sim | — |
| `src/extensions/devin/auth/login/session.ts` | 39 | sim | — |
| `src/extensions/devin/auth/net.ts` | 64 | sim | U02-EXT28-009 |
| `src/extensions/devin/catalog/cache.ts` | 125 | sim | — |
| `src/extensions/devin/catalog/effort.ts` | 22 | sim | tipagem estrita |
| `src/extensions/devin/catalog/enrich.ts` | 47 | sim | U02-EXT28-011, tipagem estrita |
| `src/extensions/devin/catalog/levels.ts` | 260 | sim | — |
| `src/extensions/devin/catalog/models.ts` | 297 | sim | tipagem estrita |
| `src/extensions/devin/catalog/rpc.ts` | 177 | sim | U02-EXT28-011, tipagem estrita |
| `src/extensions/devin/catalog/slug.ts` | 14 | sim | — |
| `src/extensions/devin/commands.ts` | 105 | sim | — |
| `src/extensions/devin/constants.ts` | 4 | sim | — |
| `src/extensions/devin/context/context-map.ts` | 109 | sim | tipagem estrita |
| `src/extensions/devin/context/thinking.ts` | 39 | sim | U02-EXT28-011, tipagem estrita |
| `src/extensions/devin/errors/classify.ts` | 60 | sim | tipagem estrita |
| `src/extensions/devin/errors/describe.ts` | 86 | sim | tipagem estrita |
| `src/extensions/devin/errors/failure.ts` | 37 | sim | — |
| `src/extensions/devin/errors/parse.ts` | 57 | sim | tipagem estrita |
| `src/extensions/devin/errors/redact.ts` | 8 | sim | — |
| `src/extensions/devin/errors/stale-jwt.ts` | 7 | sim | — |
| `src/extensions/devin/index.ts` | 14 | sim | — |
| `src/extensions/devin/provider.ts` | 172 | sim | — |
| `src/extensions/devin/transport/authed.ts` | 24 | sim | — |
| `src/extensions/devin/transport/bounded-body.ts` | 38 | sim | — |
| `src/extensions/devin/transport/chat-call.ts` | 253 | sim | U02-EXT28-008, tipagem estrita |
| `src/extensions/devin/transport/unary.ts` | 34 | sim | — |
| `src/extensions/devin/wire/assistant.ts` | 272 | sim | S02R2-8 (herdado), tipagem estrita |
| `src/extensions/devin/wire/decode.ts` | 185 | sim | tipagem estrita |
| `src/extensions/devin/wire/frames.ts` | 57 | sim | tipagem estrita |
| `src/extensions/devin/wire/proto.ts` | 116 | sim | tipagem estrita |
| `src/extensions/devin/wire/request.ts` | 219 | sim | tipagem estrita |
| `src/extensions/devin/wire/stream.ts` | 82 | sim | tipagem estrita |
| `src/extensions/devin/wire/tool-args.ts` | 58 | sim | U02-EXT28-011, tipagem estrita |
| `src/extensions/git-checkpoint/bash-changes.ts` | 341 | sim | U02-EXT28-001, U02-EXT28-002, U02-EXT28-005, tipagem estrita |
| `src/extensions/git-checkpoint/checkpoints.ts` | 542 | sim | U02-EXT28-001, U02-EXT28-002, U02-EXT28-004, S02R2-11 (herdado), tipagem estrita |
| `src/extensions/git-checkpoint/index.ts` | 484 | sim | U02-EXT28-003, S02R0-006 (herdado), tipagem estrita |
| `src/extensions/git-checkpoint/manual-edits.ts` | 120 | sim | U02-EXT28-002, tipagem estrita |
| `src/extensions/git-checkpoint/redo.ts` | 172 | sim | U02-EXT28-003, U02-EXT28-007, tipagem estrita |
| `src/extensions/git-checkpoint/shadow.ts` | 462 | sim | U02-EXT28-004, U02-EXT28-006, tipagem estrita |
| `src/extensions/model-identity/index.ts` | 17 | sim | — |
| `test/extensions/devin/auth/auth.test.ts` | 266 | sim | tipagem estrita |
| `test/extensions/devin/auth/login.test.ts` | 327 | sim | tipagem estrita |
| `test/extensions/devin/catalog/catalog-rpc.test.ts` | 240 | sim | tipagem estrita |
| `test/extensions/devin/catalog/catalog-sources.test.ts` | 173 | sim | tipagem estrita |
| `test/extensions/devin/catalog/catalog.test.ts` | 189 | sim | tipagem estrita |
| `test/extensions/devin/catalog/fixtures/cli-catalog-2026-11-26.json` | 1 | sim | — |
| `test/extensions/devin/catalog/fixtures/rpc-models-2026-11-26.json` | 1 | sim | — |
| `test/extensions/devin/catalog/levels.test.ts` | 86 | sim | tipagem estrita |
| `test/extensions/devin/context/context-map.test.ts` | 114 | sim | tipagem estrita |
| `test/extensions/devin/devin-fixtures.ts` | 182 | sim | tipagem estrita |
| `test/extensions/devin/errors/errors.test.ts` | 245 | sim | tipagem estrita |
| `test/extensions/devin/extension.test.ts` | 346 | sim | tipagem estrita |
| `test/extensions/devin/fixtures/devin-core-contract.json` | 42 | sim | — |
| `test/extensions/devin/fuzz/decode.fuzz.test.ts` | 58 | sim | — |
| `test/extensions/devin/fuzz/frames.fuzz.test.ts` | 74 | sim | — |
| `test/extensions/devin/fuzz/parse.fuzz.test.ts` | 55 | sim | — |
| `test/extensions/devin/fuzz/proto.fuzz.test.ts` | 115 | sim | tipagem estrita |
| `test/extensions/devin/hardening.test.ts` | 379 | sim | novo (U02-EXT28-008..011 + fc) |
| `test/extensions/devin/transport/bounded-body.test.ts` | 45 | sim | — |
| `test/extensions/devin/transport/chat-call.test.ts` | 460 | sim | tipagem estrita |
| `test/extensions/devin/wire/assistant-tool-args.test.ts` | 93 | sim | S02R2-8 (herdado), tipagem estrita |
| `test/extensions/devin/wire/request.test.ts` | 102 | sim | tipagem estrita |
| `test/extensions/devin/wire/response.test.ts` | 266 | sim | tipagem estrita |
| `test/extensions/devin/wire/stream.test.ts` | 310 | sim | S02R6-2 (herdado), tipagem estrita |
| `test/extensions/devin/wire/wire.test.ts` | 239 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/bash-changes.test.ts` | 275 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/checkpoint-session-driver.ts` | 197 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/git-checkpoint-rewind-safety.test.ts` | 354 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/git-checkpoint.test.ts` | 665 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/hardening.test.ts` | 451 | sim | U02-EXT28-001..007, S02R0-006/S02R2-11 + fc |
| `test/extensions/git-checkpoint/redo.test.ts` | 187 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/rewind-summarize.test.ts` | 221 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/rewind/real-session.ts` | 226 | sim | tipagem estrita |
| `test/extensions/git-checkpoint/rewind/rewind-snapshots.test.ts` | 100 | sim | S02R0-006/S02R2-11 (herdados), tipagem estrita |
| `test/extensions/model-identity/model-identity.test.ts` | 110 | sim | tipagem estrita |

## Achados

| ID | Severidade | Arquivo | Descrição | Causa raiz e correção | Estado |
| --- | --- | --- | --- | --- | --- |
| U02-EXT28-001 | alta | `src/extensions/git-checkpoint/checkpoints.ts`, `src/extensions/git-checkpoint/bash-changes.ts` | Escape de `workTree` em entradas persistidas de `shellCreated` / `storedCheckpoints` / `removeShellCreated` e em `removalBlocker` / `isUnsafeCheckpointTarget` via caminhos relativos com `..`, barras invertidas, bytes de controle/NUL ou `.git`. | Caminhos lidos de entradas persistidas na sessão ou construídos por `path.relative` não passavam por confinamento léxico estrito antes de `unlinkSync`/`rmSync` ou `git clean`. Adicionados `isSafeWorkTreeRelPath` e `isOutsideBase`, recusando `..`, caminhos absolutos, separadores `\`, NUL/controles, segmento `.git` e resolução fora de `workTree` em `isUnsafeCheckpointTarget`, `removalBlocker`, `storedCheckpoints` e `removeShellCreated`. | corrigido |
| U02-EXT28-002 | baixa | `src/extensions/git-checkpoint/checkpoints.ts`, `src/extensions/git-checkpoint/bash-changes.ts`, `src/extensions/git-checkpoint/manual-edits.ts` | Falso positivo de travessia em nomes legítimos iniciados por `..` dentro do `workTree` (ex.: `..env`, `..hidden`). | `rel.startsWith("..")` bloqueava qualquer arquivo cujo nome começasse por `..` mesmo contido no `workTree`. Trocado para checagem por segmento (`rel === ".."` ou `rel.startsWith("../")` / `rel.startsWith("..\\")` e `segments.includes("..")`). | corrigido |
| U02-EXT28-003 | media | `src/extensions/git-checkpoint/index.ts`, `src/extensions/git-checkpoint/redo.ts` | `/rewind` no modo somente conversa (`choice === "conversation"`) mantinha `shellCreated` intactos no disco, mas passava `cp.shellCreated` para `redo.capture(...)`, fazendo um `/redo` subsequente sobrescrever ou apagar edições feitas após o `/rewind` em arquivos que nunca haviam sido revertidos. | `executeRewind` capturava `cp.shellCreated` incondicionalmente antes de verificar se o modo escolhido tocava nos arquivos. Corrigido passando `choice === "conversation" ? [] : cp.shellCreated` para `redo.capture(...)`. | corrigido |
| U02-EXT28-004 | media | `src/extensions/git-checkpoint/checkpoints.ts`, `src/extensions/git-checkpoint/shadow.ts` | `keepManualEdits` descartava silenciosamente falhas de `git checkout` ao reaplicar edições manuais após `/rewind`, e `ShadowRepo.indexDirectly` usava `statSync`, seguindo symlinks para fora do `workTree` e indexando hard links (`nlink > 1`). | `keepManualEdits` ignorava o código de saída do `git` e `indexDirectly` não inspecionava o próprio dentry. `keepManualEdits` passou a verificar `res.code !== 0` e emitir aviso via `onUnsafeWarning`; `indexDirectly` foi trocado para `lstatSync` (`!st.isFile() \|\| st.nlink > 1` -> `skipped.push`). | corrigido |
| U02-EXT28-005 | media | `src/extensions/git-checkpoint/bash-changes.ts` | `statusPaths` consumia `tokens[++i]` incondicionalmente em registros `"2"` (rename/copy) mesmo quando `afterFields(..., 9)` retornava `undefined` por truncamento/malformação, desalinhando o registro seguinte; `hashDirty` descartava um lote inteiro de até 200 arquivos se um único arquivo desaparecesse durante `git hash-object`. | Em `case "2":`, `i++` executava antes de validar `entry !== undefined`, e `hashDirty` abortava no primeiro `res.code !== 0` em lote. Corrigido avançando `i++` somente quando `entry !== undefined` e adicionando fallback por arquivo em `hashDirty` quando o lote falha. | corrigido |
| U02-EXT28-006 | baixa | `src/extensions/git-checkpoint/shadow.ts` | `pruneCheckpointRepos` usava `statSync` nas entradas da raiz de cache de checkpoints, seguindo symlinks para diretórios externos. | `statSync` segue symlinks antes de checar `isDirectory()`. Trocado para `lstatSync` ignorando symlinks e não-diretórios. | corrigido |
| U02-EXT28-007 | alta | `src/extensions/git-checkpoint/redo.ts` | `RedoStore.restoreFiles` executava `git checkout -f` e remoção de arquivos sem passar por `partitionSafeCheckpointFiles`, permitindo que um symlink ou hard link criado após `/rewind` levasse `/redo` a escrever fora do `workTree` ou mutar inodes externos com `nlink > 1`. | `restoreFiles` reutilizava os caminhos gravados na captura sem revalidar o estado atual do filesystem no momento do `/redo`. Corrigido filtrando `this.entry.files` com `partitionSafeCheckpointFiles(this.shadow.workTree, ...)` (com `onUnsafeWarning`) antes do `checkout` e da limpeza. | corrigido |
| U02-EXT28-008 | alta | `src/extensions/devin/transport/chat-call.ts` | (1) `chatOnce` chamava `reader.releaseLock()` no `finally` enquanto `reader.read()` ainda estava pendente após timeout de `readWithTimeout`, lançando `TypeError` que mascarava o erro de timeout e deixando `resp.body` travado (`resp.body.cancel()` também falhava, vazando o stream/socket); (2) `readWithTimeout` ignorava `args.signal`, atrasando cancelamento em até `idleTimeoutMs` (120 s) durante leitura pendente; (3) `sessionCache` em nível de módulo crescia sem limite entre chaves de API distintas. | `ReadableStreamDefaultReader.releaseLock()` falha pela especificação WHATWG quando há `read()` pendente; `readWithTimeout` só corria contra `setTimeout`; `sessionCache` era um `Map` sem teto. Corrigido executando `await reader.cancel().catch(() => {})` antes de `reader.releaseLock()`, integrando `args.signal` com rejeição imediata e remoção de listener em `readWithTimeout`, e limitando `sessionCache` a `SESSION_CACHE_LIMIT = 64` com evicção LRU. | corrigido |
| U02-EXT28-009 | media | `src/extensions/devin/auth/net.ts` | `fetchWithRetry` aguardava `setTimeout` não abortável durante o backoff de retry (400–2000 ms), atrasando o aborto pelo usuário e mantendo timers pendentes. | `await new Promise((r) => setTimeout(r, delay))` não escutava `init.signal`. Substituído por `abortableSleep(delay, init.signal)`, que cancela `clearTimeout`, remove o listener `abort` e rejeita imediatamente com `signal.reason`. | corrigido |
| U02-EXT28-010 | baixa | `src/extensions/devin/auth/jwt.ts` | `clearCachedUserJwt(apiKey, host)` retornava cedo sem limpar `inFlight.get(target)` quando `cache?.key !== target`, e chamava `inFlight.clear()` quando `cache?.key === target`, derrubando mints concorrentes de outros tenants/hosts. | Condicional `if (cache?.key !== target) return;` acoplava limpeza de `inFlight` ao estado de `cache` global único e usava `.clear()` global no mapa `inFlight`. Corrigido isolando a limpeza por `target = cacheKey(apiKey, host)` (`if (cache?.key === target) cache = null` + `inFlight.delete(target)` + `pending.controller.abort()` se `waiters === 0`), limpando tudo apenas quando chamado sem argumentos. | corrigido |
| U02-EXT28-011 | baixa | `src/extensions/devin/wire/tool-args.ts`, `src/extensions/devin/context/thinking.ts`, `src/extensions/devin/catalog/rpc.ts`, `src/extensions/devin/catalog/enrich.ts` | (1) `parsePartialToolArguments` devolvia arrays JSON como `JsonObject` (`typeof [] === "object"`); (2) `packThinkingSignature` retornava `signature` sem prefixo quando `signatureType === signatureTypeOf(signature)` mesmo que `signature` contivesse `\u001f` (`TYPE_SEPARATOR`), corrompendo `unpackThinkingSignature`; (3) `decodePrice` assumia `0` quando o campo protobuf `#2` vinha ausente e aceitava `NaN`/`Infinity`/valores negativos (e `enrichVariant` aceitava `Infinity`/negativos como truthy). | Falta de `!Array.isArray(value)` em `asObject`; curto-circuito sem checar `!signature.includes(TYPE_SEPARATOR)`; fallback `price ?? 0` e ausência de guarda `Number.isFinite`. Corrigido rejeitando arrays em `asObject`, prefixando sempre que `signature.includes(TYPE_SEPARATOR)`, e exigindo `Number.isFinite(price) && price >= 0` em `decodePrice` e `price > 0 && Number.isFinite(price)` em `enrichVariant`. | corrigido |

## TDD

Exceção autorizada no prompt para `test/extensions/git-checkpoint/hardening.test.ts`: executado antes da correção final (`1 failed | 13 passed`, falha em `U02-EXT28-005` onde um registro `"2"` malformado consumia o token seguinte) e após a correção (`15 passed (15)`). Para `test/extensions/devin/hardening.test.ts` (não executado por força da regra do dono), registra-se a falha esperada sem a correção:

| ID | Arquivo de teste | Caso de teste | Falha observada / esperada sem a correção |
| --- | --- | --- | --- |
| U02-EXT28-001 | `test/extensions/git-checkpoint/hardening.test.ts` | `U02-EXT28-001: isUnsafeCheckpointTarget, removalBlocker, storedCheckpoints and removeShellCreated reject path traversal` | `storedCheckpoints` aceitaria `../outside.txt` em `shellCreated` e `removeShellCreated` apagaria arquivo fora do `workTree`; `isUnsafeCheckpointTarget` aceitaria `.git/config` ou controle/barra invertida. |
| U02-EXT28-002 | `test/extensions/git-checkpoint/hardening.test.ts` | `U02-EXT28-002: legitimate ..-prefixed filenames (such as ..env) are not rejected as path traversal` | `isUnsafeCheckpointTarget(workTree, "..env")` retornaria `true` e `collectManualEdits` ignoraria `..env` por `rel.startsWith("..")`. |
| U02-EXT28-003 | `test/extensions/git-checkpoint/hardening.test.ts` | `U02-EXT28-003: conversation-only /rewind does not snapshot shellCreated files into /redo` | `redo.capture` gravaria `created.txt` no snapshot de `/redo` após `/rewind` somente-conversa e um `/redo` posterior reverteria edições posteriores em `created.txt`. |
| U02-EXT28-004 | `test/extensions/git-checkpoint/hardening.test.ts` | `U02-EXT28-004: keepManualEdits warns when git checkout fails while reapplying manual edits` | `warnings` ficaria vazio (`[]`) quando `git checkout` falhasse ao reaplicar edições manuais; `indexDirectly` indexaria symlinks e hard links (`nlink > 1`). |
| U02-EXT28-005 | `test/extensions/git-checkpoint/hardening.test.ts` | `U02-EXT28-005: statusPaths ignores truncated/malformed porcelain v2 records and hashDirty falls back per file` | **Observado em `vitest` antes do fix**: `expected ['orig.txt', 'ok.txt']` falhou porque `case "2"` malformado consumiu `1 ... ok.txt` como `origPath`; `hashDirty` perderia hashes de arquivos válidos quando outro caminho do lote desaparecesse. **Pós-fix**: `15 passed (15)`. |
| U02-EXT28-006 | `test/extensions/git-checkpoint/hardening.test.ts` | `U02-EXT28-006: pruneCheckpointRepos does not follow symlinks outside the root` | `pruneCheckpointRepos` seguiria symlink na raiz de cache via `statSync` e removeria diretório externo antigo. |
| U02-EXT28-007 | `test/extensions/git-checkpoint/hardening.test.ts` | `U02-EXT28-007: /redo skips paths replaced with symlinks or hard links after /rewind` | `/redo` sobrescreveria o alvo externo de um symlink ou o inode compartilhado de um hard link (`nlink > 1`) criado após `/rewind`. |
| U02-EXT28-008 | `test/extensions/devin/hardening.test.ts` | `cancels the response stream when idle timeout fires while reader.read() is pending`, `aborts immediately during an in-flight body read...`, `caps the in-memory session cache with LRU eviction` | No timeout com `reader.read()` pendente, `reader.releaseLock()` lançaria `TypeError` e `streamCancelled` permaneceria `false`; o abort levaria até `idleTimeoutMs` em vez de `< 200 ms`; `sessionCache` reteria todas as 70 chaves sem evicção da mais antiga (`key-0`). |
| U02-EXT28-009 | `test/extensions/devin/hardening.test.ts` | `aborts immediately during retry backoff without waiting for the sleep timer` | `fetchWithRetry` aguardaria os 400+ ms completos do `setTimeout` antes de rejeitar após `controller.abort()`. |
| U02-EXT28-010 | `test/extensions/devin/hardening.test.ts` | `evicts only the targeted key+host without wiping other tenants' cached or in-flight JWTs` | `clearCachedUserJwt("cog_tenant_a", ...)` sem cache populado deixaria `inFlight` de `tenant_a` preso, ou com cache populado chamaria `inFlight.clear()` derrubando o mint concorrente de `tenant_b`. |
| U02-EXT28-011 | `test/extensions/devin/hardening.test.ts` | `parsePartialToolArguments returns {} for arrays...`, `ignores missing, negative and non-finite RPC prices...`, `property: packThinkingSignature and unpackThinkingSignature round-trip signatures containing U+001F` | `parsePartialToolArguments("[1, 2]")` retornaria `[1, 2]` em vez de `{}`; `decodeModelConfigs` emitiria `input: 0` para preço ausente e `NaN`/`-5`/`Infinity` para floats inválidos; `unpackThinkingSignature(packThinkingSignature("a\u001fb", "reasoning"))` truncaria `signature` em `"b"` com `signatureType: "a"`. |

## Estrutura

- **Antes**: 0 violações (49 arquivos `.ts` + `LICENSE` em `src/extensions/{devin,git-checkpoint,model-identity}`; 31 arquivos `.ts` + 3 fixtures `.json` em `test/extensions/{devin,git-checkpoint,model-identity}`; máx. 618 linhas/arquivo em `test/extensions/git-checkpoint/git-checkpoint.test.ts`; máx. 7 arquivos diretos/dir em `src/extensions/devin/auth`, `src/extensions/devin/catalog`, `src/extensions/devin/wire` e `test/extensions/git-checkpoint`).
- **Depois**: 0 violações (49 arquivos `.ts` + `LICENSE` em `src`; 32 arquivos `.ts` + 3 fixtures `.json` em `test`, com `test/extensions/devin/hardening.test.ts` elevando `test/extensions/devin` de 2 para 3 arquivos `.ts` diretos; máx. 665 linhas/arquivo em `test/extensions/git-checkpoint/git-checkpoint.test.ts` `<= 800`; máx. 7 arquivos `.ts` diretos/dir preservado em todos os diretórios).
- **Integridade de caminhos (`check-path-fragments.py`)**: `0 path fragments named something at a base tree and name nothing now`.

## Mapa de renomeações

Nenhuma renomeação ou movimentação de arquivos foi necessária.

## Tipagem estrita (ADR-0037)

- **Scan estático (`any`, `as any`, `as never`, `@ts-ignore`, `@ts-expect-error`, `!`, inline `import()`, imports relativos `.js`)**: **0 ocorrências** em todos os 81 arquivos `.ts` de produção e teste da célula `EXT28`.
- **Decisões de `exactOptionalPropertyTypes` e `noUncheckedIndexedAccess` por grupo de arquivos**:
  - `src/extensions/git-checkpoint/{bash-changes,checkpoints,index,manual-edits,redo,shadow}.ts`: remoção de non-null assertions (`!`), estreitamento explícito de `tokens[i]`, `lines[i]`, `parts[0..2]` e capturas de regex, spreads condicionais `...(x !== undefined ? { x } : {})` para propriedades opcionais (`onUnsafeWarning`, `customInstructions`, `beforePromptTree`, `afterTurnTree`, `turnBaseline`), e retorno discriminado em `RedoStore`.
  - `test/extensions/git-checkpoint/**` (9 arquivos): substituição de `arr[0]!` / `calls[0]!` por helpers `at()`/`defined()` ou guardas explícitas; uso de optional chaining `opt0?.startsWith(...)` conforme regra `useOptionalChain` do Biome.
  - `test/extensions/model-identity/model-identity.test.ts`: removido cast redundante `as unknown as BeforeAgentStartEvent`, construindo o evento tipado diretamente.
  - `src/extensions/devin/auth/{credentials,jwt}.ts`: estreitamento de `parts[1]` na decodificação de payload JWT (`if (!payloadPart) return undefined`), guarda de `firstKey` em `inFlight`, e spreads condicionais para `orgId`/`userEmail` em `credentials.ts`.
  - `src/extensions/devin/catalog/{effort,enrich,models,rpc}.ts`: estreitamento de `match[1]`/`match[2]` em `splitEffortSuffix`, spreads condicionais para `cost`/`contextWindow`/`maxTokens`/`thinking` em `models.ts` e `enrich.ts`, e verificação explícita de `bytes[offset]` e `View` em `rpc.ts`.
  - `src/extensions/devin/context/{context-map,thinking}.ts` e `errors/{classify,describe,parse}.ts`: estreitamento de indexações de blocos/mensagens, capturas de regex em `parseCost`/`parseRetryAfter` e spreads condicionais nos descritores de erro.
  - `src/extensions/devin/transport/chat-call.ts` e `wire/{assistant,decode,frames,proto,request,stream,tool-args}.ts`: eliminação de todos os `!` e leituras `buf[offset]` não verificadas no decodificador protobuf/Connect (`proto.ts`, `frames.ts`, `decode.ts`), estreitamento de `content[idx]` em `assistant.ts`, spreads condicionais para `signal`/`sessionId`/`thinkingSignature`/`argumentsError`, e `lruFirstKey` sem asserção em `chat-call.ts`.
  - `test/extensions/devin/**` (17 arquivos `.ts` editados/criados): substituição de acessos indexados `events[0].foo` e `calls[0][1]` por helpers `at(arr, idx)` / estreitamento explícito compatível com `noUncheckedIndexedAccess`, e spreads condicionais em fixtures (`devin-fixtures.ts`).
- **Contagem de erros `tsc`**: não medida (OWNER RULE — proibido rodar `tsc`).

## Testes

- **Novo arquivo de teste criado (1)**:
  - `test/extensions/devin/hardening.test.ts` (379 linhas: regressões `U02-EXT28-008..011` + 3 suítes de propriedade `fast-check`).
- **Arquivo de teste existente expandido e verificado (1)**:
  - `test/extensions/git-checkpoint/hardening.test.ts` (451 linhas: regressões herdados `S02R0-006`/`S02R2-11`, regressões `U02-EXT28-001..007` e 5 propriedades `fast-check`; verificado via exceção única autorizada: `15 passed (15)`).
- **Formatação e lint estático**: `biome check --write` executado sobre todos os 81 arquivos `.ts` da lane (`Checked 81 files in 739ms. No fixes applied.`, 0 erros, 0 avisos, 0 infos).

## Achados herdados

| ID | Origem | Arquivo | Reavaliação | Evidência |
| --- | --- | --- | --- | --- |
| `S02R2-8` | `docs/audits/plano-remediacao-2026-11-27.md` | `src/extensions/devin/wire/assistant.ts:98-103` | corrigido de fato | `closeTool` valida o JSON acumulado via `parseToolCallArguments(partialJson)` e preenche `argumentsError` quando truncado ou não-objeto, coberto por `test/extensions/devin/wire/assistant-tool-args.test.ts`. |
| `S02R0-006` | `docs/audits/plano-remediacao-2026-11-27.md` | `src/extensions/git-checkpoint/index.ts:288-294, 463-478` | corrigido de fato | `message_start` grava checkpoint intermediário para prompts enfileirados/steering no meio do turno (`pendingPrompt !== undefined && turnSnap !== undefined`), e `session_before_fork` restaura o baseline; coberto por `test/extensions/git-checkpoint/rewind/rewind-snapshots.test.ts` e `test/extensions/git-checkpoint/hardening.test.ts:35-96`. |
| `S02R2-11` | `docs/audits/plano-remediacao-2026-11-27.md` | `src/extensions/git-checkpoint/checkpoints.ts:88-130` | corrigido de fato | `firstAdditions` usa `--format=%H %ct %s%x01` com `--name-status -z`, ancorando cabeçalhos por `\x01` e tratando commits raiz vazios (`!raw.startsWith("\n")`), evitando confundir nomes de arquivo iniciados por `\x01` com cabeçalhos; coberto por `test/extensions/git-checkpoint/hardening.test.ts:98-118`. |
| `S02R6-2` | `docs/audits/plano-remediacao-2026-11-27.md` | `src/extensions/devin/auth/jwt.ts:66-134` | corrigido de fato | `InFlightMint` contabiliza `waiters` e só aborta o `AbortController` compartilhado quando o último waiter desiste (`entry.waiters === 0`), preservando callers concorrentes; coberto por `test/extensions/devin/wire/stream.test.ts:247-309`. |

## Ripples fora do escopo

Nenhum. Todas as assinaturas públicas exportadas por `devin`, `git-checkpoint` e `model-identity` foram preservadas (confirmado via `rg` em `packages/coding-agent`).

## Candidatos a teste de propriedade

Implementados nesta lane com `fast-check`:
- `statusPaths`, `firstAdditions`, `parseNumstatSummary`, `isUnsafeCheckpointTarget`, `sessionSlug` e `cwdSlug` (`test/extensions/git-checkpoint/hardening.test.ts`)
- `packThinkingSignature` / `unpackThinkingSignature` (incluindo `U+001F`), `parsePartialToolArguments`, `splitEffortSuffix`, `validateApiHost`, `redactSecrets` e `parseCost` (`test/extensions/devin/hardening.test.ts`)
- Fuzzers existentes revisados e mantidos em `test/extensions/devin/fuzz/{decode,frames,parse,proto}.fuzz.test.ts`

Candidatos remanescentes para rodadas futuras (não bloqueantes):
- Sequências aleatórias de operações intercaladas `snapshot` -> `/rewind` (todos os 4 modos) -> edição manual -> `/redo` sobre árvores sintéticas com renomeações e deleções em `git-checkpoint`.
- Streaming Connect multiframe fragmentado em limites arbitrários de bytes combinando frames comprimidos/erro/trailers em `devin/wire/frames.ts` + `stream.ts`.

## O que não foi feito e por quê

- Execução da suíte completa de testes (`vitest` fora da exceção única autorizada para `test/extensions/git-checkpoint/hardening.test.ts`), verificação de tipos (`tsc --noEmit`), `npm run check`, `npm run build`, cobertura e `structure.py` não foram rodados por determinação explícita da regra do dono (2026-12-02) no contrato da lane — serão executados na onda centralizada de verificação.

## Diário

- 2026-12-04: Leitura integral do brief, partição (`EXT28`), contrato de lane, `AGENTS.md`, `docs/ADR.md` (ADRs 0034..0039), modelo `01b-coding-agent-core-rest-a.md` e reavaliação dos 4 achados herdados (`S02R2-8`, `S02R0-006`, `S02R2-11`, `S02R6-2` — todos confirmados `corrigido de fato`).
- 2026-12-04: Retomada pelo CHECKPOINT RULE após interrupção de cota; leitura integral dos 85 arquivos da célula (`model-identity`, `git-checkpoint`, `devin` + todos os testes e fixtures) e inspeção do `git diff` parcial em `git-checkpoint`.
- 2026-12-04: Lote `git-checkpoint` + `model-identity` (`U02-EXT28-001..007` + tipagem estrita ADR-0037): reproduzida a falha em `test/extensions/git-checkpoint/hardening.test.ts` (`1 failed | 13 passed`), corrigidos `bash-changes.ts`, `checkpoints.ts`, `index.ts`, `manual-edits.ts`, `redo.ts`, `shadow.ts` e os 10 arquivos de teste de `git-checkpoint`/`model-identity`, e reexecutado o único teste autorizado (`15 passed (15)`).
- 2026-12-04: Lote `devin` (`U02-EXT28-008..011` + tipagem estrita ADR-0037): corrigidos 20 arquivos em `src/extensions/devin/**`, atualizados 16 arquivos de teste existentes em `test/extensions/devin/**` e criado `test/extensions/devin/hardening.test.ts` (379 linhas, regressões + propriedades `fast-check`).
- 2026-12-04: Verificação estática completa: `biome check --write` limpo nos 81 arquivos `.ts` (0 erros/avisos/infos), `check-path-fragments.py` com 0 fragmentos quebrados, 0 construções proibidas por ADR-0037, limites estruturais respeitados (máx. 665 linhas/arquivo, máx. 7 arquivos `.ts` diretos/diretório), `CHANGELOG.md` e relatório `02b-extensions-ext28.md` finalizados.
