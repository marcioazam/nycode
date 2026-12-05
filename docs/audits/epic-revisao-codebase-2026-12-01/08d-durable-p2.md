# U08-P2: packages/durable, tool-calls + tools (fase 2)

Lane P2. Prefixo dos achados: U08-P2. Regra do dono: nada roda; testes vermelhos/verdes ficam para o orquestrador.

## Inventário

| Arquivo | Linhas | Lido | Achados |
| --- | ---: | --- | --- |
| src/harness/tool-calls/tool.ts | 1501 → 505 | sim | U08-P2-006, U08-P2-007 |
| src/harness/tool-calls/parks.ts | 60 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/bash.ts | 194 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/edit.ts | 150 → 198 | sim | U08-P2-001..005 |
| src/tools/env.ts | 8 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/index.ts | 40 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/read.ts | 326 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/write.ts | 42 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/file-operations/edit-diff.ts | 493 → 518 | sim | U08-P2-002..004 |
| src/tools/file-operations/file-mutation-queue.ts | 55 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/file-operations/path-utils.ts | 30 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/image-input/image-format.ts | 182 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| src/tools/image-input/image-processor.ts | 92 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| test/harness/tool-calls/** (13 arquivos) | 5 a 703 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |
| test/tools/** (5 arquivos) | 53 a 761 | sim (parcial: testes por amostragem, ver "O que não foi feito") | ver Achados |

## Diário

- 2026-12-03: relatório criado, nada lido ainda. Próximo: ler src/tools, comparar edit-diff com o do coding-agent (U08-ORQ-002), depois tool.ts.

## Achados

(ver as tabelas "Achados" e "TDD" no fim deste relatório)

- 2026-12-03 (2): lidos src/tools/** (edit, write, bash, read, env, index, file-operations/*, image-input/*). Comparado edit-diff.ts com a cópia do coding-agent (diferenças abaixo, a registrar na seção U08-ORQ-002). Strict (lista /tmp/epic-strict.txt de 2026-12-02 22:48): restam em meus caminhos 4 erros em tool.ts (Resumed, ToolExecutionResult, durationMs) e 2 em testes (nested-tools:1050 `text: undefined`, tools:1112 `terminate: undefined`). Próximo: ler tool.ts inteiro, depois testes.

- 2026-12-03 (3): lido tool.ts inteiro (1501 linhas) e parks.ts. Plano de divisão de tool.ts sem ciclo (dependency-cruiser `no-runtime-circular`): task-types.ts (tipos, NestedCallDoc, MADE_NESTED_CALLS, TOOL_TASK_NAME), results.ts, attempt.ts, execution.ts, settlement.ts, tool.ts (ToolTask + fases); `startNestedCall` fica em tool.ts (única que cria `ToolTask`) e entra em `attempt.ts` por parâmetro (`AttemptStart.startNested`). Ferramenta: split-module.py (nenhum teste/tsc rodado).
- Falsificado: `cancel()` não chama `attempt.end()` no caminho de throw sob abort; `runtime.setTimer` é preso à invocação (task-runtime.ts:333, "An ended invocation's timers never fire"), então nada vaza.
- Achados confirmados do `edit` (leitura; testes a escrever em test/tools/edit-fidelity.test.ts): U08-P2-001 arquivo não-UTF-8 é corrompido (readTextFile decodifica sem `fatal`, U+FFFD é gravado de volta); U08-P2-002 finais de linha mistos / CR solto reescritos (detectLineEnding global); U08-P2-003 com uma edição fuzzy, as linhas tocadas por TODAS as edições são normalizadas (NFKC, NBSP, aspas) mesmo as exatas; U08-P2-004 oldText só de espaços, não achado exato, vira texto vazio e insere no índice 0; U08-P2-005 symlink para arquivo especial passa na checagem (lstat) e é lido por fs.readFile.

- 2026-12-03 (4): FEITO edit-diff.ts (portado o casamento por edição + `applyReplacementsToOriginal` do coding-agent; removidos `detectLineEnding`, `restoreLineEndings`, `applyReplacementsPreservingUnchangedLines`, `fuzzyFindText`, `FuzzyMatchResult` e os `export` sem uso externo), edit.ts (leitura por `openBinaryReader` + decodificação `fatal` + recusa de NUL + emenda no texto original), testes novos `test/tools/edit-fidelity.test.ts` (9 testes) e `test/tools/tools-test-support.ts` (ajudantes extraídos de tools.test.ts; `SlowReadExecutionEnv` agora atrasa `openBinaryReader`, pois `edit` não lê mais por `readTextFile`). Falta: dividir tool.ts + correções strict de tool.ts, ler testes de tool-calls e de images/read, relatório final.

## U08-ORQ-002: edit-diff do durable contra o do coding-agent

Fonte: `packages/coding-agent/src/core/tools/file-mutation/edit-diff.ts` (788 linhas) contra `packages/durable/src/tools/file-operations/edit-diff.ts` (493 antes, 518 agora). Nenhum dos dois pacotes depende do outro (`coding-agent/package.json` não lista `@nycode/durable`; durable não lista o coding-agent).

| # | Diferença (antes desta lane) | Evidência | Veredito | Destino |
| --- | --- | --- | --- | --- |
| 1 | Com uma edição fuzzy, durable passava TODAS as edições para o texto normalizado (NFKC, NBSP, aspas): linhas tocadas só por edição exata perdiam seus caracteres | durable `applyEditsToNormalizedContent` (`usedFuzzyMatch ? normalizeForFuzzyMatch(...)`) contra coding-agent `exactMatched`/`fuzzyMatched` separados | cópia do durable errada | corrigido (U08-P2-003), teste "leaves the characters of a line an exact edit touched..." |
| 2 | Finais de linha: durable usava o primeiro final do arquivo para reescrever o arquivo todo, e todo `\r` solto virava `\n` | durable `detectLineEnding`/`restoreLineEndings`; coding-agent `applyReplacementsToOriginal` emenda no original | cópia do durable errada | corrigido (U08-P2-002) |
| 3 | oldText só de espaços não achado exato: durable normalizava para `""` e "achava" no índice 0 (inserção) | durable `fuzzyFindText` sem checagem; coding-agent `if (fuzzyOldText.length === 0) throw notFound` | cópia do durable errada | corrigido (U08-P2-004) |
| 4 | Duplicidade de uma edição exata era medida no texto normalizado quando outra edição era fuzzy (erro espúrio "Found N occurrences") | mesma raiz do 1 | cópia do durable errada | corrigido junto com o 1 |
| 5 | Decodificação: coding-agent recusa NUL, UTF-32, UTF-16 BE e não-UTF-8 (`fatal: true`) e edita UTF-16 LE; durable decodificava sem `fatal` | coding-agent `decodeEditableBuffer` (edit.ts:264) | cópia do durable errada para NUL e não-UTF-8 (corrigido, U08-P2-001); UTF-16 LE é recurso, durable recusa (NUL) | corrigido; UTF-16 LE: não portado |
| 6 | Escrita: coding-agent usa `atomicWriteFile` com identidade do arquivo; durable usa `env.writeFile` | coding-agent edit.ts:396-401 | diferença de ambiente, não do diff | proposta: `ExecutionEnv.writeFileAtomic` (dono: env, lane P7) |
| 7 | `replaceAll`, `missHint`, remoção de prefixos de número de linha, leitura-antes-de-editar | coding-agent edit.ts, edit-diff.ts:237,305 | recursos do coding-agent; durable não os anuncia no esquema | não portados (decisão de produto) |
| 8 | Diff janelado (`generateEditDiff`, `getDiffWindows`) e `computeEditsDiff` (prévia da TUI) | coding-agent edit-diff.ts:632,745 | desempenho e prévia; `generateDiffString` do durable dá a mesma saída | não portados |
| 9 | Mesmo texto nos dois: `normalizeToLF`, `normalizeForFuzzyMatch`, mensagens de erro, `generateUnifiedPatch`, `generateDiffString` (sem janela), `getReplacementLineRange`, verificação de sobreposição | leitura linha a linha | iguais | nenhuma |

Defeito na cópia do coding-agent (ripple, não corrigido por mim): nenhum provado. Observação sem teste: depois de alargar, `assertNonOverlapping` cita só o índice da primeira edição do grupo na mensagem de sobreposição (edit-diff.ts:344-355 e 205-206); a mensagem fica correta mas incompleta.

Dono único proposto: um pacote folha novo (por exemplo `@nycode/edit-text`, sem dependências de runtime além de `diff`) com `normalizeToLF`, `applyEditsToNormalizedContent`, `applyReplacementsToOriginal`, `decodeEditable` e `generateDiffString`/`generateEditDiff`, importado pelos dois. Razão: nenhum pacote pode importar o outro, a regra é pura (texto in, texto out) e o coding-agent tem o superconjunto (replaceAll, missHint, diff janelado), que então sobe como está. A criação do pacote é decisão do orquestrador (arquivos de raiz fora de escopo).

## Achados

| Id | Sev. | Arquivo | Defeito | Estado |
| --- | --- | --- | --- | --- |
| U08-P2-001 | alta | src/tools/edit.ts | `edit` decodificava o arquivo sem `fatal`: um arquivo Latin-1 ou binário voltava gravado com U+FFFD (perda de dados) | corrigido: leitura por `openBinaryReader`, recusa NUL e não-UTF-8 |
| U08-P2-002 | média | src/tools/file-operations/edit-diff.ts | Um único final de linha (o do primeiro `\n`) reescrevia o arquivo todo, e todo `\r` solto virava `\n` | corrigido: `applyReplacementsToOriginal` emenda no original |
| U08-P2-003 | média | idem | Com uma edição fuzzy, as linhas tocadas por edições exatas também eram normalizadas (NBSP, aspas, NFKC); a contagem de duplicatas da edição exata usava o texto normalizado | corrigido: casamento por edição, só as linhas fuzzy são alargadas |
| U08-P2-004 | baixa-média | idem | oldText só de espaços, não achado exato, normalizava para `""` e inseria no índice 0 ("x" virava "Yx") | corrigido: erro "Could not find" |
| U08-P2-005 | baixa | src/tools/edit.ts | Um link simbólico para arquivo especial (`/dev/null`, FIFO) passava no `lstat` e era lido por `readTextFile` | corrigido: `openBinaryReader` recusa o que não é arquivo comum |
| U08-P2-005b | baixa | src/tools/edit.ts | Arquivo que mudava durante a leitura era regravado com a leitura parcial | corrigido: tamanho/mtime antes e depois da leitura, senão erro |
| U08-P2-006 | média (higiene) | src/harness/tool-calls/tool.ts | 1501 linhas (limite 800); 4 erros do flag estrito (`Resumed`, `details`, `durationMs`) | corrigido: dividido em 7 arquivos sem ciclo; erros zerados por propagação do tipo, sem `as`; `!` de `outputValue` removido |
| U08-P2-007 | baixa | src/tools/image-input/image-format.ts | `bytes[offset + 1]!` no laço do JPEG | corrigido: `undefined` devolve `undefined` (sem mudança de comportamento, inalcançável pela guarda do laço) |
| U08-P2-008 | baixa | testes de tool-calls | 2 erros estritos em testes que passam `undefined` de propósito (`text: undefined`, `terminate: undefined`) | corrigido: `withUndefinedKey` (test/harness/tool-calls/undefined-key.ts) define a propriedade com `Object.defineProperty`, sem cast |

Falsificado (nenhum defeito): `cancel()` sem `attempt.end()` no caminho de throw sob abort. O timer é preso à invocação (task-runtime.ts:333, "An ended invocation's timers never fire").

Sem acao, registrado: path normalization (NBSP→espaço, prefixo `@`) idêntica nos dois pacotes; `diagnostics` por chamada sem limite (código de ferramenta é confiável); testes de tempo real (`setTimeout` 20 a 100 ms) em `images.test.ts:459` e `rounds-and-results.test.ts` só ordenam eventos, não dependem do relógio para o resultado.

## TDD

Nada foi executado (regra do dono). O vermelho esperado, com o conserto revertido, e o verde, ficam para o orquestrador.

| Id | Teste (test/tools/edit-fidelity.test.ts) | Falha esperada sem o conserto |
| --- | --- | --- |
| 001 | "refuses a file that is not UTF-8 and leaves its bytes alone" | `rejects.toThrow("Cannot edit non-UTF-8 file...")` falha: a edição resolve e os bytes mudam (0xE9 vira EF BF BD) |
| 001 | "refuses a file with null bytes and leaves its bytes alone" | idem, mensagem "Cannot edit binary file ... null bytes" |
| 002 | "keeps the line ending of every line it does not edit in a file with mixed endings" | esperado `"a\r\nb\nC\r\n"`, recebe todas as linhas com `\r\n` |
| 002 | "keeps a lone CR inside a line..." | esperado `"progress 1\rprogress 2\nKEEP\n"`, recebe `\r` virado `\n` |
| 002 | "keeps the CR line endings of a file without any LF" | esperado `"one\rTWO\rthree\r"`, recebe `\n` |
| 003 | "leaves the characters of a line an exact edit touched..." | esperado NBSP mantido, recebe espaço comum |
| 004 | "does not take text that is only whitespace for a match..." | esperado `/Could not find the exact text/`, o arquivo vira "Yx" |
| 005 | "refuses a link to a device..." | esperado "Error code: invalid.", recebe "Could not find the exact text" |
| 005b | "does not write back a file that changed while it was read" | esperado "It changed while it was read.", a edição resolve e perde "more" |

Sem teste novo (sem mudança de comportamento observável): U08-P2-006 (divisão e tipos), U08-P2-007, U08-P2-008. Os testes existentes de tool-calls cobrem a divisão; `SlowReadExecutionEnv` em tools.test.ts passou a atrasar `openBinaryReader` porque `edit` não lê mais por `readTextFile` (sem isso, a corrida de edições concorrentes deixaria de ser observável).

## Estrutura

| Pasta | Antes | Depois |
| --- | --- | --- |
| src/harness/tool-calls | 2 arquivos (tool.ts 1501) | 7: tool.ts 505, attempt.ts 387, settlement.ts 261, results.ts 209, execution.ts 169, task-types.ts 86, parks.ts 60 |
| src/tools | 6 + 2 subpastas | igual |
| test/tools | 5 | 7 (tools-test-support.ts, edit-fidelity.test.ts novos; tools.test.ts 688) |
| test/harness/tool-calls | 4 + 3 subpastas | 5 + 3 (undefined-key.ts novo) |

Dependências da divisão (sem ciclo, conferido por split-module.py): task-types ← results ← attempt ← settlement ← execution ← tool. `ToolTask` só existe em tool.ts; o iniciador de chamadas aninhadas entra em `attempt.ts` por `AttemptStart.startNested` (em `cancel` é `refused`, pois a API já bloqueia `executeTool`/`createTask`). Mapa de renomeações: nenhuma (os arquivos são novos; tool.ts mantém re-exports).

## Tipagem estrita

Erros antes (lista de 2026-12-02 22:48): 4 em tool.ts, 2 em testes. Depois (por leitura, sem tsc): 0 esperado.

| Tipo | Escolha | Razão |
| --- | --- | --- |
| `AttemptStart` (interno, attempt.ts) | `wake?: WakeReason \| undefined`, `checkpoint?: JsonValue \| undefined` | todo leitor testa `=== undefined`; ausente e `undefined` são o mesmo |
| `appendToolResult` meta (exportado, results.ts) | `durationMs?: number \| undefined` | parâmetro alargado, compatível com quem chama; o corpo já testa `=== undefined` |
| `finalResult` details | propagação condicional `...(details === undefined ? {} : { details })`, tipo `ToolExecutionResult` intacto | `null` é valor válido de details, então o teste é `=== undefined`, não `??` |
| testes | `withUndefinedKey` | o teste existe para o tempo de execução tolerar `undefined` vindo de código JS; o tipo continua proibindo no literal |

Nenhum tipo público exportado foi alargado por esta lane.

## Achados herdados (plano-remediacao-2026-11-27.md)

- `S04R1-1` (read.ts, caminho no sed sem aspas): FIXED `f38e37d18`; revalidado em read.ts:294-298, o caminho é citado com aspas simples.
- `S04R0-002` (edit-diff, duplicata exata medida no texto fuzzy): FIXED `9a0f2de87`; revalidado, e o caso voltaria pela versão antiga de `applyEditsToNormalizedContent` que esta lane substituiu pelo casamento por edição (U08-P2-003).

## Ripples

Importadores de tool.ts que seguem funcionando por re-export (comentário `epic-integration` em tool.ts); cada um é um ripple a mover:

| Arquivo | Importa de tool.ts | Mover para |
| --- | --- | --- |
| packages/durable/src/index.ts:88-95 | `NestedCallDoc`, `NestedCallState`, `ToolTaskCheckpoint`, `ToolTaskInput`, `ToolTaskResult` (e `ToolTask`, que fica) | `./harness/tool-calls/task-types.ts` |
| packages/durable/src/codemode/codemode.ts:56 | `NestedCallDoc`, `ToolTaskInput` | `../harness/tool-calls/task-types.ts` |
| packages/durable/src/harness/model-requests/generation.ts:53 | `appendToolResult`, `harnessError`, `ToolTaskResult` | `../tool-calls/results.ts` e `../tool-calls/task-types.ts` (`ToolTask` fica em tool.ts) |
| packages/durable/test/codemode/checkpoints.test.ts:3 | `NestedCallDoc` | `../../src/harness/tool-calls/task-types.ts` |
| packages/durable/src/harness/documents/live.ts:247 | duplica `const TOOL_TASK_KIND = "nycode.tool"` | importar `TOOL_TASK_NAME` de `../tool-calls/task-types.ts` (cuidado com ciclo: live.ts é importado por tool.ts; verificar com dependency-cruiser) |

Config: nenhuma (as chaves `exports` do pacote não mudam). Docs que citam `tool-calls/tool.ts:LINHA` (apps/p2/docs/changes.md:177, apps/p3/docs/archive/..., apps/p2/docs/p3-reviews/v2-review-astra.md:139) ficam com números de linha defasados: não corrigir (documentos arquivados).

Tipos públicos com `undefined` rejeitado por teste de runtime (proposta, fora das minhas pastas): `ToolControl` (`src/harness/types.ts:195`) e o retorno de `prepareArguments` (types.ts:439) não aceitam `undefined` explícito, embora o tool.ts descarte essas chaves; alargar é decisão do dono de types.ts.

## Docs a corrigir

- docs do durable que descrevam `edit` (leitura por `readTextFile`, "restore line endings" pelo primeiro final): mencionar que `edit` recusa arquivo não-UTF-8 ou com NUL e preserva o final de linha de cada linha. Não localizei doc em `packages/durable/docs` por busca; conferir.

## Linhas de CHANGELOG (packages/durable/CHANGELOG.md, `## [Unreleased]`)

### Fixed

- `edit` refuses files that are not valid UTF-8 or contain null bytes instead of rewriting them with replacement characters, and refuses a link to a device or FIFO.
- `edit` keeps the line endings of the lines it does not change (mixed CRLF/LF files and lone CRs) and the characters of lines no fuzzy match touched.
- `edit` no longer treats whitespace-only `oldText` as a match at the start of the file.
- `edit` fails instead of writing back a file that changed while it was read.

## O que não foi feito

- Nada foi executado: testes, tsc, vitest e coverage ficam para o orquestrador; a divisão de tool.ts e os testes novos não foram verificados.
- Leitura integral dos testes de tool-calls (5358 linhas) e de images/read-differential/read-quoting/tool-args-typebox: apenas amostragem por busca de padrões (`.skip`, `.only`, `any`, `@ts-`, relógio real) e leitura dos trechos que continham erros estritos. Nenhum defeito encontrado nessa amostragem.
- Escrita atômica de `edit`/`write` (o coding-agent usa `atomicWriteFile`): proposta `ExecutionEnv.writeFileAtomic`, dono env (P7).
- Sem limite de tamanho na leitura de `edit` (o coding-agent também não tem; decisão de produto).
- Não portados do coding-agent: UTF-16 LE, `replaceAll`, `missHint`, diff janelado, prefixos de número de linha (U08-ORQ-002, itens 5, 7 e 8).
- Candidato a teste de propriedade (fast-check está instalado na raiz): para `applyReplacementsToOriginal`, "normalizar o resultado para LF é igual a aplicar as substituições ao texto normalizado", sobre textos com `\n`, `\r\n` e `\r` aleatórios. Não escrito.
- Nenhum teste de caracterização da divisão de tool.ts além dos existentes.
- 2026-12-03 (5): FEITO divisão de tool.ts (7 arquivos, sem ciclo), correções estritas (tool.ts, 2 testes via undefined-key.ts), image-format `!`; relatório completo. Pendente: verificação do orquestrador.
