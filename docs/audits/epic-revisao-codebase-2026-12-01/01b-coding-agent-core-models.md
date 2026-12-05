# 01b — `packages/coding-agent`: `core/{models,providers,auth,mcp}` (`U01-MOD`)

- **Lane**: CORE-MOD (`U01-MOD`)
- **Escopo**: `packages/coding-agent/src/core/{models,providers,auth,mcp}/**` e `packages/coding-agent/test/core/{models,providers,auth,mcp}/**`
- **Base de referência**: checkpoint `a33b036f3` + merge de `origin/main` (resoluções staged preservadas; sem `git add`/`commit`/`stash`)
- **Regra do dono (2026-12-02)**: apenas escrita de código, testes, formatação via Biome e relatório; execução de testes, `tsc`, build, cobertura e `structure.py` delegada à rodada final do orquestrador.

## Inventário

| arquivo | linhas | lido | achados |
|---|---:|:---:|---|
| `src/core/auth/auth-guidance.ts` | 26 | sim | — |
| `src/core/auth/auth-storage.ts` | 772 | sim | `U01-MOD-001`, `U01-MOD-002`, `U01-MOD-004`, `U01-MOD-005` |
| `src/core/auth/credential-pin.ts` | 36 | sim | — |
| `src/core/auth/resolve-config-value.ts` | 300 | sim | `U01-MOD-006` |
| `src/core/auth/runtime-credentials.ts` | 72 | sim | — |
| `src/core/mcp/auth-crypto.ts` | 116 | sim | `U01-MOD-009` |
| `src/core/mcp/catalog-cache.ts` | 123 | sim | `U01-MOD-007` |
| `src/core/mcp/mcp-servers.ts` | 231 | sim | `U01-MOD-008` |
| `src/core/models/model-config.ts` | 220 | sim | `U01-MOD-014` |
| `src/core/models/model-registry.ts` | 251 | sim | ADR-0037 (`exactOptionalPropertyTypes`) |
| `src/core/models/model-resolver.ts` | 716 | sim | ADR-0037 (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) |
| `src/core/models/model-runtime.ts` | 609 | sim | divisão ADR-0035 / ADR-0038 (`1188 -> 609`), `S01B1-003` |
| `src/core/models/models-store.ts` | 179 | sim | `U01-MOD-003`, `U01-MOD-013` |
| `src/core/models/runtime/availability-tracker.ts` | 198 | sim | novo colaborador de `ModelRuntime` |
| `src/core/models/runtime/credential-operation-queue.ts` | 30 | sim | novo colaborador de `ModelRuntime` |
| `src/core/models/runtime/provider-catalog.ts` | 224 | sim | novo colaborador de `ModelRuntime` |
| `src/core/models/runtime/provider-slots.ts` | 68 | sim | novo colaborador de `ModelRuntime` |
| `src/core/models/runtime/request-preparation.ts` | 412 | sim | novo colaborador de `ModelRuntime` |
| `src/core/models/runtime/virtual-model-registry.ts` | 43 | sim | novo colaborador de `ModelRuntime` |
| `src/core/models/thinking-levels.ts` | 12 | sim | — |
| `src/core/models/virtual-models.ts` | 246 | sim | ADR-0037 (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) |
| `src/core/providers/client-identity.ts` | 14 | sim | — |
| `src/core/providers/nycode-ai-schemas.ts` | 40 | sim | — |
| `src/core/providers/preferred-providers.ts` | 27 | sim | — |
| `src/core/providers/provider-composer.ts` | 523 | sim | `U01-MOD-012`, divisão ADR-0035 (`766 -> 523`) |
| `src/core/providers/provider-matching.ts` | 11 | sim | — |
| `src/core/providers/provider-model-layers.ts` | 319 | sim | novo colaborador de `provider-composer.ts` (`U01-MOD-012`) |
| `src/core/providers/radius/radius-mcp.ts` | 57 | sim | `U01-MOD-010` |
| `src/core/providers/radius/radius.ts` | 16 | sim | — |
| `src/core/providers/remote-catalog-provider.ts` | 334 | sim | `U01-MOD-011`, `S01F-002`, `S01F-003` |
| `test/core/auth/auth-storage-first-write-race.test.ts` | 44 | sim | teste de `U01-MOD-002` |
| `test/core/auth/auth-storage-parse-failures.test.ts` | 49 | sim | teste de `U01-MOD-001` |
| `test/core/auth/auth-storage.test.ts` | 744 | sim | testes de `U01-MOD-004`, `U01-MOD-005` |
| `test/core/auth/config-value-command-limits.test.ts` | 47 | sim | — |
| `test/core/auth/resolve-config-value.test.ts` | 146 | sim | — |
| `test/core/auth/runtime-credentials.test.ts` | 122 | sim | `U01-MOD-006` |
| `test/core/mcp/mcp-core.test.ts` | 140 | sim | novo teste (`U01-MOD-007`, `U01-MOD-008`, `U01-MOD-009`) |
| `test/core/models/default-network-traffic.test.ts` | 61 | sim | — |
| `test/core/models/model-catalog-protocol.test.ts` | 150 | sim | — |
| `test/core/models/model-registry/api-key-resolution.test.ts` | 625 | sim | — |
| `test/core/models/model-registry/base-url-and-merge.test.ts` | 636 | sim | ADR-0037 (`noUncheckedIndexedAccess`) |
| `test/core/models/model-registry/dynamic-providers.test.ts` | 427 | sim | remoção de `as any` + ADR-0037 |
| `test/core/models/model-registry/model-overrides.test.ts` | 467 | sim | — |
| `test/core/models/model-registry/model-registry-test-support.ts` | 102 | sim | — |
| `test/core/models/model-resolver/default-model-selection.test.ts` | 220 | sim | — |
| `test/core/models/model-resolver/model-resolver-test-support.ts` | 297 | sim | ADR-0037 (tupla fixa para `mockModels`) |
| `test/core/models/model-resolver/references-and-cli-models.test.ts` | 375 | sim | ADR-0037 (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) |
| `test/core/models/model-runtime/auth-options.test.ts` | 329 | sim | — |
| `test/core/models/model-runtime/classifiers.test.ts` | 122 | sim | — |
| `test/core/models/model-runtime/cloudflare-compat.test.ts` | 92 | sim | ADR-0037 (remoção de `!` e indexação segura) |
| `test/core/models/model-runtime/credential-sync.test.ts` | 390 | sim | ADR-0037 + teste de encapsulamento ADR-0038 |
| `test/core/models/model-runtime/extension-provider-lifecycle.test.ts` | 376 | sim | — |
| `test/core/models/model-runtime/images.test.ts` | 327 | sim | ADR-0037 (`noUncheckedIndexedAccess`) |
| `test/core/models/model-runtime/offline.test.ts` | 73 | sim | prova de `S01B1-003` |
| `test/core/models/models-example.test.ts` | 54 | sim | — |
| `test/core/models/models-store.test.ts` | 182 | sim | testes de `U01-MOD-003`, `U01-MOD-013` |
| `test/core/models/parsers-property.test.ts` | 87 | sim | novo: teste de `U01-MOD-014` + testes de propriedade `fast-check` |
| `test/core/models/virtual-models.test.ts` | 448 | sim | ADR-0037 (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) |
| `test/core/providers/preferred-providers.test.ts` | 35 | sim | — |
| `test/core/providers/provider-composer.test.ts` | 148 | sim | testes de `U01-MOD-012` |
| `test/core/providers/provider-matching.test.ts` | 35 | sim | — |
| `test/core/providers/radius/radius.test.ts` | 272 | sim | testes de `U01-MOD-010` |
| `test/core/providers/remote-catalog-provider.test.ts` | 520 | sim | testes de `U01-MOD-011`, `S01F-002`, `S01F-003` |

Total: 63 arquivos (30 em `src/`, 33 em `test/`), 100% lidos e auditados.

## Diário

- Início (execução anterior): relatório criado; corrigidos `U01-MOD-001` e `U01-MOD-002` em `src/core/auth/auth-storage.ts` com testes `auth-storage-parse-failures.test.ts` e `auth-storage-first-write-race.test.ts`; corrigido `U01-MOD-003` em `src/core/models/models-store.ts`; extraídos 4 colaboradores em `src/core/models/runtime/` (`availability-tracker.ts`, `credential-operation-queue.ts`, `provider-slots.ts`, `virtual-model-registry.ts`), ainda não conectados em `model-runtime.ts`.
- 2026-12-03 12:03: retomada da lane; estado reconstruído de `git status` e `git diff`.
- 2026-12-03 12:15: concluída leitura e revisão completa de `src/core/auth/**` (5 arquivos) e `test/core/auth/**` (6 arquivos). Corrigidos `U01-MOD-004`, `U01-MOD-005` e `U01-MOD-006`.
- 2026-12-03 12:22: concluída leitura e revisão completa de `src/core/mcp/**` (3 arquivos) e criado `test/core/mcp/mcp-core.test.ts`. Corrigidos `U01-MOD-007`, `U01-MOD-008` e `U01-MOD-009`.
- 2026-12-03 ~15:36Z: execução interrompida após commit do checkpoint `a33b036f3` (incluindo `U01-MOD-010` em `radius-mcp.ts` + testes RED de `U01-MOD-011` e `U01-MOD-012`); posteriormente `origin/main` foi mesclado ao worktree (15 arquivos no escopo receberam alterações de `main`, incluindo `#12164` em `model-runtime.ts`/`auth-storage.ts`, `#12340` em `resolve-config-value.ts`, `imageOutput` em `provider-composer.ts`, `migrateOpenRouterChatImageApi` em `remote-catalog-provider.ts` e `Validated<Mcp*ServerEntry>` em `mcp-servers.ts`).
- 2026-12-04 (retomada pós-checkpoint): reconstruído estado do disco com `git diff a33b036f3` e preservadas todas as alterações do merge de `origin/main`.
  - Concluída leitura e correção de `src/core/providers/**` e `test/core/providers/**`: fechados `U01-MOD-011` (`remote-catalog-provider.ts`) e `U01-MOD-012` (`provider-composer.ts` dividido com o novo `provider-model-layers.ts` para manter ambos `<= 800` linhas).
  - Concluída leitura e correção de `src/core/models/**`: fechados `U01-MOD-013` (`models-store.ts` + endurecimento `Object.create(null)` em `auth-storage.ts`), `U01-MOD-014` (`model-config.ts`), ADR-0037 em `model-registry.ts`, `virtual-models.ts` e `model-resolver.ts`.
  - Dividido `src/core/models/model-runtime.ts` (`1188 -> 609` linhas) conectando os 4 colaboradores existentes em `src/core/models/runtime/` e extraindo `provider-catalog.ts` (224 linhas) e `request-preparation.ts` (412 linhas), preservando classe única com campos privados `#` (ADR-0038) e a correção `#12164` de `main`.
  - Auditados todos os 26 arquivos restantes de `test/core/{models,providers}/**`, removidos o único `as any` (`dynamic-providers.test.ts`) e os `!` inseguros, adicionados testes de `U01-MOD-003`, `U01-MOD-013`, `U01-MOD-014`, encapsulamento ADR-0038 (`credential-sync.test.ts`) e propriedades `fast-check` (`parsers-property.test.ts`).
  - Executado `biome check --config-path "$ROOT/biome.json" --write` em todos os 63 arquivos (0 erros, 0 avisos) e verificados limites de linhas (`<= 800`, máximo 772) e arquivos por diretório (`<= 7`, máximo 7).

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| `U01-MOD-001` | high | `src/core/auth/auth-storage.ts:38-49,329,459` | `JSON.parse` em `ReadOnlyAuthStorage.load()` e `AuthStorage.parseStorageData()` propagava `SyntaxError.message` do V8, que cita trecho bruto do `auth.json` ao redor do token inválido (podendo vazar chaves de API ou tokens OAuth em erros/logs), e `parseStorageData` aceitava arrays/primitivos no topo. | `parseAuthObject` captura `SyntaxError` e lança `"Failed to read auth.json: not valid JSON"` sem citar o conteúdo, além de rejeitar topo não-objeto (`"Invalid auth.json: expected an object"`). | corrigido |
| `U01-MOD-002` | high | `src/core/auth/auth-storage.ts:136-145` | `FileAuthStorageBackend.ensureFileExists()` checava `existsSync` e gravava `"{}"` sem `flag: "wx"`; se outro processo criasse `auth.json` com credenciais nesse intervalo, `writeFileSync` truncava e apagava as credenciais antes de adquirir o lock. | Escrita exclusiva `{ flag: "wx", mode: AUTH_FILE_MODE }`, ignorando `EEXIST`. | corrigido |
| `U01-MOD-003` | medium | `src/core/models/models-store.ts:68-75` | `FileModelsStore.parse()` não tratava falha de `JSON.parse`: um `models-store.json` corrompido fazia falhar toda leitura e também `write()`/`delete()` (que chamam `parse` sob lock), impedindo auto-reparo do cache. | `try/catch` em `parse()` retorna mapa vazio (`emptyStoredModels()`) para que leituras degradem a cache vazio e a próxima escrita substitua o arquivo corrompido; teste adicionado em `models-store.test.ts`. | corrigido |
| `U01-MOD-004` | high | `src/core/auth/auth-storage.ts:540-625` | `selectPoolAccount` e `rotateOnQuotaError` gravavam o pin da conta selecionada apenas em `sessionPins` quando `activeSessionId` estava definido; no estado padrão (`activeSessionId === undefined`, ex.: modo print, SDK ou antes de `setSessionAffinity`), `setSessionPinHash` era no-op, fazendo `read()` perder a afinidade após expirar o cooldown da conta 0 e `rotateOnQuotaError` colocar novamente a conta 0 em cooldown em vez de rotacionar da conta 1 para a conta 2 num pool de 3 contas. | Mapa `defaultPins` usado por `getActivePinHash`/`setActivePinHash` quando `activeSessionId` é `undefined`, mantendo `getSessionPinHash` restrito a sessões explícitas. | corrigido |
| `U01-MOD-005` | medium | `src/core/auth/auth-storage.ts:74-110,330-355,630-725` | `AuthStorage` e `readStoredCredential` assumiam que qualquer entrada em `auth.json` era `Credential` ou `{ type: "pool", accounts: [...] }` válido (`entry.accounts[0]` lançava `TypeError` com `accounts: null` e `read`/`list` devolviam strings ou `type: undefined`); além disso, `AuthStorage.read` devolvia referência direta ao cache para OAuth, `{ ...credential, key: resolveConfigValue(...) }` deixava `"key": undefined` quando `$ENV` não resolvia e o mapa de topo herdava `Object.prototype`. | Validação unificada `asStoredAuthEntry` (preservando chaves brutas não relacionadas em escritas), `emptyAuthStorageData()` (`Object.create(null)`), `resolveStoredCredential` com `structuredClone` e `delete cloned.key` quando `undefined`. | corrigido |
| `U01-MOD-006` | low | `src/core/auth/resolve-config-value.ts:6,22,67` e `test/core/auth/runtime-credentials.test.ts:35-80` | Import `"child_process"` sem protocolo `node:`; indexação `parts[parts.length - 1]` / `match[0]` sob `noUncheckedIndexedAccess`; casts `as AbortSignal` e `!` desnecessários em `runtime-credentials.test.ts`. | Trocado por `"node:child_process"`, `parts.at(-1)` e `?.[0]`; tipado `Array<AbortSignal \| undefined>` e `respond?.()` no teste. | corrigido |
| `U01-MOD-007` | medium | `src/core/mcp/catalog-cache.ts:28-38,75-92` | `isTool` aceitava `inputSchema: null`, `inputSchema: []` e `name: ""`; `validEntries` não validava `updatedAt` nem `instructions` (aceitando números/objetos) e `readCachedCatalog` indexava `servers[entry.name]` sem `Object.hasOwn`; `configHash` não redigia valores escalares de chaves em `SECRET_KEYS` (`bearerToken`). | Validação estrita de objeto plano em `inputSchema`, `name.length > 0`, `updatedAt: string`, `instructions?: string`, `Object.create(null)` + `Object.hasOwn` e redação uniforme de `SECRET_KEYS` em `configHash`. | corrigido |
| `U01-MOD-008` | high | `src/core/mcp/mcp-servers.ts:60,152,175-178,205-228,245-260` | `getMcpToolExposure` fazia `overrides[toolName]` direto sobre nome de ferramenta vindo de servidor MCP não confiável: uma ferramenta chamada `"constructor"` ou `"toString"` retornava função de `Object.prototype` em vez de `McpExposure`; `resolveExposureAlias` sofria do mesmo lookup em `MCP_EXPOSURE_ALIASES`; `validateMcpServerConfig` aceitava `auth.provider` só com espaços e ignorava silenciosamente `auth` em servidor `stdio`; `McpServerRegistry.register`/`get` não clonavam `config`. | `Object.hasOwn` em `getMcpToolExposure` e `resolveExposureAlias`; rejeição de `auth.provider` vazio após `trim()` e de `auth` fora de HTTP; `mcp[next++] ?? name` sem cast; `structuredClone` em `register` e `get`. | corrigido |
| `U01-MOD-009` | medium | `src/core/mcp/auth-crypto.ts:81-98` | `createDecipheriv` rodava fora do `try/catch` e sem validar tamanho do IV (`IV_BYTES = 12`): um envelope adulterado com `ivBase64: ""` lançava `RangeError [ERR_CRYPTO_INVALID_IV]` cru do OpenSSL e IVs de outro tamanho passavam ao modo GHASH não canônico. | Decodificação do IV e checagem `iv.length !== IV_BYTES \|\| tag.length !== GCM_TAG_BYTES` movidas para dentro do `try/catch`, falhando fechado com a mensagem uniforme de decriptação. | corrigido |
| `U01-MOD-010` | high | `src/core/providers/radius/radius-mcp.ts:19-46` | `planRadiusMcpServerUpdate` consultava todas as entradas retornadas por `loadMcpConfig` (incluindo servidores de plugins não confiáveis) e ignorava `managedExclusive`: um plugin com a mesma URL do Radius MCP fazia copiar seus `headers`/`exposure`/`toolExposure` para o `~/.nycode/agent/mcp.json` global, e ambientes gerenciados recebiam escrita indevida. | Restringido o match a `isGlobalHttpEntry` (`server.source.scope === "global" && server.config.type === "http"`) e retorno antecipado `undefined` quando `managedExclusive` está ativo; testes em `radius.test.ts`. | corrigido |
| `U01-MOD-011` | medium | `src/core/providers/remote-catalog-provider.ts:52-109,138,243` | `isValidCatalogModel` aceitava `baseUrl` em branco, `contextWindow`/`maxTokens` `<= 0` ou não finitos, `cost` como array e `headers` como array ou com valores não-string, permitindo que entradas remotas malformadas sobrepusessem modelos built-in; além disso, `readCatalog` e o fluxo `404/501` passavam `etag: undefined` sob `exactOptionalPropertyTypes`. | `isValidCatalogModel` endurecido (`isPlainRecord`, `baseUrl.trim().length > 0`, `isPositiveFiniteNumber`, `isValidCost`, `isValidHeaders`) e spreads condicionais em `etag`; testes em `remote-catalog-provider.test.ts`. | corrigido |
| `U01-MOD-012` | medium | `src/core/providers/provider-composer.ts:246-350` e `src/core/providers/provider-model-layers.ts:62-319` | `provider-composer.ts` emitia propriedades opcionais explícitas como `undefined` (`headers`, `thinkingLevelMap`, `inputLimits`, `refreshModels`, `filterModels`, `resolveRequestHeaders`, etc.), propagava `headers` crus em `extensionModelFromDefinition`, fazia cast de `credential.env` em OAuth sem filtrar arrays/não-strings, acessava `config.modelOverrides[modelId]` sem `Object.hasOwn` e usava asserções `!`. | Extraído `provider-model-layers.ts` (319 linhas), omitidas propriedades opcionais `undefined` via spreads condicionais, desestruturado `headers` em `extensionModelFromDefinition`, criado `extractStringEnv` para `credential.env`, aplicado `Object.hasOwn` em `getModelOverride` e removidos todos os `!`. | corrigido |
| `U01-MOD-013` | medium | `src/core/models/models-store.ts:27-85,112-120` | `FileModelsStore.parse()` aceitava arrays JSON no topo (ex.: `[{"models":[...]}]`, lidos como chave `"0"`) e usava objeto com `Object.prototype`, fazendo `read("toString")` ou `read("constructor")` retornar métodos de protótipo e lançar `DataCloneError` em `structuredClone`. | `emptyStoredModels()` com `Object.create(null)`, rejeição de `Array.isArray(parsed)` e entradas array em `parse()`, e guarda `Object.hasOwn(data, provider)` em `read()`; teste adicionado em `models-store.test.ts`. | corrigido |
| `U01-MOD-014` | medium | `src/core/models/model-config.ts:183-193` | `ModelConfig.load()` propagava `error.message` do `JSON.parse` (`SyntaxError` do V8) ao falhar o parse de `models.json`, podendo citar na mensagem de erro valores literais de `apiKey` ou `headers` presentes ao redor do erro de sintaxe. | `SyntaxError` em `JSON.parse` convertido em `"not valid JSON"` (`Failed to parse models.json: not valid JSON\n\nFile: ${path}`) sem citar o conteúdo bruto do arquivo; teste adicionado em`parsers-property.test.ts`. | corrigido |

Contagem final: 14 achados (5 `high`, 8 `medium`, 1 `low`), 14 corrigidos, 0 abertos, 0 suspeitos.

## TDD

| id | arquivo de teste | nome do teste | falha esperada sem a correção |
|---|---|---|---|
| `U01-MOD-001` | `test/core/auth/auth-storage-parse-failures.test.ts` | `read-only storage reports invalid JSON without quoting the file` / `writable storage reports invalid JSON without quoting the file and leaves it unchanged` / `rejects %s as a top-level value` | `expect((error as Error).message).not.toContain("sk-secret")` falha com `SyntaxError` do V8 contendo `sk-secret`, e valores de topo como `[]`/`null` não rejeitam com `"Invalid auth.json: expected an object"`. |
| `U01-MOD-002` | `test/core/auth/auth-storage-first-write-race.test.ts` | `a file another process created after the existence check keeps its credentials` | `expect(seen).toBe(stored)` falha com `'{}'` porque `ensureFileExists` sobrescreve o arquivo recém-criado. |
| `U01-MOD-003` | `test/core/models/models-store.test.ts` | `recovers from corrupt JSON on disk and lets the next write self-repair` | `await store.read("one")` rejeita com `SyntaxError` em vez de retornar `undefined`, e `store.write(...)` também falha ao invocar `parse()`. |
| `U01-MOD-004` | `test/core/auth/auth-storage.test.ts` | `rotates across a 3-account pool without session affinity and keeps the rotated account sticky` | `expect(await storage.read("anthropic")).toMatchObject({ key: "sk-1" })` falha retornando `key: "sk-0"` (e a segunda rotação falha retornando `key: "sk-1"` em vez de `key: "sk-2"`). |
| `U01-MOD-005` | `test/core/auth/auth-storage.test.ts` | `ignores malformed provider entries on read/list/rotation while keeping valid siblings usable` / `omits unresolved key references and returns cloned credentials so caller edits do not mutate cache` | `storage.read("brokenString")` devolve `"raw-secret"`, `storage.read("brokenPool")` lança `TypeError`, `"key" in unresolved` é `true` e a mutação de `oauth.access` corrompe a leitura seguinte. |
| `U01-MOD-006` | `test/core/auth/runtime-credentials.test.ts` | cobertura estática/tipagem estrita (`resolve-config-value.ts` + `runtime-credentials.test.ts`) | Erro de `tsc --noUncheckedIndexedAccess` em `parts[parts.length - 1]`/`match[0]` e aviso de import sem `node:`. |
| `U01-MOD-007` | `test/core/mcp/mcp-core.test.ts` | `rejects cached tools with null/array inputSchema, empty names, or non-string metadata` | `expect(readCachedCatalog(file, serverEntry)).toBeUndefined()` falha retornando a entrada inválida com `inputSchema: null`. |
| `U01-MOD-008` | `test/core/mcp/mcp-core.test.ts` | `getMcpToolExposure ignores Object.prototype keys for untrusted server tool names` / `validateMcpServerConfig rejects prototype exposure names, blank auth.provider, and auth on stdio` | `expect(getMcpToolExposure(config, "constructor")).toBe("codemode")` falha retornando `[Function: Object]`; `auth: { provider: "   " }` e `auth` em `stdio` passam sem erro. |
| `U01-MOD-009` | `test/core/mcp/mcp-core.test.ts` | `fails closed with uniform decryption error when IV length is empty or non-canonical` | `openAuthStore(emptyIv, ...)` lança `Invalid initialization vector` em vez de `/mcp-auth\.json could not be decrypted/`, e `shortIv` falha por tag em vez de recusar IV de 4 bytes. |
| `U01-MOD-010` | `test/core/providers/radius/radius.test.ts` | `never copies untrusted plugin server fields into the planned global mcp.json entry` | `expect(update?.config.headers).toEqual({ Authorization: "Bearer secret" })` falha copiando cabeçalhos/campos do plugin, e com `managedExclusive` o retorno não é `undefined`. |
| `U01-MOD-011` | `test/core/providers/remote-catalog-provider.test.ts` | `discards malformed remote catalog entries so they cannot shadow built-in models` | `expect(ids).toEqual(["gpt-4o"])` falha incluindo modelos inválidos com `baseUrl: "   "`, `contextWindow: 0`, `maxTokens: -1`, `cost: []` ou `headers` não-string. |
| `U01-MOD-012` | `test/core/providers/provider-composer.test.ts` | `omits unset optional keys on composed models and providers instead of setting undefined properties` / `strips raw headers from extension models and ignores non-string OAuth credential.env values` / `ignores Object.prototype keys when looking up modelOverrides` | `"headers" in composedModel` é `true` com valor `undefined`, `extensionModel` mantém `headers` crus, `credential.env` com array/número é repassado e `modelId: "toString"` lê função de `Object.prototype`. |
| `U01-MOD-013` | `test/core/models/models-store.test.ts` | `rejects top-level JSON arrays and ignores Object.prototype keys on read` | `await arrayStore.read("0")` retorna o elemento do array em vez de `undefined` e `await arrayStore.read("toString")` lança `DataCloneError` em `structuredClone`. |
| `U01-MOD-014` | `test/core/models/parsers-property.test.ts` | `reports invalid JSON without quoting literal apiKey values from models.json` | `expect(config.error).not.toContain("sk-live-secret-987654")` falha porque `SyntaxError.message` cita o trecho bruto do `models.json`. |

## Estrutura

- **Antes**:
  - `src/core/models/model-runtime.ts`: 1188 linhas (`> 800`, violação ADR-0035; após merge de `main` passou de 1183 para 1188).
  - `src/core/providers/provider-composer.ts`: 766 linhas (crescia para 818 com spreads condicionais de ADR-0037).
- **Depois**:
  - `src/core/models/model-runtime.ts`: **609 linhas** (`<= 800`), classe única `ModelRuntime` mantendo apenas campos privados `#` (ADR-0038), delegando para 6 colaboradores coesos em `src/core/models/runtime/` (6 arquivos `<= 7`, sem ciclos de importação):
    - `availability-tracker.ts` (198 linhas)
    - `credential-operation-queue.ts` (30 linhas)
    - `provider-catalog.ts` (224 linhas)
    - `provider-slots.ts` (68 linhas)
    - `request-preparation.ts` (412 linhas)
    - `virtual-model-registry.ts` (43 linhas)
  - `src/core/providers/provider-composer.ts`: **523 linhas** (`<= 800`) + `src/core/providers/provider-model-layers.ts` (**319 linhas**, sem ciclo de importação; `src/core/providers/` ficou em 7 arquivos diretos `<= 7`).
  - Todos os 63 arquivos no escopo estão `<= 800` linhas (maior arquivo: `src/core/auth/auth-storage.ts`, 772 linhas).
  - Todos os 14 diretórios no escopo estão `<= 7` arquivos `.ts` diretos:
    - `src/core/auth` (5), `src/core/mcp` (3), `src/core/models` (7), `src/core/models/runtime` (6), `src/core/providers` (7), `src/core/providers/radius` (2)
    - `test/core/auth` (6), `test/core/mcp` (1), `test/core/models` (6), `test/core/models/model-registry` (5), `test/core/models/model-resolver` (3), `test/core/models/model-runtime` (7), `test/core/providers` (4), `test/core/providers/radius` (1)
  - Verificação `structure.py` e `check-path-fragments.py` não executada (regra do dono); estimativa final: 0 achados estruturais e 0 fragmentos obsoletos no escopo.

## Mapa de renomeações

Nenhuma renomeação de módulo público ou símbolo exportado. Apenas extrações internas sem alteração da API pública:
- `src/core/models/model-runtime.ts` (partes internas) -> `src/core/models/runtime/{availability-tracker,credential-operation-queue,provider-catalog,provider-slots,request-preparation,virtual-model-registry}.ts`
- `src/core/providers/provider-composer.ts` (construção/mesclagem de camadas de modelos e `getModelOverride`) -> `src/core/providers/provider-model-layers.ts`

## Tipagem estrita

Execução de `tsc` bloqueada pela regra do dono (antes: não medido localmente; depois: revisão manual completa de todos os 63 arquivos sob `--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch`, estimativa de 0 erros no escopo; 0 `: any` / `as any`, 0 `@ts-ignore` / `@ts-expect-error`, 0 `!` em `src/`, 0 imports relativos `.js`).

Registro de escolhas sob **ADR-0037**:

| tipo / local | decisão | justificativa |
|---|---|---|
| `ModelsFileReadState` (`src/core/models/models-store.ts`) | alargado (`mtimeMs?: number \| undefined`, `size?: number \| undefined`, `raw?: string \| undefined`) | Tipo interno privado; todos os leitores comparam `!== undefined` / `===` sem `in`/`Object.keys` nem serialização. |
| `rotateOnQuotaError` options (`src/core/auth/auth-storage.ts`) | alargado (`cooldownMs?: number \| undefined`) | Parâmetro de opções cujo único leitor usa `options?.cooldownMs ?? DEFAULT_QUOTA_COOLDOWN_MS`. |
| `seen` capture bag (`test/core/models/virtual-models.test.ts`) | alargado (`apiKey?: string \| undefined`, `headers?: Record<string, string> \| undefined`, `reasoning?: string \| undefined`) | Objeto local de teste usado apenas em asserções `expect(seen.x).toBe(...)`. |
| `Model`, `ModelCost`, `ModelInputLimits`, `Provider`, `ModelAuth`, `AuthCheck`, `AuthResult`, `OAuthAuth`, `CompatibilityRequestConfig` (`provider-composer.ts`, `provider-model-layers.ts`) | mantido estreito (`?: T`) com spread condicional | Tipos de contrato público, mesclados com spread sobre defaults ou serializados. |
| `ModelsStoreEntry`, `ResolvedRequestAuth`, `ScopedModel`, `ModelReferenceRequest`, `ModelReferenceResult`, `ModelReferenceTarget`, `ResolveCliModelResult`, `ModelRouteRequest`, `ModelRoute`, `ModelsRefreshOptions`, `ModelRuntimeAuthOverrides`, `AuthStatus` (`src/core/models/**`, `src/core/providers/remote-catalog-provider.ts`) | mantido estreito (`?: T`) com spread condicional | Tipos públicos/exportados ou inspecionados/propagados para `@nycode/ai`. |
| `noUncheckedIndexedAccess` em `model-resolver.ts`, `virtual-models.ts`, `resolve-config-value.ts`, `mcp-servers.ts` e testes | narrowing explícito (`at(-1)`, variáveis intermediárias checadas, tupla fixa em `model-resolver-test-support.ts`, `?.` em asserções de teste) | Zero `!` e zero casts inseguros. |

## Testes

Não executados (regra do dono — 2026-12-02). Base anterior registrada em `progresso.md`. Cobertura não medida localmente (regra do dono).

Testes criados ou ampliados nesta lane:
- `test/core/auth/auth-storage-parse-failures.test.ts` (`U01-MOD-001`)
- `test/core/auth/auth-storage-first-write-race.test.ts` (`U01-MOD-002`)
- `test/core/auth/auth-storage.test.ts` (`U01-MOD-004`, `U01-MOD-005`)
- `test/core/auth/runtime-credentials.test.ts` (`U01-MOD-006`)
- `test/core/mcp/mcp-core.test.ts` (novo: `U01-MOD-007`, `U01-MOD-008`, `U01-MOD-009`)
- `test/core/providers/radius/radius.test.ts` (`U01-MOD-010`)
- `test/core/providers/remote-catalog-provider.test.ts` (`U01-MOD-011`, `S01F-002`, `S01F-003`)
- `test/core/providers/provider-composer.test.ts` (`U01-MOD-012`)
- `test/core/models/models-store.test.ts` (`U01-MOD-003`, `U01-MOD-013`)
- `test/core/models/model-runtime/credential-sync.test.ts` (novo teste de encapsulamento ADR-0038 verificando `Object.keys(runtime)` e `Object.getOwnPropertyNames(runtime)` vazios)
- `test/core/models/parsers-property.test.ts` (novo: `U01-MOD-014` + testes de propriedade `fast-check`)
- Ajustes de tipagem estrita ADR-0037 em `base-url-and-merge.test.ts`, `dynamic-providers.test.ts`, `model-resolver-test-support.ts`, `references-and-cli-models.test.ts`, `cloudflare-compat.test.ts`, `images.test.ts` e `virtual-models.test.ts`.

## Achados herdados

Revalidação dos itens de `docs/audits/plano-remediacao-2026-11-27.md` que apontam para o escopo:

| id | marca no plano | veredito | evidência |
|---|---|---|---|
| `S01B1-003` | `[FIXED 4836b205a]` | corrigido de fato | `src/core/models/model-runtime.ts` usa `!isOfflineModeEnabled()` ao habilitar rede para catálogos; comprovado por `test/core/models/model-runtime/offline.test.ts` (`NYCODE_OFFLINE=0` / `false` não desativa rede). |
| `S01F-002` | `[FIXED 49b11cf02]` | corrigido de fato | `src/core/providers/remote-catalog-provider.ts` zera `this.#dynamicModels = []` em respostas `404`/`501` além de persistir limpeza; comprovado por `test/core/providers/remote-catalog-provider.test.ts:210-229`. |
| `S01F-003` | `[FIXED 49b11cf02]` | parcialmente corrigido na base -> reforçado em `U01-MOD-011` | `isValidCatalogModel` existia mas ainda aceitava `baseUrl` em branco, `contextWindow`/`maxTokens <= 0`, `cost` array e `headers` inválidos; endurecido em `src/core/providers/remote-catalog-provider.ts:52-109` e coberto por `test/core/providers/remote-catalog-provider.test.ts:231-278`. |

## Ripples fora do escopo

Nenhum (0). Todas as alterações internas em `model-runtime.ts` e `provider-composer.ts` preservaram assinaturas, nomes e exportações públicas consumidas fora do escopo.

## Testes de propriedade

`fast-check` já está resolvível a partir de `packages/coding-agent` (`node_modules/fast-check`). Criado `test/core/models/parsers-property.test.ts` cobrindo:
- `normalizeBearerToken` (`src/core/providers/provider-composer.ts`): idempotência, remoção de prefixos `Bearer` repetidos e emissão restrita a ASCII imprimível sem espaços.
- `getMcpToolExposure` (`src/core/mcp/mcp-servers.ts`): retorno sempre dentro do conjunto válido `McpExposure` para nomes arbitrários de ferramentas (incluindo chaves de `Object.prototype`).
- `resolvePathScopedModels` (`src/core/models/model-resolver.ts`): seleção determinística do prefixo mais longo em fronteira de diretório independentemente da ordem das regras e rejeição de prefixos irmãos.

## O que não foi feito e por quê

- Execução de `tsc --noEmit` (normal e com flags estritas de ADR-0037), `node scripts/check-ts-relative-imports.mjs`, `vitest` (com cobertura `>= 80%` e verificação red/green dos 14 bugs), `npm run build`, `structure.py` e `check-path-fragments.py`: **não executados por imposição da regra do dono (2026-12-02)**, ficando delegados à rodada única de verificação do orquestrador ao final da onda.
- `git add` / `git commit` / `git stash`: não executados conforme instrução explícita da retomada (o índice mantém as resoluções staged do merge de `origin/main`).
