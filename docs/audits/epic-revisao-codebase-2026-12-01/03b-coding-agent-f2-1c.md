# F2-1c: pendências da F2-1b, feitas pelo orquestrador (2026-12-03)

Feita pelo orquestrador enquanto a conta das lanes estava em 429 (05:29Z a ~08:00Z). Nada executado (regra do dono).

## Achados

| Id | Severidade | Onde | Evidência | Correção |
|---|---|---|---|---|
| U03-F21C-001 | média | `core/compaction/post-compact.ts:194` | `<file path="${rawPath}">`: o caminho vem do argumento de uma chamada de ferramenta do modelo; `"`, `<` ou `>` fecham o atributo ou abrem uma tag no anexo pós-compactação | `escapeXmlAttr(rawPath)` |
| U03-F21C-002 | baixa | `extensions/_shared/shell/command-spans.ts:291` | o mesmo envelope para `@caminho` de comandos, sem escape; a expansão `@` não tinha teste nenhum | `escapeXmlAttr`; testes novos em `test/extensions/_shared/shell/command-spans.test.ts` |
| U03-F21C-003 | baixa | `text/xml-escape.ts` (era `extensions/_shared/util/xml-escape.ts`) | `XML_ATTR_ESCAPES[ch]` é `string \| undefined` com `noUncheckedIndexedAccess`; o escapador servia`cli` e agora `core`, mas morava em`extensions/_shared` | `?? ch`; movido para `text/` (nível baixo, dono único), 3 importadores reescritos pela ferramenta de movimentos (`layout-maps/F2-1c-1.tsv`); teste próprio `test/text/xml-escape.test.ts` |
| U03-F21C-004 | média | `management-http/tools-manager.ts` `runExtractionCommand` | `spawnSync` de `tar`, `unzip` e PowerShell sem timeout: um extrator travado bloqueia a partida | `EXTRACTION_TIMEOUT_MS` (60 s) com `SIGKILL`; a falha por timeout sai como `ETIMEDOUT` pelo caminho de erro que já existia |
| U03-F21C-005 | baixa | `cli/args/help.ts` | a ajuda não dizia que `--mode`, `--export`, `--list-models`, `--worktree` e `--from-pr` aceitam `--flag=valor`, a única forma de passar um valor que a forma separada recusa (começando com `-` ou `@`) | uma frase acima da nota de extensões; o parser não mudou |

Decisão: o conteúdo dentro de `<file>...</file>` não é escapado. Ele precisa chegar ao modelo literal (o modelo edita o arquivo a partir dele); um `</file>` no conteúdo de um arquivo do próprio usuário não é fronteira de confiança nova, porque o modelo já lê o mesmo texto cru pela ferramenta `read`.

## TDD (vermelho esperado sem a correção)

- `microcompact-and-idle.test.ts` "escapes the restored file's path in the path attribute": `expected '...<file path="a"b<c>&d.ts">...' to contain '<file path="a&quot;b&lt;c&gt;&amp;d.ts">'`.
- `command-spans.test.ts` "escapes the reference in the path attribute": idem com `a"b<c>&d.md`.
- `tools-manager.test.ts` (teste da corrida de download): `expected undefined to be greater than 0` para o timeout do `tar`.
- `help.test.ts` "names the flags that accept --flag=value": a ajuda não contém a frase.
- `xml-escape.test.ts` e os outros dois casos de `command-spans.test.ts` caracterizam o comportamento (verdes antes e depois).
