# Relatório de revisão: célula EXT48 (`test/suite/{agent-session,mcp,models,codemode,tools,modes,session-store,prefix-cache}/**`, `test/suite/*`)

- **Célula**: `EXT48` (prefixo `U02-EXT48`)
- **Estado**: concluída pelo orquestrador em 2026-12-05 (varredura dirigida mais a correção estrutural)

## Achados

| ID | Sev. | Arquivo | Achado | Correção |
| --- | --- | --- | --- | --- |
| U02-EXT48-001 | média | `agent-session/agent-session-prompt.test.ts` (819 linhas) | acima do limite de 800 linhas por arquivo (a violação que a partição já listava) | o bloco "runs started by a custom message" (issues #10267, #5581; 4 testes) foi para `agent-session/agent-session-custom-message-run.test.ts` (173 linhas); o original fica com 661. O diretório passa a 7 arquivos de código, no limite |
| U02-EXT48-002 | baixa | `codemode/agent-session-codemode/options-store-and-models.test.ts:151` | `expect(elapsed).toBeLessThan(5000)` mede tempo de parede (prova a regressão quadrática #10678, cerca de 10 s antes) | registrado; a margem de 2x sobre o caso ruim é larga e não há falha dele nos logs |

## Testes

Orquestrador, 2026-12-05: os dois arquivos juntos, 24 passed (os mesmos 24 testes de antes, nenhum alterado); Biome limpo.

## Superfícies verificadas

- Nenhum `.only`, `.skip` incondicional ou `todo` em `test/suite`; os `skipIf` e `runIf` são de plataforma.
- Os testes da suíte usam o `harness.ts` com o provedor faux, sem chave nem rede.

## O que não foi feito e por quê

- Leitura integral dos 43 arquivos.
