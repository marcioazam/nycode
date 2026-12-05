# L05B: layout de packages/coding-agent/test/suite e test/session-manager (fase 1)

## Diário

- Passo 1 (inventário, plano, mapas): concluído. Mapas em `layout-maps/L05B-{suite,regressions-a,regressions-b,session-manager}.tsv` validados com `--dry-run`.
- Baseline: `vitest --run test/suite test/session-manager` em /tmp/l05b/baseline.txt (lista de arquivos coletados antes: /tmp/l05b/list-before.txt, 139 arquivos).
- Próximo passo: aplicar os lotes na ordem suite, session-manager, regressions-a, regressions-b; tsc filtrado após cada lote.

## Árvore alvo

Raiz `packages/coding-agent/test/` (só os caminhos da lane):
- `suite/`: harness.ts (caminho fixo, importado por todos) e README.md.
- `suite/agent-session/`: AgentSession (limites, runtime, prompt, fila, experimental, mídia).
- `suite/models/`: modelos virtuais, fallback, extensão de modelo, retry de eventos.
- `suite/session-store/`: estado de sessão, conteúdo de mensagem lax, auditoria end-to-end com store em memória.
- `suite/compaction/`: compaction, overrides de modelo, shake e poda de leituras.
- `suite/mcp/`: MCP, OAuth MCP e o servidor OAuth de teste.
- `suite/codemode/`: codemode e pré-checagem.
- `suite/tools/`: persistência do bash, orquestração, imagens em resultado, timeouts.
- `suite/prefix-cache/`: continuidade do prefixo do request e reload de skills.
- `suite/modes/`: ACP, print mode, retração por Esc.
- `suite/extensions/`: timers e ofuscador de segredos.
- `suite/regressions/<área>/`: regressões por assunto (agent-session, extensions/{loading,runtime-events}, tools/{find,bash,selection,execution}, compaction/{lifecycle,summary}, session-store/{tree-navigation,naming-and-discovery}, provider-retry, models, auth, settings-and-resources, cli, modes/{interactive-rendering,interactive-lifecycle,rpc-and-json}).
- `session-manager/persistence/` (arquivo, carga, gravação, migração, id customizado) e `session-manager/tree/` (contexto, travessia, labels).

Convenção: mantém-se o nome do arquivo (número da issue preservado); só o diretório muda. Os testes já não espelham `src/` um a um (são testes de suíte), por isso o agrupamento é por assunto, usando só os nomes de área do topo de `src/` (compaction, tools, session-store, extensions, modes, cli...).

## Mapa de movimentos e renomeações

Sem renomeações de arquivo. Mapas completos (old<TAB>new, 141 linhas), formato lido pela ferramenta:
- `docs/audits/epic-revisao-codebase-2026-12-01/layout-maps/L05B-suite.tsv` (35)
- `.../L05B-session-manager.tsv` (8)
- `.../L05B-regressions-a.tsv` (44)
- `.../L05B-regressions-b.tsv` (54)
