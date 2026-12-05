# Unidade 10E: packages/mcp (lane L05)

Relatório e checkpoint da lane. Prefixo dos achados: `U10E`. Estado: **concluído** (retomada de 2026-12-02 incluída).

## Diário

- 2026-12-01 T0: contrato de lane e AGENTS.md lidos; `git status` mostra `packages/mcp` limpo (nenhuma execução
  anterior desta lane). Relatório criado. Próximo: baseline (testes, tsc simples e estrito, estrutura, linhas do
  plano de 27/11), depois leitura de `src/` em grupos (protocol, transports, oauth, raiz) e de `test/`.
- 2026-12-01 T1: baseline registrado: testes 23 arquivos / 167 passam; tsc simples 0 erros; tsc estrito 86 (44 src, 42 test); estrutura 4 (client.ts 859 linhas; src 10, src/oauth 11, test 25 arquivos); fast-check resolvível. Lidos por inteiro: src/client.ts, src/protocol/*, src/transports/*, src/config.ts, src/index.ts, src/input-schema.ts, src/model-content.ts, src/naming.ts, src/output-limit.ts, src/result-schema.ts, src/server-stdio.ts, src/auth-provider.ts, src/testing/index.ts, src/oauth/{errors,index,types}.ts. Candidatos anotados (a confirmar por teste): chave **proto** de schema troca o protótipo (input-schema, result-schema); server-stdio decodifica UTF-8 por chunk (caractere multibyte partido); erro de JSON-RPC inválido respondido como -32700; cursor duplicado ecoado na mensagem de erro. Próximo: src/oauth restante, depois test/.
- 2026-12-01 T2: lidos por inteiro src/oauth/{flow,provider,auth-provider,callback,client-settings,discovery,loopback}.ts. Candidatos novos: corpos de resposta OAuth lidos sem limite (response.text()/json() em token, registro e discovery) e ecoados inteiros em mensagens de erro; três cópias de isLoopbackHost (redirect.ts, flow.ts, config.ts) e três de discard(body). Falta ler src/oauth/sign-in.ts e todo test/.
- 2026-12-01 T3: lidos por inteiro src/oauth/sign-in.ts e test/{helpers,authorization-server,stdio,stdio-close-grace,server-stdio,lines,oauth,loopback,streamable-http,pipe,sign-in,auth-provider,client,config,tasks,prompts,elicitation,content}.test.ts e fixtures. Candidatos novos: OAuthCallbackServer.handle lança em URL de requisição inválida (ex.: '//') dentro do listener HTTP (derruba o processo); McpOAuthProvider.update envenena a fila de escritas após uma falha do store. Falta ler: testes de input-schema/model-content/naming/output-limit/result-schema, README, CHANGELOG.
- 2026-12-01 T4: leitura integral concluída (todos os 61 arquivos de código, README, CHANGELOG, notices). Lote de movimentos 1 aplicado com git mv (40 arquivos, mapa em /tmp/l05-move.py e na seção Mapa de renomeações) e especificadores reescritos; tsc simples verificado em seguida. Próximo: testes vermelhos dos bugs, divisão de client.ts, correções, tipagem estrita.
- 2026-12-01 T5 (retomada após morte por limite de conta): estado reconstruído do disco; lote de movimentos 1 confirmado no git status (40 renomeações, mais edições de import em index.ts, oauth/{discovery,flow,index,provider}.ts, transports/{pipe,stdio}.ts). Scripts copiados para ~/.local/state/nycode-epic/l05/. Próximo: rodar testes e tsc no estado atual, depois testes vermelhos dos candidatos.
- 2026-12-01 T6: testes vermelhos escritos e vistos falhar pelo motivo esperado (11 falhas, linhas em ~/.local/state/nycode-epic/l05/red.txt): input-schema/result-schema **proto** e nomes herdados, server-stdio UTF-8 partido e -32600, McpOAuthProvider fila envenenada, corpos OAuth sem limite (registro, token, metadata), OAuthCallbackServer '//' derruba o listener. Novos arquivos: test/oauth/provider.test.ts, test/oauth/response-size-limits.test.ts, test/oauth/sign-in/callback-server.test.ts. Próximo: correções.
- 2026-12-01 T7: correções aplicadas e verdes (26 arquivos / 178 testes): input-schema e result-schema com Object.fromEntries/Map/Object.hasOwn; server-stdio com StringDecoder e -32600; McpOAuthProvider.update isola a falha; OAuthCallbackServer responde 400 a alvo inválido; novo src/transports/http/response-body.ts (readBodyText, readWholeBodyText, discardBody, errorBodyExcerpt, MAX_ERROR_BODY_BYTES) dono único; oauth/types.ts readOAuthJson com MAX_OAUTH_RESPONSE_BYTES 1 MiB; isLoopbackHost único em same-origin-fetch.ts (ramo '::1' morto removido: URL.hostname mantém colchetes), usado por flow.ts e server-config.ts. Próximo: dividir client.ts, tipagem estrita, biome, relatório.
- 2026-12-01 T8: client.ts dividido por responsabilidade: validadores de resultados do servidor e limites movidos para src/server-result-validation.ts (226 linhas; client.ts 663); MAX_MCP_* deixaram de ser export (sem consumidor no repo). biome --write aplicado no pacote. Achado do cursor duplicado falsificado (cursor limitado a 64 KiB; coding-agent sanitiza o texto de erro, runtime.ts sanitizeErrorText). Próximo: tipagem estrita (86 antes).
- 2026-12-01 T9: tipagem estrita de src em 0 (era 44): opções de entrada que repassam valores talvez ausentes passaram a '?: T | undefined' (script ~/.local/state/nycode-epic/l05/widen.py), RequestInit recebe 'signal ?? null'/'body ?? null', compact<T> tipado com tipo mapeado e argumento explícito, spreads condicionais em stdio/streamable-http, content.ts sem índice de grupo, model-content sem índice de split. Faltam 39 erros estritos em test/. Próximo: corrigir test/, rodar testes.
- 2026-12-01 T10: tipagem estrita 0 em src e test (86 -> 0); tsc simples 0; biome limpo; testes 26/178 verdes. Testes: índices com ?. (asserção mantida), tipos de cast explícitos, spawnPipe estreita command. Próximo: paridade de nomes de teste com HEAD, achados herdados do plano 27/11, ripples (rg mcp/src|mcp/test), CHANGELOG, cobertura, relatório.
- 2026-12-01 T11: catches vazios de stdio.ts e discovery.ts resolvidos (comentário / URL.canParse); testes de propriedade fast-check (framing do JsonRpcLineReader, nomes de topo do normalizeMcpInputSchema) verdes; CHANGELOG [Unreleased]/Fixed com 5 linhas; paridade de nomes: nenhum teste de HEAD sumiu (161 -> 174 nomes). Ripples levantados: seams.txt, mcp-command.test.ts, check-empty-catch.baseline.json, apps/p2/docs/mcp-durable.md, fast-check devDependency. Próximo: cobertura dos arquivos alterados, relatório completo.
- 2026-12-02 T12 (retomada após o reboot da máquina): estado reconstruído do disco em HEAD `ab68d66dd`: `git status --porcelain packages/mcp` limpo; o trabalho de T1 a T11 está nos commits `bf03e74c3` e `ab68d66dd` (59 arquivos em `git diff --stat 6fe7959d5 HEAD -- packages/mcp`). Baseline da retomada: 26 arquivos / 180 testes passam. Ripples conferidos no disco (seams, mcp-command.test.ts, mcp-durable.md aplicados). `node scripts/check-empty-catch.mjs` sai 0 e `findUncommentedEmptyCatches` não acha nenhum catch vazio em `packages/mcp`. Próximo: tsc simples e estrito, biome, imports relativos, estrutura, fechar o relatório.
- 2026-12-02 T13: tsc simples e estrito 0 para `packages/mcp`, biome sem correções, `check-ts-relative-imports` sai 0, estrutura sem achados. Revisão de segurança focada em segredos em mensagens de erro: novo achado U10E-014 (o endpoint de token que ecoa a requisição punha refresh token, code, verifier e client secret na mensagem do erro). Vermelho visto (3 falhas em `test/oauth/token-error-redaction.test.ts`), correção com `redactSecrets` em `response-body.ts` (dono único; `streamable-http.ts` passou a usá-lo), verde (4 arquivos / 45 testes). Próximo: CHANGELOG, suíte inteira, cobertura de flow.ts e response-body.ts, checks finais.
- 2026-12-02 T14: CHANGELOG [Unreleased]/Fixed com a linha de U10E-014; suíte inteira 27 arquivos / 183 testes verdes; tsc simples e estrito 0, biome limpo, imports relativos e catches vazios saem 0, estrutura sem achados. Relatório fechado. Lane concluída.

## Inventário

Arquivos de código atuais (67: os 61 de HEAD, movidos, mais 6 novos). "antes" é o caminho em HEAD (`=` sem mudança). Linhas medidas no fim da lane. Todos lidos por inteiro (Diário T1 a T4; os novos foram escritos nesta lane). Não-código lido: `package.json`, `tsconfig.build.json`, `README.md`, `CHANGELOG.md`, `THIRD_PARTY_NOTICES/modelcontextprotocol-typescript-sdk.txt`.

| arquivo | antes | linhas | lido | achados |
| --- | --- | --- | --- | --- |
| src/client.ts | = | 662 | sim | U10E-009, U10E-010, U10E-013 |
| src/index.ts | = | 134 | sim | |
| src/naming.ts | = | 65 | sim | |
| src/oauth/discovery.ts | = | 213 | sim | U10E-007, U10E-008, U10E-011, U10E-012 |
| src/oauth/errors.ts | = | 68 | sim | U10E-007 |
| src/oauth/flow.ts | = | 651 | sim | U10E-007, U10E-008, U10E-012, U10E-014 |
| src/oauth/index.ts | = | 80 | sim | |
| src/oauth/provider.ts | = | 211 | sim | U10E-005, U10E-012 |
| src/oauth/sign-in/callback-server.ts | src/oauth/callback.ts | 174 | sim | U10E-006 |
| src/oauth/sign-in/client-settings.ts | src/oauth/client-settings.ts | 232 | sim | U10E-012 |
| src/oauth/sign-in/loopback.ts | src/oauth/loopback.ts | 144 | sim | U10E-012 |
| src/oauth/sign-in/refreshing-auth-provider.ts | src/oauth/auth-provider.ts | 135 | sim | U10E-012 |
| src/oauth/sign-in/sign-in.ts | src/oauth/sign-in.ts | 248 | sim | |
| src/oauth/types.ts | = | 229 | sim | U10E-007, U10E-012 |
| src/protocol/content.ts | = | 136 | sim | U10E-012 |
| src/protocol/jsonrpc.ts | = | 113 | sim | |
| src/protocol/types.ts | = | 209 | sim | |
| src/server-config.ts | src/config.ts | 265 | sim | U10E-008 |
| src/server-result-validation.ts | (novo nesta lane) | 226 | sim | U10E-009, U10E-010 |
| src/server-stdio.ts | = | 245 | sim | U10E-003, U10E-004, U10E-012 |
| src/testing/index.ts | = | 1 | sim | |
| src/tool-presentation/input-schema.ts | src/input-schema.ts | 515 | sim | U10E-001 |
| src/tool-presentation/model-content.ts | src/model-content.ts | 82 | sim | U10E-012 |
| src/tool-presentation/output-limit.ts | src/output-limit.ts | 88 | sim | |
| src/tool-presentation/result-schema.ts | src/result-schema.ts | 84 | sim | U10E-002 |
| src/transports/http/auth-provider.ts | src/auth-provider.ts | 20 | sim | U10E-012 |
| src/transports/http/response-body.ts | (novo nesta lane) | 69 | sim | U10E-007, U10E-008, U10E-014 |
| src/transports/http/same-origin-fetch.ts | src/transports/redirect.ts | 102 | sim | U10E-008, U10E-012 |
| src/transports/http/streamable-http.ts | src/transports/streamable-http.ts | 568 | sim | U10E-008, U10E-012, U10E-014 |
| src/transports/in-memory.ts | = | 51 | sim | |
| src/transports/json-rpc-line-reader.ts | src/transports/lines.ts | 168 | sim | U10E-012 |
| src/transports/pipe.ts | = | 129 | sim | U10E-012 |
| src/transports/stdio.ts | = | 201 | sim | U10E-011, U10E-012 |
| src/transports/transport.ts | = | 64 | sim | |
| test/client/client.test.ts | test/client.test.ts | 423 | sim | |
| test/client/elicitation.test.ts | test/elicitation.test.ts | 71 | sim | |
| test/client/prompts.test.ts | test/prompts.test.ts | 66 | sim | |
| test/client/tasks.test.ts | test/tasks.test.ts | 110 | sim | |
| test/http-test-server.ts | test/helpers.ts | 40 | sim | |
| test/naming.test.ts | = | 60 | sim | |
| test/oauth/flow.test.ts | test/oauth.test.ts | 758 | sim | |
| test/oauth/provider.test.ts | (novo nesta lane) | 28 | sim | |
| test/oauth/response-size-limits.test.ts | (novo nesta lane) | 65 | sim | |
| test/oauth/token-error-redaction.test.ts | (novo nesta lane) | 74 | sim | |
| test/oauth/sign-in/authorization-server.ts | test/authorization-server.ts | 164 | sim | |
| test/oauth/sign-in/callback-server.test.ts | (novo nesta lane) | 29 | sim | |
| test/oauth/sign-in/loopback.test.ts | test/loopback.test.ts | 126 | sim | |
| test/oauth/sign-in/refreshing-auth-provider.test.ts | test/auth-provider.test.ts | 337 | sim | |
| test/oauth/sign-in/sign-in.test.ts | test/sign-in.test.ts | 404 | sim | |
| test/protocol/content.test.ts | test/content.test.ts | 39 | sim | |
| test/server-config.test.ts | test/config.test.ts | 258 | sim | |
| test/server-stdio.test.ts | = | 141 | sim | |
| test/tool-presentation/input-schema-flatten.test.ts | test/input-schema-flatten.test.ts | 78 | sim | |
| test/tool-presentation/input-schema-projection.test.ts | test/input-schema-and-content.test.ts | 59 | sim | |
| test/tool-presentation/input-schema.test.ts | test/input-schema.test.ts | 228 | sim | |
| test/tool-presentation/model-content.test.ts | test/model-content.test.ts | 79 | sim | |
| test/tool-presentation/output-limit.test.ts | test/output-limit.test.ts | 81 | sim | |
| test/tool-presentation/result-schema.test.ts | test/result-schema.test.ts | 57 | sim | |
| test/transports/fixtures/exiting-parent-server.mjs | test/fixtures/exiting-parent-server.mjs | 9 | sim | |
| test/transports/fixtures/stdio-server.mjs | test/fixtures/stdio-server.mjs | 27 | sim | |
| test/transports/fixtures/stubborn-server.mjs | test/fixtures/stubborn-server.mjs | 22 | sim | |
| test/transports/http/streamable-http.test.ts | test/streamable-http.test.ts | 711 | sim | |
| test/transports/json-rpc-line-reader.test.ts | test/lines.test.ts | 129 | sim | |
| test/transports/pipe.test.ts | test/pipe.test.ts | 266 | sim | |
| test/transports/stdio-close-grace.test.ts | test/stdio-close-grace.test.ts | 21 | sim | |
| test/transports/stdio.test.ts | test/stdio.test.ts | 140 | sim | |
| vitest.config.ts | = | 11 | sim | |

## Achados

Caminhos são os atuais; a linha é a do código antes da correção quando indicada como "era".

| id | sev. | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U10E-001 | medium | `src/tool-presentation/input-schema.ts` (era `src/input-schema.ts:28-330`, `projectInputJsonSchema` 417-421, `flattenBranch` 264-307, `ensureTopLevelShape` 235-237) | Esquema do servidor é JSON parseado, onde `__proto__` é chave própria. `result[key] = ...` com `key === "__proto__"` troca o protótipo do resultado em vez de criar a propriedade: a propriedade some do esquema mandado ao modelo e continua em `required`. `key in obj` aceitava nomes herdados (`constructor` virava obrigatório sem existir). Teste vermelho (TDD). | Resultados montados com `Object.fromEntries` (define chaves), `Map` em `flattenBranch`, `Object.hasOwn` no lugar de `in`. | corrigido |
| U10E-002 | low | `src/tool-presentation/result-schema.ts:59-78` (`relocateSchema`) | Mesma causa: uma chave `__proto__` num nó do `outputSchema` virava o protótipo do subesquema realocado, e um validador que lê `schema.type` via herança passaria a ver as chaves do valor. Teste vermelho. | `Object.fromEntries` sobre as entradas. | corrigido |
| U10E-003 | medium | `src/server-stdio.ts:106-107` | `chunk.toString("utf8")` por chunk: um caractere multibyte partido entre dois chunks vira U+FFFD nos argumentos da ferramenta. Teste vermelho (`é` partido). | `StringDecoder("utf8")` mantém os bytes pendentes. | corrigido |
| U10E-004 | low | `src/server-stdio.ts:127-136` | JSON válido que não é mensagem JSON-RPC era respondido com Parse error (-32700); JSON-RPC 2.0 manda Invalid Request (-32600). Teste vermelho. | Código do `McpError` quando o erro é dele, senão -32700. | corrigido |
| U10E-005 | medium | `src/oauth/provider.ts:198-203` (`update`) | `this.writes = this.writes.then(...)`: após um `store.save` rejeitado, a cadeia fica rejeitada e toda escrita e leitura seguinte (`load` também aguarda `writes`) falha com o primeiro erro, para sempre. Teste vermelho. | A falha volta ao chamador por `write`; a fila guarda `write.catch(() => {})`, com comentário. | corrigido |
| U10E-006 | high | `src/oauth/sign-in/callback-server.ts:129-130` (`handle`) | `new URL(rawUrl, redirectUrl)` lança `ERR_INVALID_URL` para o alvo `//`; o throw sai do listener `request` como exceção não tratada e encerra o processo. Qualquer processo local alcança a porta de loopback durante o sign-in. Teste vermelho: timeout + `Unhandled TypeError: Invalid URL { input: '//' }`. | `URL.canParse` antes; alvo inválido responde 400 e o servidor segue servindo. | corrigido |
| U10E-007 | medium | `src/oauth/flow.ts:253,296-297` (era), `src/oauth/discovery.ts:104,137,179` (era), `src/oauth/errors.ts:43` | Respostas de token, registro e metadata lidas com `response.text()/json()` sem limite (o servidor de autorização é escolhido pelo servidor MCP), e o corpo inteiro ecoado na mensagem de erro (`HTTP 503: <1 MiB>`). Testes vermelhos: mensagem de 1048640 caracteres; resposta de token e metadata de 2 MiB aceitas. | `readOAuthJson` (`src/oauth/types.ts`, teto `MAX_OAUTH_RESPONSE_BYTES` = 1 MiB) para documentos; corpo de erro lido até 8 KiB e citado até 500 caracteres (`errorBodyExcerpt`). | corrigido |
| U10E-008 | low | `src/transports/http/same-origin-fetch.ts:14-20`, `src/oauth/flow.ts:125-127`, `src/server-config.ts:191` (era); `discard` em `streamable-http.ts:209`, `discovery.ts:20`, `discardBody` em `same-origin-fetch.ts:18` | Três cópias da regra de host de loopback (duas com ramo `"::1"` morto: `URL.hostname` mantém colchetes, `new URL("http://[::1]/").hostname === "[::1]"`) e três de descarte de corpo; `readBodyText` privado em `streamable-http.ts`. | Dono único: `isLoopbackHost` exportado de `same-origin-fetch.ts`; novo `src/transports/http/response-body.ts` (`discardBody`, `readBodyText`, `readWholeBodyText`, `errorBodyExcerpt`, `MAX_ERROR_BODY_BYTES`). Comportamento coberto pelos testes existentes de redirect, loopback e config. | corrigido |
| U10E-009 | low | `src/client.ts` (859 linhas) | Acima de 800 linhas; misturava sessão JSON-RPC e validação dos resultados do servidor. | Validadores e limites de resultados movidos para `src/server-result-validation.ts` (226 linhas); `client.ts` fica com 663. | corrigido |
| U10E-010 | low | `src/client.ts:49-52` (era) | `MAX_MCP_STRUCTURED_CONTENT_BYTES`, `MAX_MCP_META_BYTES`, `MAX_MCP_TEXT_META_BYTES`, `MAX_MCP_TOTAL_TEXT_CHARS` exportados sem consumidor (`rg` no repositório: zero) e fora de `src/index.ts`. | Deixaram de ser exportados. | corrigido |
| U10E-011 | low | `src/transports/stdio.ts:41,51`, `src/oauth/discovery.ts:47` (era) | `catch {}` sem comentário (contados em `scripts/check-empty-catch.baseline.json`). | `discovery.ts`: `URL.canParse` no lugar do try. `stdio.ts`: comentário com o motivo (filho ou grupo já encerrado). `flow.ts`: o `catch {}` do JSON do token ganhou comentário. | corrigido |
| U10E-012 | low | 25 arquivos (lista na seção Tipagem estrita) | 86 erros sob as flags estritas. | Ver seção. | corrigido |
| U10E-014 | medium | `src/oauth/flow.ts:252-267` (era, `tokenRequest`) | O corpo de erro e o `error_description` do endpoint de token iam para a mensagem do `OAuthError` sem redação. Um servidor de autorização (escolhido pelo servidor MCP) que ecoa a requisição põe ali o refresh token, o code, o PKCE verifier e o client secret que acabaram de ser enviados; a mensagem chega a logs e ao contexto do modelo. O transporte HTTP já redigia o bearer token pelo mesmo motivo (`sanitizeText`). Teste vermelho (3 falhas). | Novo `redactSecrets` em `src/transports/http/response-body.ts` (forma crua, URL-encoded e form-encoded; valores < 6 caracteres mantidos, regra herdada do transporte HTTP); `tokenRequest` redige `code`, `code_verifier`, `refresh_token`, `client_secret`, `client_assertion`, o `client_secret` do cliente e a credencial do header `Authorization` antes de recortar o trecho; `StreamableHttpTransport.sanitizeText` passou a usar o mesmo helper (dono único). | corrigido |
| U10E-013 | low | `src/client.ts:563-564` | Suspeito: cursor duplicado ecoado na mensagem de erro. Falsificado: `validateListPage` limita o cursor a 64 KiB antes, e o consumidor sanitiza texto de erro antes de mostrar (`packages/coding-agent/src/extensions/mcp/runtime/runtime.ts:11` `sanitizeErrorText`); o teste `client.test.ts:386` fixa a mensagem com o cursor. | nenhuma | falsificado |

Candidatos herdados da execução anterior, todos resolvidos acima: `__proto__` (001, 002), UTF-8 por chunk (003), -32700 (004), cursor ecoado (013), corpos OAuth sem limite (007), cópias de `isLoopbackHost`/`discard` (008), `OAuthCallbackServer.handle` (006), fila de `McpOAuthProvider.update` (005). Nenhum suspeito restante.

Itens revisados e justificados sem mudança (amostra das perguntas feitas na leitura): o stderr de `JsonRpcLineReader` pode partir um caractere no início da cauda e no `onStderr` por chunk (texto de diagnóstico, sem efeito em protocolo); `parseWwwAuthenticate` usa `RegExp` com nome de campo fixo (não é entrada); `discoverOAuthServerInfo` engole erros da metadata de recurso de propósito, exceto `TypeError` e redirect (fallback documentado no código); o `OAuthRegistrationError.body` guarda até 8 KiB do corpo para o chamador.

## TDD

Vermelho (antes das correções, 6 arquivos, 11 falhas | 9 passam):

```text
server-stdio framing multibyte: expected { jsonrpc: '2.0', id: 1, …(1) } to deeply equal { jsonrpc: '2.0', id: 1, …(1) }
server-stdio Invalid Request: expected [ -32700, -32700 ] to deeply equal [ -32600, -32700 ]
McpOAuthProvider keeps saving and loading after one failed save: Error: disk full
registration error bound: expected 1048640 to be less than 10000
token response limit: promise resolved "{ access_token: 'a', …(1) }" instead of rejecting
token HTTP error bound: expected 1048590 to be less than 10000
metadata limit: promise resolved "{ issuer: 'https://idp.example', …(3) }" instead of rejecting
input-schema __proto__: expected { type: 'string', description: 'x' } to be { …(12) } // Object.is equality
input-schema inherited names: expected [ 'a', 'constructor' ] to deeply equal [ 'a' ]
result-schema __proto__: expected { type: 'string' } to be { …(12) } // Object.is equality
callback server "//": Error: Test timed out in 5000ms + Unhandled TypeError: Invalid URL { code: 'ERR_INVALID_URL', input: '//' }
```

U10E-014 (retomada de 2026-12-02, `test/oauth/token-error-redaction.test.ts`, 3 falhas):

```text
redact the refresh token ... HTTP error body: expected 'HTTP 500: bad request: grant_type=ref…' to contain '[redacted]' (Received: "...refresh_token=rt%2Fsecret%2Bvalue%3D1&client_id=c1 raw=rt/secret+value=1")
redact the refresh token ... error_description: expected 'unknown token rt/secret+value=1' to be 'unknown token [redacted]'
redact the code, verifier and client secret: expected 'HTTP 502: grant_type=authorization_co…' not to contain 'auth-code-secret'
```

Verde: `Test Files 4 passed (4)`, `Tests 45 passed (45)` (o teste novo mais streamable-http, flow e response-size-limits).

Verde (depois): `Test Files 26 passed (26)`, `Tests 178 passed (178)`; com os testes de propriedade, `Tests 180 passed (180)`; com U10E-014, `Test Files 27 passed (27)`, `Tests 183 passed (183)`.

Testes novos: `test/oauth/token-error-redaction.test.ts`, `test/oauth/provider.test.ts`, `test/oauth/response-size-limits.test.ts`, `test/oauth/sign-in/callback-server.test.ts`; casos novos em `test/server-stdio.test.ts`, `test/tool-presentation/input-schema.test.ts`, `test/tool-presentation/result-schema.test.ts`, `test/transports/json-rpc-line-reader.test.ts`.

## Estrutura

Antes (T1): 4 achados (`src/client.ts` 859 linhas; `src` 10 arquivos; `src/oauth` 11; `test` 25). O lote 1 de movimentos resolveu os três de diretório; a divisão de `client.ts` (U10E-009) resolveu o último. Depois: o comando de estrutura não imprime nada para `packages/mcp`. Maior arquivo: `test/oauth/flow.test.ts` (758). Maior diretório: `src/oauth/sign-in` e `test/oauth/sign-in` (6 arquivos cada).

## Mapa de renomeações

Lote 1 (execução anterior, `git mv`, 40 arquivos):

- `src/oauth/callback.ts` -> `src/oauth/sign-in/callback-server.ts`
- `src/oauth/client-settings.ts` -> `src/oauth/sign-in/client-settings.ts`
- `src/oauth/loopback.ts` -> `src/oauth/sign-in/loopback.ts`
- `src/oauth/auth-provider.ts` -> `src/oauth/sign-in/refreshing-auth-provider.ts`
- `src/oauth/sign-in.ts` -> `src/oauth/sign-in/sign-in.ts`
- `src/config.ts` -> `src/server-config.ts`
- `src/input-schema.ts` -> `src/tool-presentation/input-schema.ts`
- `src/model-content.ts` -> `src/tool-presentation/model-content.ts`
- `src/output-limit.ts` -> `src/tool-presentation/output-limit.ts`
- `src/result-schema.ts` -> `src/tool-presentation/result-schema.ts`
- `src/auth-provider.ts` -> `src/transports/http/auth-provider.ts`
- `src/transports/redirect.ts` -> `src/transports/http/same-origin-fetch.ts`
- `src/transports/streamable-http.ts` -> `src/transports/http/streamable-http.ts`
- `src/transports/lines.ts` -> `src/transports/json-rpc-line-reader.ts`
- `test/client.test.ts` -> `test/client/client.test.ts`
- `test/elicitation.test.ts` -> `test/client/elicitation.test.ts`
- `test/prompts.test.ts` -> `test/client/prompts.test.ts`
- `test/tasks.test.ts` -> `test/client/tasks.test.ts`
- `test/helpers.ts` -> `test/http-test-server.ts`
- `test/oauth.test.ts` -> `test/oauth/flow.test.ts`
- `test/authorization-server.ts` -> `test/oauth/sign-in/authorization-server.ts`
- `test/loopback.test.ts` -> `test/oauth/sign-in/loopback.test.ts`
- `test/auth-provider.test.ts` -> `test/oauth/sign-in/refreshing-auth-provider.test.ts`
- `test/sign-in.test.ts` -> `test/oauth/sign-in/sign-in.test.ts`
- `test/content.test.ts` -> `test/protocol/content.test.ts`
- `test/config.test.ts` -> `test/server-config.test.ts`
- `test/input-schema-flatten.test.ts` -> `test/tool-presentation/input-schema-flatten.test.ts`
- `test/input-schema-and-content.test.ts` -> `test/tool-presentation/input-schema-projection.test.ts`
- `test/input-schema.test.ts` -> `test/tool-presentation/input-schema.test.ts`
- `test/model-content.test.ts` -> `test/tool-presentation/model-content.test.ts`
- `test/output-limit.test.ts` -> `test/tool-presentation/output-limit.test.ts`
- `test/result-schema.test.ts` -> `test/tool-presentation/result-schema.test.ts`
- `test/fixtures/exiting-parent-server.mjs` -> `test/transports/fixtures/exiting-parent-server.mjs`
- `test/fixtures/stdio-server.mjs` -> `test/transports/fixtures/stdio-server.mjs`
- `test/fixtures/stubborn-server.mjs` -> `test/transports/fixtures/stubborn-server.mjs`
- `test/streamable-http.test.ts` -> `test/transports/http/streamable-http.test.ts`
- `test/lines.test.ts` -> `test/transports/json-rpc-line-reader.test.ts`
- `test/pipe.test.ts` -> `test/transports/pipe.test.ts`
- `test/stdio-close-grace.test.ts` -> `test/transports/stdio-close-grace.test.ts`
- `test/stdio.test.ts` -> `test/transports/stdio.test.ts`

Arquivos novos nesta lane: `src/server-result-validation.ts` (saído de `src/client.ts`), `src/transports/http/response-body.ts`, `test/oauth/token-error-redaction.test.ts`, `test/oauth/provider.test.ts`, `test/oauth/response-size-limits.test.ts`, `test/oauth/sign-in/callback-server.test.ts`. Funções: `loopback` (flow.ts) e `LOOPBACK_HOSTS` (server-config.ts) substituídos por `isLoopbackHost`; `discard` (streamable-http.ts, discovery.ts) por `discardBody`. Entradas de `exports` (`src/index.ts`, `src/oauth/index.ts`, `src/testing/index.ts`) mantêm caminho e nomes exportados.

## Tipagem estrita

Antes: 86 erros (44 em `src`, 42 em `test`). Depois: 0 (o comando estrito e o simples não imprimem nada para `packages/mcp`). Sem cast novo, `!`, `any` ou `@ts-*`.

- Opções de entrada que repassam valores talvez ausentes passaram a `?: T | undefined` (modelo exato: ausente e `undefined` significam o padrão; alarga o tipo aceito, não quebra chamadores): `OAuthFlowOptions`, `TokenRequestOptions`, opções de `startAuthorization`, `registerClient`, `discoverProtectedResourceMetadata`, `discoverAuthorizationServerMetadata`, `discoverOAuthServerInfo`, `refreshStoredTokens`, `listenForLoopbackSignIn`, `McpOAuthProviderOptions`, `McpOAuthClientOptions`, `OAuthCallbackServerOptions`, `SameOriginFetchOptions`, `JsonRpcLineReaderOptions`, `StreamableHttpTransportOptions`, `UnauthorizedContext`, e os resultados `OAuthChallenge`, `OAuthServerInfo`, `OAuthDiscoveryState`, `FlowUse`.
- `RequestInit` recebe `signal ?? null` e `body ?? null` (o tipo da plataforma aceita `null`).
- `compact<T>` em `src/oauth/types.ts` recebe `{ [K in keyof T]: T[K] | undefined }` com o tipo de retorno explícito em cada chamada.
- Spreads condicionais em `StdioTransport` (`args`) e `StreamableHttpTransport` (`headers`); atribuição condicional de `clientMetadataDocument` em `McpOAuthProvider`; campos privados de `StdioMcpServer` como `T | undefined`.
- `stripDataUriImagePrefix` corta pelo comprimento do prefixo casado em vez do grupo 2; `isTextMimeType` usa `replace(/;.*/s, "")` em vez de `split(...)[0]`.
- Testes: índices com `?.` (a asserção continua falhando se o elemento faltar), `expect(parts).toHaveLength(2)` antes da desestruturação em `output-limit.test.ts`, tipos de cast explícitos em `result-schema.test.ts`, `spawnPipe` estreita `command`.

## Testes

- Antes (T1, HEAD com lote 1): 23 arquivos / 167 testes, todos passam.
- Baseline da retomada de 2026-12-02 (HEAD `ab68d66dd`, antes de U10E-014): 26 arquivos / 180 testes, todos passam.
- Depois: 27 arquivos / 183 testes, todos passam.
- Paridade de nomes com HEAD (`~/.local/state/nycode-epic/l05/parity.sh`): nenhum nome de teste de HEAD sumiu; 13 nomes novos.
- Cobertura de linhas dos arquivos alterados ou criados (v8, pacote inteiro): `client.ts` 89,14; `server-result-validation.ts` 90,72; `server-stdio.ts` 88,23; `server-config.ts` 100; `oauth/discovery.ts` 92,75; `oauth/errors.ts` 100; `oauth/flow.ts` 94,44 (95,07 após U10E-014); `oauth/provider.ts` 100; `oauth/types.ts` 100; `oauth/sign-in/callback-server.ts` 87,32; `oauth/sign-in/client-settings.ts` 94,87; `oauth/sign-in/loopback.ts` 94,87; `oauth/sign-in/refreshing-auth-provider.ts` 89,65; `protocol/content.ts` 95,45; `tool-presentation/input-schema.ts` 93,51; `tool-presentation/model-content.ts` 96,29; `tool-presentation/result-schema.ts` 100; `transports/json-rpc-line-reader.ts` 98,9; `transports/pipe.ts` 100; `transports/stdio.ts` 84,78; `transports/http/response-body.ts` 100 (100 após U10E-014); `transports/http/same-origin-fetch.ts` 86,04; `transports/http/streamable-http.ts` 90,19 (91,23 após U10E-014). `transports/http/auth-provider.ts`, `src/index.ts`, `src/oauth/index.ts` e `src/testing/index.ts` só têm tipos e reexportações (0 instruções).
- Testes de propriedade (fast-check resolvível): framing do `JsonRpcLineReader` (mensagens iguais e na ordem para qualquer tamanho de chunk) e nomes de topo de `normalizeMcpInputSchema` (toda chave própria preservada, `__proto__`/`constructor` incluídos, em qualquer limite de bytes).
- Biome limpo em `packages/mcp`; `node scripts/check-ts-relative-imports.mjs` sai 0; `node scripts/check-empty-catch.mjs` sai 0 (retomada de 2026-12-02).

## Achados herdados

| id | marca no plano | veredito | evidência |
| --- | --- | --- | --- |
| s03-002 (endpoints OAuth em HTTP sem TLS fora de loopback) | [FIXED `4836b205a`] | corrigido de fato | `secureEndpoint` em `src/oauth/flow.ts:141` aplicado a autorização (210), token (229), registro (285) e metadata configurada (400); teste `test/oauth/flow.test.ts:490-525` (`OAuthInsecureEndpointError` para registro e autorização em http não loopback; loopback e https aceitos). |
| S03F-001 (`validateCallToolResult` aceitava content blocks malformados) | [FIXED `49b11cf02`] | corrigido de fato | `isContentBlock` e `validateCallToolResult` agora em `src/server-result-validation.ts` (movidos de `client.ts`); teste `test/client/client.test.ts:295` ("rejects malformed content blocks in tools/call results with invalidRequest"). |

## Ripples fora do escopo

| caminho | texto antigo exato | texto novo exato | por quê | estado |
| --- | --- | --- | --- | --- |
| `packages/coding-agent/test/mcp-command.test.ts:10` | `"../../mcp/test/fixtures/stdio-server.mjs"` | `"../../mcp/test/transports/fixtures/stdio-server.mjs"` | fixture movida no lote 1; sem isso o teste do coding-agent não acha o servidor stdio. | aplicado (conferido no disco: linha 10 já usa o caminho novo) |
| `scripts/fork/seams.txt:9` | `packages/mcp/test/stdio-close-grace.test.ts` | `packages/mcp/test/transports/stdio-close-grace.test.ts` | teste da costura K2 movido no lote 1. | aplicado (conferido no disco) |
| `scripts/check-empty-catch.baseline.json:24-28` | `\t"packages/durable/src/tools/edit.ts": 1,` seguido das 4 linhas `"packages/mcp/src/oauth/discovery.ts": 1,`, `"packages/mcp/src/oauth/flow.ts": 1,`, `"packages/mcp/src/transports/stdio.ts": 2,`, `"packages/mcp/src/transports/http/streamable-http.ts": 1` | `\t"packages/durable/src/tools/edit.ts": 1` (sem vírgula; as 4 linhas `packages/mcp/...` removidas) | Linhas mortas: as 4 (linhas 25 a 28, contagem total 5). Verificado em 2026-12-02: `node scripts/check-empty-catch.mjs` sai 0 e `findUncommentedEmptyCatches()` não devolve nenhum caminho de `packages/mcp` (U10E-011). Elas não falham o gate (contagem <= base), mas deixam folga para regressão. | pendente (o orquestrador já ajustou o caminho de streamable-http; falta remover as 4 linhas) |
| `apps/p2/docs/mcp-durable.md:333` | `` `packages/mcp/src/oauth/sign-in.ts` `` | `` `packages/mcp/src/oauth/sign-in/sign-in.ts` `` | arquivo movido no lote 1. | aplicado (conferido no disco) |
| `packages/mcp/package.json` + `package-lock.json` | `devDependencies` sem `fast-check` | `"fast-check": "4.11.0"` em `devDependencies` (mesma versão do coding-agent), lockfile atualizado com `npm install --package-lock-only --ignore-scripts` | os testes de propriedade importam `fast-check`, hoje resolvido só por hoisting a partir de `packages/coding-agent`. O lockfile é raiz; por isso o par fica com o orquestrador. | pendente (decisão do orquestrador; o brief da retomada manda manter a resolução por hoisting) |

`rg -n "mcp/src/|mcp/test/" packages apps scripts --glob '!packages/mcp/**'` não mostra outro consumidor quebrado: `apps/p2/tsconfig.json`, `packages/coding-agent/examples/tsconfig.json`, `tsconfig.json` e `vitest.base.ts` apontam para os índices, que não mudaram. `docs/research/2026-12-02-tuning-comandos-so.md` cita `packages/mcp/src/transports/stdio.ts`, caminho mantido.

## Candidatos a teste de propriedade

`fast-check` resolve a partir de `packages/mcp`; os dois testes foram escritos (seção Testes). Outros candidatos, não escritos por orçamento: `parseWwwAuthenticate` (`src/oauth/discovery.ts`), `stripDataUriImagePrefix` (`src/protocol/content.ts`), `limitMcpContent` (`src/tool-presentation/output-limit.ts`), framing de `StdioMcpServer.handleChunk`.

## O que não foi feito e por quê

- Ripples pendentes do orquestrador: remover as 4 linhas mortas de `scripts/check-empty-catch.baseline.json` e a devDependency `fast-check` (os demais já estão aplicados).
- Candidatos a teste de propriedade listados acima e não escritos: fora do necessário para os achados.
- `packages/coding-agent/src/extensions/mcp/**` não foi revisado (fora do escopo); se ele registra erros de sign-in, a redação de U10E-014 já vem do pacote.
