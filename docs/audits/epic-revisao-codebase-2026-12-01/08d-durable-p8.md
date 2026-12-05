# P8 do durable: exemplos (`test/examples`) (2026-12-03)

Feita por um fork da sessão principal (depois da P1b) enquanto a conta das lanes estava em 429. Caminhos próprios:
`packages/durable/test/examples/**` (48 arquivos, 4.879 linhas, 8 subdiretórios). Nada executado (regra do dono): leitura,
`rg`, scripts estáticos e `biome check --write`.

## Inventário e estrutura

Todos os 48 arquivos lidos por inteiro. Maior arquivo: `subagents-and-child-tasks/22-subagent-background.ts` (368).
Diretórios com 3 a 7 arquivos diretos; nenhum acima dos limites. Os exemplos são scripts avulsos ("Run from
packages/durable: node ... <caminho>"); nenhum teste os executa, e `test/spec-usage.test.ts` só compila os exemplos do
`docs/spec.md`.

Conferido por script (`/tmp/epic-examples-refs.py`): o caminho do cabeçalho de cada arquivo é o próprio caminho depois
das mudanças de layout da fase 1, e toda citação `NN-nome.ts` entre exemplos aponta para um arquivo existente (0
problemas em 48 arquivos). Nenhum doc fora de `docs/audits/` cita um caminho velho de exemplo do durable.

## Achados

| Id | Severidade | Arquivo:linha | Evidência | Correção | Estado |
|---|---|---|---|---|---|
| U08-P8-001 | média | 8 exemplos (`25-coding-agent`, `29-tool-override`, `30-reload-and-restart`, `40-tool-waits-for-webhook`, `41-tool-polls`, `42-parallel-children`, `43-subagent-waits`, `44-approval-gate`) | `page.items.find((entry) => ToolResultEntry.is(entry))?.model?.[0] as ToolResultMessage`: o cast esconde o caso `undefined` (nenhum resultado escrito) e ensina, na documentação que o usuário copia, a ler mensagens por cast; `ToolResultEntry.is` só tipa `data` | estreitar por `result?.role !== "toolResult"` com erro explícito; imports `ToolResultMessage` que sobraram sem uso removidos | corrigido |
| U08-P8-002 | baixa | `17-print.ts:55`, `21-subagent-foreground.ts:37,110`, `22-subagent-background.ts:105`, `27-reviewer.ts:108`, `43-subagent-waits.ts:61`, `47-fit-images.ts:100,105`, `16-coding-tools.ts:87` | casts para `AssistantMessage`, `UserMessage` e `ToolResultMessage` (alguns logo depois de testar `role`, onde nem eram necessários) | estreitamento por `role`, com erro explícito onde o valor pode faltar | corrigido |
| U08-P8-003 | baixa | `run-hooks/32-tests-after-edits.ts:134` | `(entry.data as { output: string }).output` | uma entrada tipada da aplicação, `defineEntry<{ passed: boolean; output: string }>("app.tests")`, escrita com `kind: TestsEntry.kind` e lida com `TestsEntry.is(entry)` (o que o próprio pacote ensina em `07-harness-conversations.ts`) | corrigido |
| U08-P8-004 | baixa | `coding-agents/16-coding-tools.ts:45` | `(call.arguments as BashToolInput).command` com o parâmetro declarado `arguments: unknown`; os hooks recebem `Record<string, unknown>` | parâmetro tipado como os hooks entregam; `String(call.arguments.command)` | corrigido |
| U08-P8-005 | baixa | `on-the-store/37-harness-registry.ts:53` | `(error as Error).message` num `catch` | `error instanceof Error ? error.message : String(error)` | corrigido |
| U08-P8-006 | baixa | `session-and-tasks/08-context.ts:62` | `message.content as string`: o conteúdo de usuário pode ser texto ou lista de partes | `typeof ... === "string" ? ... : JSON.stringify(...)` | corrigido |
| U08-P8-007 | baixa | `session-and-tasks/11-tasks.ts:35`, `run-hooks/24-compaction.ts:89` | `payments.get(key)!` logo depois de garantir a chave; `placement!` e `(...)!` onde a compactação pode não ter terminado | reestruturado sem `!`; erro explícito quando falta o valor | corrigido |
| U08-P8-008 | baixa | `chat-and-clients/19-inbox.ts:14`, `run-hooks/24-compaction.ts:81`, `run-hooks/34-submit-in-commit.ts:35` | `let release!: () => void` com uma `Promise` montada à mão, enquanto `04-watches.ts` já usa `Promise.withResolvers` | `Promise.withResolvers<void>()` | corrigido |
| U08-P8-009 | baixa | `harness-configuration/14-system-prompt.ts:26` | "Pico stores no prompt state": nome antigo do pacote | "Durable stores no prompt state" | corrigido |
| U08-P8-010 | baixa | `on-the-store/35-durable-on-the-store.ts:59` | prefixo temporário `chord-example-26-`, de quando o exemplo tinha outro número e outro pacote | `durable-example-35-` | corrigido |

Mantidos com motivo: os três `value.docs["nycode.live"] as LiveState` (`20-late-join.ts`, `21-subagent-foreground.ts`):
`ConversationView.docs` é `Record<string, JsonObject>` e não há acessor tipado (criar um seria API pública nova);
`slot.details as {...}` e `part.arguments as Record<...>` leem JSON de forma livre num exemplo de UI; `999_999 as TaskId`
e `{ text: 42 } as never` são valores propositalmente inválidos; os `!` restantes (`getTask(...)!`, índices de
tabelas, `expected.get(match)!`) não são erros das flags estritas e deixam o exemplo legível.

## TDD

Nenhum achado muda comportamento de produção; os exemplos não são executados por teste. Eles entram no type-check do
`npm run check` (`tsconfig.json` inclui `packages/*/test/**/*`), que é a verificação final destas mudanças.

## Ripples fora do escopo

1. `packages/durable/src/storage/sqlite/storage.ts:118` ("the Pico storage contract") e os `describe` "Pico
   JsonlStorage ..." (`test/storage/jsonl/reclamation-and-validation.test.ts:25`,
   `publication-and-failures.test.ts:31`) e "Pico SqliteStorage" (`test/storage/sqlite/storage/persistence-and-recovery.test.ts:35`)
   | "Pico" | "Durable" | nome antigo do pacote; donos: P6a e P6b.

## Linhas de CHANGELOG

Nenhuma (exemplos).

## O que não foi feito e por quê

- Nada executado; o type-check dos exemplos fica para o `npm run check` final.
- Sem teste que rode os exemplos: é uma lacuna de verificação, não um defeito de código; um runner que execute os
  exemplos com o faux provider seria trabalho novo (decisão do dono).

## Diário

- 07:20Z: todos os 48 arquivos lidos; U08-P8-001 a 010 corrigidos; `biome check --write` limpo; `check-named-imports.py`
  sem faltas; relatório fechado.
