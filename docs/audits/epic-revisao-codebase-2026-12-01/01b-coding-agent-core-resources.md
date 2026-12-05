# 01b: coding-agent core/resources e core/prompts (lane CORE-RES, prefixo U01-RES)

Donos: `packages/coding-agent/src/core/{resources,prompts}/**` e `packages/coding-agent/test/core/{resources,prompts}/**`.
OWNER RULE: nada foi executado (sem testes, tsc, build, cobertura, estrutura); apenas leitura, `rg`, `git`, e `biome check --write`.

## Inventário (2026-12-03, antes)

| Arquivo | Linhas | Lido | Achados |
| --- | --- | --- | --- |
| `src/core/resources/package-manager.ts` | 3264 | sim | U01-RES-001..005, U01-RES-007, U01-RES-008, U01-RES-012 |
| `src/core/resources/resource-loader.ts` | 1393 | sim | U01-RES-006, U01-RES-009, U01-RES-010, U01-RES-012 |
| `src/core/resources/builtin-resources.ts` | 67 | sim | U01-RES-011 |
| `src/core/resources/nycode-manifest.ts` | 42 | sim | nenhum |
| `src/core/resources/resource-diagnostics.ts` | 15 | sim | nenhum |
| `src/core/resources/slash-commands.ts` | 44 | sim | nenhum |
| `src/core/resources/source-info.ts` | 80 | sim | U01-RES-012 (já corrigido na execução anterior) |
| `src/core/resources/discovery/ignore-rules.ts` | 61 | sim | criado na execução anterior (extração de `skills.ts`) |
| `src/core/prompts/builtin-instructions.ts` | 75 | sim | nenhum |
| `src/core/prompts/prompt-templates.ts` | 408 | sim | U01-RES-012 |
| `src/core/prompts/skills.ts` | 696 | sim | parcial corrigido na execução anterior |
| `src/core/prompts/system-prompt.ts` | 394 | sim | U01-RES-012 |
| `test/core/resources/**` (27 arquivos, maior `npm-command.test.ts` 751) | — | sim | U01-RES-012, U01-RES-013 |
| `test/core/prompts/**` (7 arquivos, maior `prompt-templates.test.ts` 702) | — | sim | U01-RES-012 |

## Diário

- 2026-12-03 (execução anterior, interrompida): relatório criado; corrigiu `source-info.ts` (`baseDir: undefined`), `source-info.test.ts`, `prompt-templates.ts`, `skills.ts`, `system-prompt.ts`, e extraiu `src/core/resources/discovery/ignore-rules.ts`.
- 2026-12-03 (retomada): reconstruiu estado do disco sem reverter trabalho anterior; leu integralmente os 12 arquivos de `src/` e todos os 34 arquivos de `test/`; concluiu auditoria de project trust e segurança de pacotes. Próximo: gravar testes TDD para achados de segurança/bugs, aplicar correções, dividir `resource-loader.ts` e `package-manager.ts` por composição com `#state` (ADR-0038), eliminar `any` e erros de tipagem estrita em `src/` e `test/`, formatar com Biome e fechar relatório.

## Achados

| Id | Sev. | Arquivo | Evidência | Correção | Estado |
| --- | --- | --- | --- | --- | --- |
| U01-RES-001 | alta | `src/core/resources/package-manager.ts:456-514,749-765,2868-2878` | Manifestos `package.json` (`nycode.{extensions,skills,prompts,themes}` e subdiretório `resolveExtensionEntries`) resolvem `..`, caminhos absolutos, globs `../*` e symlinks sem conter dentro da raiz do pacote (`packageRoot`), ao contrário de `resolvePackageChangelogPath`. | Em andamento: validar contenção léxica e canônica (`isPathWithin` + `tryRealpath`) em `expandPackageGlob`, `collectFilesFromManifestEntries` e `resolveExtensionEntries`. | em andamento |
| U01-RES-002 | alta | `src/core/resources/package-manager.ts:2609-2626` | `getManagedNpmInstallPath` e `getLegacyGlobalNpmInstallPath` usam `join(..., source.name)` sem `resolveManagedPath`, permitindo `npm:../../victim` ou `npm:/abs` escapar de `node_modules`. | Em andamento: aplicar contenção via `resolveManagedPath` (rejeitando também raiz igual a `node_modules` e specs iniciando por `-`). | em andamento |
| U01-RES-003 | média | `src/core/resources/package-manager.ts:2232-2249` | `uninstallNpm` omite `--ignore-scripts`, permitindo execução de scripts de ciclo de vida (`preuninstall`/`uninstall`/`postuninstall`) durante `nycode remove`. | Em andamento: incluir `--ignore-scripts` em `uninstallNpm` para npm, pnpm e bun, e atualizar/adicionar testes. | em andamento |
| U01-RES-004 | média | `src/core/resources/package-manager.ts:1262-1284` | `install()` não honra `isOfflineModeEnabled()` para fontes remotas `npm:` e `git:`, disparando `npm install`/`git clone` mesmo com `NYCODE_OFFLINE=1` (enquanto `resolve`, `update` e `checkForAvailableUpdates` honram). | Em andamento: rejeitar `install()` remoto quando `isOfflineModeEnabled()` for verdadeiro, mantendo instalações `local`. | em andamento |
| U01-RES-005 | média | `src/core/resources/package-manager.ts:2184-2249` | `installNpm`/`uninstallNpm` não rejeitam `source.spec`/`source.name` começando com `-`, permitindo injeção de flags CLI em `npm`/`pnpm`/`bun` (simétrico a `refuseGitOperand` para `git`). | Em andamento: adicionar `refuseNpmOptionOperand` antes de montar argumentos de `install`/`uninstall`/`view`. | em andamento |
| U01-RES-006 | média | `src/core/resources/resource-loader.ts:1126` | `getDefaultSourceInfoForPath` chama `statSync(normalizedPath)` sem `try/catch`, lançando `ENOENT` para caminhos inexistentes. | Em andamento: proteger `statSync` com `try/catch`. | em andamento |
| U01-RES-007 | média | `src/core/resources/package-manager.ts:381-441` | Duplicação de `IgnoreMatcher`, `toPosixPath`, `prefixIgnorePattern` e `addIgnoreRules`, já extraídos para `src/core/resources/discovery/ignore-rules.ts`. | Em andamento: reutilizar `discovery/ignore-rules.ts`. | em andamento |
| U01-RES-008 | baixa | `src/core/resources/package-manager.ts` | Arquivo com 3264 linhas (> 800). | Em andamento: dividir `DefaultPackageManager` por composição com `#state` (ADR-0038). | em andamento |
| U01-RES-009 | baixa | `src/core/resources/resource-loader.ts` | Arquivo com 1393 linhas (> 800), função duplicada `isUnderPath` (já existe `isPathWithin`) e parâmetro morto `includeDefaults` sempre `false` em `loadThemes`. | Em andamento: dividir `DefaultResourceLoader` por composição com `#state` (ADR-0038), usar `isPathWithin` e remover parâmetro morto. | em andamento |
| U01-RES-010 | baixa | `src/core/resources/builtin-resources.ts:47` | `existsSync(dir) && statSync(dir).isDirectory()` vulnerável a TOCTOU/EACCES sem `try/catch`. | Em andamento: envolver `statSync` em `try/catch`. | em andamento |
| U01-RES-011 | média | `src/core/resources/source-info.ts`, `src/core/prompts/{prompt-templates,system-prompt}.ts`, `src/core/resources/{resource-loader,package-manager}.ts`, `test/core/{prompts,resources}/**` | Violações das flags estritas (`--noUncheckedIndexedAccess`, `--exactOptionalPropertyTypes`), uso de `!` e `as any` em testes de `package-manager`. | Em andamento: corrigir segundo ADR-0037 e remover `as any` / `!`. | em andamento |

## Auditoria de segurança — Project Trust

- `discoverAndLoadExtensions` (`src/core/extensions/loader.ts:466`): re-exportada em `src/core/extensions/index.ts`, `src/core/index.ts` e `src/index.ts`; chamada apenas em testes unitários (`test/core/extensions/**`). Nenhum caminho CLI em `packages/` ou `apps/` alcança `discoverAndLoadExtensions`.
- Caminho CLI (`src/main.ts` -> `createAgentSessionServices` -> `DefaultResourceLoader.reload({ resolveProjectTrust })` -> `DefaultPackageManager.resolve()`):
  - Bootstrap pré-confiança força `setProjectTrusted(false)`.
  - Quando `projectTrusted === false`, `SettingsStore.getProjectSettings()` retorna `{}` (`settings-store.ts:28,98`), `DefaultPackageManager.addAutoDiscoveredResources()` pula `cwd/.nycode/{extensions,skills,prompts,themes}` e ancestrais `.agents/skills`, `DefaultResourceLoader` passa `includeDefaults: false` para skills, prompts e temas, e `discoverSystemPromptFile`/`discoverAppendSystemPromptFile` verificam `settingsManager.isProjectTrusted()`.
  - `install`, `remove` e `resolveExtensionSources(..., { local: true })` exigem `assertProjectTrustedForScope("project")`.
- Resultado: nenhum bypass de confiança de projeto encontrado nos caminhos CLI.

## TDD

(A preencher durante a escrita dos testes antes das correções.)

## Estrutura

(A preencher após as divisões.)

## Mapa de renomeações

(Sem renomeações de arquivos existentes; apenas criação de módulos internos nas divisões.)

## Tipagem estrita

(A preencher após as correções.)

## Testes

OWNER RULE: nenhum teste foi executado pela lane; o dono executa a verificação integrada.

## Achados herdados

- `S01B0-002` (`package-manager.ts:390`, symlinks cíclicos na descoberta de recursos): **corrigido de fato** (`visitedDirs` + `MAX_DISCOVERY_DEPTH`, coberto por `test/core/resources/package-manager/symlink-cycle.test.ts`).
- `S01B1-002` (`resource-loader.ts:80`, `package.json` malformado derrubando `collectExtensionPackageWarnings`): **corrigido de fato** (`try/catch` emitindo diagnóstico de aviso, coberto por `test/core/resources/resource-loader/malformed-manifest.test.ts`).

## Ripples fora do escopo

(A preencher com importadores externos após as divisões.)

## Linhas de CHANGELOG

(A preencher ao finalizar as correções.)

## Candidatos a teste de propriedade

- `parseCommandArgs`, `substituteArgs` (`src/core/prompts/prompt-templates.ts`)
- `parseNpmSpec`, `extractGitUrlUserinfo`, `assertSafeGitUrlUserinfo`, `applyPatterns` (`src/core/resources/package-manager/**`)
- `dedupeContainedContextFiles` (`src/core/prompts/system-prompt.ts`)

## O que não foi feito e por quê

- Execução de testes, `tsc`, `npm run check`, `npm run build` e scanners de estrutura/cobertura: vedados pela OWNER RULE do contrato.
