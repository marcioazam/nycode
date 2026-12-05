# U06 F2-G: revisão de packages/ai/src/auth e packages/ai/test/auth

Lane F2-G, fase 2 de `packages/ai`. Base: `65618908a`, árvore limpa. Prefixo dos achados: `U06-F2G`.
Caminhos próprios: `packages/ai/src/auth/**` e `packages/ai/test/auth/**` (linhas F2-G das tabelas de 06a e 06b,
conferidas).

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | --- | --- | --- |
| packages/ai/src/auth/context.ts | 45 | sim | |
| packages/ai/src/auth/credential-store.ts | 67 | sim | |
| packages/ai/src/auth/helpers.ts | 59 | sim | |
| packages/ai/src/auth/resolve.ts | 374 | sim | |
| packages/ai/src/auth/types.ts | 259 | sim | |
| packages/ai/src/auth/oauth/load.ts | 87 | sim | |
| packages/ai/src/auth/oauth/openai-codex.ts | 416 | sim | |
| packages/ai/src/auth/oauth/radius.ts | 330 | sim | |
| packages/ai/src/auth/oauth/token-validation.ts | 114 | sim | |
| packages/ai/src/auth/oauth/trusted-url.ts | 10 | sim | |
| packages/ai/src/auth/oauth/authorization-code/anthropic.ts | 318 | sim | |
| packages/ai/src/auth/oauth/authorization-code/callback-server.ts | 185 | sim | |
| packages/ai/src/auth/oauth/authorization-code/openai-chatgpt.ts | 312 | sim | |
| packages/ai/src/auth/oauth/authorization-code/openrouter.ts | 172 | sim | |
| packages/ai/src/auth/oauth/authorization-code/pkce.ts | 34 | sim | |
| packages/ai/src/auth/oauth/device-code/device-code.ts | 98 | sim | |
| packages/ai/src/auth/oauth/device-code/github-copilot.ts | 516 | sim | |
| packages/ai/src/auth/oauth/device-code/kimi-coding.ts | 275 | sim | |
| packages/ai/src/auth/oauth/device-code/meta.ts | 198 | sim | |
| packages/ai/src/auth/oauth/device-code/xai.ts | 242 | sim | |
| packages/ai/test/auth/auth-resolve.test.ts | 78 | sim | |
| packages/ai/test/auth/oauth/jwt-and-oauth-validation.test.ts | 361 | sim | |
| packages/ai/test/auth/oauth/oauth-auth.test.ts | 185 | parcial (cabeçalho, helpers, casos tocados) | |
| packages/ai/test/auth/oauth/openai-codex-oauth.test.ts | 679 | parcial (cabeçalho, helpers, casos tocados) | |
| packages/ai/test/auth/oauth/radius-oauth.test.ts | 215 | sim | |
| packages/ai/test/auth/oauth/authorization-code/anthropic-oauth.test.ts | 299 | parcial (cabeçalho, helpers, casos tocados) | |
| packages/ai/test/auth/oauth/authorization-code/oauth-callback-server.test.ts | 261 | sim | |
| packages/ai/test/auth/oauth/authorization-code/openai-chatgpt-oauth.test.ts | 196 | parcial (cabeçalho, helpers, casos tocados) | |
| packages/ai/test/auth/oauth/authorization-code/openrouter-oauth.test.ts | 321 | parcial (cabeçalho, helpers, casos tocados) | |
| packages/ai/test/auth/oauth/device-code/github-copilot-oauth.test.ts | 750 | parcial (cabeçalho, helpers, casos tocados) | |
| packages/ai/test/auth/oauth/device-code/kimi-coding-oauth.test.ts | 270 | parcial (cabeçalho, helpers, casos tocados) | |
| packages/ai/test/auth/oauth/device-code/meta-oauth.test.ts | 149 | sim | |
| packages/ai/test/auth/oauth/device-code/oauth-device-code.test.ts | 145 | sim | |
| packages/ai/test/auth/oauth/device-code/xai-oauth.test.ts | 336 | sim | |

34 arquivos, 8.356 linhas. Nenhum acima de 800.

## Diário

- 2026-12-02: contrato, brief, 06a e 06b lidos; inventário feito. Próximo: baseline (testes de `test/auth`, tsc
  simples e estrito, estrutura), depois leitura de `src/auth` (raiz), `oauth/`, `authorization-code/`,
  `device-code/` e dos testes.
- 2026-12-03 (lane retomada, regra do dono: nada é executado): todos os 20 arquivos de `src/auth` lidos. Linha de base estrita
  reaproveitada de `/tmp/f2g-strict-own.txt` (execução anterior, 38 erros: 30 em `src/auth`, 8 em `test/auth`).
  Achados confirmados por leitura: ver "Achados". Próximo: testes (leitura dos arquivos que serão tocados), depois
  correções com o teste vermelho primeiro.
- 2026-12-03 checkpoint 1 (código escrito, nada executado): feitos `request-signal.ts` (novo), `device-code.ts` (NaN/Infinity,
  `deviceCodeEvent`), `token-validation.ts` (redação), `callback-server.ts` (alvo `//`), `pkce.ts` (`generateOAuthState`),
  `openai-codex.ts`, `anthropic.ts` e os testes vermelhos correspondentes (device-code, validação, codex, callback,
  anthropic). Falta: openai-chatgpt, openrouter, radius, github-copilot, kimi, meta, xai, resolve/helpers/context,
  testes de pkce/request-signal/timeout, tipagem estrita dos testes, relatório final.
- 2026-12-03 checkpoint 2: feitos também `openai-chatgpt.ts` (erro só com state, `generateOAuthState`, timeout), `radius.ts`,
  `github-copilot.ts` (proxy-ep validado, timeout, 429 limitado), `kimi-coding.ts` (host https), `meta.ts`, `xai.ts`,
  `resolve.ts`/`helpers.ts`/`context.ts`, testes novos (`auth-helpers`, `request-timeouts`, `pkce`) e correções de
  tipagem dos testes. Falta: revisão final de tipagem estrita por leitura, biome, relatório completo, CHANGELOG lines,
  contagem de testes, leitura dos testes ainda não lidos (radius, meta, xai, github, device-code já tocados).
- 2026-12-03 checkpoint 3: biome `--write` limpo em `src/auth` e `test/auth` (38 arquivos, 3 reformatados). Relatório
  completo abaixo. Nada foi executado (regra do dono).

## Arquivos novos

| Arquivo | Linhas | Para quê |
| --- | --- | --- |
| packages/ai/src/auth/oauth/request-signal.ts | 11 | `OAUTH_REQUEST_TIMEOUT_MS` e `oauthRequestSignal`: dono único do timeout por requisição OAuth (havia 3 cópias locais) |
| packages/ai/test/auth/auth-helpers.test.ts | 134 | `lazyOAuth`, `envApiKeyAuth`, `defaultProviderAuthContext` (U06-F2G-007, 008) |
| packages/ai/test/auth/oauth/request-timeouts.test.ts | 74 | `oauthRequestSignal` e o fio do timeout em 7 fluxos (U06-F2G-010) |
| packages/ai/test/auth/oauth/authorization-code/pkce.test.ts | 26 | `generatePKCE` e `generateOAuthState` (U06-F2G-004) |

Maior arquivo próprio: `github-copilot-oauth.test.ts` com 750 linhas (nenhum teste foi acrescentado a ele além de um
ajuste de tipo); `openai-codex-oauth.test.ts` com 703.

## Achados

| Id | Sev. | Arquivo:linha (antes) | Evidência | Correção | Status |
| --- | --- | --- | --- | --- | --- |
| U06-F2G-001 | high | authorization-code/callback-server.ts (handler de request) | Alvo `//` ou `///` faz `new URL(req.url, base)` lançar dentro de um handler async solto: rejeição não tratada, o processo cai. Rastro de código, reproduzido pelo teste novo | `URL.canParse` antes; responde 400 "Malformed request."; `state` do server alargado | corrigido |
| U06-F2G-002 | medium | device-code/device-code.ts (laço de poll) | `intervalSeconds` NaN/Infinity vira espera NaN (enxurrada de requisições) ou espera até o prazo | Valor não finito cai nos 5 s padrão; `deviceCodeEvent()` é o dono único do evento `device_code` (github-copilot, meta, xai, radius, openai-codex) | corrigido |
| U06-F2G-003 | medium | token-validation.ts (redação) e openai-codex.ts (falha da device auth) | Chave sensível com objeto/array não era redigida; faltavam `authorization_code`, `code_verifier`, `device_code`, `device_auth_id` nos nomes e nos padrões JSON/form; a falha do device auth do Codex ecoava o corpo cru | Redige tudo exceto null/undefined/`""`; chaves e padrões acrescentados; Codex usa `stringifyRedactedOAuthPayload` | corrigido |
| U06-F2G-004 | medium | authorization-code/anthropic.ts | `state` era o verifier PKCE: o segredo do PKCE viajava na URL de autorização (e no redirect) | `generateOAuthState()` separado (novo em `pkce.ts`) nos dois fluxos (navegador e colar código); o state é conferido | corrigido |
| U06-F2G-005 | low | authorization-code/openai-chatgpt.ts | Qualquer request local com `?error=` rejeitava o login pendente (negação por página qualquer) | Só com state igual; senão 400 "OAuth state mismatch."; `randomValue` trocado por `generateOAuthState` | corrigido |
| U06-F2G-006 | low | device-code/kimi-coding.ts | `KIMI_CODE_OAUTH_HOST`/`KIMI_OAUTH_HOST` aceitava http, credenciais e lixo; o token seguia para esse host | Só https (http apenas em localhost, 127.0.0.1, [::1]), sem credenciais; o erro não repete o valor; `error_description` do poll redigido | corrigido |
| U06-F2G-007 | low | helpers.ts `lazyOAuth` | `load()` rejeitado ficava em cache: toda chamada seguinte repetia a falha | Zera o cache na falha; rótulos opcionais por spread condicional | corrigido |
| U06-F2G-008 | low | context.ts `fileExists` | `~nome` virava home + "nome" | Só `~`, `~/` e `~\\` expandem | corrigido |
| U06-F2G-009 | low | device-code/github-copilot.ts `getBaseUrlFromToken` | `proxy-ep=` qualquer vira a URL base (userinfo, caminho, query): o bearer ia para onde o token mandasse | Só host puro (`URL.host === apiHost`); senão endpoint padrão | corrigido |
| U06-F2G-010 | medium | openai-codex, openai-chatgpt, radius, xai, github-copilot (requisições de token/refresh) | Só o sinal do chamador limitava a requisição: endpoint parado segura login/refresh até o usuário desistir. Anthropic, Kimi e Meta tinham cópias locais do timeout | `oauthRequestSignal` em todas; cópias locais removidas; o 429 do Copilot usa `readBoundedErrorResponse` | corrigido |

Efeitos colaterais corrigidos junto: o hack de `import("node:crypto")` dinâmico em `openai-codex.ts` (import inline,
proibido) saiu em favor de `generateOAuthState`; `notify(auth_url)` do Codex ficou dentro do `try` (o servidor de
callback sempre fecha); o `interval` do Radius é validado com `isPositiveFiniteSeconds`.

Falsificados: nenhum suspeito restou. Observados e deixados (não são defeito): `InMemoryCredentialStore.modify` com
abort depois de `fn` (nenhum caminho perde token); snapshots de grant terminal só em memória (por design); o
`openrouter.ts` já tem controlador e timer próprios; `sendHtml` do ChatGPT sem `cache-control: no-store` (página local
sem segredo).

## TDD

Nada foi executado (regra do dono). A coluna "vermelho esperado" é a asserção que quebra sem a correção, para o
orquestrador observar com a correção revertida.

| Id | Teste | Vermelho esperado sem a correção |
| --- | --- | --- |
| 001 | oauth-callback-server.test.ts, caso `//` e `///` (`rawStatusLine`) | Sem resposta: socket pendente até o timeout do teste; processo com rejeição não tratada |
| 002 | oauth-device-code.test.ts, `it.each` NaN/Infinity e `deviceCodeEvent` | Segundo poll sem o atraso de 5 s (dispara cedo ou só no prazo); `deviceCodeEvent` inexistente |
| 003 | jwt-and-oauth-validation.test.ts (2 testes de redação); openai-codex-oauth.test.ts (device auth parcial) | `expect(text).not.toContain(<segredo>)` falha: o segredo aparece |
| 004 | anthropic-oauth.test.ts: state independente do verifier + state divergente | `state === verifier`; o desafio S256 do state coincide; o state divergente não rejeita |
| 005 | openai-chatgpt-oauth.test.ts: request `?error` perdido (porta 1455, `nativeFetch`) | O login rejeita com "ChatGPT authorization failed: access_denied" |
| 006 | kimi-coding-oauth.test.ts: `it.each` de hosts inseguros + http em loopback | `rejects.toThrow` falha: o login não lança no host inseguro |
| 007 | auth-helpers.test.ts: "retries after a failed load" | A segunda chamada repete "chunk failed to load"; `loads` fica 1 |
| 008 | auth-helpers.test.ts: "expands `~` and `~/`..." | `fileExists("~-sibling")` devolve true |
| 009 | oauth-auth.test.ts, describe "GitHub Copilot base URL from the token" | `baseUrl` é a URL do atacante |
| 010 | request-timeouts.test.ts (7 fluxos) | O refresh não rejeita: pendura até o timeout do vitest |

Também novos, sem bug atrás (cobertura): `pkce.test.ts`, `oauthRequestSignal` (3 testes), `envApiKeyAuth` (3),
`defaultProviderAuthContext` (variáveis em branco).

## Estrutura

Antes: 0 achados (06a/06b). Depois (contagem manual, o scanner não foi executado): `src/auth/oauth` 6 arquivos de
código (era 5; limite 7), `device-code` 5, `authorization-code` 5, `test/auth/oauth` 5 (era 4), `test/auth/oauth/authorization-code`
5 (era 4). Nenhum arquivo acima de 800 linhas (maior: 750). Nenhum arquivo foi dividido.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Antes: 38 erros (30 em `src/auth`, 8 em `test/auth`; `tsc` simples 0). Depois: esperado 0, **não medido**: cada erro da lista
antiga foi corrigido por leitura, e o orquestrador confirma com o comando estrito do passo 9.

Escolha por tipo (ADR-0037):

| Tipo | Escolha | Motivo |
| --- | --- | --- |
| `ValidateOAuthTokenResponseOptions.previousRefreshToken`, params de `refresh`/`exchange` do Codex e Radius | alargado `T \| undefined` | só `trim()`/truthy: undefined é ausente |
| `OAuthDeviceCodePollOptions.intervalSeconds/expiresInSeconds`, `slow_down.intervalSeconds` | alargado | lidos com `??`/`Number.isFinite` |
| `OAuthCallbackServerOptions.state` | alargado | lido com `=== undefined` |
| tipos privados de radius, meta, xai, github-copilot (`DeviceCodeResponse.interval`, `verificationUriComplete`, `oauthError`) | alargado | resposta de rede, leitores com `??` |
| `AuthEvent`/`device_code`, `AuthResult.env`, entrada de `ApiKeyAuth.resolve` (`credential`), rótulos de `OAuthAuth` | mantido `x?: T`; spread condicional (`deviceCodeEvent`, `resolve.ts`, `helpers.ts`) | tipos de contrato público, inspecionados por `Object.keys` e `toEqual` |
| testes (`auth-resolve` x2, `openrouter` x2, `oauth-auth` x2, `github-copilot` x1) | guarda explícita ou spread condicional; `placeholder?: string \| undefined` no tipo local do teste | sem `as`/`!` |

## Testes

Antes (arquivos `test/auth` em HEAD): 132 casos (`it(`/`it.each`, contagem por texto). Depois: 163 declarações. Pass/fail: **não
executado** (regra do dono). Cobertura dos arquivos alterados: não medida pelo mesmo motivo. Nenhum arquivo de teste
dividido; `github-copilot-oauth.test.ts` (750) ficou sem testes novos.

Testes que dependem de ambiente: `openai-chatgpt-oauth.test.ts` liga a porta real 1455; `request-timeouts.test.ts`
espia `AbortSignal.timeout` e troca `fetch`. Kimi ficou fora de `request-timeouts` (o refresh tem esperas reais de
1+2+4 s, acima do limite de 5 s do teste).

## Achados herdados

| Id | Marca no plano | Veredito | Evidência |
| --- | --- | --- | --- |
| s03-001 (`resolve.ts:95`) | FIXED `4836b205a` | corrigido de fato | `resolve.ts`: `overlayEnvAuthContext` usa `Object.hasOwn(env, name)`, e a checagem é `overrides?.env ?` (objeto vazio é verdadeiro); teste `auth-resolve.test.ts` (`{ env: {} }`, linha 73) |
| S03G3R0-F4 (`openai-codex.ts:135`) | FIXED working tree | corrigido de fato | `openai-codex.ts:96-107` passa `previousRefreshToken` a `validateOAuthTokenResponse`, que o reaproveita (`token-validation.ts:100`); teste `jwt-and-oauth-validation.test.ts:147` |
| linha 454 (exemplo omitindo o state) | texto de outro pacote | obsoleto para esta lane | o código de referência `anthropic.ts` agora confere o state (U06-F2G-004) |

## Linhas de CHANGELOG (packages/ai/CHANGELOG.md, `## [Unreleased]` / `### Fixed`)

O CHANGELOG do pacote não é caminho próprio nesta lane (só o relatório), então as linhas ficam aqui para o orquestrador:

- OAuth callback server no longer crashes the process on a request target such as `//`; it answers 400 ("Malformed request.")
- Anthropic OAuth sends a random `state` instead of the PKCE verifier, and checks it on the callback
- ChatGPT OAuth callback ignores `?error=` redirects that do not carry the login's `state`
- OAuth redaction also covers object/array values and `authorization_code`, `code_verifier`, `device_code` and `device_auth_id`; a failed Codex device authorization no longer echoes the raw response
- Kimi Code OAuth host overrides must be `https` (loopback may use `http`) without credentials
- GitHub Copilot derives its API base URL from the token only when `proxy-ep` is a bare host
- OAuth token, refresh and device-code requests of Codex, ChatGPT, Radius, xAI and GitHub Copilot time out after 30 s (`oauthRequestSignal`)
- A non-finite device-code `interval` falls back to 5 s instead of flooding the endpoint
- `lazyOAuth` retries after a failed load; `fileExists("~name")` no longer resolves under the home directory

## Docs a corrigir

Nenhuma identificada em `docs/` que descreva o state do Anthropic ou os hosts do Kimi (busca por leitura do plano e do
relatório 06a/06b; não houve `rg` repo-wide por esses termos).

## Ripples fora do escopo

1.

## Candidatos a teste de propriedade

`fast-check` resolve a partir de `packages/ai` (`require.resolve` sem erro). Não escrevi testes de propriedade:
candidatos que ficam para o orquestrador ou próxima passada: `redactOAuthText`/`stringifyRedactedOAuthPayload` (nunca
deixar sair um valor sensível, qualquer aninhamento), `getBaseUrlFromToken` (nunca devolver um host fora de
`*.githubcopilot.com`), `parseAuthorizationInput` do Anthropic.

## O que não foi feito e por quê

- Nada foi executado: testes, `tsc` (simples e estrito), cobertura, scanner de estrutura, `check-path-fragments`,
  `check-ts-relative-imports` (regra do dono). Toda afirmação "corrigido" está provada só por leitura mais o teste
  escrito; a prova vermelho/verde fica para o gate do orquestrador.
- Testes lidos só em parte (cabeçalho, helpers e casos tocados): `openai-codex-oauth`, `anthropic-oauth`,
  `openrouter-oauth`, `openai-chatgpt-oauth`, `kimi-coding-oauth`, `github-copilot-oauth`, `oauth-auth`.
- Sem teste de fio do timeout para Kimi, nem de redação do `error_description` do poll do Kimi.
- Sem teste de propriedade (ver acima).

## Riscos

1. O state separado do Anthropic e o `?error=` do ChatGPT só com state não foram verificados contra os provedores reais.
2. Testes com porta fixa (1455) e com `AbortSignal.timeout`/`fetch` trocados; regressão aparece como timeout do vitest.
3. Tudo sem execução: tipagem estrita zero e os 163 testes são esperados, não provados.
