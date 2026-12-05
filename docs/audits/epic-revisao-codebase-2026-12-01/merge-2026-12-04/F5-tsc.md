# Merge 2026-12-04 — Lane F5 (tsc)

## Inventário

| Arquivo | Erros | Causa | Correção |
| --- | ---: | --- | --- |
| `packages/coding-agent/src/extensions/antigravity-acp/runtime/runtime.ts` | 1 | EXT24 trocou `agentVersion: binding.initialize.agentInfo?.version` por spread condicional, tornando `agentVersion` opcional onde `RuntimeSnapshot["processes"][number]` exige `agentVersion: string \| undefined`. | Restaurada a atribuição direta `agentVersion: binding.initialize.agentInfo?.version,` em `snapshot()`. |
| `packages/coding-agent/src/extensions/claude-compat/commands/session/adddir.ts` | 1 | Importa `type PromptEvent` de `_shared/commands/prompt-options.ts`, onde a interface estava local (não exportada). | Exportadas `PromptEvent` e `PromptOptions` em `packages/coding-agent/src/extensions/_shared/commands/prompt-options.ts` (arquivo auxiliar explicitamente autorizado). |
| `packages/coding-agent/src/extensions/claude-compat/interface/color.ts` | 1 | `colorCommand` referencia `Pick<ExtensionAPI, "appendEntry">`, mas `ExtensionAPI` não estava importado de `../../../core/extensions/types.ts`. | Adicionado `ExtensionAPI` ao `import type` de `../../../core/extensions/types.ts`. |
| `packages/coding-agent/src/extensions/mcp/runtime/runtime.ts` | 1 | `withClient` (linha 429) testa `pingError instanceof McpError`, mas `McpError` não estava importado de `@nycode/mcp`. | Adicionado `McpError` ao bloco de import de `@nycode/mcp`. |
| `packages/coding-agent/test/extensions/antigravity-acp/policy-mcp-stream-hardening.test.ts` | 1 | Importava `canonicalJson` de `stream/json.ts`, mas a função vive em `acp/setup/runtime-manifest.ts`. | Movido o import de `canonicalJson` para `acp/setup/runtime-manifest.ts`, mantendo `isJsonObject` de `stream/json.ts`. |
| `packages/coding-agent/test/extensions/antigravity-acp/process-protocol-setup-hardening.test.ts` | 1 | Teste de path traversal em `writeCachedOfficialRelease` passava campos de `RuntimeReleaseAsset` (`archiveSha256`, etc.) dentro de `entry: RegistryEntry`. | Ajustado `entry` para o contrato real `RegistryEntry` (`{ archive, args }`). |
| `packages/coding-agent/test/extensions/antigravity-acp/runtime-hardening.test.ts` | 1 | Instanciava `new AntigravityRuntime({ ensureAgent: false, connectionFactory: factory })`, mas o construtor recebe `(connectionFactory?, permissionMode?, sessionStore?, options?)` e define `ensureAgent = connectionFactory === undefined`. | Atualizado para `new AntigravityRuntime(factory)`. |
| `packages/coding-agent/test/extensions/claude-commands/hardening.test.ts` | 1 | Objeto de fixture convertido com `as InstalledPlugin` omitia o campo obrigatório `enablementKeys`. | Adicionado `enablementKeys: { qualified: "demo@local", directory: "demo" }` e tipado `const plugin: InstalledPlugin = ...` sem casts (`as InstalledPlugin` e `as unknown as string[]` removidos). |
| `packages/coding-agent/test/extensions/claude-compat/commands/session.test.ts` | 1 | Importa `type PromptEvent` de `_shared/commands/prompt-options.ts`, onde não era exportado. | Resolvido pela exportação de `PromptEvent` em `_shared/commands/prompt-options.ts`. |
| `packages/coding-agent/test/extensions/claude-compat/commands/settings.test.ts` | 3 | EXT25 substituiu `modes: any` por `modes: PermissionModes` com métodos retornando `boolean` em vez de `ModeResult` e omitindo `current()`. | Adicionado `current: () => st.mode` e ajustados `cycle`, `select` e `setBypass` para retornar `ModeResult` válido. |
| `packages/coding-agent/test/extensions/codemode/renderer.test.ts` | 1 | EXT38 estreitou `codemodeRenderers` para `ToolDefinition<typeof codemodeSchema, ...>`, tornando `renderCall` incompatível por contravariância com `ToolRenderers` (`args: unknown`) exigido por `ToolExecutionComponent`. | Alterado `codemodeRenderers` em `packages/coding-agent/src/extensions/codemode/renderer.ts` para `Pick<ToolDefinition<TUnknown, CodemodeToolDetails \| undefined>, "renderCall" \| "renderResult">` (sem `any`, preservando a tipagem forte de `CodemodeToolDetails \| undefined`). |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/session-hardening.test.ts` | 1 | Fixture de `save()` usava camelCase (`accessToken`/`tokenType`) em vez de `OAuthTokens` (`access_token`/`token_type`) e omitia `serverUrl` obrigatório em `McpOAuthState`. | Atualizado para `{ serverUrl: "https://oauth.invalid/mcp", tokens: { access_token: "new-token", token_type: "Bearer" } }`. |
| `packages/coding-agent/test/extensions/ui/diff.test.ts` | 2 | `let comp: mod.DiffView \| undefined` era atribuído apenas dentro da closure assíncrona `custom`, levando a análise de fluxo do TypeScript a estreitar `comp` para `never` após `assert.ok(comp)`. | Substituído por container mutável `const state: { comp: mod.DiffView \| undefined } = { comp: undefined }` com leitura `const comp = state.comp; assert.ok(comp);`. |
| `packages/coding-agent/test/extensions/ui/editor/editor-extra.test.ts` | 1 | `assert.deepEqual(renders, [true])` (`node:assert/strict` = `deepStrictEqual<T>: asserts actual is T`) estreitava `renders` para `boolean[]` antes de `renders.push(\`b${f}\`)`. | Passado argumento de tipo explícito `assert.deepEqual<Array<boolean \| string \| undefined>>(renders, [true])`. |
| `packages/coding-agent/test/extensions/ui/editor/editor-vim.test.ts` | 3 | `import * as __m1` seguido de `const m = __m1` criava vínculo de valor sem namespace de tipo, quebrando `m.VimState` e `m.UiEditor`. | Trocado para `import * as m from "../../../../src/extensions/ui/editor.ts"` e removida a linha `const m = __m1`. |
| `packages/coding-agent/test/modes/interactive/components/tool-output/code-highlighter.test.ts` | 1 | Mesmo erro de contravariância de `codemodeRenderers` ao passar para `ToolExecutionComponent`. | Resolvido pela correção em `packages/coding-agent/src/extensions/codemode/renderer.ts`. |

### Arquivos auxiliares/src adicionais editados (fora da lista literal de erros)

1. `packages/coding-agent/src/extensions/_shared/commands/prompt-options.ts` — explicitamente autorizado no contrato da lane; exportadas `PromptEvent` e `PromptOptions` (esta última para evitar TS4023 caso declarações `.d.ts` sejam emitidas) para atender `adddir.ts` e `session.test.ts`.
2. `packages/coding-agent/src/extensions/codemode/renderer.ts` — arquivo da própria lane EXT38 importado diretamente por `renderer.test.ts` e `code-highlighter.test.ts`; trocado `typeof codemodeSchema` por `TUnknown` (de `typebox`, já declarado em `packages/coding-agent/package.json`) e removido o import não utilizado `codemodeSchema`.

## Decisões

- **`codemodeRenderers` com `TUnknown` em vez de `any` ou casts nos testes**: `ToolRenderers` exige `renderCall(args: unknown, ...)` (pois `Static<any>` no TypeBox 1.4.7 resolve para `unknown`). Usar `Pick<ToolDefinition<TUnknown, CodemodeToolDetails | undefined>, "renderCall" | "renderResult">` mantém zero `any` (preservando a meta da EXT38), mantém `result.details` fortemente tipado, continua 100% atribuível a `ToolDefinition<typeof codemodeSchema, CodemodeToolDetails | undefined>` em `codemode/tool.ts` (por contravariância de `args` e covariância de `ToolRenderContext.args`) e resolve ambos os testes (`renderer.test.ts` e `code-highlighter.test.ts`) sem casts.
- **Erros ocultos de segunda ordem corrigidos preventivamente**:
  - Em `settings.test.ts`, o mock `modes: PermissionModes` também omitia `current(): PermissionMode` (suprimido pelo `tsc` enquanto os erros de retorno `boolean` vs `ModeResult` existiam); `current: () => st.mode` foi adicionado.
  - Em `session-hardening.test.ts`, `McpOAuthState` exige `serverUrl: string` (oculto pelo erro de excesso de propriedade `accessToken`); `serverUrl` foi adicionado junto à correção `access_token`/`token_type`.
- **`antigravity-acp/runtime/runtime.ts`**: mantido o contrato existente `agentVersion: string | undefined` em `bindings.ts` e restaurada a atribuição direta `agentVersion: binding.initialize.agentInfo?.version` em `runtime.ts`, sem tocar em `bindings.ts`.
- **Nenhuma correção de segurança revertida**: todos os testes de hardening de EXT24/25/30/38 foram preservados integralmente, apenas alinhando contratos de tipo e fixtures.

## Ripples fora do escopo

| path | exact old | exact new | why |
| --- | --- | --- | --- |

(nenhum ripple fora do escopo)

## Não resolvido

(nenhum — todos os 21 erros listados em `F5-errors.txt` foram endereçados)

## Diário

- 2026-12-04: Lidos contrato `merge-2026-12-04-tsc-fix.md`, `merge-2026-12-04-common.md`, `F5-errors.txt` (21 erros em 16 arquivos), mensagens completas de `/tmp/tsc5.log`, ADR-0034..0039 e relatórios `02b-extensions-ext{24,25,30,38}.md`. Relatório inicial criado.
- 2026-12-04: Grupo 1 (`_shared/commands/prompt-options.ts`, `claude-compat/interface/color.ts`, `claude-compat/commands/settings.test.ts`) corrigido — resolve `adddir.ts`, `session.test.ts`, `color.ts` e os 3 erros de `settings.test.ts` (+ `current()` ausente).
- 2026-12-04: Grupos 2–6 corrigidos (`antigravity-acp/runtime/runtime.ts`, `policy-mcp-stream-hardening.test.ts`, `process-protocol-setup-hardening.test.ts`, `runtime-hardening.test.ts`, `claude-commands/hardening.test.ts`, `mcp/runtime/runtime.ts`, `mcp-extension/session-hardening.test.ts`, `codemode/renderer.ts`, `ui/diff.test.ts`, `ui/editor/editor-extra.test.ts`, `ui/editor/editor-vim.test.ts`) — resolve os demais 15 erros (incluindo `renderer.test.ts` e `code-highlighter.test.ts` via `codemode/renderer.ts`).
- 2026-12-04: Verificação estática final concluída: `biome check --write` limpo nos 14 arquivos alterados (0 erros, 0 avisos, 0 reescritas), `check-named-imports.py` exit 0 nos 18 arquivos, 0 marcadores de conflito, 0 comentários `@ts-*`, todos os arquivos <= 800 linhas (máx. 787). Relatório finalizado.
