# Revisao EXT29 — `packages/coding-agent` (`extensions/diagnostics`, `extensions/lsp`, `extensions/init`)

- **Lane**: `EXT29`
- **Prefixo de achados**: `U02-EXT29`
- **Worktree**: `~/source/nycode-epic-codebase-review` (branch `epic/codebase-review-2026-12-01`, HEAD `5a86ddd7f`, `./test.sh` verde em `a0883ea11`)
- **Escopo**:
  - `packages/coding-agent/src/extensions/diagnostics/**` e `packages/coding-agent/test/extensions/diagnostics/**`
  - `packages/coding-agent/src/extensions/lsp/**` e `packages/coding-agent/test/extensions/lsp/**`
  - `packages/coding-agent/src/extensions/init/**` e `packages/coding-agent/test/extensions/init/**`
- **Baseline**: `HEAD 5a86ddd7f`, `./test.sh` verde em `a0883ea11` (regra do dono 2026-12-02: somente codigo e testes; sem execucao de testes/tsc/structure pela lane).

## Inventario

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| `src/extensions/diagnostics/base.ts` | 129 | sim | ADR-0037 |
| `src/extensions/diagnostics/diagnostic-context.ts` | 158 | sim | — |
| `src/extensions/diagnostics/doctor.ts` | 409 | sim | `U02-EXT29-013`, ADR-0037 |
| `src/extensions/diagnostics/index.ts` | 781 | sim | `U02-EXT29-016`, ADR-0037 |
| `src/extensions/diagnostics/issue-log.ts` | 413 | sim | `U02-EXT29-014`, ADR-0037 |
| `src/extensions/diagnostics/observability/body-capture.ts` | 208 | sim | `U02-EXT29-009` |
| `src/extensions/diagnostics/observability/otel-config.ts` | 350 | sim | `U02-EXT29-010`, ADR-0037 |
| `src/extensions/diagnostics/observability/otlp-export.ts` | 293 | sim | `U02-EXT29-011`, ADR-0037 |
| `src/extensions/diagnostics/observability/schema.ts` | 255 | sim | ADR-0037 |
| `src/extensions/diagnostics/observability/span-trail.ts` | 348 | sim | `U02-EXT29-012`, ADR-0037 |
| `src/extensions/diagnostics/observability/wire-observer.ts` | 271 | sim | ADR-0037 |
| `src/extensions/diagnostics/panel.ts` | 675 | sim | `U02-EXT29-015`, ADR-0037 |
| `src/extensions/init/index.ts` | 133 | sim | `U02-EXT29-008` |
| `src/extensions/lsp/client.ts` | 433 | sim | `U02-EXT29-005` |
| `src/extensions/lsp/diagnostics.ts` | 151 | sim | `U02-EXT29-004`, ADR-0037 |
| `src/extensions/lsp/index.ts` | 448 | sim | `U02-EXT29-002`, `U02-EXT29-005`, `U02-EXT29-008`, ADR-0037 |
| `src/extensions/lsp/post-edit.ts` | 29 | sim | — |
| `src/extensions/lsp/process.ts` | 14 | sim | — |
| `src/extensions/lsp/render.ts` | 72 | sim | `U02-EXT29-006`, ADR-0037 |
| `src/extensions/lsp/tools.ts` | 184 | sim | `U02-EXT29-005`, `U02-EXT29-007` |
| `src/extensions/lsp/_shared/config/config.ts` | 212 | sim | `U02-EXT29-003`, ADR-0037 |
| `src/extensions/lsp/_shared/config/trust.ts` | 128 | sim | `U02-EXT29-001` |
| `src/extensions/lsp/_shared/glob.ts` | 70 | sim | `U02-EXT29-002`, ADR-0037 |
| `src/extensions/lsp/_shared/output.ts` | 72 | sim | `U02-EXT29-008` |
| `src/extensions/lsp/_shared/paths.ts` | 153 | sim | `U02-EXT29-002`, ADR-0037 |
| `src/extensions/lsp/_shared/runner.ts` | 35 | sim | `U02-EXT29-002`, `U02-EXT29-008` |
| `src/extensions/lsp/_shared/template.ts` | 24 | sim | `U02-EXT29-003` |
| `src/extensions/lsp/_shared/types.ts` | 85 | sim | `U02-EXT29-008` |
| `test/extensions/diagnostics/diagnostic-context.test.ts` | 178 | sim | ADR-0037 |
| `test/extensions/diagnostics/doctor.test.ts` | 346 | sim | `U02-EXT29-013`, ADR-0037 |
| `test/extensions/diagnostics/index.test.ts` | 604 | sim | `U02-EXT29-016`, ADR-0037 |
| `test/extensions/diagnostics/issue-log.test.ts` | 476 | sim | `U02-EXT29-014`, ADR-0037 |
| `test/extensions/diagnostics/modal.test.ts` | 483 | sim | ADR-0037 |
| `test/extensions/diagnostics/observability/detector.test.ts` | 299 | sim | ADR-0037 |
| `test/extensions/diagnostics/observability/observability-integration.test.ts` | 611 | sim | ADR-0037 |
| `test/extensions/diagnostics/observability/otlp-export.test.ts` | 345 | sim | `U02-EXT29-011`, ADR-0037 |
| `test/extensions/diagnostics/observability/span-trail.test.ts` | 214 | sim | `U02-EXT29-012`, ADR-0037 |
| `test/extensions/diagnostics/observability/trace-correlation.test.ts` | 600 | sim | ADR-0037 |
| `test/extensions/diagnostics/otlp-and-bodies.test.ts` | 354 | sim | `U02-EXT29-009`, `U02-EXT29-010`, ADR-0037 |
| `test/extensions/diagnostics/panel.test.ts` | 525 | sim | `U02-EXT29-015`, ADR-0037 |
| `test/extensions/init/init-prompt.test.ts` | 26 | sim | — |
| `test/extensions/lsp/config.test.ts` | 174 | sim | `U02-EXT29-001` |
| `test/extensions/lsp/extension.test.ts` | 260 | sim | `U02-EXT29-006` |
| `test/extensions/lsp/fixtures/fake-server.mjs` | 89 | sim | — |
| `test/extensions/lsp/glob-paths.test.ts` | 172 | sim | `U02-EXT29-002`, `U02-EXT29-003` |
| `test/extensions/lsp/init-failure-retry.test.ts` | 195 | sim | `S02B0-005`, ADR-0037 |
| `test/extensions/lsp/output.test.ts` | 62 | sim | — |
| `test/extensions/lsp/post-edit.test.ts` | 119 | sim | `U02-EXT29-004`, `U02-EXT29-005` |
| `test/extensions/lsp/reactive/reactive-diagnostics.test.ts` | 164 | sim | — |
| `test/extensions/lsp/shutdown.test.ts` | 29 | sim | — |
| `test/extensions/lsp/v2/lsp-v2.test.ts` | 271 | sim | `U02-EXT29-007` |

Total: 51 arquivos de codigo lidos integralmente (28 `src` + 23 `test`, alem de `src/extensions/lsp/LICENSE` nao-codigo).

## Achados

| ID | Severidade | Arquivo(s) | Problema | Correcao | Estado |
| --- | --- | --- | --- | --- | --- |
| U02-EXT29-001 | alta | `src/extensions/lsp/_shared/config/trust.ts` | `readTrustStore` nao validava `JSON.parse` contra `null`/primitivo/array (`TypeError` ao ler `version`); `writeTrustStore` gravava diretamente sem modo restrito (`0o700`/`0o600`), sem escrita atomica e seguindo symlink no arquivo de confianca; `askProjectConfigTrust` interpolava `configPath`, `hash` e `binaries` nao confiaveis direto no prompt TUI (risco de injecao de sequencias ANSI/OSC e spoof de linhas). | Validacao de objeto em `readTrustStore`; `writeTrustStore` cria diretorio com `0o700`, recusa symlink via `lstat` e grava via `atomicWriteFile(..., { mode: 0o600 })`; `askProjectConfigTrust` sanitiza `configPath`, `hash` e `binaries` com `sanitizarTextoPlano` e colapsa `[\r\n\t]+`. | corrigido |
| U02-EXT29-002 | alta | `src/extensions/lsp/_shared/glob.ts`, `src/extensions/lsp/_shared/paths.ts`, `src/extensions/lsp/_shared/runner.ts`, `src/extensions/lsp/index.ts` | `globToRegExp` gerava grupos repetidos `(?:.*/)?` para padroes com `**/**/...` (risco de ReDoS em caminhos com muitas barras); `isSubPathOrSame` e `lsp/index.ts` usavam `relative.startsWith("..")`, rejeitando arquivos legitimos cujo nome comeca com `..` dentro do root; `isExecutable` usava apenas `fs.accessSync(X_OK)` sem verificar `statSync(...).isFile()`, aceitando diretorios no `PATH`. | `collapseRepeatedWildcards` normaliza segmentos `**/` repetidos em `glob.ts`; `isSubPathOrSame` usa `relative !== ".." && !relative.startsWith(".." + path.sep)` e `lsp/index.ts` reutiliza `isSubPathOrSame`; `isExecutable` exige `fs.statSync(filePath).isFile()`. | corrigido |
| U02-EXT29-003 | media | `src/extensions/lsp/_shared/template.ts`, `src/extensions/lsp/_shared/config/config.ts` | `applyTemplateRecord` e `cleanStringRecord` copiavam chaves arbitrarias de configuracao JSON incluindo `"__proto__"` para objetos literais (risco de poluicao de prototipo ao processar `lsp.json` de projeto). | Ignorada explicitamente a chave `"__proto__"` em `applyTemplateRecord` e `cleanStringRecord`. | corrigido |
| U02-EXT29-004 | media | `src/extensions/lsp/diagnostics.ts` | `DiagnosticsStore.set` chamava `uriToFilePath(uri)` sem tratamento de erro: URIs invalidas ou nao-`file:` (ex.: `untitled:1`, `vscode-notebook-cell:...`) vindas de um servidor LSP lancavam excecao no handler de notificacao; `waiters` retinha `Set` vazios no `Map` indefinidamente. | `try/catch` em torno de `uriToFilePath` descartando URIs nao-`file:` sem lancar; remocao da entrada do `Map` quando `set.size === 0`. | corrigido |
| U02-EXT29-005 | alta | `src/extensions/lsp/client.ts`, `src/extensions/lsp/tools.ts`, `src/extensions/lsp/index.ts` | `withTimeout` nao aceitava `AbortSignal` nem anexava `.catch(() => {})` a promessa perdedora (gerando `unhandledRejection` quando a operacao falhava apos timeout/cancelamento); `start()` nao checava `signal?.aborted` antes de `spawn` nem anexava listener `child.on("error")` (crash em `ENOENT`/`EACCES` sincrono); notificacao `publishDiagnostics` nao validava o payload de fio (`uri`/`diagnostics`); `ensureDocumentForTool`/`runOnDocument` nao encaminhavam `signal`; `diagnosticsForPath` engolia aborto e `lateAdvisory` podia enfileirar string vazia. | `withTimeout` suporta `signal`, limpa listeners/timer e silencia rejeicao tardia da promessa; `start()` verifica `signal?.aborted`, registra `child.on("error")` e repassa `signal` ao `InitializeRequest`; payload de `publishDiagnostics` validado antes de `diagnostics.set`; `signal` propagado nas ferramentas LSP e aborto preservado em `diagnosticsForPath`; enfileiramento de aviso tardio ignorado se vazio. | corrigido |
| U02-EXT29-006 | media | `src/extensions/lsp/render.ts` | `formatUnknownResult` fazia `JSON.stringify(value, null, 2)` sem fallback quando `JSON.stringify` retorna `undefined` (funcoes/symbols); `registerDiagnosticsRenderer` exibia texto de diagnosticos de servidores LSP externos no TUI sem remover sequencias de escape ANSI/OSC/C1. | Fallback `JSON.stringify(value, null, 2) ?? String(value)` em `formatUnknownResult`; sanitizacao com `sanitizarTextoPlano` em `registerDiagnosticsRenderer`. | corrigido |
| U02-EXT29-007 | media | `src/extensions/lsp/tools.ts` | `lsp_call_hierarchy` e `lsp_code_action` assumiam que o servidor LSP sempre retorna arrays bem formados e `lsp_code_action` aceitava `apply` nao-inteiro (ex.: `1.5`, `NaN`). | Validacao `Array.isArray` em `prepareCallHierarchy` e `codeAction` (filtrando itens nao-registro com `isRecord`) e `Number.isInteger(p.apply)` antes de indexar acoes. | corrigido |
| U02-EXT29-008 | baixa | `src/extensions/lsp/_shared/{types,runner,output}.ts`, `src/extensions/lsp/index.ts`, `src/extensions/init/index.ts` | Codigo morto sem chamadores em todo o repositorio (`CommandRunResult`, `diagnosticExitCodes`, `runCommand`, `textFromContent`, `appendTextContent`, `commandOutput`, `formatCommandIssue`, `formatDiagnosticOutput`, `void hasIssueOutput;`) e `export { CONTEXT_FILE_CANDIDATES }` intercalado no meio dos `import` em `init/index.ts`. | Removidos simbolos mortos em `lsp/_shared` e `lsp/index.ts`; movido re-export de `init/index.ts` para apos todos os `import`. | corrigido |
| U02-EXT29-009 | alta | `src/extensions/diagnostics/observability/body-capture.ts` | `createRawApiBodyCapture` nao recusava diretorio symlink em `NYCODE_OTEL_RAW_API_BODIES_DIR`, `measureDirBytes` usava `statSync` (seguindo symlinks), gravação de `req`/`res` e `index.jsonl` podia sobrescrever symlinks preexistentes, `sanitizeValue` entrava em recursao infinita em objetos ciclicos (`RangeError`) e `JSON.stringify(undefined)` quebrava `Buffer.byteLength`. | `lstatSync` recusa raiz/index symlink e mede apenas `isFile()`; arquivos de corpo criados com `flag: "wx"` e modo `0o600`; `WeakSet` impede ciclos em `sanitizeValue`; fallback `JSON.stringify(sanitized) ?? "null"`. | corrigido |
| U02-EXT29-010 | alta | `src/extensions/diagnostics/observability/otel-config.ts` | `readSettingsFile` aceitava JSON nao-objeto (`null`/array); `createHeadersProvider` aceitava cabecalhos com `\r`/`\n`/`\0` (risco de CRLF/header injection) ou chave `"__proto__"` vindos do script `otelHeadersHelper`. | Validacao de objeto simples em `readSettingsFile`; rejeicao de nomes/valores com `[\r\n\0]` e chave `"__proto__"` em `createHeadersProvider`. | corrigido |
| U02-EXT29-011 | media | `src/extensions/diagnostics/observability/otlp-export.ts` | Conjunto `dito` (dedup de erros de exportacao OTLP) crescia sem limite em sessoes longas; `mkdirSync` nao passava `mode: 0o700`. | Cap em `dito` (`size > 500` limpa) e `mkdirSync(..., { recursive: true, mode: 0o700 })`. | corrigido |
| U02-EXT29-012 | media | `src/extensions/diagnostics/observability/span-trail.ts` | `estavel()` (serializacao canonica do detector de laco) entrava em estouro de pilha (`RangeError`) em entradas ciclicas ou profundamente aninhadas. | Adicionado `WeakSet` de ancestralidade (`seen`) e limite de profundidade (`40`) em `estavel()`, retornando `"[Circular]"` / `"[Depth]"`. | corrigido |
| U02-EXT29-013 | media | `src/extensions/diagnostics/doctor.ts` | Regex de expansao de `$HOME` (`/^\$\{?HOME\}?/`) casava `$HOME_DIR/h.sh` e `${HOME/h.sh` incorretamente como `$HOME`. | Regex corrigida para `/^(?:\$\{HOME\}\|\$HOME)(?=\/\|$)/`, exigindo delimitacao valida de variavel e separador de caminho. | corrigido |
| U02-EXT29-014 | alta | `src/extensions/diagnostics/issue-log.ts` | `lerCaixa` alocava `Buffer.alloc(size - base)` sem limite superior (risco de OOM em arquivo `inbox.tsv` gigante) e tinha import inline de tipo `typeof import("node:fs")`. | Leitura limitada a `MAX_CAIXA_LEITURA = 4 MiB` por chamada (avancando `offset` quando um bloco de 4 MiB nao contem `\n` para nao travar) e substituicao por `import type * as fs from "node:fs"` no topo. | corrigido |
| U02-EXT29-015 | media | `src/extensions/diagnostics/panel.ts` | Causas desconhecidas de cache miss (`r.cache`) eram interpoladas sem sanitizacao no painel TUI (risco de escape ANSI/OSC); derivacao padrao de `caminhoTrilha` usava `/[^/]*$/`, falhando em caminhos com `\`. | Sanitizacao de causas desconhecidas com `limpo(causa)` e regex `/[^/\\]*$/` para `caminhoTrilha`. | corrigido |
| U02-EXT29-016 | media | `src/extensions/diagnostics/index.ts` | `til()` fazia `startsWith(home)` sem checar fronteira de caminho (`/home/u` abreviava `/home/uu/...`); `relayar` media truncamento em caracteres UTF-16 (`length`) em vez de bytes UTF-8 (`MAX_LINHA = 2048`) e nao passava `mode: 0o600`; `podarInbox` usava `statSync` sem `try/catch` por arquivo (um symlink quebrado abortava a poda do restante e seguia symlinks); `crashesAnteriores` nao descartava itens `null`/primitivos; `globalThis[DOCTOR]` nao era removido em `session_shutdown`. | `til` delega para `abreviarHome`; `relayar` limita por `Buffer.byteLength` (`<= 2048`) e grava com `{ mode: 0o600 }`; `podarInbox` isola cada entrada com `try/catch`, `lstatSync` e `st.isFile()`; `crashesAnteriores` ignora itens nao-objeto; `session_shutdown` executa `limparDoctor` removendo `g[DOCTOR]`. | corrigido |

## TDD

Todos os testes abaixo foram escritos para reproduzir cada defeito confirmado; como a regra do dono (2026-12-02) proibe executar o runner, registra-se a falha esperada sem a correcao:

| ID | Arquivo de teste | Caso de teste | Falha esperada sem a correcao |
| --- | --- | --- | --- |
| U02-EXT29-001 | `test/extensions/lsp/config.test.ts` | `handles null trust store JSON without crashing and writes trust store with mode 0600`; `refuses to overwrite a symlinked trust store`; `strips ANSI escape sequences and newlines from untrusted configPath and binaries in trust prompt` | `readTrustStore` lancaria `TypeError` em JSON `null`; modo do arquivo ficaria sujeito a `umask` (`0o644`); symlink seria sobrescrito/seguido sem erro; prompt conteria sequencias `\x1b]52` e `\n` injetadas. |
| U02-EXT29-002 | `test/extensions/lsp/glob-paths.test.ts` | `accepts child paths whose filename starts with .. while rejecting parent traversal`; `collapses repeated ** segments so glob matching stays linear on slash-heavy paths`; `rejects directories in findExecutable and isExecutableAvailable` | `isSubPathOrSame(root, path.join(root, "..notes.ts"))` retornaria `false`; padrao `**/**/**/**/**/**/**/x.ts` sofreria backtracking exponencial; `findExecutable` retornaria um diretorio executavel no `PATH`. |
| U02-EXT29-003 | `test/extensions/lsp/glob-paths.test.ts` | `property: applyTemplate substitutes {root} and applyTemplateRecord skips __proto__` | `Object.prototype.hasOwnProperty.call(res, "__proto__")` ou mutacao de prototipo ocorreria ao copiar chave `"__proto__"`. |
| U02-EXT29-004 | `test/extensions/lsp/post-edit.test.ts` | `ignores non-file URIs without throwing` | `store.set(..., "untitled:1", ...)` lancaria `ERR_INVALID_URL_SCHEME` / erro de conversao em `uriToFilePath`. |
| U02-EXT29-005 | `test/extensions/lsp/post-edit.test.ts` | `withTimeout aborts promptly on signal and suppresses late rejection from losing promise` | `withTimeout` ignoraria o `AbortSignal` (estourando timeout) e a rejeicao tardia da promessa geraria `unhandledRejection` no processo Node. |
| U02-EXT29-006 | `test/extensions/lsp/extension.test.ts` | `formatUnknownResult handles values where JSON.stringify returns undefined`; `registerDiagnosticsRenderer strips terminal escape sequences from diagnostic output` | `formatUnknownResult(() => {})` retornaria `undefined` em vez de string; renderer incluiria `\x1b[31m` / `\x1b]52` crus no texto renderizado. |
| U02-EXT29-007 | `test/extensions/lsp/v2/lsp-v2.test.ts` | `handles malformed non-array codeAction and prepareCallHierarchy responses and non-integer apply indices` | `codeAction` com resposta `{ invalid: true }` lancaria `TypeError: actions.length` ou `filter is not a function`; `apply: 0.5` acessaria `actions[0.5]` fora de controle em vez de reportar indice invalido. |
| U02-EXT29-009 | `test/extensions/diagnostics/otlp-and-bodies.test.ts` | `refuses symlink RAW_API_BODIES dir and tolerates undefined and cyclic payloads` | Diretorio symlink gravaria arquivos fora do caminho esperado; payload `undefined` falharia em `Buffer.byteLength(undefined)`; payload ciclico lancaria `RangeError: Maximum call stack size exceeded`. |
| U02-EXT29-010 | `test/extensions/diagnostics/otlp-and-bodies.test.ts` | `drops CRLF, NUL, and __proto__ headers from otelHeadersHelper` | Cabecalhos contendo `\r\n`, `\0` ou chave `__proto__` seriam preservados no mapa retornado por `createHeadersProvider`. |
| U02-EXT29-011 | `test/extensions/diagnostics/observability/otlp-export.test.ts` | `propriedade: redigirTextoTelemetria é idempotente, remove segredos gerados e resiste a redator com erro` | Valida invariantes de redacao e resistencia a excecoes no exportador OTLP; limite de `dito` e `0o700` verificados por leitura e cobertura dos testes de exportacao existentes. |
| U02-EXT29-012 | `test/extensions/diagnostics/observability/span-trail.test.ts` | `propriedade: guarda de laço é invariante à ordem das chaves e tolera objetos cíclicos` | `guarda.aoChamar` com objeto ciclico lancaria `RangeError: Maximum call stack size exceeded` dentro de `estavel()`. |
| U02-EXT29-013 | `test/extensions/diagnostics/doctor.test.ts` | `hooks: $HOME_DIR e ${HOME sem fechar não expandem como $HOME; ${HOME}/b/h.sh expande` | `$HOME_DIR/h.sh` seria expandido para `/home/u_DIR/h.sh` (retornando `ok` indevidamente) e `${HOME/h.sh` para `/home/u/h.sh`. |
| U02-EXT29-014 | `test/extensions/diagnostics/issue-log.test.ts` | `lerCaixa: limita leitura por chamada a 4 MiB e avança offset em bloco gigante sem quebra de linha` | `lerCaixa` pediria `10 MiB` numa unica alocacao (`maxRequested = 10 MiB > 4 MiB`) e retornaria `offset = 0` travando leituras subsequentes. |
| U02-EXT29-015 | `test/extensions/diagnostics/panel.test.ts` | `aba eventos: sanitiza causa desconhecida de cache miss e resolve caminhoTrilha com separador Windows` | Saida conteria bytes de controle `\x1b[31m`/`\x1b]52` da chave de `r.cache` e o rodape nao derivaria `C:\Users\u\traces.jsonl` de `C:\Users\u\diag.jsonl`. |
| U02-EXT29-016 | `test/extensions/diagnostics/index.test.ts` | `til: HOME=/home/u não abrevia prefixo irmão /home/uu no /diagnostico trace`; `session_shutdown remove o manipulador global DOCTOR`; `podarInbox ignora symlink quebrado e diretório sem abortar a poda de arquivos antigos`; `crashes.json com entradas null ou primitivas não derruba session_start`; `relayar trunca linha UTF-8 multibyte em <= 2048 bytes e cria inbox com modo 0600` | `/diagnostico trace` geraria `~u/diag/diag.jsonl`; `globalThis[DOCTOR]` permaneceria definido apos shutdown; `podarInbox` pararia no `statSync` do symlink quebrado deixando `inbox-c-velho.tsv` em disco; `crashes.json` com `null` abortaria o loop antes de `crash-valido`; `relayar` escreveria > 2048 bytes UTF-8 com modo padrao `0o644`. |

## Estrutura

- **Antes**: 0 violacoes (28 arquivos `src` + 23 arquivos `test`; max 753 linhas em `src/extensions/diagnostics/index.ts`; max 7 arquivos/dir em `src/extensions/lsp`, `test/extensions/diagnostics` e `test/extensions/lsp`).
- **Depois**: 0 violacoes (28 arquivos `src` + 23 arquivos `test`; max 781 linhas em `src/extensions/diagnostics/index.ts`; max 7 arquivos/dir preservado em todos os diretorios — todos os novos testes foram adicionados aos arquivos de teste existentes para nao ultrapassar o limite de 7 arquivos por diretorio).

## Mapa de renomeacoes

Nenhuma renomeacao ou movimentacao de arquivos foi necessaria.

## Tipagem estrita (ADR-0037)

- **Scan estatico (`any`, inline `import(`, `.js` relativo, `@ts-ignore`, `@ts-expect-error`, `!`)**: 0 ocorrencias em todos os 51 arquivos de codigo (`src/` e `test/`) da lane EXT29.
- **Alargamentos / estreitamentos sob `--exactOptionalPropertyTypes --noUncheckedIndexedAccess --noImplicitOverride --noFallthroughCasesInSwitch`**:
  - `src/extensions/diagnostics/issue-log.ts`: `Humano.correcao?: string | undefined` alargado explicitamente (em vez de omitir a chave) porque `test/extensions/diagnostics/issue-log.test.ts:271` faz `assert.deepEqual` esperando a propriedade propria `correcao: undefined`; demais campos opcionais (`adicionar`, `erroDeProvedor`, `humano`) estreitados com spreads condicionais e `lerCaixa` estreitado sob `noUncheckedIndexedAccess`.
  - `src/extensions/diagnostics/observability/wire-observer.ts`: `delete h.obs` em vez de `h.obs = undefined`.
  - `src/extensions/diagnostics/observability/{otel-config,otlp-export,schema,span-trail}.ts`: spreads condicionais em opcoes opcionais (`parentSpanId`, `attributes`, `limites`, configuracoes OTel), remocao de `!` (`o.filtro!`, `point.boundaries[i]!`) e estreitamento de `lerTraceparent`.
  - `src/extensions/diagnostics/{base,doctor,panel,index}.ts`: spreads condicionais em `entradaValida`, `ach`, `verificar`, `blocosDoctor`, `montar`; remocao de todos os `!` em `doctor.ts` e `panel.ts`; remocao de casts evitaveis (`c as ThemeColor`, `as Error | undefined`) em `index.ts`.
  - `src/extensions/lsp/{_shared/glob,_shared/paths,_shared/config/config,diagnostics,render,index,tools,client}.ts`: estreitamento de `normalized[i]`, spreads condicionais em `resolveCommand`/`cleanMatchableFields`/`parseLspItems`/`diagnostics.set`, remocao de `buf[end]!` e casts redundantes (`as Error`, `verdictLine(...) as string`, `as LspConfigFile`).
  - Casts mantidos em fronteira de biblioteca/TypeBox com comentario justificativo de 1 linha (ADR-0037): `src/extensions/lsp/tools.ts` (`params as unknown as PositionInput...` porque `position: TObject` apaga os campos estaticos enquanto TypeBox valida em runtime) e `src/extensions/lsp/client.ts` (`anyConnection` para handlers de string nao tipados em `vscode-jsonrpc`).
  - Todos os testes de `test/extensions/diagnostics/**` e `test/extensions/lsp/**` limpos de `any`, `as never` evitaveis, imports inline (`await import("node:fs")`) e `!`.
- **Contagem de erros `tsc`**: nao medida (OWNER RULE — proibido rodar `tsc`).

## Testes

- **Baseline**: `./test.sh` verde em `a0883ea11` (execucao de testes proibida pela regra do dono 2026-12-02 durante a lane).
- **Regressoes e testes de propriedade (`fast-check`) adicionados (29 casos)**:
  - `test/extensions/lsp/config.test.ts` (3 casos: trust store JSON null + `0o600`, recusa symlink, sanitizacao ANSI/newline no prompt)
  - `test/extensions/lsp/glob-paths.test.ts` (5 casos: `..` filho vs traversal, colapso de `**` contra ReDoS, recusa diretorio em `findExecutable`/`isExecutableAvailable`, propriedades `fast-check` para `globToRegExp` e `applyTemplate`/`applyTemplateRecord`)
  - `test/extensions/lsp/post-edit.test.ts` (2 casos: URIs nao-`file:`, `withTimeout` com `AbortSignal` e supressao de rejeicao tardia)
  - `test/extensions/lsp/extension.test.ts` (2 casos: `formatUnknownResult` para `undefined`, `registerDiagnosticsRenderer` sanitizando escape)
  - `test/extensions/lsp/v2/lsp-v2.test.ts` (1 caso: respostas malformadas em `codeAction`/`prepareCallHierarchy` e indice `apply` nao-inteiro)
  - `test/extensions/diagnostics/otlp-and-bodies.test.ts` (2 casos: CRLF/NUL/`__proto__` em `otelHeadersHelper`, symlink/ciclico/`undefined` em `RAW_API_BODIES`)
  - `test/extensions/diagnostics/observability/otlp-export.test.ts` (1 propriedade `fast-check`: `redigirTextoTelemetria`)
  - `test/extensions/diagnostics/observability/span-trail.test.ts` (2 propriedades `fast-check`: `lerTraceparent` e `criarGuardaLaco` invariante a ordem de chaves + objetos ciclicos)
  - `test/extensions/diagnostics/doctor.test.ts` (2 casos: `$HOME_DIR`/`${HOME` + propriedade `fast-check` para `abreviarHome`)
  - `test/extensions/diagnostics/issue-log.test.ts` (3 casos: limite de 4 MiB em `lerCaixa` + propriedades `fast-check` para `redigir` e `humano`)
  - `test/extensions/diagnostics/panel.test.ts` (1 caso: sanitizacao de causa desconhecida de `r.cache` e `caminhoTrilha` com `\`)
  - `test/extensions/diagnostics/index.test.ts` (5 casos: `til` fronteira HOME, limpeza de `DOCTOR` no shutdown, `podarInbox` com symlink quebrado/pasta, `crashes.json` com `null`/primitivos, `relayar` UTF-8 multibyte `<= 2048` bytes + `0o600`)
- **Formatacao e lint estatico**: `biome check --write` executado nos 43 arquivos modificados e `biome check` verificado em todos os 50 arquivos TS/MJS da lane com 0 erros, 0 avisos e 0 infos.

## Achados herdados

| ID | Origem | Arquivo | Reavaliacao | Evidencia |
| --- | --- | --- | --- | --- |
| `S02B0-005` | `docs/audits/plano-remediacao-2026-11-27.md` (linha 541) | `src/extensions/lsp/client.ts`, `src/extensions/lsp/index.ts` | corrigido de fato | `LspClient.cleanupFailedStart` encerra processo filho e limpa timers/conexoes em falha de inicializacao; `LspManager` remove o cliente falho e aplica backoff exponencial antes de tentar novo spawn, coberto por `test/extensions/lsp/init-failure-retry.test.ts`. |

## Ripples fora do escopo

Nenhum ripple obrigatorio: todas as assinaturas publicas consumidas fora da lane (`claude-compat/matrix.ts`, `Symbol.for("nycode:diag")`, `Symbol.for("nycode:doctor")`, testes em `test/extensions/claude-compat/`, `test/core/compaction/` e `test/suite/models/`) foram preservadas intactas (confirmado via `rg`).

Observacao informativa fora do escopo (sem bloqueio): `src/extensions/_shared/ui/a11y.ts:91` possui parametro `ui: any` (pertencente a outra lane `_shared`).

## Candidatos a teste de propriedade

Implementados nesta lane com `fast-check`:
- `globToRegExp` (`test/extensions/lsp/glob-paths.test.ts`)
- `applyTemplate` / `applyTemplateRecord` (`test/extensions/lsp/glob-paths.test.ts`)
- `redigirTextoTelemetria` (`test/extensions/diagnostics/observability/otlp-export.test.ts`)
- `lerTraceparent` (`test/extensions/diagnostics/observability/span-trail.test.ts`)
- `criarGuardaLaco` (`test/extensions/diagnostics/observability/span-trail.test.ts`)
- `abreviarHome` (`test/extensions/diagnostics/doctor.test.ts`)
- `redigir` (`test/extensions/diagnostics/issue-log.test.ts`)
- `humano` (`test/extensions/diagnostics/issue-log.test.ts`)

Candidatos remanescentes para rodadas futuras (nao bloqueantes):
- `lerCaixa` com sequencias arbitrarias de linhas TSV, escapes `\t`/`\n` e quebras parciais em offsets aleatorios (`src/extensions/diagnostics/issue-log.ts`)
- `PainelDiagnostico.render(w)` garantindo `visibleWidth(line) <= w` para larguras `>= 40` e textos arbitrarios (`src/extensions/diagnostics/panel.ts`)

## O que nao foi feito e por que

- Execucao de testes (`vitest`), verificacao de tipos (`tsc --noEmit`), build, cobertura e `structure.py` nao foram rodados por determinacao explicita da regra do dono (2026-12-02) no contrato de lane — serao executados na onda centralizada de verificacao.
- `packages/coding-agent/CHANGELOG.md` nao foi alterado por estar fora dos caminhos exclusivos da lane EXT29 e porque o trabalho ocorre na branch do epico (`epic/codebase-review-2026-12-01`) em paralelo com outras lanes.

## Diario

- 2026-12-04: Leitura integral do contrato de lane, `AGENTS.md`, ADRs 0034..0039, modelo `01b-coding-agent-core-rest-a.md`, particao EXT29 e achado herdado `S02B0-005` (`corrigido de fato`).
- 2026-12-04: Leitura integral de todos os 51 arquivos de codigo da lane (28 `src` + 23 `test`) e verificacao de chamadores externos via `rg`.
- 2026-12-04: Lote 1 (`init` + `lsp`, `U02-EXT29-001..008`): corrigidos `init/index.ts` e todos os modulos `lsp/**`; adicionados testes de regressao e `fast-check` em `config.test.ts`, `glob-paths.test.ts`, `post-edit.test.ts`, `extension.test.ts` e `v2/lsp-v2.test.ts`.
- 2026-12-04: Lote 2 (`diagnostics/observability`, `U02-EXT29-009..012`): corrigidos `body-capture.ts`, `otel-config.ts`, `otlp-export.ts`, `schema.ts`, `span-trail.ts` e `wire-observer.ts`; limpos `any`/imports inline e adicionados testes de regressao e `fast-check` em `otlp-and-bodies.test.ts`, `otlp-export.test.ts`, `span-trail.test.ts` e `detector.test.ts`.
- 2026-12-04: Lote 3 (`diagnostics` core/UI, `U02-EXT29-013..016`): corrigidos `base.ts`, `doctor.ts`, `issue-log.ts`, `panel.ts` e `index.ts`; limpos `any`/`!` e adicionados testes de regressao e `fast-check` em `doctor.test.ts`, `issue-log.test.ts`, `modal.test.ts`, `panel.test.ts`, `index.test.ts`, `diagnostic-context.test.ts`, `observability-integration.test.ts` e `trace-correlation.test.ts`.
- 2026-12-04: Auditoria estatica completa (0 `any`, 0 imports inline, 0 `!`, 0 `.js` relativos, max 781 linhas, max 7 arquivos/dir), `biome check --write` limpo em todos os 50 arquivos TS/MJS da lane e consolidacao do relatorio final.
