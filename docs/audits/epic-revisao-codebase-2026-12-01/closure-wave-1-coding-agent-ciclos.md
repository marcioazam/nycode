# Closure wave 1 — ciclos de runtime em packages/coding-agent/src

Lane: quebrar todos os `no-runtime-circular` de `packages/coding-agent/src` (21 no baseline, depcruise
2026-12-05). Técnica: mover declarações para módulo-dono folha, `import type` quando o uso é só de tipo,
inversão por registro nos composition roots. Sem barrels novos, sem dynamic import novo.

## Resultado

**depcruise `no-runtime-circular` em packages/coding-agent/src: 21 → 0** (1743 módulos).
tsc plain: 0 erros no repositório. Testes focados: todos verdes (detalhes abaixo).

## O que foi feito

### (A) Megaciclo virtual-modules ⇄ index (17 dos 21 erros)

A aresta `virtual-modules.ts → index.ts` era inerente: o loader entrega o namespace público
`@nycode/coding-agent` às extensões, e os módulos da API pública usam o loader. index.ts não pode
referenciar o próprio namespace sem auto-import (que depcruise marca como ciclo), portanto a inversão
é por registro (push) a partir dos composition roots:

- `core/extensions/module-loading/virtual-modules.ts`: removido o import de `index.ts`; a chave
  `@nycode/coding-agent` sai do objeto estático; nova função `registerCodingAgentVirtualModule(ns)`.
  jiti lê `VIRTUAL_MODULES` só quando uma extensão faz require do especificador — sempre depois do
  registro (verificado no código do jiti: lookup por `in` em cada require, não na criação).
- `cli/run.ts` e `rpc-entry.ts` (os únicos entry points de processo; ambos fora do grafo de index.ts —
  nada no grafo os importa): importam o namespace de `index.ts` e registram na avaliação do módulo,
  antes de qualquer carga de extensão. `cli/run.ts` (e não `cli.ts`) preserva a otimização do
  supervisor, que não paga o grafo inteiro da CLI.
- `test/core/extensions/discovery.test.ts`: registra explicitamente (o teste carrega extensões pelo
  loader sem passar pelos entries).

Cobertura: binário compilado, CLI dist, CLI de fonte e rpc passam pelos entries; runtime dist de
biblioteca não usa virtualModules (usa aliases); testes verdes. Lacuna residual aceita: consumidor de
biblioteca rodando a partir de um checkout de fonte (node strip-types) sem passar pelos entries —
nicho sem suporte declarado; a extensão que importar `@nycode/coding-agent` falha em resolvê-lo
(falha alta e óbvia, não corrupção silenciosa). Uma tentativa de cobrir essa lacuna com setupFiles
global do vitest foi revertida: o preload ansioso do grafo inteiro quebrava 144 testes sensíveis à
ordem de avaliação de módulos (mocks de init). Sem o setup, 1235/1235 verdes em
modes/entry-points/cli/clipboard.

### (B) codemode (3 erros)

`execute.ts`/`execute/*` importavam valores de `tool.ts`, que importa `execute.lazy.ts` (dynamic,
conta no grafo). Movidos para módulos-dono folha:

- `execute/store.ts` (dono do contrato da store): recebe `CODEMODE_STORE_ENTRY_TYPE` e
  `CodemodeStoreEntryData`.
- `execute/declarations.ts` (novo): `CODEMODE_TOOL_NAME`, `CODEMODE_DOCS_PATH`,
  `CodemodeToolDescriptor`, `toCodemodeDeclaration`, `getCodemodeCallableTools` — o que o executor e
  a definição da tool precisam compartilhar. (`execute/` fica com 6 arquivos, dentro do limite de 7.)
- Importadores repontados: `tool.ts`, `execute.ts`, `execute/model-globals.ts`,
  `mcp/session/tool-registry.ts`, `src/index.ts` (tipos), e os testes
  `execute-hardening.test.ts` e `options-store-and-models.test.ts`. Usos só de tipo viraram
  `import type`.

### (C) triângulo agent-session (1 erro restante depois de A)

`agent-session-services.ts` importava `createAgentSession` de `sdk.ts` apenas para o açúcar
`createAgentSessionFromServices`. Movidos a função e sua interface `CreateAgentSessionFromServicesOptions`
para `sdk.ts` (a casa do `createAgentSession`). services deixa de importar sdk; a direção vira
sdk → runtime → services, acíclica. Re-export em runtime.ts podado; importadores diretos repontados
(`main.ts`, `acp-mode.ts`, `core/index.ts` e 13 arquivos de teste). Contrato público intacto: os
símbolos continuam exportados pela raiz do pacote.

## Verificação

- depcruise packages/coding-agent/src: **0 violações** (antes: 21).
- `tsc --noEmit` raiz: 0 erros.
- strict flags (exactOptionalPropertyTypes etc.) nos meus arquivos: 15 erros em
  `agent-session-runtime.ts` — todos em código não tocado por mim (meu diff lá é só o re-export);
  débito pré-existente da lane de review, não introduzido aqui. Demais arquivos meus: 0.
- biome check --write: limpo em todos os arquivos tocados.
- Testes focados (clean-env, vitest): test/extensions/codemode + test/suite/codemode (70/70),
  test/core/agent-session + test/suite/agent-session (297 pass, 26 skip, 0 fail),
  6 arquivos de regressão editados (14/14), test/core/extensions + regressions/extensions (186/186),
  test/modes + entry-points + cli + clipboard (1235 pass, 0 fail), test/core/resources + test/examples
  (564/564), test/extensions inteiro (4266 pass), test/suite/mcp + regressions/tools (132 pass).

## Riscos / notas

- biome --write da primeira passada rodou também sobre arquivos de outras lanes já modificados no
  worktree (grep.ts, memory/index.ts, external-editor.ts etc.) — só formatação, config do repo.
- Lacuna de cobertura do registro documentada acima (biblioteca a partir de checkout de fonte).
- A suite completa fica para a verificação final do orquestrador; nenhum teste foi enfraquecido —
  o único teste editado em conteúdo foi discovery.test.ts (registro explícito, infraestrutura de
  teste refletindo a realidade de produção).

## Diário

- 2026-12-05 início: baseline depcruise = 21 erros `no-runtime-circular` em packages/coding-agent/src
  (1742 módulos). Três famílias: (A) megaciclo `virtual-modules.ts → index.ts → … → loader.ts →
  virtual-modules.ts` (~17 erros), (B) codemode `execute.ts ⇄ tool.ts/execute.lazy.ts` (3 erros),
  (C) triângulo `agent-session-services ⇄ sdk ⇄ agent-session-runtime` (~3 erros, parcialmente
  sobreposto ao megaciclo).
- Análise de (A): a aresta virtual-modules→index é inerente ao design (o loader precisa entregar o
  namespace público `@nycode/coding-agent` às extensões; os módulos da API pública usam o loader).
  index.ts não pode referenciar o próprio namespace sem auto-import (que depcruise marca como ciclo).
  Inversão escolhida: registro nos composition roots (`cli/run.ts`, `rpc-entry.ts`) — módulos fora do
  grafo de index.ts — que importam o namespace e o registram em virtual-modules antes de qualquer
  carga de extensão.
- Fim: 21 → 0. Megaciclo morto por inversão de registro; codemode por movimentação de declarações
  para folhas; triângulo por mover o açúcar `createAgentSessionFromServices` para sdk.ts.
  Interlúdio: setupFiles global do vitest tentou cobrir a lacuna de testes, quebrou 144 testes por
  interferência de ordem de init, revertido; cobertura final por registro explícito no único teste
  que carrega extensões com `@nycode/coding-agent` fora dos entries (discovery.test.ts).
