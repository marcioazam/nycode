# Portões de ui (paridade visual com o Nycode pré-migração)

Prova de C-F7-27: o Nycode não tem diferença visual em relação ao Nycode pré-migração. Os scripts só leem o repositório; tudo que
escrevem fica num `mktemp -d`, apagado ao sair. Saem 0 só se todos os checks passam.

Pré-requisitos: `npm ci --ignore-scripts`, `npm run build` (o binário é `packages/coding-agent/dist/bundle/cli.js`),
`@vitest/coverage-v8` (devDependency da raiz), `jq`, `rg`; o e2e também pede `tmux`.

```bash
bash scripts/harness/ui-gates/nycode-ui-final-gate.sh          # portão final (nome histórico de prova)
bash scripts/harness/ui-gates/terminal-sota/gate.sh        # terminal-sota: U1..U4 e tema
bash scripts/harness/ui-gates/terminal-sota/e2e.sh         # nycode real no tmux; 1 chamada de modelo
```

O e2e usa o modelo de `NYCODE_E2E_MODEL` (padrão `anthropic/claude-haiku-5-5`, conta claude) via `--model`. Copia
`auth.json` e `settings.json` de `$NYCODE_E2E_AUTH_DIR` (padrão `~/.nycode/agent`) para o diretório temporário
(umask 077, apagado ao sair, conteúdo nunca impresso). Sem `auth.json`, os passos 4 a 6 (modelo) imprimem SKIP e o
script sai 1: pulo não é verde.

Não aponte `NYCODE_E2E_AUTH_DIR` para o diretório do nycode: o `settings.json` dele lista pacotes do Nycode (`nycode`), que o
Nycode tenta carregar e a sessão cai antes de abrir. Use um diretório só com o `auth.json`.

## Mapa: check antigo → novo

`nycode-ui-final-gate.sh`

| Antigo | Novo / motivo |
| --- | --- |
| 1 ui + cobertura | `vitest --coverage` nos testes de `test/extensions/ui`, cobertura de linhas ≥ 80 em cada arquivo de `src/extensions/ui/` (1b: o mesmo para `transcript-rendering`) |
| 2 patches da tarefa | rewind-tree, todo-collapse e notify-focus são extensões do core: testes de `git-checkpoint`, `todo`, `notify` (a extensão única de avisos, som e notificação) com cobertura ≥ 80 nos arquivos de cada extensão |
| 3 Nycode, todos os testes | `vitest --run test/extensions` (os testes das extensões do pacote; `test/harness` foi dissolvido na árvore espelho em 2026-12) |
| 4 hud | removido: claude-hud é dependência externa do dono; os testes dele migram na F8 (R13/R14) |
| 5 syntax-check, nycode-docs | os dois testes vitest (`syntax-check`, `docs-pointer`) com cobertura ≥ 80; o som agora é testado com `notify` (2) |
| 6 hooks, dispatch | removido: testes python migram na F8 (R10) e rodam no pytest do `run-static.sh` |
| 7 `bash -n` do wrapper | removido: `bin/nycode` foi absorvido pelo core (K01); o 13 roda o binário |
| 8 structure.py | `scripts/ci/lint/structure_changed.py` sobre `src/extensions`, `test/extensions`, `resources`, `test/resources`, `scripts/harness` |
| 9 check-instructions | removido: migra na F8 (R15) |
| 10–12 pilha de patches | removidos: o código agora é fonte (F5/F6); a prova é o próprio git |
| 13 `nycode -p` sem aviso | binário do repo com HOME e agent dir isolados, offline: `--mode rpc` + `get_commands` responde com sucesso e stderr vazio (sem modelo) |
| 14 manifesto inalterado | `tree_digest` igual antes e depois do gate: status NUL-delimitado, diffs binários staged/unstaged e conteúdo dos não rastreados |

`terminal-sota/gate.sh`

| Antigo | Novo / motivo |
| --- | --- |
| 1 ui, 2 dev-commands, 3 sticky | testes vitest de `ui`, `dev-commands`, `sticky-prompt` com cobertura ≥ 80 por arquivo da extensão |
| 4 tema tokyo-night | `loadThemeFromPath` e `validateThemeJson` do core (`modes/interactive/theme`) sobre `src/modes/interactive/theme/tokyo-night.json` (e `mono.json`, que também precisa carregar), mesmo mapeamento de cores (D-37) |
| 5 HUD colors | removido: dependência externa do dono, fora do produto |
| 6 structure.py | `structure_changed.py` (igual ao 8 acima) |
| 7 check-agents, 10 check-instructions | removidos: migram na F8 (R15) |
| 8 nycode_harness_check, 9 harness-audit pytest | removidos: auditoria da instalação do dono |
| 11 RPC get_commands | binário do repo: `copy-code`, `keybindings`, `diff` presentes (a skill de computer-use do dono saiu) |
| 12 `~/.agents/skills` vazio | removido: propriedade da máquina do dono |

`terminal-sota/e2e.sh`: mesmos 8 passos, apontando para o binário do repo, com HOME, agent dir, sessões e repositório
git em `mktemp`.
