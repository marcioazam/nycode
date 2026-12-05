# Relatório da lane CH07 (`packages/chord`: exemplos 01-34, 36, 43, 53, 56, 59-72)

Célula: `CH07`
Prefixo de achados: `U07-CH07`
Caminhos próprios (`packages/chord/test/examples/`): `01-07-objects-and-state/**`, `08-14-remote-objects/**`, `15-21-limits-jobs-and-tables/**`, `22-28-migrations-and-keyed-members/**`, `29-34-host-lifecycle/**`, `36-plugin-failures/**`, `43-rollout/**`, `53-app/**`, `56-web/**`, `59-chat/**`, `60-session-sync/**`, `61-tutorial/**`, `62-telemetry/**`, `63-68-answers-files-and-events/**`, `69-72-queries-and-admission/**`

## Diário

- `2026-12-04`: Início da lane. Inventário: 161 arquivos, 10 212 linhas; nenhum arquivo acima de 800 linhas. Sem relatório anterior em disco; `git status` limpo nos caminhos próprios.
- `2026-12-04`: Lidos na íntegra todos os arquivos TypeScript de `01-07` (7), `08-14` (7), `15-21` (7), `22-28` (5), `29-34` (6), `36` (main + 13 arquivos de plugins), `43` (main, worker + 5 de plugin), `53` (11), `56` (13), `59` (14), `60` (4), `62` (8), `63-68` (7), `69-72` (4), mais `61-tutorial` inteiro (`main.ts`, `start.ts`, `worker.ts`, `trace.ts`, `screenshots.ts`, `tutorial.test.ts`, `package.json`, `src/**` — 9 arquivos, `plugins/lists/**` — inclusive `worker.test.ts` e css, `plugins/traces/**` — inclusive `clock.test.ts`, `plugins/french/**`, `later/harbor/**`, `plugins/login.server.ts`) e os `package.json`/css de fixture de todos os exemplos. Confirmada a corrida de numeração em `60-session-sync/session.ts` (`say` lia `count` fora da transação); teste de regressão escrito antes da correção (TDD) e correção aplicada movendo a leitura para dentro de `self.tx` com `tx.page`, o mesmo padrão de `59-chat/plugins/chat/worker.ts`. Biome limpo nos dois arquivos tocados.

## Inventário

161 arquivos (lista completa com linhas em `/tmp/ch07-inv.txt`, reproduzível com `find <dirs> | xargs wc -l`). Todos lidos: sim. Arquivos com achados:

| Arquivo | Linhas | Achados |
|---------|-------:|---------|
| `packages/chord/test/examples/60-session-sync/session.ts` | 83 | `U07-CH07-001` |

Demais 160 arquivos: lidos, sem achado confirmado. Destaques da revisão sem achado: os `@ts-expect-error` (9 ocorrências) são todos didáticos, com comentário de motivo, demonstrando a recusa de chamadas fora do contrato; os `package.json` de fixture são mínimos e consistentes; os blocos do livro (`docs/tutorial/book.md`) são verificados contra os arquivos pelo próprio `tutorial.test.ts`.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|----|-----------|---------------|-----------|----------|--------|
| `U07-CH07-001` | medium | `test/examples/60-session-sync/session.ts:44` | `say` numerava a mensagem com `messages.count(all, ctx)` **fora** da transação e gravava com `tx.put` dentro: duas chamadas concorrentes leem o mesmo count, geram o mesmo `n` e um `put` sobrescreve o outro (chave primária `n`), perdendo mensagem. O exemplo 59-chat faz certo (lê dentro do tx, com comentário "the store's transactions run one after another"). Código de referência para usuários: ensinava o padrão errado. | Leitura movida para dentro de `self.tx` com `tx.page(messages, newest, 1)` (nova query `newest` desc), mesmo padrão do chat; comentário explicando por que a leitura fica dentro. Teste de regressão `session.test.ts` (10 `say` concorrentes, espera 10 linhas no transcript). | corrigido |

### Classe decidida: `!` e casts `as Error`/`as T` nos exemplos (~43 `!` de índice/invariante, ~20 casts)

Revisados um a um. Veredito: **falsificado como achado** — não é violação do chord-v2 no contexto destes arquivos. Os exemplos são texto de referência narrado: cada `!` (`workers[0]!`, `messages[0]!.id`, `spans[0]!.name`, `.exec(html)![1]!`) está sob uma guarda de comprimento ou de fluxo que a própria prosa do exemplo acabou de estabelecer (a regra do chord-v2 pede que o leitor entenda o invariante, e aqui a narrativa é o invariante); os casts `(error as Error)` em `.catch` são o invariante decidido de que rejeições Chord são `Error`; `as never` (22-migrations.ts) e `as unknown as` (34-versions.ts, 13-relay.ts IPC/WebSocket) já trazem comentário de justificativa no código. Adicionar 40+ comentários redundantes dentro de template literals e expressões degradaria o texto didático sem ganho. Registrado aqui como decisão da lane; se o orquestrador decidir o contrário, a aplicação é mecânica.

Outros pontos verificados e falsificados:
- `13-relay.ts:77` `resolve(message as Start)`: mensagem IPC pai→filho dentro do próprio processo da aplicação, formato decidido, com comentário; não é fronteira externa.
- `59-chat/plugins/chat/server.ts` rota `/files/:channel/:id`: qualquer usuário autenticado lê anexos de qualquer canal — é o próprio modelo do exemplo (`authorize: principal.kind === "user"` em `start.ts`: todo usuário entra em todo canal); não viola a regra do exemplo.
- `61-tutorial/plugins/lists/web.ts` `.catch(() => {})` na rejeição de `add`: a recusa é registrada no trace da página (comentado no código); decisão deliberada do exemplo, erro não engolido silenciosamente (vai para a telemetria).
- `67-events.ts`/`68-shared-holds.ts` terminam com `process.exit(0)` sem fechar os hosts cliente: atalho de exemplo para não depender do encerramento de timers de emissão; os hosts são efêmeros e o processo morre. Aceito como shortcut de exemplo.
- Numeração 22-28 sem exemplos 26/27: fatiamento por slices, sem obrigação de sequência contígua; nenhum índice os referencia.

## TDD

- Bug `U07-CH07-001`: teste `test/examples/60-session-sync/session.test.ts`, caso "keeps every message of concurrent calls" — 10 `say` em `Promise.all`, `expect(transcript).toHaveLength(10)`. Sem a correção, os 10 `count` resolvem antes dos commits serializados (todos leem o mesmo valor) e os `put` colidem na chave `n`: o transcript tem menos de 10 linhas e a asserção falha. Sob OWNER RULE a lane não executa: o orquestrador observa red (com a correção revertida) e green na verificação final.

## Estrutura

- Antes: 0 violações nos caminhos próprios — máx. 361 linhas (`61-tutorial/main.ts`); diretórios com mais arquivos são os de plugins, organizados em subdiretórios de um plugin cada (máx. 7 arquivos de código diretos por diretório).
- Depois: idem; `session.test.ts` (+42 linhas) não muda os limites.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Sob OWNER RULE: sem execução de `tsc` pela lane. Análise manual: a correção usa apenas API tipada existente (`tx.page` com `Query<C, K>`, mesmo uso de `59-chat`); o teste usa símbolos exportados existentes. Contagem antes/depois fica para a verificação do orquestrador.

## Testes

Sob OWNER RULE: nenhuma execução pela lane. Baseline do pacote: última verificação do orquestrador em `progresso.md`. Nota para a verificação: os exemplos que sobem processos Node (`13-relay.ts`, `43`, `53`, `56`, `59`, `61`, `62`) ou empacotam com esbuild precisam de `npm run build` prévio (`dist/` dos pacotes do workspace); `61-tutorial/tutorial.test.ts` precisa ainda de Chromium para a parte de screenshots (skip automático sem `CHROMIUM`) e de Node 26 para a parte de terminal (`TUI_NODE`). `session.test.ts` novo roda só com memória (SQLite `:memory:`), sem `dist/`.

## Achados herdados

`grep` de `examples` em `docs/audits/plano-remediacao-2026-11-27.md`: todas as ocorrências são de `packages/coding-agent/examples`, nenhuma de `packages/chord/test/examples`. Zero achados herdados para esta célula.

## Linhas de CHANGELOG

Nenhuma: a correção é em código de exemplo/teste, sem comportamento visível de pacote publicado (não entra em `### Fixed` de usuário). Se o orquestrador preferir registrar: "Fixed the session sync example numbering messages outside its transaction (`test/examples/60-session-sync`)".

## Ripples fora do escopo

Nenhum.

## Candidatos a teste de propriedade

Nenhum: os exemplos não contêm parser/sanitizer/serializer próprio (os codecs usados são do `src`, fora da célula). Verificado: `fast-check` não é dependência de `packages/chord` hoje.

## O que não foi feito e por quê

- Execução de testes, tsc e structure scan: proibidos pela OWNER RULE; ficam para a verificação final do orquestrador (comandos do contrato de lane).
- Os exemplos numerados 77-99 (`77-ticks.ts` etc., arquivos soltos em `test/examples/`) não pertencem a esta célula (não constam da partição CH07); ficaram fora por fronteira de lane.
