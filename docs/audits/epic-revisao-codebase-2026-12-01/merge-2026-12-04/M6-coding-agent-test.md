# Merge origin/main -> epic/codebase-review-2026-12-01 — Lane M6-coding-agent-test

- **Base**: `ca986040f`
- **Ours (epic)**: `a33b036f3`
- **Theirs (origin/main)**: `ab160f5f3`
- **Escopo**: `packages/coding-agent/test/`

## Inventário

| path | status | resolução | destino |
| --- | --- | --- | --- |
| `packages/coding-agent/test/cli/args/output-schema.test.ts` | UU | imports de main mantidos com caminhos do épico (`vi`, `AgentSessionRuntime`, `runPrintMode`, `STRUCTURED_OUTPUT_EXIT_CODE`) | `packages/coding-agent/test/cli/args/output-schema.test.ts` |
| `packages/coding-agent/test/core/permissions/gate-audit.test.ts` | UA | mantido no espelho de `src/core/permissions/gate.ts`; ajustado spread condicional de `annotations` para `exactOptionalPropertyTypes` | `packages/coding-agent/test/core/permissions/gate-audit.test.ts` |
| `packages/coding-agent/test/core/permissions/shlex-differential.test.ts` | UA | movido para o espelho de `src/core/permissions/guard/shlex.ts`, import corrigido (`../../../../src/...`), cópia antiga removida | `packages/coding-agent/test/core/permissions/guard/shlex-differential.test.ts` |
| `packages/coding-agent/test/core/tools/atomic-write-and-spill.test.ts` | UU | import `atomicWriteFile` apontado para `../../../src/fs/atomic-write.ts` (main moveu para `src/utils/atomic-write.ts` -> épico `src/fs/atomic-write.ts`) | `packages/coding-agent/test/core/tools/atomic-write-and-spill.test.ts` |
| `packages/coding-agent/test/extensions-runner.test.ts` | DU | `appendUsage: () => {}` portado para `runner-test-support.ts`; cópia antiga removida | `packages/coding-agent/test/core/extensions/runner/runner-test-support.ts` |
| `packages/coding-agent/test/extensions/context-file-imports/nested-agents.test.ts` | UA | mantido no espelho; import obsoleto `../../../src/core/resource-loader.ts` corrigido para `../../../src/core/resources/resource-loader.ts` | `packages/coding-agent/test/extensions/context-file-imports/nested-agents.test.ts` |
| `packages/coding-agent/test/extensions/llama/llama-decision-models-and-downloads.test.ts` | UU | restaurado para `HEAD` (488 linhas) e 4 hunks de main (`context_length`, unloaded models com autoload) portados para `llama-provider-and-models.test.ts` | `packages/coding-agent/test/extensions/llama/llama-decision-models-and-downloads.test.ts`, `packages/coding-agent/test/extensions/llama/llama-provider-and-models.test.ts` |
| `packages/coding-agent/test/extensions/mcp/mcp-extension/config-and-tools.test.ts` | UU | restaurado para `HEAD` + capitalização `Nycode` (1 linha); 5 testes MCP 2026-07-28 portados para `connections-and-resources.test.ts`; bloco `WP-14 (#90)` separado em `canonical-tool-ordering.test.ts` para manter <= 800 linhas | `packages/coding-agent/test/extensions/mcp/mcp-extension/config-and-tools.test.ts`, `connections-and-resources.test.ts`, `canonical-tool-ordering.test.ts` |
| `packages/coding-agent/test/extensions/memory/hygiene.test.ts` | UA | mantido no espelho de `src/extensions/memory/hygiene.ts`; imports verificados | `packages/coding-agent/test/extensions/memory/hygiene.test.ts` |
| `packages/coding-agent/test/extensions/question/question-bypass.test.ts` | UA | mantido no espelho; import `./support.ts` corrigido para `./question-fixtures.ts` | `packages/coding-agent/test/extensions/question/question-bypass.test.ts` |
| `packages/coding-agent/test/extensions/run/wait-handoff.test.ts` | UA | mantido no espelho de `src/extensions/run/`; imports verificados | `packages/coding-agent/test/extensions/run/wait-handoff.test.ts` |
| `packages/coding-agent/test/extensions/subagent/registry/security-hardening.test.ts` | UA | mantido em `registry/` (7 arquivos no dir); imports verificados | `packages/coding-agent/test/extensions/subagent/registry/security-hardening.test.ts` |
| `packages/coding-agent/test/extensions/ui/terminal.test.ts` | UU | removido import morto `tique` (main trocou para fake timers) | `packages/coding-agent/test/extensions/ui/terminal.test.ts` |
| `packages/coding-agent/test/extensions/web/page-extraction.test.ts` | UA | mantido no espelho de `src/extensions/web/index.ts`; imports verificados | `packages/coding-agent/test/extensions/web/page-extraction.test.ts` |
| `packages/coding-agent/test/interactive-mode-status.test.ts` | DU | adicionado bloco `InteractiveMode rebuilt user bash output` (#12426, usando `interactiveModeMethod` sem `any`) e capitalização `Nycode` em `status-and-autocomplete.test.ts`; cópia antiga removida | `packages/coding-agent/test/modes/interactive/interactive-mode/status-and-notices/status/status-and-autocomplete.test.ts` |
| `packages/coding-agent/test/keybindings.test.ts` | DU | mock de `isWSL` (`../../../src/clipboard/wsl.ts`) portado mantendo `createDefaultKeybindings` do épico (U01-SET-012, sem `await import()`); cópia antiga removida | `packages/coding-agent/test/core/keybindings/keybindings.test.ts` |
| `packages/coding-agent/test/model-registry.test.ts` | DU | override `cost.imageOutput: 60` portado para `model-overrides.test.ts`; cópia antiga removida | `packages/coding-agent/test/core/models/model-registry/model-overrides.test.ts` |
| `packages/coding-agent/test/model-resolver.test.ts` | DU | `Ling-3.1-flash` e `claude-sonnet-4-6` portados para `default-model-selection.test.ts`; cópia antiga removida | `packages/coding-agent/test/core/models/model-resolver/default-model-selection.test.ts` |
| `packages/coding-agent/test/modes/interactive/components/tool-output/bash-execution-width.test.ts` | UU | imports combinados (`type TUI` + `setKeybindings`/`afterEach`/`KeybindingsManager`) e ambos os `describe` mantidos (sanitization do épico + cancel hint #12517 de main) | `packages/coding-agent/test/modes/interactive/components/tool-output/bash-execution-width.test.ts` |
| `packages/coding-agent/test/modes/rpc/rpc-shutdown-and-frame-limit.test.ts` | UU | restaurado para `HEAD` (435 linhas); delta de 1 linha (`claude-haiku-4-5` -> `claude-sonnet-4-6`) portado para `rpc-mode-test-support.ts` | `packages/coding-agent/test/modes/rpc/rpc-shutdown-and-frame-limit.test.ts`, `packages/coding-agent/test/modes/rpc/rpc-mode-test-support.ts` |
| `packages/coding-agent/test/package-command-paths.test.ts` | DU | `fakeNpmInstallsPackage`, URLs `marcioazam/Nycode` e teste WSL (#12172) portados para `package-commands-test-support.ts`, `package-paths-and-trust.test.ts` e `self-update.test.ts`; cópia antiga removida | `packages/coding-agent/test/entry-points/package-manager-cli/{package-commands-test-support.ts,package-paths-and-trust.test.ts,self-update.test.ts}` |
| `packages/coding-agent/test/package-manager.test.ts` | DU | `fakeNpmInstall` (sem cast `as`), capitalizações `Nycode` e backups de update portados para os 6 arquivos em `package-manager/`; cópia antiga removida | `packages/coding-agent/test/core/resources/package-manager/package-manager/{package-manager-test-support.ts,resolve-and-discovery.test.ts,sources-and-paths.test.ts,pattern-filtering.test.ts,npm-command.test.ts,offline-and-timeouts.test.ts}` |
| `packages/coding-agent/test/rpc-jsonl.test.ts` | DU | teste de regressão #12224 portado para `test/modes/rpc/jsonl.test.ts`; cópia antiga removida | `packages/coding-agent/test/modes/rpc/jsonl.test.ts` |
| `packages/coding-agent/test/suite/agent-session-compaction.test.ts` | DU | 4 chamadas `allowPrefixBreak` + `algorithmicFallback: true` portadas para `agent-session-manual-and-auto-compaction.test.ts` e `agent-session-compaction-overflow-and-resume.test.ts`; cópia antiga removida | `packages/coding-agent/test/suite/compaction/{agent-session-manual-and-auto-compaction.test.ts,agent-session-compaction-overflow-and-resume.test.ts}` |
| `packages/coding-agent/test/suite/agent-session-mcp.test.ts` | DU | `setBypassState`, teste `WP-16 (#96)` e ordem canônica de ferramentas portados para `tool-exposure-and-resources.test.ts`; teste `C4` portado para `extension-servers-and-resume.test.ts`; cópia antiga removida | `packages/coding-agent/test/suite/mcp/agent-session-mcp/{tool-exposure-and-resources.test.ts,extension-servers-and-resume.test.ts}` |
| `packages/coding-agent/test/suite/agent-session/agent-session-boundaries/actionable-boundaries.test.ts` | UU | restaurado para `HEAD` + 5 `allowPrefixBreak` de main; 4 `allowPrefixBreak` de `durable length recovery` portados para `durable-length-recovery.test.ts` | `packages/coding-agent/test/suite/agent-session/agent-session-boundaries/{actionable-boundaries.test.ts,durable-length-recovery.test.ts}` |
| `packages/coding-agent/test/suite/codemode/agent-session-codemode/options-store-and-models.test.ts` | UU | restaurado para `HEAD` + `allowPrefixBreak` de branch + `sessionId`/`aspectRatio`/`size` + 7 casos de validação (com `aspectRatio?: string \| undefined; size?: string \| undefined` por ADR-0037); `allowPrefixBreak` de `codemode.mode` portado para `codemode-tool.test.ts` | `packages/coding-agent/test/suite/codemode/agent-session-codemode/{options-store-and-models.test.ts,codemode-tool.test.ts}` |
| `packages/coding-agent/test/suite/regressions/copilot-request-size-overflow.test.ts` | DD | ambos os lados renomearam; consolidado em `provider-retry/request-size-overflow.test.ts` | `packages/coding-agent/test/suite/regressions/provider-retry/request-size-overflow.test.ts` |
| `packages/coding-agent/test/suite/regressions/provider-retry/copilot-request-size-overflow.test.ts` | AU | substituído pelo nome/conteúdo atualizado de main em `provider-retry/request-size-overflow.test.ts`; cópia antiga removida | `packages/coding-agent/test/suite/regressions/provider-retry/request-size-overflow.test.ts` |
| `packages/coding-agent/test/suite/regressions/request-size-overflow.test.ts` | UA | movido para `provider-retry/request-size-overflow.test.ts` (import `../../harness.ts` preservado); cópia antiga removida | `packages/coding-agent/test/suite/regressions/provider-retry/request-size-overflow.test.ts` |
| `packages/coding-agent/test/tools.test.ts` | DU | 2 regexes WP-16 portadas para `grep-find-and-ls.test.ts`; teste `WP-16 (#96)` portado para `cwd-and-edit-text.test.ts` (sem `as NodeJS.ErrnoException`); cópia antiga removida | `packages/coding-agent/test/core/tools/tools/{grep-find-and-ls.test.ts,cwd-and-edit-text.test.ts}` |

## Decisões

1. **Separação de `canonical-tool-ordering.test.ts` em `test/extensions/mcp/mcp-extension/`**:
   - Portar ambos os blocos novos de `mcp-extension.test.ts` (MCP 2026-07-28 + `WP-14 (#90)`) em `connections-and-resources.test.ts` levaria o arquivo a ~790 linhas (muito próximo do teto de 800 linhas da ADR-0035). Como `WP-14 (#90)` é um `describe` independente e `test/extensions/mcp/mcp-extension/` tinha apenas 3 arquivos, o bloco foi separado em `canonical-tool-ordering.test.ts` (115 linhas), mantendo `connections-and-resources.test.ts` em 685 linhas e o diretório em 4 arquivos (<= 7).
2. **`shlex-differential.test.ts` movido para `test/core/permissions/guard/`**:
   - O arquivo testa `src/core/permissions/guard/shlex.ts`. Deixá-lo em `test/core/permissions/` violaria tanto o espelho de `src/` quanto o limite de 7 arquivos por diretório (ficaria com 8). Movido para `test/core/permissions/guard/shlex-differential.test.ts`, deixando ambos os diretórios em 7 arquivos.
3. **`keybindings.test.ts` preserva `createDefaultKeybindings` (U01-SET-012) com mock de `isWSL`**:
   - Main passou a mockar `isWSL` (que no épico fica em `src/clipboard/wsl.ts`) e manteve `await import()` no teste de WSL; o épico havia eliminado o `await import()` (proibido pelo `AGENTS.md`) via `createDefaultKeybindings`. Mantivemos `createDefaultKeybindings` com `mocks.isWSL.mockReturnValue(true)` para preservar as duas garantias.
4. **`exactOptionalPropertyTypes` (ADR-0037) em `options-store-and-models.test.ts` e `gate-audit.test.ts`**:
   - Em `ImagesObservation`, `aspectRatio` e `size` receberam `| undefined` pois recebem `options?.aspectRatio`/`options?.size` e são lidos apenas em `toMatchObject`.
   - Em `gate-audit.test.ts`, `makeHost` usa spread condicional `...(options.annotations === undefined ? {} : { annotations: options.annotations })` porque `GateHost.annotations` é `annotations?: { ... }` sem `| undefined`.
5. **`PackageManagerInternals` ausente em `package-manager-test-support.ts` (pré-existente no commit `a33b036f3`)**:
   - O commit `a33b036f3` (CORE-RES) removeu `export interface PackageManagerInternals` de `package-manager-test-support.ts` ao refatorar `DefaultPackageManager` para `#state`/`commandOps`, mas não migrou `sources-and-paths.test.ts`, `npm-command.test.ts` nem `offline-and-timeouts.test.ts`. Não restauramos `PackageManagerInternals` para não mascarar essa migração pendente do CORE-RES; registrado em `Não resolvido`.

## Arquivos apagados com rm

- `packages/coding-agent/test/core/permissions/shlex-differential.test.ts`
- `packages/coding-agent/test/extensions-runner.test.ts`
- `packages/coding-agent/test/interactive-mode-status.test.ts`
- `packages/coding-agent/test/keybindings.test.ts`
- `packages/coding-agent/test/model-registry.test.ts`
- `packages/coding-agent/test/model-resolver.test.ts`
- `packages/coding-agent/test/package-command-paths.test.ts`
- `packages/coding-agent/test/package-manager.test.ts`
- `packages/coding-agent/test/rpc-jsonl.test.ts`
- `packages/coding-agent/test/suite/agent-session-compaction.test.ts`
- `packages/coding-agent/test/suite/agent-session-mcp.test.ts`
- `packages/coding-agent/test/suite/regressions/provider-retry/copilot-request-size-overflow.test.ts`
- `packages/coding-agent/test/suite/regressions/request-size-overflow.test.ts`
- `packages/coding-agent/test/tools.test.ts`

(Obs.: `packages/coding-agent/test/suite/regressions/copilot-request-size-overflow.test.ts` tinha status DD e já não existia no worktree.)

## Ripples fora do escopo

| path | exact old text | exact new text | why |
| --- | --- | --- | --- |

(Nenhum símbolo de `src/` ausente foi encontrado pelo `check-named-imports.py` nos arquivos tocados; obs.: `keybindings.test.ts` mocka `src/clipboard/wsl.ts` esperando que a lane M2 porte o uso de `isWSL` em `src/core/keybindings/keybindings.ts` ao resolver `DU src/core/keybindings.ts`.)

## Não resolvido

- `packages/coding-agent/test/core/resources/package-manager/package-manager/{sources-and-paths.test.ts,npm-command.test.ts,offline-and-timeouts.test.ts}`: `check-named-imports.py` reporta `MISSING PackageManagerInternals <- package-manager-test-support.ts` (3 linhas). Problema pré-existente no `HEAD` (`a33b036f3`): a lane CORE-RES removeu `PackageManagerInternals` de `package-manager-test-support.ts` ao encapsular `DefaultPackageManager` com `#state`/`commandOps`, mas deixou esses 3 arquivos ainda usando `PackageManagerInternals` e `vi.spyOn(packageManager as any, "runCommand")`. O delta de main foi portado fielmente sobre o estado atual desses testes; a migração deles para `commandOps` pertence ao fechamento da lane CORE-RES.

## Diário

- 2026-12-04 09:53: Inventário inicial criado (31 linhas: 9 UU, 11 DU, 9 UA, 1 DD, 1 AU).
- 2026-12-04 09:55: Grupo 1 concluído (4 UU pequenos: `output-schema`, `atomic-write-and-spill`, `terminal`, `bash-execution-width`, mais consolidação DD/AU/UA `request-size-overflow` em `provider-retry/request-size-overflow.test.ts`).
- 2026-12-04 09:56: Grupo 2 concluído (8 UA: movido `shlex-differential.test.ts` para `core/permissions/guard/`, corrigido `resource-loader.ts` em `nested-agents.test.ts` e `./support.ts` -> `./question-fixtures.ts` em `question-bypass.test.ts`).
- 2026-12-04 09:58: Grupo 3a concluído (6 DU: `extensions-runner`, `interactive-mode-status`, `keybindings`, `model-registry`, `model-resolver`, `rpc-jsonl` portados e cópias antigas removidas).
- 2026-12-04 10:01: Grupo 3b concluído (5 DU: `package-command-paths`, `package-manager`, `agent-session-compaction`, `agent-session-mcp`, `tools` portados para os arquivos divididos do épico e cópias antigas removidas; identificado `PackageManagerInternals` pré-existente de `a33b036f3`).
- 2026-12-04 10:06: Grupo 4 concluído (5 UU grandes: `rpc-shutdown-and-frame-limit`, `llama-decision-models-and-downloads`, `actionable-boundaries`, `options-store-and-models`, `config-and-tools` restaurados ao layout do épico com todos os deltas de main portados; `WP-14 (#90)` separado em `canonical-tool-ordering.test.ts`).
- 2026-12-04 10:07: Verificação final concluída: zero marcadores de conflito em `packages/coding-agent/test/`, zero `UNRESOLVED` no `fix-merge-specifiers.py`, zero imports para `src/` DU obsoletos, todos os arquivos <= 800 linhas, todos os diretórios <= 7 arquivos, `biome check --write` limpo nos 45 arquivos, `gate-audit.test.ts` ajustado para `exactOptionalPropertyTypes`.
