# Relatório de revisão: célula EXT41 (`modes/interactive/components/{session-selectors,settings,tool-output,messages}/**`)

- **Célula**: `EXT41` (prefixo `U02-EXT41`)
- **Estado**: concluída pelo orquestrador em 2026-12-05 por varredura dirigida (as lanes de Gemini estavam sem cota)

## Achados

Nenhum achado novo.

## Superfícies verificadas

- Mensagens (`messages/*`): o texto do modelo, do usuário, dos resumos e das skills passa pelo `Markdown` do `packages/tui`, que sanitiza a fonte (`markdown/source-sanitizer.ts`); o erro do provedor (`assistant-message.ts:248,254`) passa por `sanitizeDisplayLines`. Rótulos e erros de renderer de `custom-entry.ts` e `custom-message.ts` vêm de extensões (código confiável).
- Resultado de ferramenta sem renderer próprio, como as de MCP (`tool-output/tool-execution.ts`): `getTextOutput` (`core/tools/renderers/format.ts:85`) aplica `stripAnsi` e `sanitizeBinaryOutput`; os argumentos saem por `JSON.stringify` (controles escapados); o nome de ferramenta MCP é restrito a `[A-Za-z0-9_]` (`packages/mcp/src/naming.ts:44`).
- `tool-output/bash-execution.ts` e `tool-output/diff.ts` sanitizam a saída.

## O que não foi feito e por quê

- Leitura integral dos 64 arquivos (`session-selectors/**`, `settings/**`): só a varredura dirigida acima.
- Nada rodado: sem mudança de código.
