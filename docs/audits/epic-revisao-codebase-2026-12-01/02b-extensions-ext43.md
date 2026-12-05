# Relatório de revisão: célula EXT43 (`modes/interactive/{mode-ui,theme,send-now,session-sharing}/**`, `modes/interactive/*`)

- **Célula**: `EXT43` (prefixo `U02-EXT43`)
- **Estado**: concluída pelo orquestrador em 2026-12-05 por varredura dirigida (as lanes de Gemini estavam sem cota)

## Achados

Nenhum achado novo.

## Superfícies verificadas

- `session-sharing/session-share.ts`: o envio ao Radius só ocorre com o provedor `radius` configurado e `NYCODE_RADIUS_GATEWAY` definido (não há gateway padrão); sem esquema, a URL vira `https://`. Um `http://` explícito é escolha do usuário na própria variável (gateway local), não achado. O caminho alternativo é um gist privado via `gh`.
- `session-sharing/bug-report.ts`: consentimento antes, upload recusado no modo offline e sem gateway; a alternativa é exportar um zip.
- `theme/`: cor de tema (inclusive de pacote de terceiros) passa por `parseColor` e a sequência ANSI é montada de valores numéricos (`foregroundAnsi`, `backgroundAnsi`); uma string de tema não chega crua ao terminal. Índice de paleta limitado a 0..255 no schema.

## O que não foi feito e por quê

- Leitura integral dos 68 arquivos (`mode-ui/**`, `send-now/**`, os arquivos diretos de `modes/interactive`): só a varredura dirigida acima.
- Nada rodado: sem mudança de código.
