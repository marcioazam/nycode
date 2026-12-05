# Repo harness SOTA 2026 do Nycode (2026-11-26)

Pedido do dono: "Criar um Repo Harness SOTA 2026" para desenvolver este repositório, fora do núcleo: skills e agents
exclusivos do repo, hooks, plugins e extensões, rules, `PRD.md`, `ADR.md`, pasta `docs/` com desenvolvimento guiado
por docs, `AGENTS.md` global e memória SOTA. Pesquisar na web cada módulo (20 buscas por módulo, usando cada MCP de
busca), auditar primeiro, planejar, executar, revisar tudo e validar; terminar sem bugs, lacunas ou pendências.

Este registro amplia o plano `~/.nycode/agent/plans/2026-11-26-01a219dd.md` (Set SOTA de design de terminal,
`docs/harness/research/terminal-design-sota-2026-11-26.md`): a skill `terminal-design` e os agentes de TUI viram uma
parte deste harness.

## Camadas

O repo já separa três camadas (`decisoes-nucleo-harness-pessoal-2026-11-24.md`): **Núcleo** (o produto,
`packages/*`), **Harness** (extensões e recursos embutidos no binário, `packages/coding-agent/resources` e
`src/extensions`) e **Pessoal** (`~/.nycode/agent`). Este trabalho cria uma quarta: o **harness do repositório**, que só
vale para quem desenvolve o Nycode neste checkout e não é publicado no binário nem depende do `~` do dono.

| peça | onde mora | carregada por |
|:-|:-|:-|
| skills do repo | `.nycode/skills/` | loader de skills (projeto confiável) |
| agents do repo | `.nycode/agents/` | registry de subagentes (`.nycode/agents` vence `.claude/agents`) |
| prompts (slash) | `.nycode/prompts/` | prompt templates |
| extensões | `.nycode/extensions/` | loader de extensões (projeto confiável) |
| hooks | `.claude/settings.json` | extensão `hooks` (formato Claude Code; projeto confiável) |
| rules com escopo por caminho | `.claude/rules/*.md` | extensão `claude-rules` (`paths:`) |
| contexto global | `AGENTS.md` | sempre |
| docs-first, PRD, ADR, memória | `docs/` | lidos sob demanda pelo agente, apontados no `AGENTS.md` |

## Auditoria (2026-11-26, antes de qualquer mudança)

Fatos observados no checkout `main` em `00fed2ae6`:

- A1 `AGENTS.md` (171 linhas, inglês): bom em comandos, convenções e git; falta o mapa do repo (pacotes e apps, o que
  cada um faz), o índice do harness do repo (skills, agents, prompts, hooks, rules), o fluxo docs-first e onde ficam
  PRD, ADR e memória.
- A2 `.nycode/skills/`: 5 skills em arquivo único (`release`, `add-llm-provider`, `github-work`, `interactive-testing`,
  `p2-ui`). Nenhuma cobre: orientação no repo, mudança guiada por docs, ADR, memória, design de terminal, autoria de
  extensão. `p2-ui.md:120` cita caminho de máquina do upstream (`/home/badlogic/...`).
- A3 `.nycode/prompts/`: 7 prompts do upstream. `cl.md:53-54` manda escrever links de changelog para
  `earendil-works/pi`, contra a regra de atribuição do `AGENTS.md` (repo deste fork).
- A4 `.nycode/extensions/`: 4 extensões do upstream. `import-repro.ts:2-3` depende de
  `.github/workflows/issue-analysis.yml`, que não existe neste repo; o exemplo da linha 14 aponta para o upstream.
  Nenhuma extensão é verificada por gate: `tsconfig.json` e `biome.json` não incluem `.nycode/`.
- A5 `.nycode/agents/`: não existe. Todo subagente vem do `~` do dono ou do binário.
- A6 Hooks de projeto: nenhum. `.gitignore:22` ignora `.claude/` inteiro, então hooks (`.claude/settings.json`) e
  rules (`.claude/rules/`) do projeto não podem ser versionados hoje.
- A7 Rules com escopo por caminho: nenhuma (o mecanismo existe na extensão `claude-rules`).
- A8 `docs/`: sem índice na raiz, sem PRD, sem ADR. Decisões estão espalhadas em `docs/harness/*.md` (40 arquivos,
  muitos `pi-*`); `docs/specs/` tem 7 specs numeradas sem índice; `docs/harness/README.md` existe.
- A9 Memória: só a do usuário (`~/.nycode/agent/memory/<projeto>/`), não versionada nem compartilhada; o índice atual
  mistura decisões de benchmark anteriores à migração com as do Nycode atual.
- A10 Gates que valem para o harness do repo: `markdownlint` nos `.md` alterados (`scripts/ci/markdownlint.jsonc`),
  limites de estrutura em `scripts/ci/` e `scripts/harness/` (800 linhas, 7 arquivos de código por pasta), ruff,
  mypy `--strict` e cobertura ≥ 80% por diff para Python sob as raízes do pytest (`scripts/`, `scripts/harness/`),
  shellcheck e `shfmt -i 2` para shell. `skill_lint.py` só olha `packages/coding-agent/resources/skills`.

## Pesquisa (2026-11-26)

Sete lanes `perplexity-scout` (Perplexity primeiro, mais provedores independentes; leitura da fonte primária por
achado). M1 skills: 13 buscas; M2 agentes: 15; M4 extensões: 17; M7 memória: 4 de 8. M3 hooks parou no limite de
turnos; M4, M5 (AGENTS.md e rules) e M6 (PRD, ADR, specs) voltaram truncados em 102 KB e não dá para retomá-los.
Por custo x benefício não foram repetidos: os mecanismos de hooks e rules foram lidos no código, e as duas fontes
decisivas de M5 e M6 foram lidas diretamente (linhas marcadas "leitura direta").

| achado | fonte | provedor |
|:-|:-|:-|
| arquivos de contexto não sobem o acerto e custam mais de 20% por tarefa; visões gerais do repo não ajudam; instruções são seguidas | <https://arxiv.org/abs/2602.11988> (v3, 2026-09-29) | leitura direta; M7 paper_search |
| agentes seguem orientação velha mesmo com a correta disponível, e nenhum corrige o arquivo | <https://arxiv.org/abs/2611.09802> | M7 paper_search |
| skills curadas +16,6 pp; geradas pelo modelo de 8,1 a 11,5 pp abaixo de nenhuma skill; conjuntos grandes rendem menos | <https://arize.com/blog/how-to-write-effective-ai-agent-skills/> (SkillsBench) | M1 octen, keenable |
| skill parecida rouba 1 em 5 execuções; a escolha é só por nome e descrição | <https://arxiv.org/abs/2610.11647> | M1 parallel, paper_search |
| descrição curta com gatilho no início; só o que o modelo não sabe; scripts para o determinístico | <https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices>; <https://cloud.google.com/blog/topics/developers-practitioners/behind-the-scenes-two-months-later-how-we-ship-google-agent-skills-like-products> | M1 exa, keenable, parallel |
| multiagente: um escritor e verificadores; dividir por tipo de trabalho (implementa, testa, revisa) gera custo de coordenação | <https://claude.com/resources/articles/building-multi-agent-systems-when-and-how-to-use-them>; <https://cognition.com/blog/multi-agents-working> | M2 parallel |
| `disallowedTools: edit, write` não impede escrita via bash: somente leitura é lógico | inferência de M2 (lacuna declarada) | M2 |
| extensões e plugins rodam com as permissões do processo; instalar só de fonte confiável, fixado em versão | <https://code.claude.com/docs/en/plugins/security>; <https://opencode.ai/docs/plugins/> | M4 exa, youcom |
| memória de projeto versionada fica num arquivo curto, separado do arquivo sempre carregado, curado por PR | <https://code.claude.com/docs/en/memory>; <https://docs.cline.bot/best-practices/memory-bank>; <https://cursor.com/docs/rules> | M7 perplexity, keenable |
| ADR mínimo: título, contexto e problema, opções, decisão (MADR 4.0.0) | <https://adr.github.io/madr/> | leitura direta |

## Decisões de custo x benefício

- Nenhuma extensão nova: o ganho não aparece na pesquisa e uma extensão roda com as permissões do processo, fora
  de qualquer gate (A4).
- Uma skill nova (`terminal-design`), não oito: as skills `verify-change`, `writing-tests` e `repo-conventions`
  sugeridas por M1 repetiriam o `AGENTS.md`, e skills sobrepostas pioram a escolha.
- Um agente (`tui-design-reviewer`, somente leitura). O `tui-builder` do plano anterior saiu: é divisão por tipo de
  trabalho. Os revisores genéricos já vêm embutidos (`code-reviewer`, `security-reviewer`, `gate-runner`, `plan-reviewer`).
- Um hook (`git_guard`), porque fecha uma lacuna real (A6, ADR-0002). Hooks de formatação e de lembrete não: o
  `npm run check` já formata, e cada hook roda em toda chamada de ferramenta.
- `AGENTS.md` só com gatilhos; o mapa vai para `docs/README.md` e o estilo do Chord para uma rule por caminho
  (ADR-0003). Resultado: 17.122 para 15.493 bytes.
- PRD e ADR curtos; as decisões antigas ficam onde estão e o `ADR.md` só as indexa.
- Memória versionada em `docs/MEMORY.md`, sob demanda, com evidência por entrada e no máximo 100 entradas; a nota
  apagada no PR que a invalida (2611.09802: agentes não corrigem notas velhas sozinhos).
- Correções de resíduo do upstream: `cl.md` linka `marcioazam/Nycode`. `import-repro.ts` fica como está (remover
  funcionalidade pede o dono, `AGENTS.md`); a lacuna está em `docs/MEMORY.md`. O caminho de máquina em `p2-ui.md:120`
  fica: o p2 é protótipo e o caminho só vale na máquina do autor.

## Entregas

| peça | arquivo |
|:-|:-|
| hook de git | `.claude/settings.json`, `scripts/harness/repo/git_guard.py`, `scripts/harness/repo/test_git_guard.py` |
| rule por caminho | `.claude/rules/chord-v2.md` (texto movido do `AGENTS.md` sem mudança) |
| skill | `.nycode/skills/terminal-design.md` |
| agente | `.nycode/agents/tui-design-reviewer.md` |
| docs-first | `docs/README.md`, `docs/PRD.md`, `docs/ADR.md` (ADR-0001 a 0004), `docs/MEMORY.md` |
| contexto global | `AGENTS.md` (seção "Repo Harness and Docs"; Chord vira ponteiro) |
| versionamento | `.gitignore` (`.claude/*` exceto `settings.json` e `rules/`) |
| resíduo | `.nycode/prompts/cl.md` (links e MD031) |

## Validação (2026-11-26, árvore sem commit)

- Nycode 2.0.3 no tmux, neste checkout: `/hooks` lista `PreToolUse Bash → git_guard.py` vindo de
  `.claude/settings.json`, ao lado dos padrões `core-notes`; `!git add -A --dry-run` saiu com "Blocked by hook" e
  exit 1; `!git stash list` passou; `/skills` lista `terminal-design`; `/agents` lista `tui-design-reviewer` de
  `.nycode/agents`; o cabeçalho mostra "Regras: 1 do projeto · por arquivo".
- ruff check e format, `mypy --strict` nos 2 arquivos Python, pytest (8 testes, 70 subtests) com cobertura de 98% em
  `git_guard.py`, parse do `settings.json`, markdownlint nos 11 `.md` alterados, `structure_changed`, `core_scope`,
  `criterio2`, `instruction_budget check`: todos com exit 0.
- `residuo` e `check-refs` falham no checkout principal só por o relatório pente-fino não publicado, arquivo não
  rastreado de outra sessão. Num worktree temporário com o HEAD `00fed2ae6` mais só os arquivos deste trabalho, os
  dois saem com exit 0.
- Testes que usam `process.cwd()` e podem descobrir recursos de projeto: 6 arquivos, 337 testes, todos passaram.
- Não rodado: `./test.sh` completo (nenhum arquivo em `packages/` nem `scripts/*.test.*` mudou) e
  `scripts/ci/run-static.sh` (só enxerga mudanças com commit; os passos dele foram rodados um a um acima).

## Revisão, rodada 1 (`plan-reviewer`)

Veredito `incomplete`, três achados, todos aceitos e corrigidos:

- O hook só reconhecia as grafias canônicas: `git add -Af`, `git add --al`, `git checkout -- ./`, `git clean --for`
  e `git reset --har` passavam. O próprio revisor rodou `git checkout -- ./`, que passou e reverteu os 3 arquivos
  rastreados; ele os restaurou, e o `git diff --stat` e o tamanho do `AGENTS.md` conferem com os de antes. Correção:
  clusters de opções curtas, prefixos de opções longas e pathspecs equivalentes (`./`, `:/`, `:(top)`, `dir/..`);
  também nega `checkout -f`, `switch --discard-changes`, `commit -n` e push forçado (`-f`, `--force*`, `+ref`), que o
  `AGENTS.md` proíbe. Testes: 8, com 61 subtests (17 casos de regressão novos); cobertura de 98%.
- A skill dizia que `a11y.ts` é o único gate de animação e que o spinner braille só aparece no composer. O código
  desmente as duas coisas (`fleet-ui/style/palette.ts:39`, `tui/src/components/loader.ts:11` no card do bash,
  `ui/terminal.ts:15-16`). Agora a skill traz a regra para código novo e lista essas exceções.
- `git add -A --dry-run` era negado sem mudar nada: `add` e `clean` com `-n`/`--dry-run` passam.

Evidência citada pelo revisor: `loadSkills` e `discoverAgents` acham `terminal-design` e `tui-design-reviewer`; o
hook carrega com matcher Bash; o corpo da rule do Chord é idêntico byte a byte ao removido. A verificação dos papers
da pesquisa de design de terminal foi o `claim-verifier` da execução `bg-951bec44` (12 verified).

## Revisão, rodada 2 (`plan-reviewer`)

Veredito `PLAN_REVIEW: complete`, com os três achados da rodada 1 verificados contra o código e dois achados baixos,
corrigidos em seguida:

- Valores de opção na palavra seguinte eram lidos como flags (`git commit -m '-a'` era negado). Agora
  `without_values` descarta os valores das opções curtas e longas que os levam; `-am '-n'` continua negado, porque o
  `-a` é real. Mais 9 casos de teste.
- A lista de exceções do spinner estava incompleta (`BorderedLoader` em `/btw`, bug report e session share). A skill
  agora diz "exceptions include" e dá o `rg` que acha os usuários de `Loader`.

Gate depois das correções, na árvore exata: os demais checks com exit 0 (`check-refs` e `residuo` falham no checkout
principal só pelo arquivo alheio o relatório pente-fino não publicado) (70 subtests, 98% de cobertura);
`residuo` e `check-refs` com exit 0 no worktree limpo; o probe do hook nega `checkout -- ./`, `add -Af`, `reset --har`
e `push --force-with-lease`, e deixa passar `commit -m '-a'`, `add -A --dry-run` e `add <arquivo>`.

## Revisão, rodada 3 (`plan-reviewer`)

Veredito `incomplete`, oito achados, todos corrigidos em seguida:

- (médio) `--no-dry-run` anula o dry-run e passava (`git add -A -n --no-dry-run`). Correção: `dry_run_state` calcula o
  estado em ordem e a última ocorrência vence (`-n` em cluster só em `add` e `clean`; `--dry-run` liga, `--no-dry-run`
  ou prefixo a partir de `--no-d` desliga).
- (médio) `--pathspec-from-file` esconde o pathspec (o arquivo pode conter `.`). Correção: negado, com prefixos a
  partir de `--pathspec-f` (com ou sem `=valor`), em `add`, `checkout`, `restore` e `commit`; a razão manda passar
  caminhos explícitos.
- (médio, achado do orquestrador) `git commit .`, `git commit -- .` e `git commit :/` commitam todas as mudanças
  rastreadas, inclusive de outras sessões. Correção: `commit` entrou na checagem `whole_tree`.
- (baixo) prefixo de opção longa que leva valor: `git commit --mes -a` era negado com `--mes` sendo prefixo de
  `--message` (o `-a` é o texto). Correção: a varredura trata `--x` sem `=` como opção com valor quando é nome de
  `LONG_VALUES` ou prefixo dele com pelo menos 3 caracteres depois de `--`; `LONG_VALUES` ganhou `--fixup`, `--squash`,
  `--cleanup`, `--trailer` (commit), `--chmod` (add), `--conflict` (checkout, switch, restore) e
  `--recurse-submodules` (push).
- (baixo) `--` encerra as opções e não era tratado. Correção: `scan_args` resolve os valores antes de procurar o
  primeiro `--` (que pode ser ele mesmo um valor, como em `git commit -m -- -a`); depois dele toda palavra é pathspec,
  as checagens de flag olham só o que vem antes e `whole_tree` olha os pathspecs dos dois lados.
- (baixo) `git commit --dry-run -a` e `--all` só mostram o que entraria, sem criar commit. Correção: o dry-run ligado
  libera `-a`/`--all` e o pathspec de árvore inteira do `commit` (em `commit`, `-n` é `--no-verify` e continua negado).
- (baixo, texto) o `rg` do bullet Spinner da skill `terminal-design` não achava a exceção do título e varria testes.
  Correção: o `rg` agora limita a `packages/*/src` e avisa que o glifo do título em `terminal.ts` não é um `Loader`.
- (baixo, texto) registro desta rodada: duas frases da seção "Revisão, rodada 2" corrigidas (o que o `rg` acha e por
  que `check-refs` e `residuo` falham no checkout principal).

Gate depois das correções, na árvore exata: ruff format e check, `mypy --strict` nos 2 arquivos e markdownlint nos 2
`.md` com exit 0; pytest com 8 testes e 90 subtests, todos passando, e cobertura de 99% em `git_guard.py` (branch);
probes por JSON dos 21 casos dos achados com o resultado esperado; `git_guard.py` com 282 linhas (limite de 800).

## Revisão, rodada 4 (`plan-reviewer`)

Veredito `incomplete`, dois achados, ambos corrigidos em seguida:

- (médio) `whole_tree` ignorava pathspec absoluto ou que sobe de diretório: `git add $HOME/source/nycode`,
  `git restore $HOME/source/nycode` e `git commit $HOME/source/nycode` passavam, embora cubram a árvore
  toda. Correção: `decide` usa o `cwd` do payload quando é `str` absoluta (senão `os.getcwd()`) e `whole_tree(arg, cwd)`
  resolve o pathspec contra esse diretório só por normalização de string (`os.path.normpath` + `os.path.join`, sem
  `realpath` nem disco), cobrindo a árvore quando o resultado é o próprio `cwd` ou um pai dele; `git -C dir` muda a
  base dos caminhos relativos e ficou fora, com comentário `shortcut:` no código.
- (baixo) `git add -u packages/tui/src/tui/tui.ts` era negado, embora o pathspec limite a atualização àquele arquivo,
  como `git add packages/tui`, que passa. Correção: `-A`/`-u`/`--all`/`--update` só são negados sem pathspec ou quando
  algum pathspec cobre a árvore (`whole_tree`), mantida a exceção de dry-run.

Gate depois das correções, na árvore exata: ruff format e check, `mypy --strict` nos 2 arquivos e markdownlint no
`.md` com exit 0; pytest com 9 testes e 100 subtests, todos passando, e cobertura de 98% (branch) em `git_guard.py`;
probes por JSON dos 25 casos (15 novos ou alterados nesta rodada e 10 antigos) com o resultado esperado.

## Lacunas e achados fora do escopo

- Núcleo: o campo `skills:` dos agentes não procura em `.nycode/skills` (`claude-skills/index.ts:56-81`). O agente do
  repo contorna lendo a skill pelo caminho; a correção é do produto.
- `.nycode/extensions/*.ts` não passa por tipo nem formato (fora do `tsconfig.json` e do `biome.json`).
- As 6 skills de terceiros auditadas (B1, A1-B4) não foram instaladas: falta a aprovação item a item (ADR-0004).
- M5 e M6 sem handback completo; a recomendação se apóia nas fontes lidas diretamente.

## Progresso

- [x] Auditoria
- [x] Pesquisa por módulo (M1-M7)
- [x] Plano (decisões acima)
- [x] Execução
- [x] Gate final
- [x] Revisão (rodada 2: `PLAN_REVIEW: complete`)
