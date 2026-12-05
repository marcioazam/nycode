# 01b: coding-agent core/tools (lane CORE-TOOLS, prefixo U01-TOOLS)

Donos: `packages/coding-agent/src/core/tools/**` e `packages/coding-agent/test/core/tools/**`. OWNER RULE: nada foi executado (sem testes, tsc, build, estrutura).

## Inventário

Fonte: 40 arquivos, 8241 linhas (2026-12-03); testes 7294 linhas em `test/core/tools`. Todos os arquivos do fonte foram lidos por inteiro. Nenhum passa de 800 linhas (maiores: `shell/bash.ts` 723, `read/read.ts` 701, `search/grep.ts` 651, `search/find.ts` 528, `file-mutation/edit-diff.ts` 490; maior teste `cwd-and-edit-text.test.ts` 584).

| Diretório | Arquivos diretos de código | Limite 7 |
| --- | --- | --- |
| `core/tools` | 7 (index, path-resolution, wrapper, result-cap, truncate, timeouts, tool-aliases) | no limite |
| `file-mutation` | 7 (+ subdiretórios `diff/` com 2 e `encoding/` com 1) | no limite |
| `shell` | 7 | no limite |
| `renderers` | 6 (+ `search/` com 3) | ok |
| `read`, `search` | 3 e 4 | ok |

Estado de leitura: todos lidos. Os achados estão na seção seguinte; arquivos sem achado só receberam correção de tipagem estrita.

## Diário

- 2026-12-03: relatório criado. Lidos contrato, brief, ADR-0037/0024, 01a (nota atomic-write), 08d-durable-p2 (U08-ORQ-002). Próximo: ler src/core/tools/file-mutation.
- 2026-12-03 (2): lidos e corrigidos (strict por leitura, lista /tmp/epic-strict.txt de 2026-12-02 como guia): file-mutation/*(edit-diff dividido em `diff/display-diff.ts`, `diff/edit-diff-windows.ts`, `encoding/editable-text.ts`; edit.ts, edit-line-prefix.ts), read/read.ts, read/read-pdf.ts, shell/bash.ts (lido, correções pendentes), shell/output-accumulator.ts (lido, pendente), truncate.ts (lido, pendente). Testes novos ainda não escritos. Próximo: truncate.ts, output-accumulator, bash.ts (strict), depois search/*, renderers/*, restante de shell/*, index/wrapper/result-cap/file-read-state, depois testes.

- 2026-12-03 (3): source de `src/core/tools` concluído por leitura: shell/*(truncate, output-accumulator, bash, bash-exit, bash-exit-semantics, bash-minimizer), search/* (find, grep, ls, format), renderers/*(edit, read, write, format, bash, search/*), tool-definition-wrapper, tool-result-cap, file-read-state (`#records`), index. Achados reais nesta rodada: ls vaza listener de abort em saídas antecipadas; tool-result-cap parte par substituto nas bordas; grep descartava cursor errado no fallback e confiava em `null` do rg. Pendente: testes (ler, reapontar imports, TDD, strict), biome, CHANGELOG, relatório final.
- 2026-12-03 (4): testes: reapontados `diff-before-write` (mock de `diff/edit-diff-windows.ts`) e `edit-diff-window` (imports de `display-diff`/`edit-diff-windows`); strict corrigido em streaming, utf16-note, edit-miss-hint, grep-find-notebook-todo, bash-exit-and-graceful, bash-timeout, tool-result-cap, grep-find-and-ls, cwd-and-edit-text, tools-test-support; `any` removido dos testes. Testes novos escritos: 3 em read-write-and-edit (preview /dev/null, preview UTF-16, UTF-16 ímpar), 1 em tool-result-cap (par substituto). Pendente: testes para ls (listener), grep (cursor no fallback, rg null), biome, CHANGELOG, relatório final.
- 2026-12-03 (5): sanitização dos cabeçalhos irmãos do `find` (`sanitizeInline`/`sanitizeMultiline` em `renderers/format.ts`, aplicados em grep, ls, read, write, edit, bash e `formatToolCallWithArgs`); teste novo `renderers/call-sanitize.test.ts`; testes de ls (listener) e do cap (par substituto) escritos; CHANGELOG com 4 entradas em Fixed; biome limpo em 44 arquivos; relatório preenchido.

## Achados

Id = `U01-TOOLS-NNN`. Estado: C = corrigido com teste, H = corrigido por leitura sem teste (endurecimento), R = ripple pendente, N = não corrigido.

| Id | Sev. | Arquivo | Evidência | Correção | Estado |
| --- | --- | --- | --- | --- | --- |
| 001 | média | `file-mutation/edit-diff.ts` `computeEditsDiff` | A pré-visualização do TUI lia o caminho sem `assertSafeLocalFilePath`: `/dev/zero`, FIFO e arquivos de credencial eram lidos. A `edit` recusa esses caminhos. | Chama `assertSafeLocalFilePath(abs, "write")` antes de ler. | C |
| 002 | média | `computeEditsDiff` | A pré-visualização não decodificava UTF-16 LE com BOM; o texto "não era encontrado", diferente da `edit`. | Usa o novo `encoding/editable-text.ts` (`decodeEditableBuffer`), o mesmo da `edit`. | C |
| 003 | média | `edit.ts` (decodificação) | Arquivo UTF-16 LE com tamanho ímpar perdia o último byte ao gravar. | `decodeEditableBuffer` recusa: "UTF-16 LE file with an odd number of bytes". | C |
| 004 | baixa | `search/ls.ts` | Rejeições antecipadas ("Path not found", não diretório) deixavam o listener de `abort` no sinal. | Listener removido em `finally`. | C |
| 005 | baixa | `tool-result-cap.ts` | Cabeça e cauda cortadas por unidade UTF-16 partiam pares substitutos. | Usa `sliceHead`/`sliceTail` de `truncate.ts` (por code point). | C |
| 006 | alta | `renderers/*` | S01R0-018 corrigiu só o cabeçalho do `find`. Cabeçalhos de grep, ls, read, write, edit, bash, `formatToolCallWithArgs` (também usado pelo MCP) e textos de erro interpolavam texto do modelo cru (OSC 52, CSI, C1). | `sanitizeInline` e `sanitizeMultiline` centrais em `renderers/format.ts`; `normalizeDisplayText` passa a sanitizar; aplicados em todos os cabeçalhos e erros. A cópia local do `find` foi removida. | C |
| 007 | baixa | `search/grep.ts` | O manipulador de eventos do rg confiava no JSON (`null` ou não objeto lançaria). | Tipos `RgEvent`/`RgText` e guarda; `catch` normaliza `unknown`. | H (rg nunca emite; sem teste) |
| 008 | média | `file-mutation/atomic-write.ts` | Duplicata morta de `src/fs/atomic-write.ts` (só o teste `atomic-write-and-spill.test.ts` a importa). A versão viva não tem o fallback de gravação direta em diretório somente leitura; `edit`/`write` em arquivo bind-mounted em dir RO falha com EACCES. | Não removida (precisa de aprovação). Ver ripple 3. | R |
| 009 | média | todo o pacote | Cerca de 150 erros sob strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`) pela lista de 2026-12-02. | Corrigidos por leitura, sem tsc. Escolhas por tipo na seção Tipagem estrita. | H |
| 010 | baixa | `index.ts`, wrapper, `renderers/read.ts` | `any` sem justificativa. | `ToolRenderers` substitui `Pick<ToolDefinition<any, any>,...>` e removeu `args as any`/`result as any`; os `any` restantes têm comentário de uma linha. | H |
| 011 | baixa | `read/file-read-state.ts` | Estado em campo `private`. | `readonly #records` (ADR-0038). | H |
| 012 | média | `edit-diff.ts` (≈ 780 linhas) | Arquivo grande com três responsabilidades. | Dividido: `diff/display-diff.ts` (168), `diff/edit-diff-windows.ts` (132), `encoding/editable-text.ts` (38); `edit-diff.ts` ficou com 490. | H |
| 013 | baixa | `shell/bash-minimizer.ts` | `collapseRepeats` com índices e comparações duplicadas. | Reescrita por execuções (runs); `stripAnsi` vem de `text/ansi.ts`. | H |
| 014 | baixa | `edit-diff.ts` | `computeEditDiff` exportada sem uso. | Removida. | H |

Falsificados ou aceitos: truncamento que parte sequência ANSI na saída do bash é cosmético e só atinge texto para o modelo (o TUI remove ANSI); `Array.isArray` em `validateEditInput` fica porque `execute` é chamável programaticamente; a pré-visualização ignora as opções experimentais `stripLineNumberPrefixes`/`missHint` (flags desligadas); `"error" in preview` sobre `EditDiffResult | EditDiffError` fica porque `EditDiffResult` é exportado em `src/index.ts:396` (união etiquetada quebraria o contrato público); o fallback do grep com cursor não é alcançável (a ferramenta não emite cursor com offset 0), então o comportamento antigo foi preservado.

## TDD

Testes escritos antes da correção; red e green ficam para o orquestrador observar.

| Achado | Teste | Falha esperada sem a correção |
| --- | --- | --- |
| 001 | `tools/read-write-and-edit.test.ts`: "should refuse a device path in the diff preview, as the edit does" | O erro é "Could not find…", não `/Refusing to write device or process path/`. |
| 002 | mesmo arquivo: "should preview an edit of a UTF-16 LE file with a BOM" | Retorna erro; falta `diff` contendo "+2 there". |
| 003 | mesmo arquivo: "should refuse a UTF-16 LE file with an odd byte count and leave it unchanged" | Não rejeita com "odd number of bytes". |
| 004 | `tools/grep-find-and-ls.test.ts`: "should remove its abort listener when it fails early" | `getEventListeners(signal, "abort")` tem tamanho 1 após "Path not found", esperado 0. |
| 005 | `tool-result-cap.test.ts`: "cuts head and tail at code points, never inside a surrogate pair" | Texto `"a"+"😀"×30000+"a"`: `isWellFormed()` falso e `omitted` 20002 em vez de 20004. |
| 006 | `renderers/call-sanitize.test.ts` (`it.each`: grep, ls, read, write, edit, bash) | Os bytes `52;c;QQ==`, `[2J`, `31m` e caracteres de controle aparecem no cabeçalho renderizado. |

Sem teste: 007 (rg não emite `null`), 009 a 014 (tipagem e estrutura; as suítes existentes cobrem; os testes reapontados para os novos módulos são `diff-before-write` e `edit-diff-window`).

## U08-ORQ-002 contra a cópia do coding-agent

Comparação das diferenças comportamentais que `08d-durable-p2.md` lista, contra `file-mutation/edit-diff.ts` desta lane.

| Item P2 | Aqui | Resultado |
| --- | --- | --- |
| 1 casamento fuzzy por edição | `applyEditsToNormalizedContent` resolve cada edição sozinha; só as fuzzy são alargadas a linhas | correto |
| 2 fim de linha preservado | `applyReplacementsToOriginal` (CRLF, LF, CR isolado) | correto |
| 3 oldText só com espaços | `fuzzyOldText.length === 0` lança "not found" | correto |
| 4 contagem de duplicatas | exata e fuzzy contadas separadamente (`exactHits`, `fuzzyHits`) | correto |
| 5 decodificação | UTF-8, UTF-16 LE com BOM; recusa UTF-32, UTF-16 BE, NUL, não UTF-8 | correto; **defeito novo** achado e corrigido: UTF-16 LE de tamanho ímpar (003) |
| 6 a 8 gravação atômica, `replaceAll`/`missHint`, diff por janelas | presentes aqui | superconjunto de P2 |

Mensagem de sobreposição que nomeia só a primeira edição de um grupo fuzzy fundido: falsificada como defeito, pois as edições tocam as mesmas linhas e a mensagem continua verdadeira.

## Estrutura, Tipagem estrita, Testes

Nada foi medido (OWNER RULE): sem tsc, vitest, cobertura ou varredura de estrutura. Contagens acima são por leitura.

Tipagem estrita, escolha por tipo (ADR-0037):

- Espalhamento condicional (`...(v === undefined ? {} : { x: v })`), por serem exportados ou serializados: `EditDiff.firstChangedLine`, `BashToolDetails`, `OutputSnapshot.fullOutputPath`, `ReadPdfOptions`/`ReadPdfResult`, opções de `BashOperations.exec`, de `ReadOperations.createReadStream`, `AtomicWriteOptions` e os campos opcionais da ferramenta no wrapper.
- Alargado com `| undefined`, por serem internos e lidos como ausente: `PdfObj`, `PureTsPages`, `ToolTimerState`, `EditCallRenderComponent`, `WriteCallRenderComponent.cache` e o `details` do renderer de `read`.
- Índices: `entries()`, `at(-1)`, `findIndex` ou acessor que lança. Sem `as`, `!` ou `@ts-ignore` novos.
- `any` restantes, todos com comentário: `index.ts` (`Tool`, `ToolDef`), `tool-definition-wrapper.ts` (`TypeBoxAgentTool`, `ToolDefinition<any,...>`, `AgentTool<any>`, `parameters as any`, o cast do `ctxFactory`), `renderers/read.ts`. `OutputAccumulator` mantém `private` do TS (decisão: sem divisão). Há cerca de 8 `!` antigos em `test/.../bash.test.ts` (não são erros de strict), deixados.

## Mapa de renomeações

Nenhum.

## Achados herdados

Itens de `docs/audits/plano-remediacao-2026-11-27.md` que nomeiam estes caminhos, revalidados por leitura (sem execução).

| Id | Estado herdado | Hoje |
| --- | --- | --- |
| S01R0-018 (`renderers/find.ts:17`) | FIXED | Correção estava incompleta: só o `find`. Irmãos corrigidos agora (U01-TOOLS-006), teste `call-sanitize.test.ts`. |
| S02R1-4 (`generateDiffString` copia linhas cruas) | FIXED | A correção vive em `components/tool-output/diff.ts` (`sanitizeDiffDisplayText`), fora desta lane, e segue presente. `generateDiffString` agora está em `diff/display-diff.ts`. |
| S01G2REC-001 (`renderers/edit.ts:186`) | FIXED | Presente: o `.catch((error: unknown): EditDiffError => …)` da pré-visualização; `edit-malformed-path.test.ts` existe. |
| S01R0-014 (`output-accumulator.ts:64`) | FIXED | Presente: `stream.on("error", …)` e `stream.once("error", onError)` contêm erros do WriteStream. |
| S01R0-009 (`find.ts:279`) | FIXED | Presente: `rawLine.replace(/\r$/, "")` mantém espaços finais. |
| S01-003 (grep e `.env` aninhado) | FIXED | Presente: `GREP_DENY_GLOBS` passado ao rg e `isDeniedMatch` em `search/grep.ts`. |
| S04R0-002 (cópia durable, não desta lane) | n/a | A cópia do coding-agent já conta ocorrências exatas e fuzzy separadas. |

## Ripples fora do escopo

Formato: caminho | texto antigo exato | texto novo exato | motivo. Total: 4.

1. `packages/coding-agent/src/index.ts:396` | `export { type EditDiffResult, generateDiffString, generateUnifiedPatch } from "./core/tools/file-mutation/edit-diff.ts";` | `export type { EditDiffResult } from "./core/tools/file-mutation/edit-diff.ts";` mais `export { generateDiffString, generateUnifiedPatch } from "./core/tools/file-mutation/diff/display-diff.ts";` | os dois símbolos agora vivem em `display-diff.ts`; o re-export em `edit-diff.ts` (marcado `epic-integration`) sai depois.
2. `packages/coding-agent/src/extensions/apply-patch/hunks.ts:8` | `import type { TextReplacement } from "…/file-mutation/edit-diff.ts"` | mesmo import de `…/file-mutation/diff/edit-diff-windows.ts` | `TextReplacement` mudou de arquivo; depois some o `export type` de `edit-diff.ts`.
3. `packages/coding-agent/src/fs/atomic-write.ts` (dono F2-2) | sem fallback de gravação direta em diretório somente leitura | adicionar o fallback que `file-mutation/atomic-write.ts` tem; depois apagar `file-mutation/atomic-write.ts` e reapontar `test/core/tools/atomic-write-and-spill.test.ts` para `src/fs/atomic-write.ts` | duplicata morta e defeito latente (U01-TOOLS-008).
4. Renderers fora desta lane que ainda interpolam texto do modelo cru: `src/extensions/subagent/render/render.ts` e `src/extensions/subagent/transcript/format.ts` | uso direto de `pattern`, `rawPath`, `command` | passar por `sanitizeInline` de `core/tools/renderers/format.ts` | mesma classe do S01R0-018; não verificado se outro Batch os cobre.

## Candidatos a teste de propriedade

- `applyReplacementsToOriginal`: o resultado normalizado para LF é igual às substituições aplicadas ao conteúdo normalizado, para textos com CRLF, LF e CR misturados.
- `collapseRepeats`: idempotente, e remover o marcador de repetição devolve linhas que são subsequência da entrada.
- `sliceHead`/`sliceTail`: `isWellFormed()` para qualquer entrada bem formada e qualquer tamanho.
- `decodeSearchCursor`: nunca lança para entrada arbitrária e faz round trip com o codificador.

## O que não foi feito e por quê

- Nenhum teste, tsc, build, cobertura ou varredura de estrutura foi executado (OWNER RULE). Correções de tipo e as divisões são não verificadas.
- `file-mutation/atomic-write.ts` não foi apagado: precisa de aprovação e do ripple 3.
- `"error" in preview` mantido: união etiquetada quebra o contrato público (`EditDiffResult` exportado).
- A pré-visualização ignora `stripLineNumberPrefixes` e `missHint` (flags desligadas).
- Sem teste para o guarda de `null` do grep e para o fallback com cursor (não alcançáveis).
- Renderers de subagent e de transcript (ripple 4) continuam sem sanitização.
- Os `!` antigos de `bash.test.ts` ficam.
- `sanitizeMultiline` agora também limpa o conteúdo mostrado na pré-visualização do `write`; é mudança de exibição, sem efeito no arquivo gravado.
