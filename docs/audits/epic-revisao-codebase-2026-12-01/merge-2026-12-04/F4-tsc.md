# Relatório F4 — Correção de erros `tsc` (merge 2026-12-04)

## Inventário

| Arquivo | Erros | Causa | Correção |
| --- | ---: | --- | --- |
| `packages/ai/src/api/openai/openai-completions.ts` | 1 | guard `output.stopReason === "aborted"` do main ausente após merge | restaurado guard `if (output.stopReason === "aborted") throw new Error("Request was aborted")` conforme `ab160f5f3` |
| `packages/ai/src/model-runtime/create-provider.ts` | 1 | import ausente de `getModelType` após split | importado `getModelType` de `../utils/model-operations.ts` |
| `packages/ai/src/model-runtime/models-runtime.ts` | 2 | import ausente de `normalizeContext` após split | importado `normalizeContext` de `../utils/transcript.ts` |
| `packages/ai/src/providers/baseten.ts` | 1 | JSON gitignored `packages/ai/src/providers/data/baseten.json` defasado (2026-12-02, sem classifiers) | não editado; requer `npm run hydrate:model-data` pelo orquestrador (ver Não resolvido) |
| `packages/ai/src/providers/opencode-go.ts` | 1 | JSON gitignored `packages/ai/src/providers/data/opencode-go.json` defasado (2026-12-02, sem classifiers) | não editado; requer `npm run hydrate:model-data` pelo orquestrador (ver Não resolvido) |
| `packages/ai/test/api/openai/openai-completions/tools/tool-choice/openai-completions-provider-request-fields.test.ts` | 3 | JSON gitignored `packages/ai/src/providers/data/ant-ling.json` defasado (2026-12-02, sem `Ling-3.1-flash`) | não editado; requer `npm run hydrate:model-data` pelo orquestrador (ver Não resolvido) |
| `packages/ai/test/provider-conformance/stream-lifecycle/stream/open-model-hosts.test.ts` | 1 | JSON gitignored `packages/ai/src/providers/data/ant-ling.json` defasado (2026-12-02, sem `Ling-3.1-flash`) | não editado; requer `npm run hydrate:model-data` pelo orquestrador (ver Não resolvido) |
| `packages/coding-agent/src/core/agent-session/models/model-selection.ts` | 1 | import ausente de `THINKING_LEVEL_OPTIONS` após split | importado `THINKING_LEVEL_OPTIONS` de `../../models/thinking-levels.ts` |
| `packages/coding-agent/src/core/compaction/prune-tool-results.ts` | 1 | `!Array.isArray(details)` não estreita `readonly JsonValue[]` para `JsonObject` | ampliado `details: unknown` + type guard `isRecord(details)` antes de ler `details.fullOutputPath` |
| `packages/coding-agent/src/core/session/file/session-open.ts` | 1 | `findMostRecentSession` retorna `string \| null` mas `findRecentSessionFile` retorna `string \| undefined` | convertido retorno com `?? undefined` |
| `packages/coding-agent/src/core/settings/store/settings-store.ts` | 1 | `snapshot[field]` é união de membros de `Settings` sem assinatura de índice string, bloqueando `value[nestedKey]` | tipado `const value: unknown = snapshot[field]` para `isMergeableObject(value)` estreitar para `Record<string, unknown>` |
| `packages/coding-agent/src/core/tools/file-mutation/edit-diff.ts` | 1 | import ausente de `countLineFeeds` após split | importado `countLineFeeds` de `./diff/display-diff.ts` |
| `packages/coding-agent/src/core/tools/renderers/search/find.ts` | 1 | `ToolRenderers.renderCall` recebe `args: unknown`, incompatível com `formatFindCall` tipado como objeto | `formatFindCall` agora recebe `args: unknown` e usa type guard `isArgsRecord` |
| `packages/coding-agent/src/core/tools/renderers/search/grep.ts` | 1 | `ToolRenderers.renderCall` recebe `args: unknown`, incompatível com `formatGrepCall` tipado como objeto | `formatGrepCall` agora recebe `args: unknown` e usa type guard `isArgsRecord` |
| `packages/coding-agent/src/core/tools/renderers/search/ls.ts` | 1 | `ToolRenderers.renderCall` recebe `args: unknown`, incompatível com `formatLsCall` tipado como objeto | `formatLsCall` agora recebe `args: unknown` e usa type guard `isArgsRecord` |
| `packages/coding-agent/src/management-http/tools-manager.ts` | 1 | `Readable.fromWeb` rejeita DOM `ReadableStream<Uint8Array<ArrayBuffer>>` | substituído `Readable.fromWeb` + `Transform` por `TransformStream<Uint8Array, Uint8Array>` + `pipeline(response.body.pipeThrough(limiter), ...)` (padrão de `setup.ts`) |
| `packages/coding-agent/src/modes/interactive/mode-actions/chat.ts` | 1 | `findLast` não estreita `previousAssistant.message` para `AssistantMessage` | adicionada checagem `&& previousAssistant.message.role === "assistant"` no ternário |
| `packages/coding-agent/test/core/compaction/pruning/prune-tool-results.test.ts` | 3 | `edit.replacement.content` pode ser `string \| ContentBlock[]`, logo`content[0]` pode ser `string` | estreitado `typeof content === "string"` antes de ler `content[0]` |
| `packages/coding-agent/test/core/compaction/summary/summarization-input.test.ts` | 1 | `ToolCall.arguments` exige `JsonObject` (`JsonValue` não aceita `undefined`) | construído `malformedArgs: Record<string, string>` com `Object.defineProperty(malformedArgs, "optional", { value: undefined, enumerable: true })` |
| `packages/coding-agent/test/core/mcp/mcp-core.test.ts` | 1 | `search: "direct" as const` estreitou o campo para literal `"direct"`, impedindo reatribuição `"hidden"` | tipado `toolExposure: Record<string, McpExposure> = { search: "direct" }` |
| `packages/coding-agent/test/core/resources/package-manager/package-manager/npm-command.test.ts` | 9 | `PackageManagerInternals` removido após split de `DefaultPackageManager` em colaboradores com estado `#state` (CORE-RES) | migrados todos os spies e chamadas para `commandOps`, `gitOps`, `getPackageManagerName`, `getGitDependencyInstallArgs` e `createPackageManagerState` (zero `PackageManagerInternals` e zero `as any`) |
| `packages/coding-agent/test/core/resources/package-manager/package-manager/offline-and-timeouts.test.ts` | 1 | `PackageManagerInternals` removido após split de `DefaultPackageManager` em colaboradores com estado `#state` (CORE-RES) | migrados todos os spies e chamadas para `commandOps`, `runCommandCapture`, `gitOps`, `npmOps`, `getLatestNpmVersion`, `getNpmInstallPath`, `resolutionOps`, `parseSource`, `getGitInstallPath` e `createPackageManagerState`; ajustados índices de `mock.calls[0]?.[1]` em `updateGit`/`runNpmCommand` (arg 0 é `state`) |
| `packages/coding-agent/test/core/resources/package-manager/package-manager/sources-and-paths.test.ts` | 1 | `PackageManagerInternals` removido após split de `DefaultPackageManager` em colaboradores com estado `#state` (CORE-RES) | migrados spies e chamadas para `commandOps`, `runCommandSync`, `getNpmInstallPath`, `getPackageIdentity`, `parseSource`, `getGitInstallPath` e `createPackageManagerState` (zero `PackageManagerInternals` e zero `as any`) |
| `packages/coding-agent/test/core/settings/settings-manager/file-integrity.test.ts` | 1 | `setModelThinkingLevel` exige 3 argumentos `(provider, modelId, level)` e não usa `nestedKey` em `persist()` | passados 3 args a `setModelThinkingLevel` e adicionado `setExtensionChangelogVersion("__proto__", "1.0.0")` para exercitar de fato `nestedKeys` de `U01-SET-032` |
| `packages/coding-agent/test/core/side-question/hardening.test.ts` | 1 | `kb.getKeys` inferido como `() => string[]`, incompatível com `KeyId[]` | tipado `kb: Pick<KeybindingsManager, "matches" \| "getKeys">` |
| `packages/coding-agent/test/modes/interactive/components/login/login-display.test.ts` | 1 | `AuthSelectorStatus` exige tag `kind: "configured"` | adicionado `kind: "configured"` em `status` |
| `packages/coding-agent/test/modes/interactive/send-now/index.test.ts` | 2 | `t.host.editor` tem tipo da interface do host (sem `setTexts` e `history` do mock `makeEditor`) | referenciado `current = swap !== "sessão" ? newEditor : oldEditor` com `assert.equal(t.host.editor, current)` |
| `packages/coding-agent/test/modes/interactive/ui-controls/index.test.ts` | 4 | excesso de propriedade em literal `ChatChild`, `ThemedText.render` retorna `readonly string[]` vs `ChatChild.render: string[]`, e `focusLines` retorna `string[] \| null` | extraído `bgBlocks`, ajustado `ChatChild.render` em `focus.ts` para `readonly string[]`, e estreitado `focused !== null` com `assert.ok` |
| `packages/coding-agent/test/modes/rpc/rpc-client/rewind-files.test.ts` | 1 | `SessionFileEntry.message` é opcional, incompatível com callback `(m: { message: { role: string } })` | removida anotação incorreta e usado `m.message?.role` |
| `packages/coding-agent/test/modes/rpc/server/control-response.test.ts` | 1 | `RpcControlRequestPayload` com `kind: "can_use_tool"` exige `reason: string` | adicionado `reason: "test"` |
| `packages/durable/src/harness/model-requests/generation/answer.ts` | 1 | import ausente de `cutOffCount` após split | importado `cutOffCount` de `../../documents/live.ts` |
| `packages/durable/src/harness/model-requests/generation/failures.ts` | 1 | import ausente de `cutOffCount` após split | importado `cutOffCount` de `../../documents/live.ts` |
| `packages/durable/test/storage/sqlite/storage/persistence-and-recovery.test.ts` | 1 | import ausente de `SqliteStorage as SqliteStorageClass` após split | importado `SqliteStorage as SqliteStorageClass` de `../../../../src/storage/sqlite/index.ts` |
| `packages/durable/test/storage/store/older-versions.test.ts` | 8 | imports (`Step`, `Store`, `Storage`, `Seq`) e helpers (`recorded`, `history`) perdidos no split de `store-storage.test.ts` | importados `Step`, `Store`, `Storage`, `Seq` e portados helpers `recorded` e `history` |
| `packages/env/test/ssh/ssh-bootstrap.test.ts` | 2 | imports ausentes de `deployDaemon` e `detectPlatform` | adicionados `deployDaemon` e `detectPlatform` ao import de `../../src/index.ts` |
| `packages/mcp/src/client.ts` | 3 | imports ausentes de `STATELESS_PROTOCOL_VERSION`, `CreateTaskResult` e `ProgressNotification` | importados de `./protocol/types.ts` |

## Arquivos auxiliares editados no mesmo diretório

- `packages/coding-agent/src/modes/interactive/ui-controls/focus.ts` — importado por `test/modes/interactive/ui-controls/index.test.ts` (própria lane F4, `coding-agent src+test`); atualizado `ChatChild.render(width: number): readonly string[]` para alinhar com `Component.render` do `@nycode/tui` e `ThemedText.render`.

## Decisões

- **4 arquivos de `packages/ai` não editados (6 erros)**: `baseten.ts`, `opencode-go.ts`, `openai-completions-provider-request-fields.test.ts` e `open-model-hosts.test.ts` já coincidem com `ab160f5f3`, e `packages/ai/catalog/providers/**` já possui as definições atualizadas do main. Os erros decorrem exclusivamente de `packages/ai/src/providers/data/*.json` (gitignored, `.manifest.json` de `2026-12-03T01:09:25.978Z`) estar defasado. Como o contrato proíbe rodar scripts pesados / hidratação na lane e proíbe enfraquecer código ou testes, os 4 arquivos ficaram intactos e a ação (`npm run hydrate:model-data`) foi registrada em *Não resolvido* para o orquestrador.
- **Migração completa dos 3 testes de `package-manager` sem recriar `PackageManagerInternals`**: em vez de reintroduzir `PackageManagerInternals` em `package-manager-test-support.ts` ou manter `vi.spyOn(packageManager as any, ...)` (que falhariam em runtime porque os métodos não existem mais em `DefaultPackageManager`), todos os spies e chamadas diretas nos 3 arquivos foram migrados para os colaboradores reais (`commandOps`, `gitOps`, `npmOps`, `resolutionOps`, `source-parsing.ts`, `types.ts`), ajustando `mock.calls[0]?.[1]` onde `state` é o primeiro argumento.
- **`packages/coding-agent/src/modes/interactive/ui-controls/focus.ts` (arquivo auxiliar na lane F4)**: atualizado `ChatChild.render(width: number): readonly string[]` para alinhar com `Component.render` do `@nycode/tui` e `ThemedText.render`, eliminando o cast que seria necessário no teste `ui-controls/index.test.ts`.
- **`packages/coding-agent/src/management-http/tools-manager.ts`**: adotado o padrão já usado pelo irmão `setup.ts` (`TransformStream<Uint8Array, Uint8Array>` + `pipeline(response.body.pipeThrough(limiter), createWriteStream(dest))`) em vez de `Readable.fromWeb`.
- **`packages/coding-agent/test/core/settings/settings-manager/file-integrity.test.ts`**: além de corrigir a chamada de 3 argumentos para `setModelThinkingLevel("__proto__", "model", "high")`, adicionado `setExtensionChangelogVersion("__proto__", "1.0.0")` com asserção de protótipo para exercitar de fato o caminho `nestedKeys` do fix `U01-SET-032`.

## Ripples fora do escopo

| path | exact old | exact new | why |
| --- | --- | --- | --- |

## Não resolvido

- 6 erros em `packages/ai` (`baseten.ts`, `opencode-go.ts`, `openai-completions-provider-request-fields.test.ts` [3], `open-model-hosts.test.ts` [1]): todos os 4 arquivos batem com `ab160f5f3` e `packages/ai/catalog/providers/**` já tem as definições atualizadas do main, mas `packages/ai/src/providers/data/*.json` (gitignored, `.manifest.json` de `2026-12-03T01:09:25.978Z`) está defasado. Ação necessária do orquestrador: executar `npm run hydrate:model-data` (ou `npm run generate-models`) na raiz antes do `tsc --noEmit`.

## Diário

- 2026-12-04 11:17: Relatório inicial criado com inventário dos 63 erros em 36 arquivos.
- 2026-12-04 11:23: Concluídos `packages/ai` (3 corrigidos, 4/6 erros bloqueados por model-data gitignored defasado), `packages/mcp` (1), `packages/env` (1), `packages/durable` (4). Próximo: `packages/coding-agent/src` (10 arquivos).
- 2026-12-04 11:26: Concluídos todos os 10 arquivos de `packages/coding-agent/src` (10 erros). Próximo: `packages/coding-agent/test` (13 arquivos, 27 erros).
- 2026-12-04 11:30: Concluídos 10 arquivos de `packages/coding-agent/test` (16 erros) + `ui-controls/focus.ts`. Próximo: os 3 testes de `package-manager` (11 erros).
- 2026-12-04 11:41: Migrados os 3 testes de `package-manager` (11 erros), rodado `biome check --write` nos 33 arquivos editados (0 diagnósticos, 4 formatados), validados `wc -l` (todos <= 800 linhas), ausência de marcadores de conflito e `check-named-imports.py` (0 faltantes). Total: 57/63 erros corrigidos em código + 6/63 aguardando `npm run hydrate:model-data` do orquestrador.
