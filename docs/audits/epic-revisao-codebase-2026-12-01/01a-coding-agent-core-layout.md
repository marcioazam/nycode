# L01A: layout de `packages/coding-agent/src/core`

Lane de layout (fase 1, só movimentos). Dono: `packages/coding-agent/src/core/**`.

## Inventário (antes)

275 arquivos rastreados, 78.700 linhas (inclui `export-html` com css/js/html/vendor). Diretórios acima de 7 arquivos de
código diretos: `core/` (78), `core/compaction` (16), `core/extensions` (10), `core/tools` (25), `core/tools/renderers`
(8). Lista completa com linhas: `wc -l` de `git ls-files packages/coding-agent/src/core` (copiada em
`/tmp/l01a-inv.txt` durante a lane).

Caminhos fixos (não se movem):

- `core/extensions/loader.ts`: calcula caminhos a partir de `import.meta.url` (`../..`/`index.js`, `../../../../`,
  `nycode-ai-extension-view.js`).
- `core/extensions/nycode-ai-extension-view.ts`: alvo de `paths` em `packages/coding-agent/examples/tsconfig.json` e
  carregado pelo `loader.ts` por nome relativo.
- `core/export-html/**`: copiado por nome nos scripts `copy-assets`/`copy-binary-assets` do `package.json`, em
  `bench/harbor/bundle.sh`, `scripts/build-binaries.sh`, `scripts/create-source-archive.sh` e resolvido em `config.ts`.
- `core/index.ts`: barrel importado por `src/index.ts` (entrada pública).
- `core/lifecycle/supervisor.ts` usa `import.meta.url` só para detectar o binário Bun (sem caminho relativo): móvel,
  mas não há motivo para mover.

## Árvore alvo

`core/` fica com 4 arquivos (`index.ts`, `event-bus.ts`, `experimental.ts`, `footer-data-provider.ts`) e um diretório
por domínio. Linhas totais por diretório de topo entre parênteses (fonte + assets).

| Diretório | Responsabilidade |
|---|---|
| `core/` (548) | barrel `index.ts` (importado por `src/index.ts`), barramento de eventos das extensões, flag `NYCODE_EXPERIMENTAL`, dados git do rodapé |
| `agent-session/` (8177) | a classe `AgentSession`, seu runtime, serviços, `sdk.ts` (`createAgentSession`) e o filtro de ferramentas negadas |
| `agent-session/turn/` | políticas por turno: guardas de turno, chamadas aninhadas, turno efêmero, fallback de modelo |
| `session/` (5045) | `SessionManager` (JSONL), exportação, busca, cwd da sessão, tipos de mensagem, totais de uso |
| `session/store/` | armazenamentos de sessão (arquivo, memória, espelho, conformidade) |
| `models/` (2763) | catálogo e seleção de modelos: config `models.json`, registro, resolvedor, `ModelRuntime`, store, modelos virtuais, níveis de thinking |
| `providers/` (1216) | composição de provedores, matching, preferidos, catálogo remoto, schemas do nycode-ai, identidade do cliente |
| `providers/radius/` | gateway Radius: id do provedor e plano do servidor MCP |
| `auth/` (1098) | credenciais: `auth.json`, orientação de login, credenciais de runtime, pin de credencial, valores de config resolvidos por comando/env |
| `resources/` (4909) | carga e pacotes de recursos: `ResourceLoader`, `package-manager`, origem, manifesto, diagnósticos, recursos embutidos, catálogo de slash commands |
| `prompts/` (1624) | o que vira texto de prompt: system prompt, instruções embutidas, skills, prompt templates |
| `settings/` (3632) | `settings.json`: manager, schemas, chaves nycode, defaults, diagnósticos, flag de telemetria de instalação |
| `keybindings/` (439) | atalhos do app e seus schemas |
| `tools/` (8089) | ferramentas embutidas: registro (`index.ts`), resolução de caminhos, timeouts, wrapper de definição, truncamento, aliases de nomes Claude |
| `tools/shell/` | `bash`/`powershell`, classificação de exit code, timeout, acumulador de saída, minimizador de saída |
| `tools/file-mutation/` | `edit` e `write`, diff de edição, prefixos de linha, dica de miss, escrita atômica, fila de mutação |
| `tools/read/` | `read`, leitor de PDF, registro do que o modelo leu |
| `tools/search/` | `find`, `grep`, `ls` e a formatação dos resultados |
| `tools/renderers/` | apresentação TUI das ferramentas (índice leve, bash, edit, read, write, formatação comum) |
| `tools/renderers/search/` | apresentação de `find`, `grep`, `ls` |
| `extensions/` (6682) | runtime de extensões: loader (fixo), runner, tipos, wrapper, timers, view `@nycode/ai` (fixo) |
| `extensions/module-loading/` | módulos que uma extensão enxerga e o jiti que a compila (lazy e static) |
| `extensions/isolation/` | sem mudança |
| `compaction/` (4355) | `compaction.ts`, barrel, pós-compactação, resumo de ramo |
| `compaction/summary/` | geração do resumo: algorítmico, checkpoint, recuperação, entrada da sumarização |
| `compaction/triggers/` | quando compactar: limite absoluto, limite da sessão, ocioso, disjuntor, pré-cálculo e seu host |
| `compaction/pruning/` | redução sem LLM: microcompact, poda cabeça/cauda, read-supersede e shake |
| `compaction/layered/` | compactação em camadas (`experimental.layeredCompaction`): arquivo, fold, preservação |
| `prompt-cache/` (762) | cache de prompt: estatísticas, aquecedor, causa de miss, guarda de prefixo de handlers `context` |
| `exec/` (423) | execução de comandos: `execCommand`, executor de bash do usuário, ambiente de processo filho |
| `lifecycle/` (870) | ciclo do processo: launch, request, supervisor, guarda de stdout, shutdown, timings, `local.env` |
| `trust/` (544) | confiança no projeto e store de decisões |
| `http/` (545) | dispatcher HTTP e política de proxy |
| `bug-report/` (625) | relatório de bug, upload, log de crash |
| `mcp/` (478) | registro de servidores MCP, cripto do `mcp-auth.json`, cache do catálogo |
| `web/` (474) | extração, cache de página, PDF, cache LRU por bytes (único usuário: `extensions/web`) |
| `subagent/` (407) | regras do filho de subagente: teto, prazo, scratch, superfícies, recuperação de abort, resumo de max-turns |
| `background-sessions/`, `side-question/`, `context-usage/`, `mermaid/` | renomeações de 3.3 (`bg-sessions`, `btw`, `context-view`, `render`) |
| demais (`codemode`, `content-safety`, `context-index`, `cwd-switch`, `export-html`, `goal`, `lsp`, `memory`, `permissions`, `plan`, `plugins`, `question`, `sandbox`, `structured-read`, `worktree`) | sem mudança |

Diretórios que somem: `session-wiring` (cada arquivo foi para o dono do que faz), `cli-bridge`, `context-history`,
`session-store` (vira `session/store`), `subagents`, `bg-sessions`, `btw`, `context-view`, `render`.

### Decisões de nome (desvios de 01-nomes 3.3 e renomeações de arquivo)

- `context-history` -> `compaction/layered/` (3.3 propunha `core/compaction-archive`): só `archive.ts` é arquivo;
  `fold.ts` e `preservation.ts` são as outras duas peças de `experimental.layeredCompaction`, e as três são
  compactação. `cache-miss.ts` não é compactação: vai para `prompt-cache/`.
- `cli-bridge/cache-bust.ts` -> `prompt-cache/prefix-cache-guard.ts` (3.3 propunha `core/extensions/`): `extensions/`
  já fica com 7 arquivos (2 fixos); o arquivo detecta handlers que quebram o prefixo do cache de prompt, o mesmo
  assunto de `cache-stats`, `cache-warmer` e `cache-miss`.
- `cli-bridge/env.ts` -> `exec/child-env.ts` (3.3 propunha `core/child-env.ts`): a raiz de `core` precisa ficar
  em 7; o ambiente do filho pertence a quem inicia processos.
- `session-wiring` (3.3: "lane decide"): `tool-aliases` -> `tools/`, `precompute-host` -> `compaction/triggers/`
  (ao lado de `precompute.ts`), `max-turns-request` -> `subagent/` (ao lado de `max-turns-summary.ts`),
  `hide-denied-tools` -> `agent-session/` (a sessão o aplica ao definir ferramentas ativas).
- Arquivos renomeados (nome mais preciso, regra de nomes contra `utils`/genéricos):
  `defaults.ts` -> `models/thinking-levels.ts` (só contém o nível de thinking padrão e as opções);
  `diagnostics.ts` -> `resources/resource-diagnostics.ts` (tipos de colisão/diagnóstico de recursos);
  `telemetry.ts` -> `settings/install-telemetry.ts` (só lê a flag de telemetria de instalação);
  `tools/path-utils.ts` -> `tools/path-resolution.ts`; `tools/render-utils.ts` -> `tools/renderers/format.ts`;
  `compaction/utils.ts` -> `compaction/summary/summarization-input.ts` (operações de arquivo, serialização da conversa
  e system prompt da sumarização); `compaction/tool-result-pruner.ts` -> `pruning/head-tail-prune.ts` e
  `compaction/tool-result-pruning.ts` -> `pruning/read-supersede-and-shake.ts` (os dois nomes antigos diferiam só no
  sufixo).
- Nomes que repetem o diretório (`settings/settings-manager.ts`, `session/session-manager.ts`) ficam: são buscados por
  nome em docs, seams e testes; trocar só o diretório mantém `rg <nome>` funcionando.

## Mapa de movimentos e renomeações

144 movimentos, aplicados em 7 lotes nesta ordem.

Lote `tools` (`layout-maps/L01A-tools.tsv`):

```text
packages/coding-agent/src/core/tools/bash.ts -> packages/coding-agent/src/core/tools/shell/bash.ts
packages/coding-agent/src/core/tools/bash-exit.ts -> packages/coding-agent/src/core/tools/shell/bash-exit.ts
packages/coding-agent/src/core/tools/bash-exit-semantics.ts -> packages/coding-agent/src/core/tools/shell/bash-exit-semantics.ts
packages/coding-agent/src/core/tools/bash-timeout.ts -> packages/coding-agent/src/core/tools/shell/bash-timeout.ts
packages/coding-agent/src/core/tools/output-accumulator.ts -> packages/coding-agent/src/core/tools/shell/output-accumulator.ts
packages/coding-agent/src/core/tools/powershell.ts -> packages/coding-agent/src/core/tools/shell/powershell.ts
packages/coding-agent/src/core/bash-minimizer.ts -> packages/coding-agent/src/core/tools/shell/bash-minimizer.ts
packages/coding-agent/src/core/tools/edit.ts -> packages/coding-agent/src/core/tools/file-mutation/edit.ts
packages/coding-agent/src/core/tools/edit-diff.ts -> packages/coding-agent/src/core/tools/file-mutation/edit-diff.ts
packages/coding-agent/src/core/tools/edit-line-prefix.ts -> packages/coding-agent/src/core/tools/file-mutation/edit-line-prefix.ts
packages/coding-agent/src/core/tools/edit-miss-hint.ts -> packages/coding-agent/src/core/tools/file-mutation/edit-miss-hint.ts
packages/coding-agent/src/core/tools/write.ts -> packages/coding-agent/src/core/tools/file-mutation/write.ts
packages/coding-agent/src/core/tools/atomic-write.ts -> packages/coding-agent/src/core/tools/file-mutation/atomic-write.ts
packages/coding-agent/src/core/tools/file-mutation-queue.ts -> packages/coding-agent/src/core/tools/file-mutation/file-mutation-queue.ts
packages/coding-agent/src/core/tools/read.ts -> packages/coding-agent/src/core/tools/read/read.ts
packages/coding-agent/src/core/tools/read-pdf.ts -> packages/coding-agent/src/core/tools/read/read-pdf.ts
packages/coding-agent/src/core/tools/file-read-state.ts -> packages/coding-agent/src/core/tools/read/file-read-state.ts
packages/coding-agent/src/core/tools/find.ts -> packages/coding-agent/src/core/tools/search/find.ts
packages/coding-agent/src/core/tools/grep.ts -> packages/coding-agent/src/core/tools/search/grep.ts
packages/coding-agent/src/core/tools/ls.ts -> packages/coding-agent/src/core/tools/search/ls.ts
packages/coding-agent/src/core/tools/path-utils.ts -> packages/coding-agent/src/core/tools/path-resolution.ts
packages/coding-agent/src/core/tools/render-utils.ts -> packages/coding-agent/src/core/tools/renderers/format.ts
packages/coding-agent/src/core/tools/renderers/find.ts -> packages/coding-agent/src/core/tools/renderers/search/find.ts
packages/coding-agent/src/core/tools/renderers/grep.ts -> packages/coding-agent/src/core/tools/renderers/search/grep.ts
packages/coding-agent/src/core/tools/renderers/ls.ts -> packages/coding-agent/src/core/tools/renderers/search/ls.ts
packages/coding-agent/src/core/session-wiring/tool-aliases.ts -> packages/coding-agent/src/core/tools/tool-aliases.ts
```

Lote `extensions` (`layout-maps/L01A-extensions.tsv`):

```text
packages/coding-agent/src/core/extensions/jiti-loader.ts -> packages/coding-agent/src/core/extensions/module-loading/jiti-loader.ts
packages/coding-agent/src/core/extensions/jiti-static-loader.ts -> packages/coding-agent/src/core/extensions/module-loading/jiti-static-loader.ts
packages/coding-agent/src/core/extensions/virtual-modules.ts -> packages/coding-agent/src/core/extensions/module-loading/virtual-modules.ts
```

Lote `compaction` (`layout-maps/L01A-compaction.tsv`):

```text
packages/coding-agent/src/core/compaction/algorithmic-summary.ts -> packages/coding-agent/src/core/compaction/summary/algorithmic-summary.ts
packages/coding-agent/src/core/compaction/summary-checkpoint.ts -> packages/coding-agent/src/core/compaction/summary/summary-checkpoint.ts
packages/coding-agent/src/core/compaction/summary-recovery.ts -> packages/coding-agent/src/core/compaction/summary/summary-recovery.ts
packages/coding-agent/src/core/compaction/utils.ts -> packages/coding-agent/src/core/compaction/summary/summarization-input.ts
packages/coding-agent/src/core/compaction/auto-compact-breaker.ts -> packages/coding-agent/src/core/compaction/triggers/auto-compact-breaker.ts
packages/coding-agent/src/core/compaction/idle.ts -> packages/coding-agent/src/core/compaction/triggers/idle.ts
packages/coding-agent/src/core/compaction/threshold.ts -> packages/coding-agent/src/core/compaction/triggers/threshold.ts
packages/coding-agent/src/core/compaction/session-limit.ts -> packages/coding-agent/src/core/compaction/triggers/session-limit.ts
packages/coding-agent/src/core/compaction/precompute.ts -> packages/coding-agent/src/core/compaction/triggers/precompute.ts
packages/coding-agent/src/core/session-wiring/precompute-host.ts -> packages/coding-agent/src/core/compaction/triggers/precompute-host.ts
packages/coding-agent/src/core/compaction/microcompact.ts -> packages/coding-agent/src/core/compaction/pruning/microcompact.ts
packages/coding-agent/src/core/compaction/tool-result-pruner.ts -> packages/coding-agent/src/core/compaction/pruning/head-tail-prune.ts
packages/coding-agent/src/core/compaction/tool-result-pruning.ts -> packages/coding-agent/src/core/compaction/pruning/read-supersede-and-shake.ts
packages/coding-agent/src/core/context-history/archive.ts -> packages/coding-agent/src/core/compaction/layered/archive.ts
packages/coding-agent/src/core/context-history/fold.ts -> packages/coding-agent/src/core/compaction/layered/fold.ts
packages/coding-agent/src/core/context-history/preservation.ts -> packages/coding-agent/src/core/compaction/layered/preservation.ts
```

Lote `session` (`layout-maps/L01A-session.tsv`):

```text
packages/coding-agent/src/core/agent-session.ts -> packages/coding-agent/src/core/agent-session/agent-session.ts
packages/coding-agent/src/core/agent-session-runtime.ts -> packages/coding-agent/src/core/agent-session/agent-session-runtime.ts
packages/coding-agent/src/core/agent-session-services.ts -> packages/coding-agent/src/core/agent-session/agent-session-services.ts
packages/coding-agent/src/core/sdk.ts -> packages/coding-agent/src/core/agent-session/sdk.ts
packages/coding-agent/src/core/session-wiring/hide-denied-tools.ts -> packages/coding-agent/src/core/agent-session/hide-denied-tools.ts
packages/coding-agent/src/core/turn-guards.ts -> packages/coding-agent/src/core/agent-session/turn/turn-guards.ts
packages/coding-agent/src/core/nested-tool-calls.ts -> packages/coding-agent/src/core/agent-session/turn/nested-tool-calls.ts
packages/coding-agent/src/core/ephemeral-turn.ts -> packages/coding-agent/src/core/agent-session/turn/ephemeral-turn.ts
packages/coding-agent/src/core/model-fallback.ts -> packages/coding-agent/src/core/agent-session/turn/model-fallback.ts
packages/coding-agent/src/core/session-manager.ts -> packages/coding-agent/src/core/session/session-manager.ts
packages/coding-agent/src/core/session-export.ts -> packages/coding-agent/src/core/session/session-export.ts
packages/coding-agent/src/core/session-search.ts -> packages/coding-agent/src/core/session/session-search.ts
packages/coding-agent/src/core/session-cwd.ts -> packages/coding-agent/src/core/session/session-cwd.ts
packages/coding-agent/src/core/messages.ts -> packages/coding-agent/src/core/session/messages.ts
packages/coding-agent/src/core/usage-totals.ts -> packages/coding-agent/src/core/session/usage-totals.ts
packages/coding-agent/src/core/session-store/conformance.ts -> packages/coding-agent/src/core/session/store/conformance.ts
packages/coding-agent/src/core/session-store/file-store.ts -> packages/coding-agent/src/core/session/store/file-store.ts
packages/coding-agent/src/core/session-store/memory-store.ts -> packages/coding-agent/src/core/session/store/memory-store.ts
packages/coding-agent/src/core/session-store/mirror-batcher.ts -> packages/coding-agent/src/core/session/store/mirror-batcher.ts
packages/coding-agent/src/core/session-store/summary.ts -> packages/coding-agent/src/core/session/store/summary.ts
packages/coding-agent/src/core/session-store/types.ts -> packages/coding-agent/src/core/session/store/types.ts
```

Lote `models` (`layout-maps/L01A-models.tsv`):

```text
packages/coding-agent/src/core/model-config.ts -> packages/coding-agent/src/core/models/model-config.ts
packages/coding-agent/src/core/model-registry.ts -> packages/coding-agent/src/core/models/model-registry.ts
packages/coding-agent/src/core/model-resolver.ts -> packages/coding-agent/src/core/models/model-resolver.ts
packages/coding-agent/src/core/model-runtime.ts -> packages/coding-agent/src/core/models/model-runtime.ts
packages/coding-agent/src/core/models-store.ts -> packages/coding-agent/src/core/models/models-store.ts
packages/coding-agent/src/core/virtual-models.ts -> packages/coding-agent/src/core/models/virtual-models.ts
packages/coding-agent/src/core/defaults.ts -> packages/coding-agent/src/core/models/thinking-levels.ts
packages/coding-agent/src/core/provider-composer.ts -> packages/coding-agent/src/core/providers/provider-composer.ts
packages/coding-agent/src/core/provider-matching.ts -> packages/coding-agent/src/core/providers/provider-matching.ts
packages/coding-agent/src/core/preferred-providers.ts -> packages/coding-agent/src/core/providers/preferred-providers.ts
packages/coding-agent/src/core/remote-catalog-provider.ts -> packages/coding-agent/src/core/providers/remote-catalog-provider.ts
packages/coding-agent/src/core/nycode-ai-schemas.ts -> packages/coding-agent/src/core/providers/nycode-ai-schemas.ts
packages/coding-agent/src/core/client-identity.ts -> packages/coding-agent/src/core/providers/client-identity.ts
packages/coding-agent/src/core/radius.ts -> packages/coding-agent/src/core/providers/radius/radius.ts
packages/coding-agent/src/core/radius-mcp.ts -> packages/coding-agent/src/core/providers/radius/radius-mcp.ts
packages/coding-agent/src/core/auth-storage.ts -> packages/coding-agent/src/core/auth/auth-storage.ts
packages/coding-agent/src/core/auth-guidance.ts -> packages/coding-agent/src/core/auth/auth-guidance.ts
packages/coding-agent/src/core/runtime-credentials.ts -> packages/coding-agent/src/core/auth/runtime-credentials.ts
packages/coding-agent/src/core/credential-pin.ts -> packages/coding-agent/src/core/auth/credential-pin.ts
packages/coding-agent/src/core/resolve-config-value.ts -> packages/coding-agent/src/core/auth/resolve-config-value.ts
```

Lote `resources` (`layout-maps/L01A-resources.tsv`):

```text
packages/coding-agent/src/core/resource-loader.ts -> packages/coding-agent/src/core/resources/resource-loader.ts
packages/coding-agent/src/core/package-manager.ts -> packages/coding-agent/src/core/resources/package-manager.ts
packages/coding-agent/src/core/source-info.ts -> packages/coding-agent/src/core/resources/source-info.ts
packages/coding-agent/src/core/nycode-manifest.ts -> packages/coding-agent/src/core/resources/nycode-manifest.ts
packages/coding-agent/src/core/diagnostics.ts -> packages/coding-agent/src/core/resources/resource-diagnostics.ts
packages/coding-agent/src/core/builtin-resources.ts -> packages/coding-agent/src/core/resources/builtin-resources.ts
packages/coding-agent/src/core/slash-commands.ts -> packages/coding-agent/src/core/resources/slash-commands.ts
packages/coding-agent/src/core/system-prompt.ts -> packages/coding-agent/src/core/prompts/system-prompt.ts
packages/coding-agent/src/core/builtin-instructions.ts -> packages/coding-agent/src/core/prompts/builtin-instructions.ts
packages/coding-agent/src/core/skills.ts -> packages/coding-agent/src/core/prompts/skills.ts
packages/coding-agent/src/core/prompt-templates.ts -> packages/coding-agent/src/core/prompts/prompt-templates.ts
packages/coding-agent/src/core/settings-manager.ts -> packages/coding-agent/src/core/settings/settings-manager.ts
packages/coding-agent/src/core/settings-schema.ts -> packages/coding-agent/src/core/settings/settings-schema.ts
packages/coding-agent/src/core/settings-nycode.ts -> packages/coding-agent/src/core/settings/settings-nycode.ts
packages/coding-agent/src/core/settings-nycode-schema.ts -> packages/coding-agent/src/core/settings/settings-nycode-schema.ts
packages/coding-agent/src/core/settings-defaults.ts -> packages/coding-agent/src/core/settings/settings-defaults.ts
packages/coding-agent/src/core/settings-diagnostics.ts -> packages/coding-agent/src/core/settings/settings-diagnostics.ts
packages/coding-agent/src/core/telemetry.ts -> packages/coding-agent/src/core/settings/install-telemetry.ts
packages/coding-agent/src/core/keybindings.ts -> packages/coding-agent/src/core/keybindings/keybindings.ts
packages/coding-agent/src/core/keybindings-schema.ts -> packages/coding-agent/src/core/keybindings/keybindings-schema.ts
packages/coding-agent/src/core/key-id-schema.ts -> packages/coding-agent/src/core/keybindings/key-id-schema.ts
```

Lote `infra` (`layout-maps/L01A-infra.tsv`):

```text
packages/coding-agent/src/core/exec.ts -> packages/coding-agent/src/core/exec/exec.ts
packages/coding-agent/src/core/bash-executor.ts -> packages/coding-agent/src/core/exec/bash-executor.ts
packages/coding-agent/src/core/cli-bridge/env.ts -> packages/coding-agent/src/core/exec/child-env.ts
packages/coding-agent/src/core/output-guard.ts -> packages/coding-agent/src/core/lifecycle/output-guard.ts
packages/coding-agent/src/core/process-shutdown.ts -> packages/coding-agent/src/core/lifecycle/process-shutdown.ts
packages/coding-agent/src/core/timings.ts -> packages/coding-agent/src/core/lifecycle/timings.ts
packages/coding-agent/src/core/local-env.ts -> packages/coding-agent/src/core/lifecycle/local-env.ts
packages/coding-agent/src/core/cache-stats.ts -> packages/coding-agent/src/core/prompt-cache/cache-stats.ts
packages/coding-agent/src/core/cache-warmer.ts -> packages/coding-agent/src/core/prompt-cache/cache-warmer.ts
packages/coding-agent/src/core/context-history/cache-miss.ts -> packages/coding-agent/src/core/prompt-cache/cache-miss.ts
packages/coding-agent/src/core/cli-bridge/cache-bust.ts -> packages/coding-agent/src/core/prompt-cache/prefix-cache-guard.ts
packages/coding-agent/src/core/project-trust.ts -> packages/coding-agent/src/core/trust/project-trust.ts
packages/coding-agent/src/core/trust-manager.ts -> packages/coding-agent/src/core/trust/trust-manager.ts
packages/coding-agent/src/core/http-dispatcher.ts -> packages/coding-agent/src/core/http/http-dispatcher.ts
packages/coding-agent/src/core/http-proxy-policy.ts -> packages/coding-agent/src/core/http/http-proxy-policy.ts
packages/coding-agent/src/core/bug-report.ts -> packages/coding-agent/src/core/bug-report/bug-report.ts
packages/coding-agent/src/core/bug-report-upload.ts -> packages/coding-agent/src/core/bug-report/bug-report-upload.ts
packages/coding-agent/src/core/crash-log.ts -> packages/coding-agent/src/core/bug-report/crash-log.ts
packages/coding-agent/src/core/mcp-servers.ts -> packages/coding-agent/src/core/mcp/mcp-servers.ts
packages/coding-agent/src/core/byte-lru-cache.ts -> packages/coding-agent/src/core/web/byte-lru-cache.ts
packages/coding-agent/src/core/max-turns-summary.ts -> packages/coding-agent/src/core/subagent/max-turns-summary.ts
packages/coding-agent/src/core/session-wiring/max-turns-request.ts -> packages/coding-agent/src/core/subagent/max-turns-request.ts
packages/coding-agent/src/core/subagents/abort-recovery.ts -> packages/coding-agent/src/core/subagent/abort-recovery.ts
packages/coding-agent/src/core/subagents/ceiling.ts -> packages/coding-agent/src/core/subagent/ceiling.ts
packages/coding-agent/src/core/subagents/deadline.ts -> packages/coding-agent/src/core/subagent/deadline.ts
packages/coding-agent/src/core/subagents/scratch.ts -> packages/coding-agent/src/core/subagent/scratch.ts
packages/coding-agent/src/core/subagents/surfaces.ts -> packages/coding-agent/src/core/subagent/surfaces.ts
packages/coding-agent/src/core/bg-sessions/client.ts -> packages/coding-agent/src/core/background-sessions/client.ts
packages/coding-agent/src/core/bg-sessions/daemon.ts -> packages/coding-agent/src/core/background-sessions/daemon.ts
packages/coding-agent/src/core/bg-sessions/protocol.ts -> packages/coding-agent/src/core/background-sessions/protocol.ts
packages/coding-agent/src/core/bg-sessions/store.ts -> packages/coding-agent/src/core/background-sessions/store.ts
packages/coding-agent/src/core/btw/overlay.ts -> packages/coding-agent/src/core/side-question/overlay.ts
packages/coding-agent/src/core/btw/session.ts -> packages/coding-agent/src/core/side-question/session.ts
packages/coding-agent/src/core/context-view/breakdown.ts -> packages/coding-agent/src/core/context-usage/breakdown.ts
packages/coding-agent/src/core/context-view/capture.ts -> packages/coding-agent/src/core/context-usage/capture.ts
packages/coding-agent/src/core/context-view/usage-map.ts -> packages/coding-agent/src/core/context-usage/usage-map.ts
packages/coding-agent/src/core/render/mermaid.ts -> packages/coding-agent/src/core/mermaid/mermaid.ts
```

## Estrutura antes e depois

Comando: `structure.py --project-root . --json`, filtrado por `:packages/coding-agent/src/core`.

| Achado | Antes | Depois |
|---|---|---|
| `over-7-code-files` | 5: `core/` (78), `compaction/` (16), `extensions/` (10), `tools/` (25), `tools/renderers/` (8) | 0 |
| `over-800-lines` | 14 | 14 (mesmos arquivos, fase 2) |

Arquivos acima de 800 linhas (ficam para a fase 2; nesta lane só mudou o caminho):
`agent-session/agent-session.ts` (6068), `resources/package-manager.ts` (3269), `session/session-manager.ts` (3079),
`extensions/types.ts` (2473), `extensions/runner.ts` (1700), `settings/settings-manager.ts` (1528),
`compaction/compaction.ts` (1420), `resources/resource-loader.ts` (1393), `models/model-runtime.ts` (1183),
`extensions/loader.ts` (1078, caminho fixo), `settings/settings-nycode-schema.ts` (815) e os assets de
`export-html/` (`template.js` 2098, `template.css` 1085, `vendor/highlight.min.js` 1213; vendor é terceiro).

## Verificação

- tsc (raiz, `--noEmit -p tsconfig.json`): 12 erros, todos `Cannot find module '@nycode/ai/{utils,api}/*'`; nenhum
  causado pelos movimentos. Vêm da lane do pacote ai, que moveu `packages/ai/src/utils/*` e `api/*` (por exemplo
  `utils/retry.ts` não existe mais nesse caminho) sem manter os subpaths de `@nycode/ai`. Baseline: 0 erros.
- `node scripts/check-ts-relative-imports.mjs`: exit 0 antes e depois.
- `biome check --write packages/coding-agent/src/core`: corrigiu 49 arquivos (ordem de imports); a nova execução
  está limpa ("No fixes applied").
- `apply-move-map.py`: os 7 lotes terminaram com "every import-like specifier of touched files resolves", sem
  BROKEN nem CHECK.

## Testes

Os mesmos 10 arquivos antes e depois (`test/tools.test.ts`, `test/bash-executor-truncation.test.ts`,
`test/compaction-microcompact-and-idle.test.ts`, `test/model-resolver.test.ts`, `test/settings-manager.test.ts`,
`test/resource-loader.test.ts`, `test/session-shutdown-run-hardening.test.ts`,
`test/suite/regressions/extensions/loading/11156-nycode-ai-models-virtual-module.test.ts`,
`test/output-spill-heap-guard.test.ts`, `test/session-wiring/wiring-units.test.ts`).

| Execução | Resultado |
|---|---|
| Antes | 352 passam, 1 falha pré-existente (`session-shutdown-run-hardening > reclaims the lock of a writer process killed with SIGKILL`: "writer exited early with 1") |
| Depois | 3 arquivos passam (11 testes); 7 arquivos não carregam: `Cannot find package '@nycode/ai/utils/retry'` (3, importado por `settings/settings-defaults.ts`) e `Cannot find package '@nycode/ai/api/anthropic-messages'` (1, de `agent-session/agent-session.ts`) |

Os imports que falham são os mesmos especificadores de pacote de antes dos movimentos (a ferramenta só reescreve
especificadores relativos); o que mudou foi o pacote ai. A comparação final fica pendente até a lane do ai
restaurar os subpaths `@nycode/ai/utils/*` e `@nycode/ai/api/*`. Cobertura: não medida (só movimentos, sem
lógica nova).

## Ripples fora do escopo

Formato `path | old | new | why`. Caminhos de `core` abreviados como `core/` = `packages/coding-agent/src/core/`
quando o texto do arquivo usa a forma longa; o orchestrator aplica com o texto exato do arquivo.

### Gates e configuração (quebram gates se não forem aplicados)

1. `scripts/fork/seams.txt` | `core/sdk.ts` (K1) | `core/agent-session/sdk.ts` | seam do fork
2. `scripts/fork/seams.txt` | `core/settings-schema.ts`, `core/settings-defaults.ts` (K4) | `core/settings/settings-schema.ts`, `core/settings/settings-defaults.ts` | seam
3. `scripts/fork/seams.txt` | `core/resource-loader.ts` (K6) | `core/resources/resource-loader.ts` | seam
4. `scripts/fork/seams.txt` | `core/system-prompt.ts` (K7) | `core/prompts/system-prompt.ts` | seam
5. `scripts/fork/seams.txt` | `core/tools/bash.ts`, `core/agent-session.ts` (K8, K9, K11) | `core/tools/shell/bash.ts`, `core/agent-session/agent-session.ts` | seam
6. `scripts/fork/seams.txt` | `core/settings-manager.ts` (K18) | `core/settings/settings-manager.ts` | seam
7. `scripts/fork/seams.txt` | `core/keybindings.ts` (K22) | `core/keybindings/keybindings.ts` | seam
8. `scripts/fork/seams.txt` | `core/session-manager.ts` (K23) | `core/session/session-manager.ts` | seam
9. `scripts/ci/lint/structure-upstream.txt:23,28-32` | `core/agent-session.ts`, `core/model-runtime.ts`, `core/package-manager.ts`, `core/resource-loader.ts`, `core/session-manager.ts`, `core/settings-manager.ts` | `core/agent-session/agent-session.ts`, `core/models/model-runtime.ts`, `core/resources/package-manager.ts`, `core/resources/resource-loader.ts`, `core/session/session-manager.ts`, `core/settings/settings-manager.ts` | lista de arquivos upstream acima de 800 linhas; sem isso o gate de estrutura falha
10. `scripts/check-empty-catch.baseline.json` | chaves `core/package-manager.ts`, `core/skills.ts`, `core/tools/edit.ts` | `core/resources/package-manager.ts`, `core/prompts/skills.ts`, `core/tools/file-mutation/edit.ts` | chave de baseline do gate
11. `.dependency-cruiser.cjs:67` | `core/radius-mcp.ts` | `core/providers/radius/radius-mcp.ts` | allowlist exata do gate de camadas
12. `scripts/ci/lint/boundaries/layer_boundaries.py:62` | `core/radius-mcp.ts` | `core/providers/radius/radius-mcp.ts` | allowlist exata
13. `scripts/ci/lint/criterio2/criterio2-allow.txt:22` | `packages/coding-agent/src/core/cli-bridge/env.ts` | `packages/coding-agent/src/core/exec/child-env.ts` | glob de allowlist
14. `docs/bench/coverage-map.json` | `core/skills.ts`, `core/mcp-servers.ts`, `core/session-manager.ts`, `core/session-store/**` | `core/prompts/skills.ts`, `core/mcp/mcp-servers.ts`, `core/session/session-manager.ts`, `core/session/store/**` | entrada do classificador `bench/classify/affects.py`
15. `scripts/fork/post.sh:4` | `packages/coding-agent/src/core/package-manager.ts` | `packages/coding-agent/src/core/resources/package-manager.ts` | alvo de `sed -i` (operacional)
16. `scripts/read-tool-stats.mjs:10` | `core/tools/read.ts` | `core/tools/read/read.ts` | caminho lido pelo script

### Testes que a ferramenta não reescreveu

 1. `packages/coding-agent/test/modes/rpc-bidirectional.test.ts:31-34` | `join(srcRoot, "core", "agent-session.ts")`, `"core", "session-manager.ts"`, `"core", "settings-manager.ts"`, `"core", "auth-storage.ts"` | `"core", "agent-session", "agent-session.ts"`, `"core", "session", "session-manager.ts"`, `"core", "settings", "settings-manager.ts"`, `"core", "auth", "auth-storage.ts"` | caminho montado por `join`, o teste quebra
 2. `packages/coding-agent/test/harness/extensions/comandos/catalog.test.ts:35` | `"../core/slash-commands.ts"` | `"../core/resources/slash-commands.ts"` | caminho literal
 3. `vi.mock` de `output-guard` com especificador `.js`: `test/rpc-prompt-response-semantics.test.ts:24` (`../src/core/output-guard.js`), `test/suite/modes/print-mode-session-start-events.test.ts:20` (`../../src/core/output-guard.js`), `test/suite/regressions/modes/rpc-and-json/10470-rpc-session-replacement-start-once.test.ts:26`, `.../5868-rpc-unknown-command-id.test.ts:13`, `test/suite/regressions/tools/bash/9068-user-bash-fail-closed.test.ts:15` (`../../../src/core/output-guard.js`) | mesmo prefixo com `core/lifecycle/output-guard.js` | o mock aponta para um caminho que não existe e deixa de ter efeito sem erro

### Imports fora de core para o biome

 1. Cerca de 120 arquivos fora de `core` (lista de `biome check packages/coding-agent apps/p2 scripts packages/evals`: `src/cli`, `src/extensions`, `src/modes`, `src/main.ts`, `src/index.ts`, `src/config.ts`, `test/**`) têm imports fora de ordem depois da reescrita | — | `npm run check` (biome `--write`) do orchestrator ordena | só formatação

### Comentários e docs (menções; não quebram nada)

 1. `AGENTS.md:37` e `.nycode/skills/terminal-design.md:23` | `packages/coding-agent/src/core/keybindings.ts` | `packages/coding-agent/src/core/keybindings/keybindings.ts` | caminho citado
 2. `.nycode/skills/add-llm-provider.md:49` e `packages/ai/README.md:1980` | `model-resolver.ts` em `core/` | `core/models/model-resolver.ts` | caminho citado
 3. `packages/coding-agent/examples/tsconfig.json:1` | `core/extensions/virtual-modules.ts` | `core/extensions/module-loading/virtual-modules.ts` | comentário
 4. `packages/coding-agent/src/extensions/contexto/archive-tool.ts:2` | `core/context-history/archive.ts` | `core/compaction/layered/archive.ts` | comentário
 5. `packages/coding-agent/src/extensions/contexto/index.ts:3` | `core/compaction/session-limit.ts` | `core/compaction/triggers/session-limit.ts` | comentário
 6. `packages/coding-agent/src/extensions/diagnostico/painel.ts:32` | `core/context-history/cache-miss.ts` | `core/prompt-cache/cache-miss.ts` | comentário
 7. `packages/coding-agent/src/extensions/subagent/nesting/limits.ts:3` | `core/subagents/` | `core/subagent/` | comentário
 8. `packages/coding-agent/src/extensions/skills-compat/index.ts:92` e `output-styles/index.ts:86` | `core/skills.ts`, `dist/core/system-prompt.js` | `core/prompts/skills.ts`, `dist/core/prompts/system-prompt.js` | comentário (o canary citado em output-styles fixa o caminho do dist: conferir)
 9. `packages/coding-agent/examples/extensions/tools/truncated-tool.ts:14` | `src/core/tools/grep.ts` | `src/core/tools/search/grep.ts` | comentário
10. Comentários de testes: `test/file-read-state.test.ts:2` (`core/tools/file-read-state.ts` -> `core/tools/read/file-read-state.ts`), `test/harness/core/bash-timeout.test.ts:2` (`core/tools/bash-timeout.ts` -> `core/tools/shell/bash-timeout.ts`), `test/harness/subagent/child-env/max-turns-summary.test.ts:2` (`core/max-turns-summary.ts` -> `core/subagent/max-turns-summary.ts`), `test/harness/skills-compat/direct-md-skills.test.ts:134` (`core/skills.ts` -> `core/prompts/skills.ts`) | comentário
11. `apps/p2` (comentários "cópia de"): `src/tui/tools/render-utils.ts:1`, `plugins/prompt/templates.ts`, `plugins/prompt/context-files.ts:68`, `src/tui/keybindings.ts:1-2`, `src/runtime/shell.ts:42`, `src/tui/components/skill-invocation.ts:1`, `plugins/models/scope.ts:1` | caminhos antigos de `core` | caminhos novos do mapa | origem da cópia
12. Docs: `packages/chord/docs/slice-7c.md:16`, `packages/coding-agent/docs/{extensions,compaction,session-format,sdk,message-types,settings}.md`, `docs/ADR.md`, `docs/MEMORY.md:19` (`core/subagents/scratch.ts`), `docs/migration/nycode-core/*`, `docs/research/2026-12-02-*`, `docs/harness/*`, `apps/p2/docs/mcp-durable.md`, `apps/p3/docs/slices/07-models.md` | caminhos antigos | caminhos do mapa | docs; CHANGELOG de versões lançadas não muda

Contagem: 32 ripples (16 de gate/config, 3 de teste, 1 de formatação, 12 de comentário/doc).

## Partição proposta para a fase 2

Grupos de até cerca de 10k linhas, cada um com seus testes principais e os arquivos acima de 800 linhas.

| Grupo | Linhas | Acima de 800 | Testes principais |
|---|---|---|---|
| `permissions/` | 8877 | — | `test/**/permissions*`, `test/harness/permissions/**` |
| `agent-session/` | 8186 | `agent-session.ts` (6068) | `test/agent-session-*.test.ts`, `test/suite/agent-session/**`, `test/session-wiring/**` |
| `tools/` | 8093 | — | `test/tools.test.ts`, `test/*bash*`, `test/*edit*`, `test/*read*`, `test/find-*`, `test/tool-*` |
| `extensions/` | 6682 | `types.ts`, `runner.ts`, `loader.ts` | `test/extensions-*.test.ts`, `test/suite/regressions/extensions/**` |
| `export-html/` + `bug-report/` + `http/` | 6440 | `template.js`, `template.css` (assets) | `test/export-*.test.ts`, `test/bug-report.test.ts`, `test/crash-log.test.ts` |
| `session/` + `trust/` + `cwd-switch/` | 6251 | `session-manager.ts` | `test/session-*.test.ts`, `test/session-manager/**`, `test/core/session-manager-store.test.ts`, `test/project-trust-*.test.ts` |
| `resources/` + `prompts/` | 6533 | `package-manager.ts`, `resource-loader.ts` | `test/resource-loader.test.ts`, `test/package-manager.test.ts`, `test/skills.test.ts`, `test/system-prompt*.test.ts`, `test/harness/core/resources/**` |
| `compaction/` + `prompt-cache/` + `context-usage/` + `context-index/` | 5731 | `compaction.ts` | `test/compaction-*.test.ts`, `test/harness/context-history/**`, `test/cache-warmer.test.ts` |
| `sandbox/` + `settings/` + `keybindings/` | 7754 | `settings-manager.ts`, `settings-nycode-schema.ts` | `test/settings-manager.test.ts`, `test/**/sandbox*`, `test/**/keybindings*` |
| `models/` + `providers/` + `auth/` + `mcp/` | 5560 | `model-runtime.ts` | `test/model-resolver.test.ts`, `test/virtual-models.test.ts`, `test/preferred-providers.test.ts`, `test/track2-fallback-concurrency-auth.test.ts` |
| restantes: `plugins`, `background-sessions`, `worktree`, `lifecycle`, `exec`, `web`, `subagent`, `memory`, `side-question`, `lsp`, `goal`, `structured-read`, `codemode`, `plan`, `mermaid`, `content-safety`, `question` + raiz (548) | 8555 | — | testes de cada diretório (`test/harness/subagent/**`, `test/output-*`, `test/bash-executor-*`, ...) |

## O que não foi feito e por quê

- Arquivos acima de 800 linhas: ficam para a fase 2 (contrato de layout).
- Comparação final dos 10 testes: bloqueada pela lane do pacote ai (subpaths `@nycode/ai/utils/*` e
  `@nycode/ai/api/*` sumiram). Rodar de novo os mesmos 10 arquivos depois que essa lane estabilizar.
- `tools/file-mutation/atomic-write.ts` só é importado por `test/atomic-write-and-spill.test.ts` e duplica
  `src/utils/atomic-write.ts`: candidato a remoção na fase 2 (remover código pede aprovação, AGENTS.md).
- `question/`, `mermaid/`, `codemode/` e `plan/` têm um único consumidor, uma extensão: proposta de mover para
  `src/extensions/<nome>/` na fase 2 (sai do escopo desta lane: nada sai de `core`).
- `byte-lru-cache` foi para `web/` porque o único usuário é `extensions/web`; se ganhar outro usuário, sobe.
- O nome em disco `bg-sessions` (`background-sessions/store.ts:40`) é formato persistido em `~/.nycode/agent` e não
  muda; o mesmo vale para o subpath `"subagents/..."` em `session/store/*` (formato de chave de sessão).
- Custo de sincronização com o upstream: `compaction/`, `extensions/` e `tools/` vieram do upstream; `scripts/fork`
  (`rename.py`, `seams.txt`) vai precisar de regras de caminho para aplicar patches do upstream nos caminhos novos.
- Strict tsc, achados herdados e revisão linha a linha: não fazem parte desta fase (só layout).

## Diário

- 2026-12-01: relatório criado; contrato de layout, AGENTS.md e 01-nomes.md (seção 3.3) lidos. Próximo: inventário dos 78 arquivos soltos de `src/core`.
- 2026-12-01 (retomada): a execução anterior morreu antes do passo a; `git status` dos caminhos próprios vazio. Inventário feito, caminhos fixos levantados (import.meta, package.json, tsconfig). Próximo: ler cabeçalhos dos 78 arquivos soltos e de compaction/extensions/tools.
- 2026-12-01: árvore alvo e mapa completo (144 movimentos, 7 lotes) escritos; TSVs em layout-maps/L01A-*.tsv. Próximo: baseline (tsc filtrado, check-ts-relative-imports, 10 testes).
- 2026-12-01: baseline: tsc (raiz, plain) 0 erros em packages/coding-agent (2 em packages/evals, de outra lane); check-ts-relative-imports exit 0; 10 testes: 352 passam, 1 falha pré-existente (session-shutdown-run-hardening > SIGKILL: 'writer exited early with 1'). Próximo: lote tools.
- 2026-12-01: lote tools aplicado (26 movimentos, 285 literais em 107 arquivos); tsc limpo. Menções fora: ver Ripples. Próximo: lote extensions.
- 2026-12-01: lote extensions aplicado (3 movimentos; imports dinâmicos do loader.ts reescritos). Próximo: lote compaction.
- 2026-12-01: lotes extensions e compaction aplicados (3 e 16 movimentos); tsc limpo. Próximo: lote session.
- 2026-12-01: lote session aplicado (21 movimentos, 476 literais em 226 arquivos); tsc sem erro causado pelos movimentos (erros '@nycode/ai/utils/*' vêm da lane do pacote ai, inclusive em core/settings-defaults.ts). Próximo: lote models.
- 2026-12-01: lote models aplicado (20 movimentos, 268 literais em 158 arquivos); tsc sem erro novo. Próximo: lote resources.
- 2026-12-01: lote resources aplicado (21 movimentos, 442 literais em 270 arquivos); comentário em settings/settings-defaults.ts corrigido; tsc sem erro causado pelos movimentos (erros '@nycode/ai/{utils,api}/*' são da lane do ai). Próximo: lote infra.
- 2026-12-01: lote infra aplicado (37 movimentos, 208 literais em 113 arquivos); tsc sem erro causado pelos movimentos; check-ts-relative-imports exit 0; comentário de export-html/template.js:962 corrigido.
- 2026-12-01: biome --write em core corrigiu 49 arquivos; nova execução limpa. Estrutura: 0 over-7 em core; 14 over-800 (fase 2).
- 2026-12-01: 10 testes depois: 3 arquivos passam, 7 não carregam por '@nycode/ai/{utils/retry,api/anthropic-messages}' (lane do ai). Comparação final pendente. Relatório completo; handback incomplete por dependência externa.
