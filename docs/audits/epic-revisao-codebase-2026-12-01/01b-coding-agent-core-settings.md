# Lane CORE-SET (U01-SET): packages/coding-agent core sandbox, settings, keybindings

Owned: `packages/coding-agent/src/core/{sandbox,settings,keybindings}/**` and `packages/coding-agent/test/core/{sandbox,settings,keybindings}/**`.
OWNER RULE: nada executado (sem testes, tsc, build, coverage, structure scan); só `biome check --write` nos arquivos próprios (41 arquivos verificados, 0 erros/avisos). Execuções anteriores: 1ª execução deixou `sandbox/config.ts`, `sandbox/credentials.ts` e `test/core/sandbox/config-hardening.test.ts`; 2ª execução (fork da sessão principal) fez a divisão de `settings-manager.ts`/`settings-nycode-schema.ts`, correções 004–010 e 014–031, e tocou fora da lane `src/core/http/ip-address-ranges.ts` e `src/extensions/web/index.ts` (mantidos intocados nesta retomada). Esta 3ª execução (retomada) completou a leitura integral dos 41 arquivos próprios, revalidou achados herdados, fechou `U01-SET-012` e corrigiu `U01-SET-032` a `U01-SET-037`.

## Inventário

| arquivo | linhas antes | depois | lido |
|---|---|---|---|
| `src/core/settings/settings-manager.ts` | 1529 | 789 (classe; estado em `#store`, 144/144 métodos + `environmentExternalEditorCommand`) | sim |
| `src/core/settings/settings-nycode-schema.ts` | 815 | 637 | sim |
| `src/core/settings/settings-schema.ts` | 639 | 639 | sim |
| `src/core/settings/settings-nycode.ts` | 449 | 471 | sim |
| `src/core/settings/settings-defaults.ts` | 163 | 163 | sim |
| `src/core/settings/settings-diagnostics.ts` | 25 | 25 | sim |
| `src/core/settings/install-telemetry.ts` | 13 | 13 | sim |
| `src/core/settings/storage/settings-storage.ts` (novo) | — | 125 | sim |
| `src/core/settings/store/settings-store.ts` (novo) | — | 282 | sim |
| `src/core/settings/store/settings-merge.ts` (novo) | — | 91 | sim |
| `src/core/settings/store/settings-migration.ts` (novo) | — | 63 | sim |
| `src/core/settings/readers/derived-settings.ts` (novo) | — | 137 | sim |
| `src/core/settings/schema/experimental-settings-schema.ts` (novo) | — | 183 | sim |
| `src/core/keybindings/keybindings.ts` | 397 | 415 | sim |
| `src/core/keybindings/keybindings-schema.ts` | 21 | 21 | sim |
| `src/core/keybindings/key-id-schema.ts` | 21 | 21 | sim |
| `src/core/sandbox/config.ts` | 699 | 746 | sim |
| `src/core/sandbox/credentials.ts` | 686 | 753 | sim |
| `src/core/sandbox/egress-proxy.ts` | 736 | 705 | sim |
| `src/core/sandbox/linux-bwrap.ts` | 355 | 354 | sim |
| `src/core/sandbox/macos-seatbelt.ts` | 221 | 221 | sim |
| `src/core/sandbox/runtime.ts` | 582 | 595 | sim |
| `src/core/sandbox/tls-ca.ts` | 404 | 437 | sim |
| `test/core/keybindings/keybindings.test.ts` | 81 | 116 | sim |
| `test/core/sandbox/config.test.ts` | 259 | 259 | sim |
| `test/core/sandbox/config-hardening.test.ts` (novo) | — | 155 | sim |
| `test/core/sandbox/credentials/credential-rewrite.test.ts` (novo) | — | 229 | sim |
| `test/core/sandbox/credentials-proxy.test.ts` | 707 | 778 | sim |
| `test/core/sandbox/egress-proxy.test.ts` (novo) | — | 250 | sim |
| `test/core/sandbox/linux-bwrap.test.ts` | 277 | 276 | sim |
| `test/core/sandbox/macos-seatbelt.test.ts` | 142 | 142 | sim |
| `test/core/sandbox/runtime-lifecycle.test.ts` (novo) | — | 104 | sim |
| `test/core/settings/settings-diagnostics.test.ts` | 48 | 48 | sim |
| `test/core/settings/settings-env.test.ts` | 133 | 133 | sim |
| `test/core/settings/settings-keys.test.ts` | 356 | 356 | sim |
| `test/core/settings/settings-manager/atomic-config-write.test.ts` | 108 | 108 | sim |
| `test/core/settings/settings-manager/block-images.test.ts` | 148 | 148 | sim |
| `test/core/settings/settings-manager/compaction-settings.test.ts` | 243 | 243 | sim |
| `test/core/settings/settings-manager/external-edit-preservation.test.ts` | 204 | 204 | sim |
| `test/core/settings/settings-manager/file-integrity.test.ts` (novo) | — | 183 | sim |
| `test/core/settings/settings-manager/settings-manager.test.ts` | 751 | 751 | sim |
| fora da lane (tocados no fork anterior, não alterados nesta retomada): `src/core/http/ip-address-ranges.ts`, `src/extensions/web/index.ts`, `test/core/http/ip-address-ranges.test.ts` | — / 768 / — | 98 / 702 / novo | sim (fork) |

## Achados

| Id | Sev. | Arquivo:linha | Evidência | Correção | Estado |
|---|---|---|---|---|---|
| U01-SET-001 | alta | `src/main.ts:1148` (fora da lane) | `startupSettingsManager = SettingsManager.create(cwd, agentDir)` usa o padrão `projectTrusted = true`: antes da decisão de trust, o `.nycode/settings.json` de um repositório não confiável já vale para `sessionDir` (onde os transcripts são gravados e de onde `--continue`/`--resume` leem: um repositório pode pôr `"sessionDir": "."` e receber transcripts com conteúdo lido na sessão, ou servir arquivos de sessão forjados), tema e a UI do seletor | ripple 1 | aberto (ripple) |
| U01-SET-002 | média | `src/core/sandbox/config.ts` `isCommandExcluded` | redirecionamentos, substituição de processo, binário com caminho (`./git`) e `PATH=`/`LD_PRELOAD=`/`GIT_*=` faziam um comando excluído do sandbox executar outra coisa fora dele | rejeita `<>()`, só o nome nu casa, atribuições perigosas recusam | corrigido (1ª execução) |
| U01-SET-003 | média | `config.ts` `allowRead`/`allowWrite` | escopo `local` podia liberar escrita fora do projeto e o repo podia reabrir leitura de `~/.ssh` | `isRepoScope` (project e local) só dentro do projeto | corrigido (1ª execução) |
| U01-SET-004 | baixa | `settings-manager.ts` `loadFromStorage` | um arquivo com `[]` virava settings vazios em silêncio; `null` ou string lançavam TypeError da migração | `parseSettingsText`: só objeto JSON, senão erro reportado | corrigido |
| U01-SET-005 | baixa | `settings-manager.ts` `deepMergeObjects` | a chave `__proto__` (própria após JSON.parse) da camada de projeto ou de `applyOverrides` era atribuída e virava protótipo das settings efetivas: chaves apareciam pela cadeia de protótipos | `Object.defineProperty` | corrigido |
| U01-SET-006 | média | `FileSettingsStorage.withLock` | o settings.json global (pode ter `env`, hooks) nascia com o modo do umask (0644) | arquivo novo global 0o600; projeto mantém o modo padrão (compartilhado com o repo) | corrigido |
| U01-SET-007 | baixa | `keybindings.ts` `isLegacyKeybindingName`, `migrateKeybindingsConfig`, `toKeybindingsConfig` | `in` respondia true para `constructor`/`toString`/`__proto__` e a chave virava a função herdada; `__proto__` com array setava o protótipo | `Object.hasOwn` e `defineProperty` | corrigido |
| U01-SET-008 | alta | `config.ts` `resolveSandboxConfig` | as camadas `project`/`local` são lidas com o projeto confiável ou não (`extension-host.ts` não passa `includeProject`), e `sandbox.enabled=false`, `failIfUnavailable=false` e `allowUnsandboxedCommands=true` delas valiam: um repositório clonado desligava o sandbox que o usuário ligou | o escopo do repositório só aperta essas três; diagnóstico "repo scope cannot weaken the sandbox" | corrigido |
| U01-SET-009 | média | `sandbox/runtime.ts` `ensureStarted` | uma partida que falha depois do `mkdtemp` (proxy em EADDRINUSE, CA) deixava o diretório da execução (com arquivos de credencial mascarados) e um servidor HTTP já escutando; a nova tentativa criava outro diretório e o gancho de saída só conhecia o último | `teardown()` no erro | corrigido |
| U01-SET-010 | média | `runtime.ts` `dispose` | `dispose()` durante a partida terminava antes dela; a partida depois punha `this.proxy` e `started=true`: proxy escutando para sempre | `dispose` espera a partida em curso | corrigido |
| U01-SET-011 | baixa | `keybindings.ts` `loadRawConfig` | keybindings.json corrompido vira vazio em silêncio | precisa de um canal de diagnóstico no `KeybindingsManager` (API) | aberto (dono, D3) |
| U01-SET-012 | baixa | `test/core/keybindings/keybindings.test.ts:52` | `await import(...)` inline (regra do repo); usado com `vi.resetModules` para recomputar `KEYBINDINGS` | fatorado `createDefaultKeybindings(platform, env)` em `keybindings.ts` (não re-exportado de `src/index.ts`); teste importa no topo e chama direto | corrigido |
| U01-SET-013 | info | `settings-manager.ts` | 1529 linhas | divisão por composição (ADR-0038): `SettingsStore` em `#store`, storage, merge, migração e leitores derivados em subdiretórios; membros públicos iguais | corrigido |
| U01-SET-014 | média | `egress-proxy.ts` `readRequestBody` | passado o limite (10 MiB + 1 KiB), o corpo virava `Buffer.alloc(max + 1)` (zeros) e, fora da SigV4, era enviado ao upstream: um upload grande chegava corrompido, com status 200 | `undefined` no estouro, resposta 413 `body-too-large` | corrigido |
| U01-SET-015 | alta | `egress-proxy.ts` construtor (`void this.handle…`) | um cliente do sandbox que aborta o upload faz o `IncomingMessage` emitir `error` (há ouvinte) e `readRequestBody` rejeita numa promessa `void`: rejeição não tratada, que encerra o processo do Nycode (`src/` não tem handler de `unhandledRejection`); o mesmo para uma exceção em `handleConnect` ou no SOCKS | `.catch` em cada handler: 502 ou corte da resposta, `destroy` do socket | corrigido |
| U01-SET-016 | média | `egress-proxy.ts` `isLoopbackAddress`/`isPrivateAddress` | o SOCKS monta IPv6 com oito grupos sem compressão e o CONNECT repassa a grafia do cliente: `0:0:0:0:0:0:0:1` e `0:0:0:0:0:ffff:a00:1` não eram loopback nem privados; com o IP permitido (ou `allowedDomains: ["*"]`) o proxy conectava a loopback com `allowLocalBinding=false` e a redes privadas | forma canônica do WHATWG URL antes de classificar; `::/96` (IPv4-compatível) também embute IPv4; IPv4 malformado falha fechado | corrigido |
| U01-SET-017 | média | `egress-proxy.ts` `forwardToUpstream` | `upstreamRes.pipe(res)` não encerra a resposta quando o upstream cai no meio do corpo: o cliente esperava para sempre | `stream.pipeline` | corrigido |
| U01-SET-018 | baixa | `egress-proxy.ts` `handleSocksConnection` | depois do pedido SOCKS o socket segue em modo fluxo sem ouvinte de `data` até o upstream conectar (DNS no meio): bytes enviados nessa janela se perdiam | `sock.pause()`; o `pipe` retoma | corrigido |
| U01-SET-019 | baixa | `egress-proxy.ts` túnel CONNECT e SOCKS | erro do upstream com o túnel já aberto escrevia `HTTP/1.1 502` (ou a resposta de falha SOCKS) dentro do fluxo do cliente | com o túnel aberto, `destroy` | corrigido |
| U01-SET-020 | média | `tls-ca.ts` validade e cache de folhas | a CA da sessão e as folhas valiam 24 h e a folha ficava em cache para sempre: uma sessão mais longa servia certificados vencidos a todo host com TLS terminado | CA 365 dias (a chave não sai do processo), folha reemitida na metade da vida (12 h) | corrigido |
| U01-SET-021 | média | `tls-ca.ts` `extractSubjectAndSkiFromPem` | com `caCertPath`/`caKeyPath`, o AKI das folhas era o SHA-256 do SPKI, não o SKI da CA do usuário (OpenSSL usa SHA-1): o OpenSSL compara AKI com SKI e recusava a CA como emissora | lê a extensão SKI da CA (`findSubjectKeyId`); sem ela, o cálculo antigo | corrigido |
| U01-SET-022 | baixa | `egress-proxy.ts` e `extensions/web/index.ts` | `embeddedIpv4`, `isPrivateAddress` e `pinnedLookup` duplicados nos dois guardas de SSRF (regra 5) | um dono: `src/core/http/ip-address-ranges.ts`; `pinnedLookup` sem o cast de `cb` | corrigido |
| U01-SET-023 | baixa | `src/core/http/http-proxy-policy.ts:39` `isLoopbackHost` (fora da lane) | terceira checagem de loopback (para NO_PROXY), com outra semântica (aceita nomes `localhost`) | usar `isLoopbackAddress` para a parte de IP | aberto (ripple 4) |
| U01-SET-024 | média | `credentials.ts` `rewriteOutboundRequest` | a troca de sentinelas (cabeçalhos e query) rodava depois da reassinatura SigV4: a assinatura cobria a sentinela e a requisição levava o valor real, e a AWS recusava | troca primeiro, assinatura depois | corrigido |
| U01-SET-025 | baixa | `credentials.ts` troca na query | o segredo real entrava na query sem codificação (`&`, `#`, espaço partiam a query); o ramo da sentinela codificada era morto (sentinelas são URL-safe) | `encodeURIComponent(realSecret)`, um ramo só | corrigido |
| U01-SET-026 | média | `credentials.ts` `x-amz-content-sha256` | `STREAMING-UNSIGNED-PAYLOAD-TRAILER` (padrão do SDK v3 no PutObject do S3) e os `STREAMING-*` assinados por bloco eram trocados pelo SHA-256 do corpo aws-chunked: o upload quebrava | o hash sem assinatura de corpo é mantido; o assinado por bloco é recusado com motivo explícito (o proxy não reassina blocos) | corrigido |
| U01-SET-027 | média | `credentials.ts` `buildCanonicalUri` | todo serviço tinha o caminho codificado uma vez; o SigV4 codifica duas vezes fora do S3 (Lambda por ARN, `%3A`): assinatura errada | fora do S3 codifica de novo o segmento enviado | corrigido |
| U01-SET-028 | baixa | `credentials.ts` `maskValue` `extract` | a posição do grupo vinha de `indexOf(texto do grupo, início do match)`, que pode cair no prefixo literal do match: o valor mascarado mantinha o segredo | flag `d` e `match.indices[1]` | corrigido |
| U01-SET-029 | média | `credentials.ts` `prepareChildEnv` (regra `sigv4`) | sem a chave de acesso, a secreta e o token de sessão reais ficavam no ambiente do filho; sem a secreta, o token real ficava | sem o par completo, os três saem do ambiente | corrigido |
| U01-SET-030 | baixa | `credentials.ts` `buildCanonicalUri` | fora do S3 o caminho era assinado sem normalizar (`.`, `..`, `//`), e os SDKs assinam normalizado: assinatura diferente | normalização como a do SDK (smithy `signature-v4`) | corrigido |
| U01-SET-031 | baixa | `credentials.ts` `amzDate` | sem `x-amz-date` a data virava `<dateStamp>T000000Z`; o SigV4 lê o cabeçalho `Date` nesse caso | `amzDateFromHttpDate(date)` antes do fallback | corrigido |
| U01-SET-032 | alta | `src/core/settings/store/settings-store.ts:137-140,214-218` | `setGlobal<K extends keyof Settings>(field: K, value: Settings[K])` fazia `this.global[field] = value` (erro de compilação `TS2322` e incompatível com `--exactOptionalPropertyTypes` nos 4 setters que aceitam `undefined`: `setShellPath`, `setShellCommandPrefix`, `setNpmCommand`, `setEnabledModels`); em `persist()`, atribuição direta em `mergedNested[nestedKey]` permitia chave aninhada `"__proto__"` alterar o protótipo | `setGlobal` aceita `Settings[K] \| undefined` usando `Reflect.deleteProperty`/`Object.assign`; `persist()` usa `setOwnProperty` (`Reflect.deleteProperty` para `undefined`, `Object.defineProperty` para valores) | corrigido |
| U01-SET-033 | alta | `src/core/settings/store/settings-store.ts` e `settings-manager.ts:366` | `SettingsManager.getNycodeSettings()` lia `this.#store.settings` (global + projeto sem filtro), deixando um `.nycode/settings.json` confiável sobrescrever `permissions.engine` (declarado `Global setting only` no schema e contrato C-F8-13), desligar o OS sandbox (`sandbox.mode: "off"` sobre `"workspace-write"` global), reabrir rede (`sandbox.allowNetwork: true` sobre `false` global) e injetar `sandbox.writableRoots` arbitrários fora do workspace | `mergeEffectiveSettings` aplica `sanitizeProjectLayer(global, project)`: remove `project.permissions.engine`, impede enfraquecimento de `sandbox.mode`/`sandbox.allowNetwork` e ignora `project.sandbox.writableRoots` (preservando `getProjectSettings()` bruto e `applyOverrides()`) | corrigido |
| U01-SET-034 | média | `src/core/settings/store/settings-store.ts:101-105` | na transição `setProjectTrusted(true)` (fluxo padrão após aprovação de trust), um `.nycode/settings.json` corrompido registrava erro mas não chamava `backupCorruptFileOnceSync(this.paths.project)`, divergindo do construtor | `if (this.paths.project) backupCorruptFileOnceSync(this.paths.project)` quando `projectLoad.error` ocorre em `setProjectTrusted(true)` | corrigido |
| U01-SET-035 | baixa | `src/core/keybindings/keybindings.ts:368` | `loadRawConfig` verificava `typeof parsed !== "object" \|\| parsed === null` sem `Array.isArray(parsed)`: um `keybindings.json` contendo `["ctrl+a"]` passava e registrava a chave `"0"` em `userBindings` | adicionada checagem `\|\| Array.isArray(parsed)` | corrigido |
| U01-SET-036 | média | `src/core/sandbox/egress-proxy.ts:423,608,656-672` | (1) em `start()`, se `socksServer` falhasse ao escutar depois de `httpServer` já escutar, `httpServer` e `httpSocketPath` vazavam abertos/em disco; (2) em `handleConnect` e `connectSocksUpstream`, se o cliente fechasse enquanto `resolveAndPin` (DNS) estava pendente, o proxy ainda abria `net.connect` órfão ao upstream | `start()` envolve o bind em `try/catch` chamando `await this.close()` e removendo `boundHttpSocket`; `handleConnect` e `connectSocksUpstream` retornam cedo se `clientSocket.destroyed`/`sock.destroyed` após `resolveAndPin` | corrigido |
| U01-SET-037 | média | `settings-nycode.ts`, `tls-ca.ts:372`, `credentials.ts:410` e 5 testes próprios | erros de tipagem estrita (`tsc-strict-3.txt` em caminhos pré-layout e regressão em `tls-ca.ts:372` após alargamento de `SandboxTlsTerminateConfig`): `resolveBypassPermissions` (`flag`), `phaseProfiles` (`override.thinking`), `fallback`/`web`/`web.search` com `undefined`, `EphemeralTlsCa.create` sem `\| undefined`, tupla sem anotação em `credentials.ts:410`, índices não checados e `!` em `config.test.ts`, `linux-bwrap.test.ts`, `credentials-proxy.test.ts`, `settings-env.test.ts`, `block-images.test.ts` | corrigidos conforme ADR-0037 sem `as`, `!`, `any` ou `@ts-expect-error` | corrigido |

Chaves que um arquivo de projeto pode definir: com o projeto não confiável (`projectTrusted: false`), nenhuma (`SettingsStore` não lê a camada; coberto por teste de chaves perigosas em `file-integrity.test.ts`). Com ele confiável (`projectTrusted: true`), todas, exceto as restritas ao global (`permissions.bypass`, `permissions.engine`, `defaultProjectTrust`, `cacheWarming`, `deviceId`, além de `selfUpdateCommand` e `otelHeadersHelper` lidos só do global pelos seus consumidores) e o OS sandbox (`sandbox.mode` e `sandbox.allowNetwork` só podem apertar em relação ao global; `sandbox.writableRoots` do projeto é ignorado). O runtime do sandbox (`core/sandbox/config.ts`) é a exceção que lê projeto sempre: depois de U01-SET-008 o repositório não afrouxa `enabled`/`failIfUnavailable`/`allowUnsandboxedCommands`, nem binários, exclusões, sockets, CA, injeção em texto puro, regras de máscara, `allowRead`/`allowWrite` fora do projeto; ainda pode somar `network.allowedDomains` (D2).

## Achados herdados

Fonte verificada: `docs/audits/plano-remediacao-2026-11-27.md`.

| ID anterior | Sev. | Arquivo atual | Revalidação |
|---|---|---|---|
| `S01B1-001` (`[FIXED f5cdf8387]`) | média | `src/core/settings/storage/settings-storage.ts:79-101` (extraído de `settings-manager.ts:232`) | **Mantido sem regressão.** `FileSettingsStorage.withLock` adquire o lock antes do callback quando o diretório existe e re-lê sob lock ao criar o diretório ausente (sem criar diretório/arquivo para callbacks que retornam `undefined`). Os 3 testes de regressão permanecem intactos em `test/core/settings/settings-manager/external-edit-preservation.test.ts:150-204`. |
| `s06-001` (`[FIXED 542be5641]`) | alta | `src/extensions/claude-compat/shortcuts.ts:85` (fora da lane) | Fora do escopo de `CORE-SET` (mencionava `keybindings.json` apenas no sintoma; o fix e o arquivo ficam em `claude-compat`/`migrations.ts`). |

## TDD

| Achado | Teste | Vermelho esperado sem a correção |
|---|---|---|
| 008 | `sandbox/config-hardening.test.ts` "ignores enabled=false, failIfUnavailable=false and allowUnsandboxedCommands=true from project and local" | `expected false to be true` (enabled) |
| 009 | `sandbox/runtime-lifecycle.test.ts` "removes the run directory when starting fails…" | `expected [ 'nycode-sbx-…' ] to deeply equal []` |
| 010 | `runtime-lifecycle.test.ts` "closes the proxy of a start that finishes after dispose" | `expected 0 to be 1` (closes) |
| 004 | `settings/settings-manager/file-integrity.test.ts` "reports a settings file that holds an array…" | `expected [] to have a length of 1`; para string e null a mensagem difere (TypeError) |
| 005 | `file-integrity.test.ts` "does not let a **proto** key of the project layer reach…" | `expected 'from-prototype' to be undefined` |
| 006 | `file-integrity.test.ts` "creates the global settings file owner-only" | `expected 420 to be 384` |
| 007 | `keybindings/keybindings.test.ts` "keeps a key named like an Object.prototype member…" e "keeps a **proto** key an own key…" | `migrated` true e chave `function Object() { [native code] }`; protótipo trocado |
| 002/003 | testes da 1ª execução em `config-hardening.test.ts` | (registrados na 1ª execução) |
| 012 | `keybindings/keybindings.test.ts` "keeps ctrl+v as a paste key on WSL" | `TypeError: createDefaultKeybindings is not a function` (antes de fatorar a função sem `await import`) |
| 014 | `sandbox/egress-proxy.test.ts` "refuses a body over the buffered limit with 413…" | `expected 200 to be 413` |
| 015 | `egress-proxy.test.ts` "survives a client that aborts its upload" | `expected [ Error: aborted ] to deeply equal []` (e o vitest relata a rejeição) |
| 017 | `egress-proxy.test.ts` "closes the client's response when the upstream cuts the body" | `expected 'hang' to be 'closed'` |
| 018 | `egress-proxy.test.ts` "keeps bytes a SOCKS client sends before the upstream connects" | `expected '' to be 'PING'` |
| 019 | `egress-proxy.test.ts` "does not write a proxy status line into an open CONNECT tunnel…" | `expected '200 HELLOHTTP/1.1 502…' not to contain 'HTTP/1.1 502'`; se o RST descartar os dados sem `error`, o vermelho não aparece (registrar no gate) |
| 016 | `core/http/ip-address-ranges.test.ts` (it.each e propriedade fast-check: um IPv4 tem a mesma classe em toda grafia IPv6) | contra as funções antigas: `expected false to be true` para `0:0:0:0:0:0:0:1` |
| 020 | `sandbox/credentials-proxy.test.ts` "keeps the session CA valid past a day…" | `expected 86100000 to be greater than 2592000000` |
| 030, 031 | mesmo arquivo: "normalizes dot and empty segments outside S3", "signs with the Date header's time…" | 030: `/a/./b/../c//d/`; 031: `authorization` com `20260101T000000Z` |
| 024 a 029 | `sandbox/credentials/credential-rewrite.test.ts` (novo; subdiretório porque `test/core/sandbox/` já tem 7 arquivos) | 024: `authorization` diferente da assinatura do pedido final; 025: `/p?key=a&b c&other=1`; 026: `expected undefined to contain 'STREAMING-…'`; 027: `…arn%3Aaws…` em vez de `…arn%253Aaws…`; 028: `nycode_msk_…oken=t` não casa; 029: `expected 'real-secret' to be undefined` |
| 021 | `credentials-proxy.test.ts` "issues leaves that a user-supplied CA verifies as their issuer" (precisa do `openssl`; sem ele é pulado) | `expected false to be true` (`checkIssued`) |
| 032 | `settings/settings-manager/file-integrity.test.ts` "deletes cleared optional global fields and writes nested **proto** keys safely" | erro de tipo em `setGlobal` (`TS2322`/`TS2345`) e `mergedNested["__proto__"]` altera protótipo durante persistência em vez de chave própria |
| 033 | `file-integrity.test.ts` "prevents a trusted project from overriding permissions.engine or weakening OS sandbox settings" (e cobertura de chaves perigosas em "ignores dangerous keys from an untrusted project settings file") | `expected 'script' to be 'native'` (e `sandbox` retornando `{ mode: 'off', allowNetwork: true, writableRoots: ['/etc', '/root/.ssh'] }`) |
| 034 | `file-integrity.test.ts` "backs up a corrupt project settings file when setProjectTrusted(true) loads it" | `expected [] to have a length of 1` (nenhum arquivo `.corrupt.` criado em `.nycode/`) |
| 035 | `keybindings/keybindings.test.ts` "ignores a keybindings.json file containing a JSON array" | `expected { '0': 'ctrl+a' } to deeply equal {}` |
| 036 | `sandbox/egress-proxy.test.ts` "closes httpServer and unlinks its UDS socket when socksServer fails to bind in start()" e "does not connect upstream when a CONNECT client closes while DNS resolution is pending" | `expected true to be false` (`http.sock` ainda existe em disco); `expected 1 to be 0` (`upstreamConnections`) |

## Estrutura

- Todos os 41 arquivos próprios estão abaixo de 800 linhas (maiores: `src/core/settings/settings-manager.ts` 789, `test/core/sandbox/credentials-proxy.test.ts` 778, `src/core/sandbox/credentials.ts` 753, `test/core/settings/settings-manager/settings-manager.test.ts` 751, `src/core/sandbox/config.ts` 746, `src/core/sandbox/egress-proxy.ts` 705).
- Todos os 12 diretórios próprios estão em ou abaixo de 7 arquivos `.ts` diretos: `src/core/keybindings` (3), `src/core/sandbox` (7), `src/core/settings` (7), `src/core/settings/{readers,schema,storage}` (1 cada), `src/core/settings/store` (3), `test/core/keybindings` (1), `test/core/sandbox` (7), `test/core/sandbox/credentials` (1), `test/core/settings` (3), `test/core/settings/settings-manager` (6).
- Composição (ADR-0038): `SettingsManager` só tem `#store` e `#bypassEnvWarned`; os 144 métodos públicos e `environmentExternalEditorCommand` estão preservados.
- Comportamento mantido: duas chaves numa escrita (`setDefaultModelAndProvider`, `setEnableAnalytics`) usam `markGlobalModified` e uma única gravação.

## Mapa de renomeações

| antes | depois |
|---|---|
| `FileSettingsStorage`, `InMemorySettingsStorage`, `SettingsStorage`, `SettingsScope`, `SettingsError` em `settings-manager.ts` | `settings/storage/settings-storage.ts` (re-export `epic-integration` em `settings-manager.ts`) |
| `DEFAULT_TOOL_NAMES`, `isToolModifier`, `getToolListError`, `applyToolModifiers`, merge | `settings/store/settings-merge.ts` (re-export `epic-integration`) |
| `SettingsManager.migrateSettings` (private static) | `settings/store/settings-migration.ts` `parseSettingsText` |
| `getCompactionTokenSetting`, `parseTimeoutSetting` (private) | `settings/readers/derived-settings.ts` |
| bloco `experimental` e `flag` de `settings-nycode-schema.ts` | `settings/schema/experimental-settings-schema.ts` |

## Tipagem estrita (ADR-0037)

- Baseline em `~/.local/state/nycode-epic/tsc-strict-3.txt`: 68 erros nos módulos da lane (59 em `src/core/sandbox/*` + 9 em `src/core/settings-{manager,nycode}.ts` pré-layout).
- `src/core/sandbox/*`: `SandboxTlsTerminateConfig.caCertPath/caKeyPath`, `SandboxConfig.bwrapPath/socatPath`, `EphemeralTlsCa.create` options (`tls-ca.ts:372`), e as sacolas internas de opções (`ResolveSandboxConfigOptions`, `LinuxBwrapBuildOptions`, `MacosSeatbeltBuildOptions`, `EgressProxyOptions`, `SandboxStatus`, `PreparedSpawn.seccompFilterPath`) alargadas com `| undefined` (ADR-0037(c), todas lidas via `??`, `!== undefined` ou veracidade; nenhuma exportada por `src/index.ts`). Em `credentials.ts:410`, anotação explícita `readonly [number, number]` para a tupla de span sob `--noUncheckedIndexedAccess`; em `egress-proxy.ts` e `tls-ca.ts`, `readUInt8`/`?.[n]` e desestruturação com padrão; em `linux-bwrap.ts`, `.entries()`.
- `src/core/settings/*`: `SettingsStore.setGlobal` aceita `Settings[K] | undefined` com `Reflect.deleteProperty`/`Object.assign`; `resolveBypassPermissions` alarga `flag?: boolean | undefined` (ADR-0037(c), lido via `!== undefined`); `phaseProfiles` usa `ThinkingLevelOverride` + type guard `isThinkingLevelOverride` sem `| undefined`; `fallback`, `web` e `web.search` em `resolveNycodeSettings` usam spread condicional para omitir propriedades opcionais `undefined` sem alterar o contrato de `NycodeSettings`; `getProviderRetrySettings` alarga `timeoutMs`/`maxRetries` para `?: number | undefined`.
- Testes próprios: corrigidos erros de `--exactOptionalPropertyTypes` e `--noUncheckedIndexedAccess` e removidas todas as asserções `!` em `config.test.ts`, `linux-bwrap.test.ts`, `credentials-proxy.test.ts`, `settings-env.test.ts` e `block-images.test.ts`. Zero `any`, zero `await import()`, zero `!` em código nos 41 arquivos. (Único `@ts-expect-error` mantido é o pré-existente em `compaction-settings.test.ts:30`, que testa intencionalmente rejeição em runtime de literal inválido, não erro de flag estrita.)
- Sem `tsc` (OWNER RULE), o zero de diagnóstico fica para o gate de integração.

## Candidatos a teste de propriedade

- Classificação de IPv4/IPv6 em `core/http/ip-address-ranges.test.ts` (já implementado com `fast-check`).
- `sanitizeProjectLayer`/`mergeEffectiveSettings` em `settings-store.ts`: qualquer objeto `project` arbitrário nunca enfraquece `sandbox.mode`/`sandbox.allowNetwork`, nunca adiciona `sandbox.writableRoots` e nunca altera `permissions.engine`.
- `migrateKeybindingsConfig` em `keybindings.ts`: para qualquer objeto JSON arbitrário (incluindo chaves de `Object.prototype`), o resultado mantém `Object.getPrototypeOf(config) === Object.prototype`.

## Testes

Novos: `test/core/sandbox/runtime-lifecycle.test.ts`, `test/core/settings/settings-manager/file-integrity.test.ts`, `test/core/sandbox/egress-proxy.test.ts`, `test/core/sandbox/credentials/credential-rewrite.test.ts` (e fora da lane no fork anterior: `test/core/http/ip-address-ranges.test.ts`). Ampliados: `config-hardening.test.ts`, `keybindings.test.ts`, `credentials-proxy.test.ts`. Nenhuma asserção removida.

## Ripples fora do escopo

1. `packages/coding-agent/src/main.ts:1148` | `const startupSettingsManager = SettingsManager.create(cwd, agentDir);` | `const startupSettingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: trustStore.get(cwd) === true });` (ou `false` se `trustStore` ainda não existe nesse ponto; o comentário ali já diz que ele só serve à escolha da sessão) | U01-SET-001.
2. Importadores de `FileSettingsStorage`, `InMemorySettingsStorage`, `SettingsStorage`, `applyToolModifiers`, `getToolListError`, `DEFAULT_TOOL_NAMES` vindos de `settings-manager.ts` fora da lane: `repoint-barrel-imports.py packages/coding-agent/src/core/settings/settings-manager.ts --apply`, depois apagar o bloco `epic-integration`.
3. `packages/coding-agent/src/core/agent-session/extensions/extension-host.ts:298` | `new SandboxRuntime({ cwd, shellPath })` | passar `includeProject: this.#s.settingsManager.isProjectTrusted()` se o dono quiser que um repositório não confiável não some nem `allowedDomains` (D2).
4. `packages/coding-agent/src/core/http/http-proxy-policy.ts:39` `isLoopbackHost`: trocar a parte de IP por `isLoopbackAddress` de `./ip-address-ranges.ts` (U01-SET-023). Nota: no fork anterior, `src/core/http/ip-address-ranges.ts` e `src/extensions/web/index.ts` foram editados fora da lane; não foram tocados nem revertidos nesta retomada.
5. `packages/coding-agent/src/core/cwd-switch/transition.ts:43,111,171` | `rt.services.settingsManager?.projectTrusted !== false` | trocar para `isProjectTrusted?.() !== false` (em `SettingsManager`, `projectTrusted` já era `private` antes do split e agora vive em `#store.projectTrusted`, então a leitura direta retorna `undefined` e avalia `true` silenciosamente).
6. `packages/coding-agent/src/extensions/todo/stale-reminder.ts:67` | `SettingsManager.create(cwd, getAgentDir()).getNycodeSettings().todo.staleReminder` | passar `{ projectTrusted: false }` (ou ler do `SettingsManager` da sessão) para não carregar `.nycode/settings.json` de repositório não confiável.

## Linhas de CHANGELOG (`packages/coding-agent`, `### Fixed`)

- A project's sandbox settings can no longer turn off the sandbox the user enabled, drop `failIfUnavailable` or allow unsandboxed commands; they can still tighten them
- A trusted project's settings file can no longer override global-only `permissions.engine`, turn off `sandbox.mode`, re-enable `sandbox.allowNetwork`, or inject `sandbox.writableRoots`
- Commands excluded from the sandbox no longer match through redirects, process substitution, a path-qualified binary or `PATH`/`LD_*`/`GIT_*` assignments
- A sandbox that fails to start removes its run directory and closes its proxy, closing the sandbox while it starts no longer leaves the proxy listening, and a partial proxy bind failure cleans up the already-bound HTTP socket
- The global settings.json is created owner-only; a settings file that is not a JSON object is reported instead of read as empty; a corrupt project settings file is backed up when project trust is granted
- A `__proto__` key in settings (top-level or nested) or keybindings no longer changes the prototype of the merged configuration, and a JSON array `keybindings.json` is ignored instead of binding index `"0"`
- Sandbox SigV4 re-signing signs the values it injects, encodes paths twice outside S3, keeps `STREAMING-UNSIGNED-PAYLOAD-TRAILER` and refuses chunk-signed payloads explicitly; injected query secrets are URL-encoded
- A sandbox AWS credential rule with half of the key pair missing no longer passes the other half or the session token to the sandboxed process, and `extract` masks the matched group itself
- The sandbox proxy refuses a request body over its 10 MiB limit with 413 instead of forwarding a zero-filled body, a client aborting an upload no longer crashes Nycode, and disconnecting during DNS lookup no longer opens an orphaned upstream socket
- The sandbox proxy and web_fetch classify IPv6 loopback and private addresses in any spelling (`0:0:0:0:0:0:0:1`, `::ffff:a00:1`)
- The sandbox proxy closes a client's response when the upstream drops mid-body, keeps bytes a SOCKS client sends before the upstream connects, and no longer writes a status line into an open tunnel
- TLS termination in the sandbox keeps working in sessions longer than a day, and leaves issued from a user-supplied CA carry that CA's key identifier

## Docs a corrigir

Nenhum doc cita os símbolos movidos (`rg` em `docs/` e `packages/coding-agent/docs/`).

## Decisões do dono

- D1: o padrão `projectTrusted ?? true` de `SettingsManager.create/fromStorage` (API do SDK) carrega o projeto sem trust; inverter fecha a classe de U01-SET-001 e ripple 6, mas muda o contrato do SDK.
- D2: um repositório (confiável ou não) soma `network.allowedDomains` ao sandbox (intencional e testado em `config.test.ts`); fechar para não confiáveis pede o ripple 3.
- D3: canal de diagnóstico para `keybindings.json` corrompido (U01-SET-011).

## O que não foi feito e por quê

- Nada executado além de `biome check --write` nos arquivos próprios (OWNER RULE): os vermelhos em `## TDD`, a compilação e o zero de tipagem estrita não foram observados em execução e ficam para o gate de integração.
- Em `egress-proxy.ts` e `tls-ca.ts` ficam observações sem correção: sem tempo limite de conexão ou de túnel ocioso (o SO decide), o SOCKS aceita o método `0x00` sem conferir que o cliente o ofereceu, `buildSanExtension` grava o `dNSName` em ASCII sem punycode (um host Unicode só falha o TLS), o cache de folhas é FIFO.
- `chord/src/node/http/request/admission.ts:136` tem outro `isLoopbackAddress` por prefixo; recebe `socket.localAddress`, que o Node já entrega canônico (e `chord` não importa `coding-agent`).
- `U01-SET-011` permanece aberto por exigir decisão de API pública no `KeybindingsManager` (D3).
- `src/core/http/ip-address-ranges.ts`, `src/extensions/web/index.ts` e `test/core/http/ip-address-ranges.test.ts` (tocados fora da lane pelo fork anterior) não foram editados nem revertidos nesta retomada.

## Diário

- 1ª execução: inventário, leitura de settings/keybindings/runtime/bwrap/seatbelt/config; correções 002 e 003.
- 2026-12-03 ~14:15Z (fork): 008 a 010 com testes; divisão de `settings-manager.ts` (storage, store, merge, migração, leitores) e de `settings-nycode-schema.ts`; 004 a 007 com testes.
- 2026-12-03 ~14:40Z (fork): leitura de `egress-proxy.ts` e `tls-ca.ts`; 014 a 022 com testes; dono único em `core/http/ip-address-ranges.ts`.
- 2026-12-03 ~14:55Z (fork): leitura de `credentials.ts` inteiro; 024 a 031 com testes; tipagem estrita do sandbox.
- 2026-12-03 (retomada): leitura integral dos 41 arquivos próprios (incluindo os 18 testes); revalidação de `S01B1-001`; fechamento de `U01-SET-012` (`createDefaultKeybindings`); correções + testes TDD para `U01-SET-032` a `U01-SET-037`; `biome check --write` limpo nos 41 arquivos; relatório finalizado.
