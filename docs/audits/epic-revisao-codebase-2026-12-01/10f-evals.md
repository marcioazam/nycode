# Unidade 10F: `packages/evals` (lane L06)

Prefixo dos achados: `U10F`. Relatório final da retomada de 2026-12-02. Comparação com o estado anterior à lane:
`git diff --stat 6fe7959d5 -- packages/evals`.

## Inventário

Contagem atual (`wc -l`). Todos os arquivos foram lidos por inteiro (duas vezes: antes e depois das correções).
O inventário inicial (antes de qualquer edição) está no Diário: `evals/` tinha 12 e `test/` 9 arquivos de código diretos.

| Arquivo | Linhas | Lido | Achados |
| --- | --- | --- | --- |
| `.gitignore` | 1 | sim | |
| `package.json` | 24 | sim | |
| `tsconfig.json` | 19 | sim | U10F-008 (cobertura dos `.d.ts` ambientes) |
| `README.md` | 137 | sim | U10F-011 |
| `vitest.evals.config.ts` | 67 | sim | |
| `vitest.test.config.ts` | 14 | sim | |
| `docker/Dockerfile` | 44 | sim | |
| `docker/Dockerfile.dockerignore` | 7 | sim | |
| `docker/entrypoint.ts` | 180 | sim | U10F-001, 013, 016 |
| `docker/install-runtime.mjs` | 70 | sim | |
| `evals/compaction-algorithmic-fallback.eval.ts` | 119 | sim | U10F-003, 017 |
| `evals/documentation-audit.eval.ts` | 81 | sim | U10F-016 |
| `evals/edit-format.eval.ts` | 105 | sim | U10F-010 |
| `evals/smoke.eval.ts` | 18 | sim | |
| `evals/docs/custom-provider.docs.eval.ts` | 72 | sim | |
| `evals/docs/extensions.docs.eval.ts` | 58 | sim | |
| `evals/docs/models.docs.eval.ts` | 40 | sim | |
| `evals/docs/openai-provider.docs.eval.ts` | 62 | sim | |
| `evals/docs/prompt-templates.docs.eval.ts` | 77 | sim | |
| `evals/docs/tui.docs.eval.ts` | 285 | sim | U10F-002, 012 |
| `evals/docs/oracles/acme-server.ts` | 154 | sim | U10F-015 |
| `evals/docs/oracles/configured-runtime.ts` | 110 | sim | |
| `src/cli.ts` | 113 | sim | U10F-009 |
| `src/cli-options.ts` (novo) | 84 | sim | U10F-009, 016 |
| `src/docker.ts` | 177 | sim | |
| `src/harness.ts` | 552 | sim | U10F-004, 006, 007, 016 |
| `src/input-validation.ts` (novo) | 24 | sim | U10F-016 |
| `src/plan.ts` | 59 | sim | |
| `src/report.ts` | 482 | sim | U10F-005, 007, 014, 018 |
| `src/edit-format/cases.ts` | 152 | sim | U10F-010 |
| `src/edit-format/hashline-lite.ts` | 48 | sim | |
| `test/audit-class-b-evals.test.ts` | 111 | sim | U10F-011, 017 |
| `test/cli-options.test.ts` (novo) | 111 | sim | U10F-009 |
| `test/entrypoint.test.ts` | 55 | sim | U10F-001, 013 |
| `test/harness.test.ts` | 186 | sim | U10F-004, 011 |
| `test/input-validation.test.ts` (novo) | 131 | sim | U10F-016 |
| `test/plan.test.ts` | 42 | sim | |
| `test/edit-format/cases.test.ts` | 56 | sim | U10F-010 |
| `test/edit-format/hashline-lite.test.ts` | 70 | sim | |
| `test/oracles/acme-server.test.ts` | 136 | sim | U10F-015 |
| `test/oracles/configured-runtime.test.ts` | 206 | sim | |
| `test/report/comparison.test.ts` | 153 | sim | U10F-005, 014 |
| `test/report/observation.test.ts` | 211 | sim | |

Maior arquivo: `src/harness.ts` (552 linhas, abaixo do limite de 800).

## Achados

Severidade: 3 high, 2 medium, 12 low corrigidos; 7 suspeitas falsificadas.

| Id | Sev. | Arquivo:linha | Evidência | Correção | Status |
| --- | --- | --- | --- | --- | --- |
| `U10F-001` | high | `docker/entrypoint.ts:43` | O laço sobre `/repo/node_modules/@nycode` pulava `packageName === "nycode-coding-agent"`, mas o diretório do pacote `@nycode/coding-agent` é `coding-agent` (`scripts/coding-agent-smoke.mjs:6`). Na variante `with_docs` o coding-agent traz `docs/`, `examples/`, `README.md`, `CHANGELOG.md` (`packages/coding-agent/package.json` `files`), então `assertWorkspace` sempre lançava "Internal dependency documentation is model-visible: coding-agent/...": todo braço `with_docs` virava `errored` e todo par ficava bloqueado; a comparação de documentação nunca publicava lift. | Pular pelo caminho (`packageDirectory === codingAgentDir`); verificação extraída para função exportada e testada. | corrigido |
| `U10F-002` | high | `evals/docs/tui.docs.eval.ts:39` | `RecordingTerminal` não implementa `setProgramStatus` (`tsc -p packages/evals`: TS2741). `InteractiveMode.init` chama `programStatus.report()` (`interactive-mode.ts:385`) que chama `terminal.setProgramStatus` (`program-status-reporter.ts:100`): TypeError no oráculo, os dois braços sempre `errored`. O check raiz não vê o erro porque o `tsconfig.json` raiz não inclui `packages/evals/evals` nem `docker` (ripple R2). | Método no-op `setProgramStatus()`. | corrigido |
| `U10F-003` | high | `evals/compaction-algorithmic-fallback.eval.ts:67` | O juiz esperava só `{ variant }` com `allowExtras: true`; `output` sempre ecoa `variant`, então o score era 1 em toda execução que termina: baseline e candidate com score constante e idêntico (métrica sem informação). | Juiz exige `preservedTargetSymbol`, `preservedErrorCode`, `preservedFileAnchor` = true. | corrigido |
| `U10F-004` | medium | `src/harness.ts:309` | Com `NYCODE_EVAL_SANDBOX_UID/GID` definidos fora do contêiner, `runNycodeCodingAgent` fazia `rm(authPath)` em `<agentDir real>/auth.json` antes de `enterToolSandbox` recusar (não root): apagava a credencial real do usuário. | `resolveSandboxIdentity` recusa identidade fora de `NYCODE_EVAL_CONTAINER=1`, antes de qualquer efeito. TDD em `test/harness.test.ts`. | corrigido |
| `U10F-005` | low | `src/report.ts` `comparisonFlags` | A chave de "flaky" era `[caseId, variant]` sem `model`: dois modelos com resultados estáveis e diferentes marcavam `flaky` (a função pareia por modelo, `pairKey`). | Chave inclui `model`. TDD em `test/report/comparison.test.ts`. | corrigido |
| `U10F-006` | low | `src/harness.ts:398` | `"output" in options` distinguia membros de união tipada (regra do AGENTS.md). | `output?: undefined` no tipo base; teste por valor. | corrigido |
| `U10F-007` | low | `src/harness.ts:355`, `src/report.ts:261-262` | `session!` e `![0] as ...` sem prova pelo tipo. | Estreitamento real. | corrigido |
| `U10F-008` | low | `src/*`, `test/*`, `tsconfig.json` | 34 erros sob as flags estritas (25 em `src`, 9 em `test`). Além disso `tsc -p packages/evals/tsconfig.json` dava 24 TS7016 (`highlight.js` sem declaração) e 1 TS2304 (`ReadableStreamReadResult`) em arquivos do coding-agent, porque o tsconfig do pacote não incluía os `.d.ts` ambientes que o raiz recebe de `packages/*/src/**/*`. | Correção por tipo, sem cast; `tsconfig.json` inclui `../coding-agent/src/**/*.d.ts` (glob: sobrevive às movimentações da lane do coding-agent). | corrigido |
| `U10F-009` | low | `src/cli.ts:96` | `containerPath` usava `startsWith("..")`: recusava um arquivo do pacote chamado `..x.docs.eval.ts` e não tratava caminho absoluto de outro volume; `seedWorkspace` já tinha a regra correta. | `relativeInside` (uma regra, `src/input-validation.ts`). TDD em `test/cli-options.test.ts`. | corrigido |
| `U10F-010` | low | `evals/edit-format.eval.ts:19-52` | `EditCase`/`EDIT_CASES` e `range()` duplicavam `pad()` e os tipos de `src/edit-format-cases.ts` (dois donos para os casos da mesma eval). | Movidos para `src/edit-format/cases.ts`, reutilizando `pad`; testes novos em `test/edit-format/cases.test.ts` (uma linha diferente, mesmo número de linhas, tarefa cita o caminho). | corrigido |
| `U10F-011` | low | `README.md`, `test/harness.test.ts:43`, `test/audit-class-b-evals.test.ts:18` | README: "same three bug fixes through edit and hashline-lite" (há 3 braços, casos multi-arquivo e miss hint), lista de `src/` incompleta, import de exemplo com caminho antigo, `report.txt` sem dizer que é texto puro. `describe("isolateProcessEnvironment")` nomeava função inexistente; `PI_AUDIT_EVAL_SPECS` trazia codinome upstream. | Texto e nomes corrigidos. | corrigido |
| `U10F-012` | low | `evals/docs/tui.docs.eval.ts:74` | Suspeita: espera fixa de 30 ms em `takeRenders` seria não determinística. | Falsificado: `requestRender` agenda via `process.nextTick` um `setTimeout` de no máximo `MIN_RENDER_INTERVAL_MS` = 16 ms (`packages/tui/src/tui/tui.ts:638,1192,1236`), registrado antes do timer de 30 ms e com expiração menor; timers do Node disparam por expiração. | falsificado |
| `U10F-013` | low | `docker/entrypoint.ts` `chownTree` | `chownSync` segue symlink e a função percorre `/artifacts` depois que o modelo (usuário sandbox) escreveu lá: um link plantado fazia o `chown` atingir o alvo (ou lançar ENOENT em link solto), e o teste `isSymbolicLink` na condição de recursão era conjunto morto. | `lchownSync`, função exportada, conjunto morto removido. TDD em `test/entrypoint.test.ts`. | corrigido |
| `U10F-014` | low | `src/report.ts` `formatEvalComparisonReport` | O cabeçalho usava `util.styleText("bold", ...)`: com TTY ou `FORCE_COLOR` o texto tem ANSI, e `src/cli.ts` grava o mesmo texto em `report.txt`. | Cabeçalho em texto puro. TDD com `FORCE_COLOR=1` em `test/report/comparison.test.ts`. | corrigido |
| `U10F-015` | low | `evals/docs/oracles/acme-server.ts` | `receivedValidRequest = prompt === PROBE` sobrescrevia o registro: uma requisição posterior que não é a sonda apagava a sonda já recebida (falso negativo no oráculo). | Trava com `receivedValidRequest \|\|=` nos dois modos (openai e stream). TDD em `test/oracles/acme-server.test.ts`. | corrigido |
| `U10F-016` | low | `src/harness.ts`, `src/cli-options.ts`, `docker/entrypoint.ts`, `evals/documentation-audit.eval.ts` | O harness lia UID/GID do sandbox com `Number()` (aceita `1e3`, `0x10`, `5`) enquanto o entrypoint tinha `parseId` estrito; a regra de contenção de caminho existia em três cópias (`seedWorkspace`, `packageRelativePath`, eval de auditoria). Duas regras para o mesmo valor, uma frouxa numa fronteira de identidade. | Novo `src/input-validation.ts` (`parseId` movido do entrypoint, `relativeInside`); os quatro consumidores usam o mesmo dono. `test/input-validation.test.ts`. | corrigido |
| `U10F-017` | medium | `evals/compaction-algorithmic-fallback.eval.ts` | A eval nunca compactava: `maxContextTokens` padrão é 250000 (`settings-defaults.ts`) e o gatilho é `shouldCompact(contextTokens, window, settings)` = `contextTokens > window - reserveTokens`; duas leituras pequenas não chegam lá. Os dois braços eram a mesma execução. | `maxContextTokens: 2000` nas settings do workspace, `compacted` (entrada `compaction` no `sessionManager`) na saída, no juiz e em `expect(...).toBe(true)`; marcador `maxContextTokens` em `test/audit-class-b-evals.test.ts`. Não validado em rodada paga (sem tokens nesta lane): ver riscos. | corrigido |
| `U10F-018` | low | `src/report.ts` `comparisonFlags` | A união de flags era repetida como literal no retorno e na variável local em vez de usar `EvalSetComparison["flags"]`. | Tipo único. | corrigido |
| `U10F-019` | low | `src/harness.ts` `chownTree` (assíncrono) | Suspeita: seguiria symlink como o do entrypoint. | Falsificado: roda numa árvore que o próprio harness acabou de criar como root, sem links; o do entrypoint percorre `/artifacts` depois do modelo. | falsificado |
| `U10F-020` | low | `evals/docs/oracles/acme-server.ts` `readJson` | Suspeita: corpo sem limite. | Falsificado: servidor de loopback, só a sonda do harness conecta; o corpo vem do próprio processo. | falsificado |
| `U10F-021` | low | `src/edit-format/hashline-lite.ts` | Suspeita: `read_tagged` e `edit_lines` resolvem fora do cwd. | Falsificado: paridade com a extensão do produto, que usa `resolveToCwd` sem contenção (`extensions/hashline-edit/index.ts:75`); a eval mede a mesma superfície. | falsificado |
| `U10F-022` | low | `test/harness.test.ts` | Suspeita: import profundo `../../coding-agent/src/core/system-prompt.ts`. | Falsificado: `buildSystemPrompt` não é exportado pela entrada do pacote e o teste precisa do prompt padrão real. | falsificado |
| `U10F-023` | low | `src/cli-options.ts` `parseEvalCli` | Suspeita: `Number()` aceita `1e3`, `0x10`, `3.0` em `--runs-per-variant`. | Falsificado como defeito: são inteiros positivos por valor, entrada do operador, sem resultado errado (a mensagem diz "positive integer"); o caso de identidade (U10F-016) é diferente. Não alterado. | falsificado |
| `U10F-024` | low | `src/docker.ts` | Suspeita: `docker run` sem limite de tempo. | Falsificado: o vitest dentro do contêiner limita cada teste e hook a 300 s (`vitest.evals.config.ts:18-51`); só o daemon do Docker preso escaparia, e o orçamento é decisão de produto. | falsificado |

## TDD

Testes rodados com `--config vitest.test.config.ts` (o orquestrador pôs os alias de `@nycode/telemetry/render` e
`@nycode/schema` em `vitest.base.ts` em 2026-12-02). Em 2026-12-02, com a divisão de `packages/ai/src/utils` em
subpastas pela lane do ai ainda em curso, os arquivos que carregam o coding-agent não carregam com a config do pacote
(ver Ripples); as linhas abaixo de `test/harness.test.ts` foram obtidas com uma config descartável em `/tmp`
(`/tmp/l06-vitest/vitest.config.mjs`, fora do repositório) que mapeia `@nycode/ai/{utils,api,providers}/*` para os
arquivos movidos.

- `U10F-001` (`test/entrypoint.test.ts`): vermelho `Error: Internal dependency documentation is model-visible:
  coding-agent/README.md` (teste `lets the with_docs coding-agent keep its documentation`); verde
  `✓ test/entrypoint.test.ts (5 tests)` na época (hoje 3 testes: o bloco de `parseId` foi para
  `test/input-validation.test.ts`).
- `U10F-004` (`test/harness.test.ts`, com a guarda `NYCODE_EVAL_CONTAINER !== "1"` removida e restaurada, `cmp` ok):
  vermelho `× refuses a sandbox identity outside the eval container before touching the host credentials` /
  `AssertionError: expected false to be true`; verde `✓ test/harness.test.ts (22 tests)`.
- `U10F-005` (`test/report/comparison.test.ts`, chave sem `model`): vermelho `AssertionError: expected [
  'treatment-saturated', 'flaky' ] to not include 'flaky'`; verde `✓ test/report/comparison.test.ts (6 tests)`.
- `U10F-009` (`test/cli-options.test.ts`, regra antiga `startsWith("..")`): vermelho `Error: Eval file must be inside
  /repo/packages/evals: ..models.docs.eval.ts`; verde `✓ test/cli-options.test.ts (7 tests)` (hoje 10, com as
  propriedades).
- `U10F-013` (`test/entrypoint.test.ts`): vermelho `AssertionError: expected [Function] to not throw an error but
  'Error: ENOENT: no such file or directory, chown '/tmp/nycode-eval-artifacts-qwGgln/planted-link'' was thrown`; verde
  `✓ test/entrypoint.test.ts (3 tests)`.
- `U10F-014` (`test/report/comparison.test.ts`): vermelho `AssertionError: expected '\u001b[1mDocumentation Eval
  Compariso…' not to contain '\u001b'`; verde `✓ test/report/comparison.test.ts (6 tests)`.
- `U10F-015` (`test/oracles/acme-server.test.ts`): vermelho `AssertionError: expected false to be true` nos fixtures
  `'openai'` e `'stream'`; verde `✓ test/oracles/acme-server.test.ts (12 tests)`.
- `U10F-016`/`U10F-017`/`U10F-018`: sem vermelho observável (refatoração coberta por `test/input-validation.test.ts`
  e `test/harness.test.ts > seedWorkspace`; a eval de compactação só roda com provedor pago; a união de tipos é
  conferida pelo tsc).

## Estrutura

Antes (medido pelo orquestrador): 2 achados (`over-7-code-files:packages/evals/evals:12` e
`over-7-code-files:packages/evals/test:9`). Depois: 0 (o comando imprime nada para `packages/evals`). Diretórios:
`evals/` 4 arquivos diretos, `evals/docs/` 6, `evals/docs/oracles/` 2, `src/` 7, `src/edit-format/` 2, `test/` 6,
`test/edit-format/` 2, `test/oracles/` 2, `test/report/` 2, `docker/` 2 de código.

## Mapa de renomeações

Feitas com `git mv` em 2026-12-01, antes de a regra do move tool existir; por isso não há mapa em `layout-maps/` para
esta lane. Imports reescritos à mão, `check-ts-relative-imports` passa.

| De | Para |
| --- | --- |
| `evals/{custom-provider,extensions,models,openai-provider,prompt-templates,tui}.docs.eval.ts` | `evals/docs/` (mesmo nome) |
| `evals/acme-server.ts` | `evals/docs/oracles/acme-server.ts` |
| `evals/configured-runtime.ts` | `evals/docs/oracles/configured-runtime.ts` |
| `src/edit-format-cases.ts` | `src/edit-format/cases.ts` |
| `src/hashline-lite.ts` | `src/edit-format/hashline-lite.ts` |
| `test/report.test.ts` | `test/report/observation.test.ts` |
| `test/comparison.test.ts` | `test/report/comparison.test.ts` |
| `test/hashline-lite.test.ts` | `test/edit-format/hashline-lite.test.ts` |
| `test/acme-server.test.ts` | `test/oracles/acme-server.test.ts` |
| `test/configured-runtime.test.ts` | `test/oracles/configured-runtime.test.ts` |

Arquivos novos: `src/cli-options.ts`, `src/input-validation.ts`, `test/cli-options.test.ts`,
`test/input-validation.test.ts`. Caminhos antigos só aparecem em arquivos históricos de `docs/audits/**` (ver Ripples).

## Tipagem estrita

Antes (medido pelo orquestrador): 34 erros (25 em `src`, 9 em `test`). Depois: 0 nas quatro verificações
(`tsc --noEmit` e o estrito, na raiz filtrados para `packages/evals`, e `tsc -p packages/evals/tsconfig.json` simples e
estrito). O raiz não cobre `evals/` nem `docker/`; o `-p` cobre. Esse `-p` ainda imprime 6 TS2307 em
`packages/coding-agent/src/**` (`@nycode/ai/utils/retry`, `@nycode/ai/api/anthropic-messages`,
`@nycode/ai/utils/oauth-page`, `...lazy`): estado em curso das lanes ai e coding-agent, fora de `packages/evals`.

## Testes

- Linha de base inicial (2026-12-01): 6 arquivos passam (40 testes) e 4 não carregam (`@nycode/telemetry/render` sem
  alias em `vitest.base.ts`: falha de ambiente, não do código).
- Linha de base da retomada (2026-12-02, depois do alias do orquestrador): 11 arquivos, 81 testes passam.
- Depois: 12 arquivos, 107 testes passam (config descartável em `/tmp` para os arquivos que carregam o coding-agent,
  ver TDD; com `vitest.test.config.ts` puro, 2 arquivos, `test/harness.test.ts` e
  `test/edit-format/hashline-lite.test.ts`, não carregam enquanto `vitest.base.ts` não for corrigido: ripple R1).
  Os testes de propriedade (fast-check, semente fixa) são 6 em `test/input-validation.test.ts` e 3 em
  `test/cli-options.test.ts`.

Cobertura de linhas (v8, `--coverage.include` de `src`, `docker/entrypoint.ts` e `evals/docs/oracles`):

| Arquivo | Linhas |
| --- | --- |
| `src/cli-options.ts` | 100% |
| `src/input-validation.ts` | 100% |
| `src/edit-format/cases.ts` | 100% |
| `src/edit-format/hashline-lite.ts` | 100% |
| `src/plan.ts` | 95,8% |
| `src/report.ts` | 95,3% |
| `evals/docs/oracles/acme-server.ts` | 97,0% |
| `evals/docs/oracles/configured-runtime.ts` | 92,0% |
| `src/harness.ts` | 32,3% (abaixo de 80%) |
| `docker/entrypoint.ts` | 15,8% (abaixo de 80%) |
| `src/cli.ts` | 0% (script de topo que roda o Docker) |
| `src/docker.ts` | 0% (não alterado) |

Abaixo de 80%: `harness.ts` (a função de execução precisa de um provedor vivo e do contêiner), `entrypoint.ts` (precisa
de root e de um contêiner; só as partes puras `assertInternalDependenciesHideDocumentation` e `chownTree` são
testáveis) e `cli.ts` (sem ponto de injeção). Criar um ponto de injeção mudaria a API do harness, além do escopo.
Sem `.project-phase` a fase é `launched`: o piso de 80% por arquivo vale, e esses quatro arquivos ficam abaixo dele, reportados aqui como não atingidos (motivo acima).

## Achados herdados

| Id | Marca no plano | Veredito | Evidência |
| --- | --- | --- | --- |
| `S03R1-1` | FIXED `49b11cf02` | corrigido de fato | `docker/entrypoint.ts:171-172` lê UID/GID de artefatos com `parseId(..., { allowZero: true })` (agora de `src/input-validation.ts`), e o UID do sandbox com `parseId` sem `allowZero`; `test/input-validation.test.ts` (`parseId (S03R1-1)`): "accepts UID/GID 0 ... when allowZero is enabled" e "rejects UID/GID 0 for the sandbox user by default". Única linha do plano que cita `packages/evals` (`grep -n 'packages/evals'` e busca por `evals`/`eval-` nas linhas 514-873). |

## Ripples fora do escopo

| Caminho | Texto antigo exato | Texto novo exato | Por quê |
| --- | --- | --- | --- |
| `vitest.base.ts:107-110` (R1, bloqueia testes que carregam o coding-agent) | `find: /^@nycode\/ai\/utils\/(.+)$/,` + `` replacement: `${workspaceSourcePaths.aiUtils}/$1.ts`, `` (e os dois alias análogos de `api` e `providers`) | alias gerados dos `exports` de `packages/ai/package.json` (cada `./utils/X` -> `src/utils/<subpasta>/X.ts`), na frente do alias genérico | A lane do ai moveu `utils/*`, `api/*` e `providers/*` para subpastas (`utils/retry/retry.ts`, ...) e os `exports` novos já apontam para elas; o alias genérico monta `src/utils/retry.ts`, que não existe: `Cannot find package '@nycode/ai/utils/retry' imported from packages/coding-agent/src/core/settings/settings-defaults.ts`. A config `/tmp/l06-vitest/vitest.config.mjs` (script de rascunho, fora do repositório) faz exatamente esse mapeamento e leva os 12 arquivos a verde. |
| `tsconfig.json` (raiz) (R2, informativo) | `include` sem `packages/evals/evals`, `packages/evals/docker` e `packages/*/*.config.ts` | (decisão do orquestrador) | O check raiz não vê erros de tipo em `evals/` e `docker/` (U10F-002 passou despercebido). `tsc -p packages/evals/tsconfig.json` cobre; biome raiz também exclui `evals/`, `docker/` e `*.config.ts` (`biome.json` `files.includes`): para esses usei uma config temporária em `/tmp`. Sem ação obrigatória. |
| `docs/audits/**` (R3, informativo) | caminhos antigos `packages/evals/evals/<nome>.docs.eval.ts`, `packages/evals/src/edit-format-cases.ts`, `packages/evals/src/hashline-lite.ts`, `packages/evals/test/{report,comparison,hashline-lite,acme-server,configured-runtime}.test.ts` | nenhum | Só relatórios históricos mencionam os caminhos antigos; nenhum código, CI, `knip.json`, `bench/` ou `scripts/` referencia caminhos movidos (a glob de projeto do knip continua casando). Sem ação recomendada. |

Total de ripples: 3 (1 com ação, 2 informativos).

## Candidatos a teste de propriedade

`fast-check` resolve a partir do pacote (`node -e "require.resolve('fast-check')"` imprime
`node_modules/fast-check/lib/cjs/fast-check.js`, hoisted; só `packages/coding-agent/package.json` o declara, e
`agent`, `mcp` e `codemode` o importam do mesmo jeito sem declarar). Testes de propriedade escritos, com semente fixa:
`parseId` (ida e volta de inteiros seguros, rejeição de tudo que não é só dígitos, rejeição acima do inteiro seguro),
`relativeInside` (caminho abaixo da raiz, relativo ou absoluto, volta igual; caminho que sobe ou sai é rejeitado; nunca
devolve `..`, `../x` ou absoluto) e `parseEvalCli` (ida e volta do número de repetições, rejeição de menos de um,
rejeição de todo argumento desconhecido). Candidatos não cobertos: a validação de métricas de `readTaskObservation`
(entrada é um relatório JSON do vitest: precisa de gerador do formato do `@vitest-evals/core`) e o parser de descoberta
de casos de `src/cli.ts` (script de topo sem ponto de injeção).

## O que não foi feito e por quê

- U10F-017 não foi validado em rodada paga (esta lane não gasta tokens): o ajuste é feito para falhar alto (a
  asserção `compacted` e o juiz falham se a compactação não ocorrer), mas só uma execução real confirma que
  `maxContextTokens: 2000` dispara `shouldCompact` com o modelo configurado.
- `readTaskObservation` engole a causa quando o relatório do vitest não lê (`.catch(() => undefined)`, `catch {}`):
  o desenho é fail-closed (resultado `errored`, par bloqueado) e o `schemaVersion: 3` da observação não tem campo de
  motivo; adicionar um muda o formato de `observations.jsonl` e de `report.json`. Mantido.
- Cobertura abaixo de 80% em `harness.ts`, `docker/entrypoint.ts`, `cli.ts` e `docker.ts` (motivos na seção Testes).
- Docker não foi executado (imagem, `entrypoint.ts` de ponta a ponta): `Dockerfile` e `install-runtime.mjs` copiam
  `src` e `evals` recursivamente, então as subpastas novas e `src/input-validation.ts` entram na imagem; conferido só
  por leitura.
- Acoplamento temporário do `tsconfig.json` do pacote com `../coding-agent/src/**/*.d.ts` (necessário enquanto o
  pacote compila fontes do coding-agent pelo caminho relativo).
- `fast-check` não foi declarado em `packages/evals/package.json` (seguindo `agent`, `mcp`, `codemode`); declará-lo
  mexe no `package-lock.json` raiz, que é do orquestrador.
- `package.json` e `CHANGELOG.md`: o pacote é privado e não tem `CHANGELOG.md`; nada a atualizar.

## Diário

- 2026-12-01 início: contrato de lane e AGENTS.md lidos; inventário criado; nada editado ainda. Próximo: linhas de
  base (testes, tsc, estrutura) e leitura de `src/`.
- 2026-12-01 linhas de base medidas. Estrutura: `over-7-code-files:packages/evals/evals:12` e
  `over-7-code-files:packages/evals/test:9`. tsc simples: 0 erros; tsc estrito: 34 (25 src, 9 test). Testes
  (`--config vitest.test.config.ts`, o pacote não tem `vitest.config.ts` padrão): 6 arquivos passam (40 testes), 4
  arquivos não carregam (`Cannot find package '@nycode/telemetry/render'` vindo de `packages/ai/src/index.ts:35`;
  `vitest.base.ts` não tem alias para esse subcaminho e não há `dist/` nesta worktree: falha de ambiente anterior a
  qualquer edição minha).
- 2026-12-01 lidos por inteiro: `src/*` (7), `docker/*` (4), `evals/*` (12), `test/acme-server`, `audit-class-b-evals`,
  `comparison`, `configured-runtime`, `edit-format/cases`, `entrypoint`, `package.json`, `tsconfig.json`, os dois
  configs do vitest, `.gitignore`. Falta ler: `test/harness`, `hashline-lite`, `plan`, `report`, `README.md`. Nada
  editado ainda.
- 2026-12-01 retomada: `git status --porcelain packages/evals` vazio (nada editado pela execução anterior). Releitura
  completa de todos os arquivos com os eixos (inclusive os que faltavam: `test/harness`, `hashline-lite`, `plan`,
  `report`, `README.md`). Achados U10F-001..012 registrados (provisórios). Achado extra: o tsc raiz não cobre
  `evals/` e `docker/`; `tsc -p packages/evals/tsconfig.json` mostra o TS2741 de U10F-002. Próximo: config vitest
  temporária com alias de `@nycode/telemetry/render` para rodar os 10 arquivos, depois TDD de 001/004/005.
- 2026-12-01 movimentos feitos (git mv, imports ajustados): `evals/*.docs.eval.ts` -> `evals/docs/`, `acme-server.ts` e
  `configured-runtime.ts` -> `evals/docs/oracles/`; `test/report.test.ts` -> `test/report/observation.test.ts`,
  `test/comparison.test.ts` -> `test/report/`, `test/hashline-lite.test.ts` -> `test/edit-format/`,
  `test/acme-server.test.ts` e `test/configured-runtime.test.ts` -> `test/oracles/`. U10F-001 corrigido (TDD). Próximo:
  U10F-004 (TDD harness), 005 (TDD flaky), depois 002/003/006-011, tipagem estrita, README.
- 2026-12-01 corrigidos no código: U10F-001 (TDD), 002, 003, 004 (TDD), 005 (TDD), 006, 007, 009 (TDD, com extração de
  `src/cli-options.ts` + `test/cli-options.test.ts`), 010 (`EDIT_CASES` em `src/edit-format/cases.ts`), parte de 011
  (`AUDIT_EVAL_SPECS`, describe `applyIsolatedEnvironment`). Movidos: `src/edit-format-cases.ts` ->
  `src/edit-format/cases.ts`, `src/hashline-lite.ts` -> `src/edit-format/hashline-lite.ts`. Próximo: tsc estrito, biome,
  testes completos, README, relatório final.
- 2026-12-02 retomada (L06, segunda execução): estado reconstruído do disco (`git status` limpo para `packages/evals`; commits bf03e74c3, ab68d66dd). `structure.py` já imprime 0 achados para `packages/evals`. Estrutura dos 2 achados over-7 resolvida pelos movimentos acima (feitos com `git mv`, antes da regra do move tool; nenhum mapa em `layout-maps/`). Próximo: `tsc -p packages/evals/tsconfig.json`, tsc estrito, biome, testes completos, revisão final dos arquivos, README, seções do relatório.
- 2026-12-02 verificações: `tsc -p packages/evals/tsconfig.json` tinha 24 erros em `packages/coding-agent` (TS7016 do `highlight.js`, ambiente do tsconfig do pacote, não código); corrigido incluindo `../coding-agent/src/utils/highlight-js.d.ts` em `packages/evals/tsconfig.json`: 0 erros. tsc simples raiz: 0 em `packages/evals`; tsc estrito (raiz e `-p packages/evals`): 0 em `packages/evals`. Biome (`src`, `test`): limpo; `evals/`, `docker/` e `*.config.ts` ficam fora do `files.includes` do biome raiz: checados com config temporária em `/tmp` (mesmas regras): limpo. `check-ts-relative-imports`: ok. Testes: 11 arquivos, 81 testes passam. Próximo: revisão final arquivo a arquivo, README, seções do relatório.
- 2026-12-02 revisão final dos arquivos feita; achados novos U10F-013..018 (entrypoint `chownTree` seguia symlink; `report.txt` com ANSI; `validRequestReceived` do servidor Acme sobrescrito por requisição posterior; regra de id e de contenção de caminho duplicada; eval de compactação nunca compacta; união de flags duplicada). Corrigidos com TDD (4 vermelhos vistos e verdes: ver seção TDD). Novo `src/input-validation.ts` (`parseId` movido do entrypoint, `relativeInside` extraído de `cli-options`/`harness`/`documentation-audit`) + `test/input-validation.test.ts`. 12 arquivos, 91 testes passam. Falta: tsc/biome/estrutura após as edições, cobertura, README, seções finais do relatório.
- 2026-12-02 fechamento: tsc (raiz simples e estrito, `-p packages/evals` simples e estrito) sem erro em `packages/evals`; biome limpo (`src`/`test` e, por config temporária, `evals/`, `docker/`, `*.config.ts`); estrutura 2 -> 0; `check-ts-relative-imports` ok. Testes: 12 arquivos, 107 passam (config descartável em `/tmp` por causa do ripple R1). Vermelho de U10F-004 visto e restaurado (`cmp`). Testes de propriedade (fast-check resolve) em `test/input-validation.test.ts` e `test/cli-options.test.ts`. Relatório completo.
