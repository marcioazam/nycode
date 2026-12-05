# F2-6: `coding-agent` components (índice, seletores de sessão, configurações, diálogos de partida, modelos, login)

Lane F2-6 da fase 2 do `coding-agent` (brief `~/.local/state/nycode-epic/briefs/coding-agent-phase2.md`), feita por um
fork da sessão principal enquanto a conta das lanes estava em 429. Prefixo dos achados: U03-F26. Nada executado (regra
do dono): só `biome check --write` nos arquivos próprios e buscas.

Caminhos próprios (sob `packages/coding-agent/src/modes/interactive/components/` e o espelho em `test/`): `index.ts`,
`session-selectors/`, `settings/`, `startup-dialogs/`, `model-selectors/`, `login/`.

## Inventário

| Diretório | Fonte (linhas) | Testes (linhas) | Acima de 800 |
|---|---|---|---|
| `index.ts` | 45 | — | — |
| `session-selectors/` | 4 arquivos, 2945 | 7 arquivos, 1951 | `tree-selector.ts` 1443, `session-selector.ts` 1072 |
| `settings/` | 5 arquivos, 2358 | 3 arquivos, 414 | `settings-selector.ts` 1010, `config-selector.ts` 962 |
| `startup-dialogs/` | 2 arquivos, 282 | 1 arquivo, 91 | — |
| `model-selectors/` | 3 arquivos, 1018 | 3 arquivos, 550 | — |
| `login/` | 5 arquivos, 812 | 3 arquivos, 577 | — |

## Achados

| Id | Severidade | Arquivo:linha | Evidência | Correção | Estado |
|---|---|---|---|---|---|
| U03-F26-001 | média | `session-selectors/session-selector.ts` (1072 linhas) | limite de 800 | dividido por responsabilidade em `session-selector/{session-tree,session-header,session-list,delete-session-file}.ts`; `session-selector.ts` ficou com o componente exportado (375); composição como antes (o componente guarda a lista e o cabeçalho em campos privados) | corrigido |
| U03-F26-002 | baixa | `session-selector.ts:199-244` (`buildSessionTree`) | um ciclo em `parentSessionPath` (A pai de B e B pai de A, ou uma sessão pai de si mesma) deixava cada sessão do ciclo como filha de outra e nenhuma como raiz: as sessões sumiam da lista sem aviso | o pai só é ligado quando a cadeia de pais não volta ao nó; cada sessão de um ciclo vira raiz; quem aponta para dentro do ciclo continua filho | corrigido |
| U03-F26-003 | baixa | idem | duas entradas com a mesma chave canônica (o mesmo arquivo por um symlink, ou outra caixa no Windows) punham o mesmo nó duas vezes na lista | um nó por chave (o primeiro); a construção itera o mapa | corrigido |
| U03-F26-004 | média | `session-selector.ts:476,483,486` (`SessionList.render`) | o nome ou a primeira mensagem tirava só C0 e DEL (o CSI de um byte `\x9b` passava); o `cwd` e o caminho, lidos do arquivo de sessão, iam crus ao terminal (um `cwd` com OSC 52 escreveria na área de transferência) | `sanitizeDisplayLine` (dono: `mode-ui/display-text/sanitize-display-text.ts`, da F2-4) nos três | corrigido |
| U03-F26-005 | média | `session-selector.ts:154` (cabeçalho) | a mensagem de status leva stderr do `trash`, mensagens do `unlink` com o caminho e erros dos carregadores de sessão, só truncada | `sanitizeDisplayLine` | corrigido |
| U03-F26-006 | média | `session-selector.ts:679` (`deleteSessionFile`) | `spawnSync("trash")` sem timeout: com a TUI em primeiro plano, um `trash` travado (prompt, serviço do desktop parado) congela a interface | `TRASH_TIMEOUT_MS` (10 s) com `SIGKILL`; o timeout cai no `unlink` como qualquer falha do `trash` | corrigido |
| U03-F26-007 | baixa | `session-selector.ts:211,215,259,264,335-338,464` | `!` sobre `Map.get` e índices, e `filteredSessions[i]` lido duas vezes no `onSubmit` (erro com `noUncheckedIndexedAccess`) | reestruturado: iteração do mapa, `forEach` com índice, `slice(...).entries()`, `const selected` com checagem (ADR-0037) | corrigido |
| U03-F26-008 | média | `session-selectors/tree-selector.ts:782,750,809,815,829,841,847,850,853,857` (`getEntryDisplayText`, rótulo) | o `normalize` do `/tree` só trocava `\n` e `\t`: mensagens do usuário e do modelo, mensagens de erro, argumentos de ferramenta (caminhos, comandos), conteúdo e tipo de mensagens customizadas, ids de modelo, rótulos e nomes de sessão chegavam ao terminal com sequências de escape (uma resposta do modelo com OSC 52 escreveria na área de transferência ao abrir `/tree`) | `clean = sanitizeDisplayLine(...).trim()` em todo texto vindo da sessão ou do modelo (`tree-selector/entry-text.ts`), e no rótulo da linha (`labelText`) | corrigido |
| U03-F26-009 | baixa | `tree-selector.ts:262-266,352,579,583,789,793,806,814,902,917,942` | casts (`as { content?: unknown }`, `as { command?: string }`, `as { toolCallId?: string; ... }`) e `"content" in msg` / `"type" in block` sobre a união tipada `AgentMessage` (proibido pelo `AGENTS.md`) | `switch` por `role` (`messageContent`), estreitamento por `role` e por `block.type`; conteúdo tipado como a união de blocos de `@nycode/ai` | corrigido |
| U03-F26-010 | média | `session-selectors/tree-selector.ts` (1443 linhas; `TreeList` com 1050) | limite de 800 | `tree-selector/{entry-text,tree-layout,horizontal-viewport,tree-chrome,tree-list}.ts`; `tree-selector.ts` ficou com o componente (119); a `SearchLine` recebe a leitura da consulta em vez da lista inteira | corrigido |
| U03-F26-011 | baixa | `tree-selector.ts:205-333` e `441-564` | a mesma regra de recuo e calha (`childIndent`, `connectorDisplayed`, `connectorPosition`) copiada nos dois percursos (árvore inteira e vista filtrada) | `childPlacement` e `rootPlacement` em `tree-layout.ts`, usados pelos dois; percursos com objetos em vez de tuplas de 7 posições | corrigido |
| U03-F26-012 | baixa | `tree-selector.ts:227,231,236,253,257,321,479,483,501,512,550,694,1069,1076,1137,1138,1146,1149,1265,1273` | `!` e índices sem checagem (`noUncheckedIndexedAccess`) | reestruturado (pop até `undefined`, `entries()`, desestruturação, `?? "default"` no ciclo de filtros, `indexOf` local com o motivo do fallback) | corrigido |
| U03-F26-013 | info | `tree-selector.ts:1000,1002,1024` | com a lista filtrada vazia, ↑/↓/pgdn deixam `selectedIndex` em -1 ou 1 | falsificado como defeito: `applyFilter` reposiciona pela `lastSelectedId` na próxima troca de filtro e a lista vazia não renderiza linhas; sem efeito observável | falsificado |
| U03-F26-014 | média | `settings/settings-selector.ts` (1010 linhas) | limite de 800 | `settings-selector/{setting-entries,model-thinking-submenu,theme-submenu,warning-settings-submenu}.ts`; `settings-selector.ts` ficou com as interfaces públicas e o componente (522) | corrigido |
| U03-F26-015 | baixa | `settings-selector.ts:907-986` | 13 casts `newValue as X` no `switch` de 110 linhas que traduzia o valor de cada linha (a lista de valores de cada item garantia o tipo, o compilador não) | construtores tipados por linha (`choice<T>`, `toggle`, `numberChoice<T>`, `labeledChoice<T>`): o valor aplicado é o da própria lista do item; o `switch` sumiu e a ordem das linhas, antes montada com 10 `splice`, ficou explícita e igual | corrigido |
| U03-F26-016 | baixa | `settings-selector.ts:57-58,672-673,707,709` | `value as DefaultProjectTrust`, `as ThinkingLevel[]` (o tipo de `@nycode/ai` já é a mesma união) e `selections.level as ThinkingLevel` sobre uma string do menu | tupla tipada de confianças; cast removido; guarda `isThinkingLevel` pelas chaves de `THINKING_DESCRIPTIONS`; `selections.model` lido por `modelKey` (`noUncheckedIndexedAccess`) | corrigido |
| U03-F26-017 | baixa | `settings-selector.ts:64,65,195-211` | `Model<any>` (any explícito) em `SettingsConfig` e nos helpers | `Model<Api>`; `compat` distribui sobre `Api`, então todo `Model<X>` continua cabendo (tipo público, sem quebrar chamadores) | corrigido |
| U03-F26-018 | média | `settings-selector.ts:199-211` (rótulos do submenu por modelo) | `model.id` e `provider` vêm de catálogos e de provedores customizados e iam crus ao terminal | `sanitizeDisplayLine` nos dois rótulos e no título do segundo passo | corrigido |
| U03-F26-019 | média | `settings/config-selector.ts` (962 linhas) | limite de 800 | `config-selector/{resource-groups,resource-overrides,resource-list}.ts`; a gravação dos filtros virou o colaborador `ResourceOverrides`, guardado em campo privado da lista (composição, ADR-0038); `config-selector.ts` ficou com o cabeçalho e o componente (127) | corrigido |
| U03-F26-020 | média | `config-selector.ts:433,446` | rótulo do grupo (fonte do pacote, diretório base) e nome do recurso (nome de arquivo de um pacote instalado) iam crus ao terminal | `sanitizeDisplayLine` nos dois | corrigido |
| U03-F26-021 | baixa | `config-selector.ts:506` | `matchesKey(data, "ctrl+c")`: tecla fixa (proibido pelo `AGENTS.md`) | `kb.matches(data, "app.clear")`, o id que tem `ctrl+c` por padrão e que o app e o easter egg já usam para o mesmo gesto | corrigido |
| U03-F26-022 | baixa | `config-selector.ts:550,554,555,598,602,619,620,639,642-646,689,716,737,741-742,762,875` | casts (`metadata.scope as "user" \| "project"`, que também recebia `"temporary"`; `as string[]`, `as PackageSource[]`, `as Record<string, unknown>`) sobre campos que `Settings` e `PackageSource` já tipam; `undefined` gravado em propriedade opcional | `itemScope(item)` (mesmo resultado: `temporary` já ia para o escopo do usuário); casts removidos; `delete` do filtro vazio (o JSON salvo é o mesmo) | corrigido |
| U03-F26-023 | baixa | `config-selector.ts:109,324,427,483,494` | `!` sobre `Map.get` e índices sem checagem | reestruturado (`get` e `set` explícitos, `?.type`, `entries()`) | corrigido |
| U03-F26-024 | baixa | `settings/settings-submenu.ts:210,254`; `theme-selector.ts:72`; `settings-submenu.ts:39` | `this.steps[stepIndex]` sem checagem; `{ searchable: undefined }` e `description: undefined` em propriedades opcionais (`exactOptionalPropertyTypes`) | acessor que lança erro interno explícito (ADR-0037); espalhamento condicional; campo privado alargado | corrigido |
| U03-F26-025 | baixa | `settings-submenu.ts:15`, `show-images-selector.ts`, `theme-selector.ts`, `model-selectors/thinking-selector.ts` | o mesmo layout `{ minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 32 }` copiado em quatro arquivos | `SUBMENU_SELECT_LIST_LAYOUT` exportado por `settings-submenu.ts` e usado pelos quatro | corrigido |
| U03-F26-026 | baixa | `model-selectors/thinking-selector.ts:23-31` e `settings-selector.ts:41-49` | a tabela de descrições dos níveis de raciocínio copiada nos dois seletores; 4 `item.value as ThinkingLevel` | dono único `model-selectors/thinking-levels.ts` (`THINKING_LEVEL_DESCRIPTIONS`, guarda `isThinkingLevel`) | corrigido |
| U03-F26-027 | média | `model-selectors/model-selector.ts:336-340,356,363` | id, nome e provedor do modelo (catálogos, provedores customizados) e as mensagens de erro do refresh (nomes de catálogo, `error.message` da rede) iam crus ao terminal | `sanitizeDisplayLine` em cada um | corrigido |
| U03-F26-028 | baixa | `model-selector.ts` | 12 `Model<any>`; `filteredModels[i]` lido duas vezes no `onSubmit`; `selected.model.name` sem checagem; campos opcionais privados recebendo `undefined` | `Model<Api>`; `const selected` com checagem; campos alargados (ADR-0037) | corrigido |
| U03-F26-029 | média | `model-selectors/scoped-models-selector.ts:254-261,276,157,181` | ids (inclusive os ids salvos em `enabledModels`, que aparecem riscados quando o modelo sumiu), nomes, provedores e a mensagem de status do refresh iam crus ao terminal | `sanitizeDisplayLine` | corrigido |
| U03-F26-030 | baixa | `scoped-models-selector.ts:387,398` | `matchesKey(data, Key.ctrl("c"))` e `matchesKey(data, Key.escape)`: teclas fixas | `app.clear` (antes) e `tui.select.cancel` (depois), que têm essas teclas por padrão; mesma ordem, mesmo comportamento com os padrões | corrigido |
| U03-F26-031 | baixa | `scoped-models-selector.ts:64,251,366` e 4 `Model<any>` | troca de elementos que não tipa com `noUncheckedIndexedAccess`, `!` em índice e em `Map.get` | troca explícita com checagem, `entries()`, `?.provider`, `Model<Api>` | corrigido |
| U03-F26-032 | média | `startup-dialogs/trust-selector.ts:55,61,112` | o diretório atual, o caminho da decisão salva e os rótulos das opções (que nomeiam diretórios) iam crus ao terminal; um repositório clonado escolhe os nomes dos seus diretórios | `sanitizeDisplayLine` | corrigido |
| U03-F26-033 | baixa | `startup-dialogs/first-time-setup.ts:110,120,140,141` | `labels[i]` e `THEME_OPTIONS[i].value` sem checagem | `forEach`; `selectedTheme()` com o primeiro tema como reserva; `shareAnalytics` com reserva `false` (um índice impossível nunca inscreve o usuário) | corrigido |
| U03-F26-034 | média | `login/login-dialog.ts:67,144,221,239,241,278,281,296,305`; `login/oauth-selector.ts` (nome, origem do status); `login/auth-url.ts` (erro da cópia) | título com o nome do provedor, instruções, prompt e exemplo, mensagem e rótulos de link de `showInfo`, mensagens de espera e de progresso (de extensões de provedor e de servidores de autorização), nome do provedor e origem da checagem no seletor, e o stderr da ferramenta de clipboard iam crus ao terminal (o código de dispositivo já era limpo, precedente no próprio arquivo) | `sanitizeDisplayLine`/`sanitizeDisplayLines`; `showDetails` fica como está: suas linhas são nossas e já vêm estilizadas (comentário no método) | corrigido |
| U03-F26-035 | baixa | `login/login-dialog.ts:37-42`; `login/provider-brand.ts:52-53` | campos opcionais privados recebendo `undefined`; `RADIUS_COLORS[band] as Color` | campos alargados; acessor `radiusColor` que lança erro interno explícito | corrigido |
| U03-F26-036 | média | `session-selectors/user-message-selector.ts:63,59` | o texto da mensagem do usuário só tinha `\n` trocado: saída de terminal colada numa mensagem levava suas sequências ao `/fork`; `messages[i]` sem checagem | `sanitizeDisplayLine`; `entries()` | corrigido |
| U03-F26-037 | baixa | `session-selectors/session-selector-search.ts:149,186` | `trimmed[i]!`; ramo morto `flush(inQuote ? "phrase" : "fuzzy")` (aspas não fechadas já retornaram) | `for...of`; `flush("fuzzy")` com o porquê | corrigido |
| U03-F26-038 | info | `session-selector-search.ts:127` | uma regex `re:` com backtracking catastrófico (`re:(a+)+$`) trava a TUI a cada tecla sobre `allMessagesText` (megabytes) | a regex é digitada pelo próprio usuário (não é fronteira de confiança); proteger exigiria rodar a regex fora da thread da TUI ou um motor linear: registrado para o dono | aberto (dono) |
| U03-F26-039 | baixa | `test/.../login/oauth-selector.test.ts:77` | `status: undefined` em propriedade opcional (`exactOptionalPropertyTypes`) | chave omitida (mesmo efeito em tempo de execução, mesmo caso coberto) | corrigido |
| U03-F26-040 | baixa | `test/.../model-selectors/model-selector.test.ts` ("follows the selected model...") | `{ ...snapshot[0], id }` com índice sem checagem | desestruturação com erro explícito se faltar modelo | corrigido |
| U03-F26-041 | baixa | `test/.../model-selectors/scoped-models-selector.test.ts:42,67,182` | `harness.models[0].provider` (e `harness!`) sem checagem | acessor `firstProvider` que lança erro explícito | corrigido |
| U03-F26-042 | info | `session-selector.ts` (`enterRenameMode`) e `session-selector-rename.test.ts:107` | o campo de renomear abre com o nome atual e o cursor no início: digitar "X" sobre "Old" dá "XOld" (o teste fixa isso) | é escolha de UI (cursor no fim ou texto selecionado seria o usual); não alterado, registrado para o dono | aberto (dono) |
| U03-F26-043 | info | `model-selector.test.ts` ("uses the configured save binding") | suspeita: o teste não chama `dispose()` e o timer de 15 s do refresh vazaria | falsificada: o caminho de salvar chama `this.dispose()` antes do callback | falsificado |

## TDD

| Achado | Teste | Vermelho esperado (sem a correção) |
|---|---|---|
| U03-F26-002 | `session-selectors/session-selector/session-tree.test.ts` "shows each session of a parent loop as a root", "shows a session that names itself as parent as a root", "keeps a fork of a session in a loop under that session" | `expected [] to deeply equal [ 'a', 'b' ]` (e `[ 'a' ]`, `[ 'a', '  c', 'b' ]`) |
| U03-F26-003 | idem, "shows a session listed twice once" | `expected [ 'a', 'a' ] to deeply equal [ 'a' ]` |
| U03-F26-004 | `session-selector/session-display.test.ts` "drops terminal sequences and control characters from session names, cwd and path" | `expected '...' not to contain '\x1b]52'` (do `cwd`) e `'\x9b'` (do nome) |
| U03-F26-005 | idem, "drops terminal sequences from the status message" | `expected '...' not to contain '\x1b]52'` |
| U03-F26-006 | `session-selector/delete-session-file.test.ts` "bounds the trash call and falls back to unlink when trash times out" | `expected undefined to be greater than 0` |
| U03-F26-008 | `session-selectors/tree-selector/tree-display.test.ts` "drops terminal sequences and C1 controls from messages, tool arguments and labels" | `expected '...' not to contain '\x1b]52'` |
| U03-F26-018 | `settings/settings-selector/model-labels.test.ts` "drops terminal sequences from model ids in the per-model thinking picker" | `expected '...' not to contain '\x1b]52'` |
| U03-F26-020 | `settings/config-selector/resource-display.test.ts` "drops terminal sequences from package sources and resource file names" | `expected '...' not to contain '\x1b]52'` |
| U03-F26-014/015/019 | caracterização: os testes existentes de `settings-selector.test.ts` (ciclos de valores, inclusive o valor customizado da roda, #9758) e de `config-selector.test.ts` | verdes antes e depois |
| U03-F26-027 | `model-selectors/model-selector.test.ts` "drops terminal sequences from model ids and names" | `expected '...' not to contain '\x1b]52'` |
| U03-F26-029 | `model-selectors/scoped-models-selector.test.ts` "drops terminal sequences from model ids, names and unavailable saved ids" | idem |
| U03-F26-032 | `startup-dialogs/trust-selector.test.ts` "drops terminal sequences from the directory, the saved path and the option labels" | idem |
| U03-F26-034 | `login/login-display.test.ts` (2 casos: seletor e diálogo) | idem |
| U03-F26-036 | `session-selectors/user-message-selector/message-display.test.ts` "drops terminal sequences and control characters from message text" | `expected '...' not to contain '\x1b]52'` |
| U03-F26-001 | caracterização: o teste "nests a fork under its parent..." e os testes existentes de `session-selector-*` | verdes antes e depois |

## Estrutura

Todos os arquivos dos caminhos próprios ficam abaixo de 800 linhas e todo diretório com 7 arquivos de código ou menos
(contagem por `find`/`wc`; `structure.py` não rodou, regra do dono). Divisões:

| Antes | Depois |
|---|---|
| `session-selectors/session-selector.ts` 1072 | `session-selector.ts` 375 + `session-selector/{session-tree 113, session-header 142, session-list 425, delete-session-file 51}` |
| `session-selectors/tree-selector.ts` 1443 | `tree-selector.ts` 119 + `tree-selector/{entry-text 299, tree-layout 184, horizontal-viewport 54, tree-chrome 189, tree-list 534}` |
| `settings/settings-selector.ts` 1010 | `settings-selector.ts` 522 + `settings-selector/{setting-entries 66, model-thinking-submenu ~145, theme-submenu 262, warning-settings-submenu 48}` |
| `settings/config-selector.ts` 962 | `config-selector.ts` 127 + `config-selector/{resource-groups 170, resource-overrides 316, resource-list 400}` |

Diretórios novos de teste espelham os de fonte (`session-selectors/{session-selector,tree-selector,user-message-selector}/`,
`settings/{settings-selector,config-selector}/`); `test/.../session-selectors/` já tinha 7 arquivos.
Composição (ADR-0038): nenhuma classe exportada ganhou membro público; os colaboradores ficam em campos privados
(`SessionList`, `SessionSelectorHeader`, `TreeList`, `ResourceOverrides`) ou são funções de módulo.

## Mapa de renomeações

Nenhum arquivo renomeado; só arquivos novos das divisões. Nenhum nome exportado mudou (`components/index.ts` igual; `FilterMode` e `ScopedResolvedPaths` re-exportados dos caminhos de sempre).

## Tipagem estrita

Não medida (tsc não rodou). Corrigido por leitura, segundo a ADR-0037: índices e `Map.get` sem checagem reestruturados
(entries, desestruturação, `forEach`) ou com acessor que lança erro explícito (`SteppedSubmenu.buildStep`, `radiusColor`);
campos opcionais privados alargados para `| undefined`; propriedades opcionais de objetos passados adiante com
espalhamento condicional; nenhum `as`/`!` novo; casts antigos removidos (cerca de 40 nos caminhos próprios, contados por
script); `Model<any>` -> `Model<Api>` (18 ocorrências, tipos públicos alargados de forma compatível).

## Testes

Arquivos de teste novos: `session-selectors/session-selector/{session-tree,session-display,delete-session-file}.test.ts`,
`session-selectors/tree-selector/tree-display.test.ts`, `session-selectors/user-message-selector/message-display.test.ts`,
`settings/settings-selector/model-labels.test.ts`, `settings/config-selector/resource-display.test.ts`,
`login/login-display.test.ts`. Ampliados (um caso cada): `model-selector.test.ts`, `scoped-models-selector.test.ts`,
`trust-selector.test.ts`. Nenhuma asserção existente removida ou afrouxada.

## Ripples fora do escopo

Nenhum: todas as edições ficaram nos caminhos próprios.

## Linhas de CHANGELOG

Para `packages/coding-agent/CHANGELOG.md`, `## [Unreleased]` / `### Fixed`:

- Session names, first messages, directories and paths in `/resume`, session text, tool arguments and labels in `/tree`, user messages in `/fork`, model ids and names in the model pickers, package and file names in `/config`, project directories in the trust dialog, and provider names, prompts and messages in `/login` no longer pass escape sequences or control characters to the terminal
- `/resume` shows sessions whose files name each other as parent (they were hidden) and shows a session listed twice once
- Deleting a session in `/resume` no longer freezes the interface when the `trash` command hangs (10 s limit, then the file is unlinked)

## Docs a corrigir

Nenhum doc de `/docs` ou `packages/coding-agent/docs` cita os arquivos divididos (`rg` por `session-selector.ts`, `tree-selector.ts`, `settings-selector.ts`, `config-selector.ts`).

## Candidatos a teste de propriedade

`buildSessionTree`: para qualquer grafo de pais (com ciclos e repetições), cada sessão aparece exatamente uma vez em `flattenSessionTree`. `parseSearchQuery`: total sobre qualquer string. Não escritos (nada pode ser executado para validar).

## O que não foi feito e por quê

- Nada executado (regra do dono): tsc, testes, cobertura e `structure.py` ficam para a verificação final; os vermelhos da tabela TDD são esperados, não observados.
- F2-6b feita (2026-12-03, mesmo fork): todos os testes antigos dos caminhos próprios lidos por inteiro (`tree-selector`, `session-selector-{path-delete,search,selection,rename,rename-error}`, `settings-selector`, `config-selector`, `settings-submenu`, `thinking-selector`, `model-selector`, `scoped-models-selector`, `oauth-selector`, `login-dialog-device-code`, `auth-url-copy`, `trust-selector`): achados 039 a 043; as esperas por tempo foram examinadas (laço limitado em `path-delete`; timer mínimo sobre trabalho só de microtarefas em `rename-error`: sem corrida). Conferido também que as divisões preservam o que esses testes fixam (ordem da árvore, recortes, ciclos de valores, limpeza do código de dispositivo).
- Decisão do dono (contrato de teclas ou de UI): a barra de espaço fixa em `config-selector/resource-list.ts` (`data === " "`; criar um id de tecla mexe nos padrões públicos, fora destes caminhos); as teclas fixas `"k"`, `"j"` e `"\n"` em `startup-dialogs/{first-time-setup,trust-selector}.ts` (mesma decisão pendente da F2-7 para `extension-dialogs`); os textos de dica fixos "Enter to select · Esc to go back" de `settings-submenu.ts` (não acompanham teclas remapeadas; trocar muda a UI); a descrição "Send the nycode attribution headers" (marca em minúscula, texto de UI); U03-F26-038 (regex do usuário).
- `SessionList` usa tanto `getKeybindings()` quanto o `KeybindingsManager` injetado (`app.session.toggleNamedFilter`); unificar muda quem decide a tecla em testes e foi deixado como está.
- `setTimeout(() => onCancel(), 100)` de `TreeSelectorComponent` e `UserMessageSelectorComponent` com lista vazia não é cancelado se o componente sair antes; sem efeito observado (o `onCancel` do chamador é idempotente), não alterado.
- `ThemeSelectorComponent` e `ShowImagesSelectorComponent` só são usados pelo `index.ts` público (API de extensões): mantidos.

## Diário

- 2026-12-03 ~06:45Z: relatório criado; inventário feito. Próximo: ler `session-selectors/`.
- 2026-12-03: `session-selector.ts` lido por inteiro, dividido (U03-F26-001) e corrigido (002 a 007), testes novos em `test/.../session-selectors/session-selector/`. Próximo: `tree-selector.ts`.
- 2026-12-03: `tree-selector.ts` lido por inteiro, dividido (010), corrigido (008, 009, 011, 012), 013 falsificado; teste novo `tree-selector/tree-display.test.ts`. Próximo: `settings/`.
- 2026-12-03: `settings-selector.ts` e `config-selector.ts` lidos por inteiro, divididos (014, 019) e corrigidos (015 a 018, 020 a 023). Próximo: o resto de `settings/`, `startup-dialogs/`, `model-selectors/`, `login/`, `index.ts`.
- 2026-12-03 ~07:05Z: todos os arquivos próprios lidos por inteiro (fonte; testes lidos onde foram tocados), achados 024 a 038, testes novos, relatório fechado. Lane concluída; nada executado.
