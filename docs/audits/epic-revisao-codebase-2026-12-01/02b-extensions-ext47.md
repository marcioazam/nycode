# Relatório de revisão: célula EXT47 (`test/{scripts,manual-probes,git,config,self-update,syntax-highlight,async,browser,bun,harness,fixtures}/**`)

- **Célula**: `EXT47` (prefixo `U02-EXT47`)
- **Estado**: concluída pelo orquestrador em 2026-12-05 por varredura dirigida dos 51 arquivos (as lanes de Gemini estavam sem cota)

## Achados

| ID | Sev. | Arquivo | Achado | Estado |
| --- | --- | --- | --- | --- |
| U02-EXT47-001 | baixa | `test/syntax-highlight/highlight-limits.test.ts:18` | `expect(performance.now() - start).toBeLessThan(200)` mede tempo de parede: sob carga (`./test.sh` em paralelo) pode falhar sem regressão. A igualdade com a entrada (linha 17) já prova que o limite cortou o realce | registrado; nenhuma falha dele nos logs (`erros-historico-logs-locais.md`). Trocar por um contador de chamadas do realçador mantém a prova sem o relógio; não aplicado para não mexer em asserção sem falha observada |

## Superfícies verificadas

- Nenhum `.only`, `.skip` incondicional ou `todo`; os `skipIf` são de plataforma (Windows) com motivo.
- Nenhum teste lê `HOME` real nem faz rede (`allowNetwork` ausente); `config/agent-dir-isolation.test.ts` prova que o diretório do agente nos testes não é o real.
- `manual-probes/*` são scripts manuais fora do vitest (não terminam em `.test.ts`); `streaming-render-debug.ts` usa `setTimeout` de propósito.
- `git/internal-git-hardening.test.ts` cobre `safe.bareRepository`, `core.fsmonitor`, `core.hooksPath` e o ambiente sem prompt.

## O que não foi feito e por quê

- Leitura integral de cada teste (força das asserções caso a caso).
- Nada rodado: sem mudança de código.
