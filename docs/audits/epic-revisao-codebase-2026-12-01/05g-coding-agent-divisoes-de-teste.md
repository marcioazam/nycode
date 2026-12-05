# coding-agent: divisões de arquivos de teste feitas pelo orquestrador

Arquivos de teste de `packages/coding-agent` acima de 800 linhas divididos por mecanismo em 2026-12-03, com as
ferramentas e provas de `07g-chord-divisoes-de-teste.md`. Nada roda (regra do dono). A revisão linha a linha continua
com as lanes do `coding-agent` (L01A, L03A, extensões).

## O padrão destes arquivos: um `describe` externo com estado

Os arquivos grandes daqui são um `describe` externo cujo nível 1 tem `let`s, `beforeEach`/`afterEach` e ajudantes, e
depois `describe`s internos. `lift-describe-preamble.py` leva esse preparo para o nível do módulo, um tab a menos (recusa
se o arquivo tiver outro grupo de coluna 0, se um nome já existir no módulo, ou se não souber classificar uma
instrução). Isso mantém o comportamento: ganchos de módulo rodam em todo teste do arquivo, antes dos ganchos de
`describe`, que é quando os do `describe` externo rodavam, e o arquivo só tem esse `describe`. Na divisão, o preparo
vai para o módulo de apoio: os ganchos registram no suíte do arquivo que o importa, e os `let`s são exportados como
ligações vivas do ESM (as partes leem o valor que o `beforeEach` atribui).

Uma parte não pode atribuir uma ligação importada; o script recusa. Onde testes reatribuem o estado (`package-manager`:
25 reatribuições de `settingsManager` e `packageManager`, todas no grupo `npmCommand`), `assignments-to-setters.py`
troca cada `nome = EXPR;` por `setNome(EXPR);`, com um setter ao lado do `let`: a mesma ligação de módulo muda, então
ajudantes que a leem no meio do teste veem o mesmo valor de antes.

## Divisões

### Lote 1

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `core/models/model-registry.test.ts` (2193) | `model-registry/` | 0 | api-key-resolution 625; base-url-and-merge 634; dynamic-providers 424; model-overrides 466; apoio 102 |
| `core/resources/package-manager/package-manager.test.ts` (3368) | `package-manager/` | 147 | deduplication-and-installs 343; npm-command 751; offline-and-timeouts 657; apoio 119; pattern-filtering 625; resolve-and-discovery 507; sources-and-paths 551 |

### Lote 2

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `core/tools/tools.test.ts` (2031) | `tools/` | 114 | bash 451; coding-agent-tools-test-support.ts 20; cwd-and-edit-text 584; grep-find-and-ls 501; read-write-and-edit 475; apoio 50 |

`tools.test.ts` tinha quatro `describe`s de coluna 0, cada um com seu preparo; foi dividido em duas passadas: primeiro
no nível do módulo (o `describe("Coding Agent Tools")` de 1394 linhas numa parte intermediária, e cwd mais as duas de
texto do edit em `cwd-and-edit-text`), depois o preparo do grande foi levado para `coding-agent-tools-test-support.ts`
e ele foi desembrulhado e dividido em `read-write-and-edit`, `bash` e `grep-find-and-ls`. A prova compara o original de
HEAD com tudo em `tools/`: 113 nomes iguais; linhas de código só com os títulos e fechamentos desembrulhados.
`model-registry` usa `test(` (89 testes, mesmos nomes), por isso 0 na coluna `it(`.

### Lote 3

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `core/extensions/runner.test.ts` (1494) | `runner/` | 52 | chaining-providers-and-events 547; context-errors-and-renderers 435; apoio 105; trust-shortcuts-and-collection 466 |
| `core/resources/resource-loader/resource-loader.test.ts` (1486) | `resource-loader/` | 57 | conflicts-and-worktrees 482; prompts-and-extensions 388; reload 632; apoio 24 |

### Lote 4

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `suite/codemode/agent-session-codemode.test.ts` (1124) | `agent-session-codemode/` | 27 | apoio 96; codemode-tool 444; options-store-and-models 620 |
| `suite/agent-session/agent-session-boundaries.test.ts` (1064) | `agent-session-boundaries/` | 27 | actionable-boundaries 734; apoio 9; durable-length-recovery 332 |
| `extensions/mcp/mcp-extension.test.ts` (969) | `mcp-extension/` | 32 | config-and-tools 460; connections-and-resources 513; apoio 5 |
| `core/models/model-resolver.test.ts` (882) | `model-resolver/` | 0 | default-model-selection 220; apoio 297; references-and-cli-models 375 |

### Lote 5

Mesmas ferramentas e provas; testes e nomes iguais antes e depois em cada um. Diferenças de linhas de código: só
separadores `//`, assinaturas que o Biome quebrou depois do `export` e caminhos rebaseados.

| Original (linhas) | Diretório | `it(` | Partes (linhas) |
| --- | --- | ---: | --- |
| `cli/args/args.test.ts` (875) | `cli/args/` (no mesmo diretório; `max-thinking` e `output-schema` já estavam lá) | 104 (`test(`) | session-and-resource-flags 438; tools-messages-and-modes 445 |

### Lote 6

| Original (linhas) | Diretório | testes | Partes (linhas) |
| --- | --- | ---: | --- |
| `suite/compaction/agent-session-compaction.test.ts` (1027) | `suite/compaction/` (no mesmo diretório) | 28 | `agent-session-compaction-test-support` 122 (preparo levado do `describe`: harnesses e o `afterEach` que os fecha); `agent-session-manual-and-auto-compaction` 436; `agent-session-compaction-overflow-and-resume` 477 |

Prova: mesmos nomes nas duas partes; linhas de código: 0 faltando (a comparação pelo diretório soma os outros arquivos
de teste dele).

### Lote 7: `modes/rpc/rpc-prompt-response-semantics.test.ts` (803 linhas)

Quatro `vi.mock` de módulo com estado `vi.hoisted` (`rpcIo`) valem para todos os testes do arquivo, e o vitest só aplica
um `vi.mock` no arquivo que o declara: as duas partes repetem esse bloco, mais `startRpcMode` (o único ajudante que lê
`rpcIo`, levado para junto dos mocks antes do corte). É a única duplicação deliberada destas divisões (36 linhas de
código), e o script recusa se o módulo de apoio usar um nome desse bloco. Os caminhos `.js` dos mocks resolvem para os
`.ts` do mesmo diretório, por isso as partes ficam em `modes/rpc/` (o script agora também rebaseia um `.js` cujo `.ts`
existe).

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `rpc-mode-test-support.ts` | 133 | mensagens, leitura das linhas de saída, `createRuntimeHost`, `sleep` |
| `rpc-prompt-response-semantics.test.ts` | 331 | semântica das respostas a prompt |
| `rpc-shutdown-and-frame-limit.test.ts` | 401 | pedidos de shutdown de extensão, gatilhos de shutdown, `set_frame_limit` |

Prova: 19 testes, mesmos nomes nas duas partes; linhas de código: 0 faltando, 36 a mais (a segunda cópia do bloco).
Achado da revisão do script nesta divisão: a decisão de exportar ignorava o texto por arquivo, e `createRuntimeHost`
(usado só por `startRpcMode`) ficaria sem `export` com as partes importando-o; corrigido antes do commit.

### Lote 8: `entry-points/package-manager-cli/package-command-paths.test.ts` (1326 linhas)

Preparo do `describe("package commands")` (20 instruções: diretório temporário, projeto, npm falso em template
literal, ganchos, drivers dos comandos) levado ao apoio; o `describe` foi cortado nas linhas 508 e 755. Partes no mesmo
diretório (`package-manager-cli/`, onde já estava `update-binary.test.ts`):

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `package-commands-test-support.ts` | 239 | preparo e ganchos, npm falso, `prepareSelfUpdateCommand`, versões |
| `package-paths-and-trust.test.ts` | 270 | caminhos de pacote local, confiança do projeto em list, update e install |
| `package-commands-models-and-config.test.ts` | 269 | projeto não confiável, ajuda do install, `update --models`, modos de config, erros amigáveis |
| `self-update.test.ts` | 612 | checagens de self-update, releases gerenciadas, comando configurado, npm e pnpm |

Prova: 43 testes, mesmos nomes; linhas de código (só os quatro arquivos, `split-compare-files.py`): só a assinatura de
`prepareSelfUpdateCommand` quebrada pelo Biome e os títulos e fechamentos do corte. O script de divisão aceita agora
import padrão (`import lockfile from "proper-lockfile"`); a primeira tentativa recusou-o, e um `| cut` sem `pipefail`
deixou a cadeia seguir e apagar o original do índice, restaurado de HEAD antes de refazer.

### Lote 9

| Original (linhas) | Diretório | testes | Partes (linhas) |
| --- | --- | ---: | --- |
| `extensions/llama/llama-extension.test.ts` (820) | `extensions/llama/` (mesmo diretório) | 17 | `llama-extension-test-support` 34; `llama-provider-and-models` 317; `llama-decision-models-and-downloads` 488 (`describe` cortado na linha 344) |
| `modes/interactive/components/session-selectors/tree-selector.test.ts` (828) | mesmo diretório (7 arquivos) | mesmo | `tree-selector-test-support` 121 (entradas, árvores, preparo do tema com `beforeAll`/`beforeEach`); `tree-selector` 710 |

Prova: mesmos nomes; linhas de código: llama só com o título e o fechamento do corte, tree-selector idênticas.

### Lote 10: `modes/interactive/interactive-mode/status-and-notices/status.test.ts` (1540 linhas) -> `status/`

O diretório já tinha 7 arquivos, por isso `status/`. Duas passadas: no nível do módulo (nove `describe`s pequenos em
`status-and-autocomplete`; o `describe("InteractiveMode.showLoadedResources")` de 781 linhas numa parte intermediária),
depois o preparo deste (`beforeAll`, o substituto de `showLoadedResources`, fontes e fixtures de extensão) foi para
`loaded-resources-test-support.ts` e ele foi cortado na linha 566.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `status-test-support.ts` | 67 | substitutos do InteractiveMode, tema |
| `status-and-autocomplete.test.ts` | 705 | status, ferramentas gerenciadas, expansão, saída de bash pendente, contexto de UI, componentes, autocomplete |
| `loaded-resources-test-support.ts` | 204 | preparo do `showLoadedResources` |
| `loaded-resources-listing-and-labels.test.ts` | 367 | listagens compacta e completa, rótulos de extensões locais |
| `loaded-resources-packages-context-and-quiet.test.ts` | 240 | rótulos de pacotes, caminhos de contexto, início quieto e verboso |

Prova: 39 testes (`test(`), mesmos nomes; linhas de código: só o título e o fechamento do corte e uma chamada que o
Biome refez depois que o preparo perdeu um tab.

### Lote 11: `suite/mcp/agent-session-mcp.test.ts` (1333 linhas) -> `agent-session-mcp/`

Duas passadas: no nível do módulo (o `describe("AgentSession MCP integration")` de 935 linhas numa parte intermediária;
servidores de extensões e ferramentas depois de resume e reload em `extension-servers-and-resume`), depois o preparo
do grande (harnesses, `afterEach`, `setup`, leitores) foi para `integration-test-support.ts` e ele foi cortado na
linha 549.

| Arquivo | Linhas | Conteúdo |
| --- | ---: | --- |
| `agent-session-mcp-test-support.ts` | 102 | servidores MCP falsos, configs, tipos do harness |
| `integration-test-support.ts` | 161 | preparo do `describe` de integração |
| `tool-exposure-and-resources.test.ts` | 394 | filtros de ferramentas, ferramentas só de codemode e diretas, recursos, overrides, descrição do servidor |
| `activation-and-waits.test.ts` | 418 | listagem, ativação de codemode e tool_search, espera pelos servidores, primeiro prompt, busca por script |
| `extension-servers-and-resume.test.ts` | 298 | servidores registrados por extensões, ferramentas depois de resume e reload |

Prova: 49 testes, mesmos nomes; linhas de código: só o título e o fechamento do corte.
