# W1: auditoria de nomes (2026-12-01)

Frente W1 da épica de revisão do código. Escopo: os nomes que quem chega encontra primeiro (apps, pacotes, diretórios de
`packages/coding-agent/src`, extensões, diretórios de topo, abreviações). Nenhum código foi alterado nesta frente; este
arquivo é o único escrito. Base: `6fe7959d5`.

Estado: completo (seções 1-8).

Resumo: os três apps não são construídos, testados nem entregues por CI ou release, e nada entregue depende deles; o
p2 ainda custa em todo commit (hook pre-commit), no lockfile, no CodeQL e nos syncs. Recomendação: remover `apps/p2` e
`apps/p2-mac` (decisão do dono, B1) e renomear `apps/p3` para `apps/personal-server` (B2-B3). O binário `nycode` também
não depende de `chord`, `durable` e `env` (2). Em `src/extensions`, 15 diretórios mudam de nome sem tocar contrato (6,
A1); os ids `builtin:` correspondentes são contrato de settings (B4).

## 1. apps/* (p2, p3, p2-mac)

Medições de 2026-12-01 na base `6fe7959d5` (linhas = `git ls-files apps/<x>` filtrado por `.ts/.tsx/.js/.mjs/.cjs/
.swift/.css/.html/.py/.sh`, `xargs cat | wc -l`). "Raio" = arquivos que citam o nome, contados por `/tmp/w1-blast.sh`
(`rg -uu -l`, sem `node_modules`, `dist`, `package-lock.json`), divididos em dentro / outro código / docs / CI / scripts /
configs.

### 1.1 O que cada app é (verificado)

| Dir | Pacote (`package.json`) | O que é | Fonte |
|---|---|---|---|
| `apps/p2` | `p2` 0.0.3, `private`, sem `bin` | Servidor web auto-hospedado de sessões Nycode Durable, montado de plugins Chord (49 em `plugins/`), com UI web e TUI baixada. Protótipo: "It will be gone soon". Nome de produto nos docs: reconstrução do "Nycode Mobile" (o antigo `apps/mobile`) sobre Chord. 1161 arquivos, ~187,5 mil linhas | `apps/p2/README.md:3-9`, `apps/p2/docs/handoff.md:8,16` |
| `apps/p2-mac` | Swift Package (alvo `P2Mac`), sem `package.json` | "spike": app macOS (barra de menu + janelas WKWebView) que acha ou roda o servidor do `apps/p2` (`node --import ./src/source.ts src/hosts/server.ts`). 38 arquivos, ~3,9 mil linhas | `apps/p2-mac/README.md:1-25` |
| `apps/p3` | `@nycode/p3` 0.0.1, `private`, `bin: {p3: dist/p3.js}` | "One Nycode per person": servidor pessoal com um worker por sessão e o comando `p3` (start/server/status/stop/restart/list). Sucessor do p2 sobre Chord v2, ainda sem página (headless). Nome de produto: "Nycode Roam". API de plugins `@nycode/p3/v1`. 229 arquivos, ~35,2 mil linhas | `apps/p3/README.md:1-30`, `apps/p3/docs/README.md:1,39`, `AGENTS.md:141-143`, `docs/README.md:52-53` |

O nome "Nycode Roam" só aparece em `AGENTS.md:141,143`, `docs/README.md:53`, `apps/p3/docs/README.md:1` e no arquivo
`apps/p3/docs/archive/direction-nycode-roam.md` (`rg -c 'Nycode Roam'`). "Nycode Mobile" é o nome do app antigo que o p2
substituiu (`apps/p2/docs/handoff.md:16`), não do p2. Resíduo do fork: o p3 ainda chama cada instância de "Pi" no
plural ("the Pis on this machine", `apps/p3/README.md:14`; `apps/p3/src/nycode.ts:2,49`) e guarda as nomeadas em
`~/.nycode/p3/pis/<name>` (`apps/p3/src/nycode.ts:66`).

### 1.2 Os apps ainda são construídos, testados, entregues ou referenciados?

| Mecanismo | p2 | p2-mac | p3 | Fonte |
|---|---|---|---|---|
| CI (`.github/workflows`) | não: nenhum workflow cita `apps/`; o teste do `ci.yml` itera só `packages/*/` | não | não (só `codeql-config.yml` exclui `apps/p3/docs/archive/**`) | `rg -n -i 'apps\|p2\|p3' .github/workflows` vazio; `.github/workflows/ci.yml:128-135`; `.github/codeql/codeql-config.yml:1-3` |
| Workflows que existiam no upstream | `p2-cloud-bundle.yml` apagado no fork | `p2-mac-nightly.yml` apagado no fork | — | `scripts/fork/all.sh:21`, `docs/fork/2026-11-20-fork-do-pi.md:66` |
| `npm run check` / `tsc` da raiz | fora (`biome.json:40` `!!apps`; `tsconfig.json` inclui só `packages/*`) | fora | fora | `biome.json:40`, `tsconfig.json` `include` |
| `./test.sh` | fora (roda `packages/*` e `scripts/*.test.*`) | fora | fora | `AGENTS.md` (Commands), `docs/README.md:52` |
| Gate do bench (`bench-pr`) | não funcional (`APPS = ("apps/*",)`, D-23) | idem | idem | `bench/classify/affects.py:68,91` |
| Publicação | não (`private`; `publish.yml` só empacota binários do `coding-agent`) | não | não publicado; existe `npm run release:p3:local` (instala localmente) | `.github/workflows/publish.yml:88-106`, `package.json` (`release:p3:local`), `apps/p3/scripts/release-local.ts:1-6` |
| Workspaces npm | sim: `apps/*` em `workspaces`, então `npm ci` instala as deps dele (entram no lockfile, `npm audit`, dependabot) | — (Swift) | sim | `package.json` `workspaces` |
| Hook pre-commit | **sim**: qualquer arquivo staged em `packages/*`, `package.json`, `package-lock.json`, `tsconfig*.json` roda `npm --prefix apps/p2 run check` e bloqueia o commit se falhar | não | não | `scripts/harness/repo/pre-commit.sh:38-63` |
| Outros scripts | `scripts/ci/run-static.sh:92,153` (Python vendorizado), `scripts/check-leaks.sh:19`, `scripts/sync-versions.js:6,32` (sobe a versão dos apps), `scripts/fork/{post,post2,biome}.sh` | `scripts/fork/post.sh:7` | `scripts/fork/{post,biome}.sh`, `scripts/ci/lint/residuo/residuo-allow.txt` | rg |
| Configs | `.gitattributes:30` (LFS do wasm do ghostty), `.gitleaks.toml`, `.gitleaksignore`, `knip.json:127`, `.dependency-cruiser.cjs:181-183` | — | `knip.json:144`, `.dependency-cruiser.cjs:186` | rg |
| Harness e docs | `AGENTS.md` ("Writing p2 plugin code", "Building p2's web UI", Commands), `.nycode/skills/p2-ui.md` | `docs/README.md:52` | `AGENTS.md:141-143`, `docs/README.md:53` | rg |
| Dependência de algo que é entregue | nenhum pacote importa `apps/` (`rg "apps/p[23]/" packages/*/src packages/*/test` vazio) | depende do p2 | nenhum | rg |
| Atividade (`git log --since=2026-11-20`) | 28 commits, quase todos transversais (deps, CodeQL, fork, syncs do upstream `chore(sync)`) | 3 | 16 | `git log -- apps/<x>` |
| Decisões | D-23: "ficam como vieram; fora dos gates novos" (adotada); D4: "fora desta pauta" | idem | idem | `docs/migration/nycode-core/11-decisoes-e-pendencias.md:35`, `docs/harness/decisoes-nucleo-harness-pessoal-2026-11-24.md:54` |

Veredito (fatos): nenhum dos três é construído, testado ou entregue por CI ou release; nada que é entregue depende deles.
O p2 ainda custa em todo commit que toca `packages/*` (hook pre-commit), no lockfile e no `npm audit` (workspace), na
varredura do CodeQL (o `codeql-config.yml` só exclui o arquivo morto do p3) e em cada sync do upstream (os scripts
`scripts/fork/*` o tratam).

Recomendação para o dono (decisão dele, não executada): **remover `apps/p2` e `apps/p2-mac` em vez de renomear ou
revisar**. Motivos: o próprio README declara o p2 descartável e o p3 seu sucessor; o p2-mac só existe para o p2; revisar
~191 mil linhas de um protótipo sem gate é o maior custo da épica; renomeá-los acrescenta regra de caminho a cada sync do
upstream (ver 1.4) sem benefício. A remoção exige, no mesmo PR: tirar `apps/p2` do hook (`pre-commit.sh:38-63`), de
`run-static.sh:92,153`, `check-leaks.sh:19`, `.gitattributes:30`, `.gitleaks*`, `knip.json`, `.dependency-cruiser.cjs`,
`scripts/fork/*.sh`, das seções de p2 do `AGENTS.md`, de `.nycode/skills/p2-ui.md`, do `docs/README.md:52`, do teste
`scripts/sync-versions.test.mjs:58,85` (usa `apps/p2` só como exemplo de app), atualizar o `package-lock.json`, e uma
entrada nova em `docs/ADR.md` que substitua a D-23 para estes dois apps. O `apps/p3` fica (é o sucessor em
desenvolvimento), mas com o mesmo status de fora dos gates; renomeá-lo é decisão do grupo B.

### 1.3 Nomes propostos

| Antigo | Novo | Motivo | Raio (total: dentro/código/docs/CI/scripts/configs) | Contratos tocados |
|---|---|---|---|---|
| `apps/p3` | `apps/personal-server` | diz o que é (um servidor Nycode por pessoa, com o comando que o roda), sem codinome | caminho `apps/p3`: 140 (56/2/77/1/2/2); token `\bp3\b`: 386 (208/24/148/1/3/2) | B: pacote `@nycode/p3`, `bin` `p3`, especificador de plugins `@nycode/p3/v1`, data dir `~/.nycode/p3`, chave de fio `"p3"` em `api/v1/control.ts:37`, env `P3_*`, marcador `.p3-release` |
| pacote `@nycode/p3` | `@nycode/personal-server` | idem | `@nycode/p3`: 73 (70/0/3/0/0/0) | B (especificador de import dos plugins externos) |
| `bin` `p3` | `nycode-server` | comando com o nome do produto e da função | ver token `p3` | B (comando digitado) |
| `~/.nycode/p3/pis/<name>` | `~/.nycode/personal-server/instances/<name>` | "pis" é resíduo do fork (plural de Pi) | `apps/p3/src/nycode.ts:2,49,66`, `src/bin.ts:23` | B (diretório de dados) |
| identificadores "Pis"/"named Pis" no p3 | "instances"/"named instances" | resíduo do fork | dentro do p3 | A (prosa e nomes internos; o caminho em disco é B) |
| `apps/p2` (se o dono não remover) | `apps/durable-web` | servidor web de sessões Durable; "p2" não diz nada | caminho: 299 (37/13/239/0/8/2); token `\bp2\b`: 1167 (778/73/302/0/12/2) | B: pacote `p2`, data dir `~/.nycode/p2`, env `P2_*` (62 arquivos citam `P2_DATA_DIR`; 20+ variáveis), mensagem `p2: sign-in token`, alias `@p2/app/v1` |
| `apps/p2-mac` (se ficar) | `apps/durable-web-macos` (alvo Swift `P2Mac` -> `DurableWebMac`) | cliente macOS do item acima | caminho: 37 (1/1/33/0/2/0) | B: bundle id `com.earendil.nycode` (`residuo-allow.txt:52`), data dir `~/.nycode/p2-mac/*` |

Observação sobre o raio do token `p2`/`p3`: `\bp2\b` também casa variáveis `p2` em testes e textos não relacionados
(ex.: `packages/*`); o número é teto, não contagem exata. A contagem por caminho (`apps/p2\b`) é exata.

### 1.4 Custo de renomear caminhos herdados do upstream

Os três apps vieram do upstream `earendil-works/pi` e continuam recebendo syncs (`chore(sync): upstream 9c4652688`,
`a7c46bee6`). O pipeline de sync (`scripts/fork/all.sh` -> `rename.py`) renomeia caminhos só pela regra `pi -> nycode`
por componente (`scripts/fork/rename.py:210-229`); não há tabela de diretórios. Renomear `apps/p3` (ou qualquer
diretório herdado, inclusive em `packages/coding-agent/src`) exige acrescentar a regra de caminho ao `rename.py` no mesmo
PR, senão arquivos novos do upstream reaparecem no caminho antigo a cada sync. Isto vale para toda renomeação de caminho
herdado neste relatório; diretórios criados pelo nycode (ex.: `src/extensions/<nome>`) não têm esse custo.

## 2. packages/*

Fatos que valem para todos: nada é publicado no npm; o único canal é o GitHub Release com binários
(`.nycode/skills/release.md:12`, `.github/workflows/publish.yml:2`). Mesmo assim os nomes de pacote são contrato: o
carregador de extensões resolve `@nycode/agent-core` e `@nycode/tui` para as extensões do usuário
(`packages/coding-agent/src/core/extensions/loader.ts:109-110`), e extensões de terceiros importam esses nomes. Por isso
todo renome de **pacote** é grupo B; renome só de **diretório** é grupo A (com o custo de sync da seção 1.4, pois todos
vieram do upstream).

Raio = arquivos que citam o nome do pacote (`/tmp/w1-blast.sh '<nome>'`): total (código/docs/CI/scripts/configs).

| Dir | Pacote | Diz o que é? | Proposta | Raio do nome do pacote | Grupo |
|---|---|---|---|---|---|
| `packages/agent` | `@nycode/agent-core` | o pacote sim (núcleo do loop de agente: `packages/agent/package.json` description); o **diretório não bate** com o pacote | dir `packages/agent` -> `packages/agent-core`; pacote fica | dir: `packages/agent\b` 179 (2 dentro/9/159/0/3/6) | A (dir; o loader cita o caminho `agent/dist/index.js` em `loader.ts:109`, interno) |
| `packages/ai` | `@nycode/ai` | vago: é a API unificada de provedores de LLM e catálogo de modelos (description) | `@nycode/llm` (dir `packages/llm`) só se o dono quiser; recomendação: **manter** (733 arquivos, `bin` `nycode-ai`, contrato de extensões) | 733 (657/51/0/10/15) | B |
| `packages/chord` | `@nycode/chord` | codinome: "object runtime for apps across processes" (description) | `@nycode/object-runtime`; recomendação: decidir junto do destino de p2/p3 (ver nota abaixo) | 548 (447/87/0/4/10) | B |
| `packages/codemode` | `@nycode/codemode` | sim ("code mode": JS em sandbox que só chama ferramentas injetadas) | manter | 69 | — |
| `packages/coding-agent` | `@nycode/coding-agent`, `bin` `nycode` | sim | manter | 183 | — |
| `packages/durable` | `@nycode/durable` | adjetivo sozinho: runtime durável de conversas, tarefas e documentos | `@nycode/durable-runtime`; prioridade baixa | 358 (310/38/0/2/8) | B |
| `packages/env` | `@nycode/env` | **não**: "env" lê-se como variáveis de ambiente; é o daemon de execução remota via SSH do Durable e seu cliente `ExecutionEnv` | `@nycode/remote-exec` (dir `packages/remote-exec`) | 47 (20/20/0/2/5) | B |
| `packages/evals` | `@nycode/evals` (`private`) | sim | manter | 5 | — |
| `packages/mcp` | `@nycode/mcp` | quase: só cliente ("Standalone Model Context Protocol client") | `@nycode/mcp-client` opcional; prioridade baixa | 68 | B |
| `packages/schema` | `@nycode/schema` | vago: é validação JSON Schema sem `eval` | `@nycode/json-schema` | 306 (246/46/0/4/10) | B |
| `packages/telemetry` | `@nycode/telemetry` | sim | manter | 128 | — |
| `packages/tui` | `@nycode/tui` | sim (biblioteca de terminal) | manter | 465 | — |

Nota para a decisão sobre os apps (fato medido, fora do tema "nomes" mas decisivo): o que é entregue (`@nycode/coding-agent`,
o binário `nycode`) **não depende** de `@nycode/chord`, `@nycode/durable` nem `@nycode/env` (dependências de
`packages/coding-agent/package.json`: `agent-core ai codemode mcp tui`; `rg "@nycode/(chord|durable|env)" packages/coding-agent`
só acha o `paths` de `examples/tsconfig.json`). Os consumidores são `apps/p2` (todos os três), `apps/p3` (`chord`,
`durable`) e entre si (`env` -> `chord`, `durable`). São ~176 mil (`chord`), ~100 mil (`durable`) e ~3,6 mil (`env`)
linhas, testadas no CI (`ci.yml` matriz `chord`, `durable`) mas fora do binário. Se o dono remover o p2, `env` fica sem
consumidor (só o p2 o importa entre os apps) e `chord`/`durable` passam a servir só o p3.

Top do grupo B em pacotes: `env` -> `remote-exec` (nome enganoso, raio pequeno). Os demais têm raio alto e ganho
menor; a recomendação é não renomeá-los antes da decisão sobre os apps.

## 3. packages/coding-agent/src e extensões

### 3.1 O id de extensão embutida é contrato; o diretório não

Cada extensão embutida tem um `name` em `src/extensions/index.ts:75-159` que vira o recurso `builtin:<name>`; o usuário
a desliga com `"extensions": ["-builtin:<name>"]` no `settings.json` e a vê em `nycode config`
(`src/core/package-manager.ts:288-290,1198-1228`; `docs/sdk.md:112`, `docs/mcp.md:272`, `docs/llama-cpp.md:129`). O
diretório e o `name` já divergem hoje (`llama/` tem id `llama.cpp`, `index.ts:76`). Logo: renomear o **diretório** é
grupo A; renomear o **id** é grupo B (migração: aceitar o id antigo como alias em `package-manager.ts` ou reescrever
`-builtin:<antigo>` numa migração de settings em `src/migrations.ts`). Comandos `/...`, variáveis `NYCODE_*`, entradas de
sessão e arquivos em disco também são B.

Raio de cada diretório: "caminho" = arquivos que citam `extensions/<dir>` (`/tmp/w1-batch.sh`: total =
código/docs/scripts/configs); "rel." = arquivos de `src`/`test` do coding-agent, fora do próprio diretório, com import
relativo `../<dir>/` (`rg -l "[\"'](\./|(\.\./)+)<dir>/"`). Em `commands` o rel. (9) inclui `claude-compat/commands`,
que não é o mesmo diretório: teto.

### 3.2 Primeiro nível de `src/`

| Dir | O que é (fonte) | Veredito | Proposta |
|---|---|---|---|
| `bun/` | entrada e setup do binário autocontido compilado com Bun (`cli.ts`, `runtime-setup.ts`, `sandbox-env-setup.ts`) | nomeia o runtime, não o papel; herdado do upstream | `standalone/` (A, prioridade baixa; custo de sync 1.4) |
| `cli/` | parsing de argumentos e subcomandos (`args.ts`, `auth-*.ts`, `list-models.ts`) | preciso | manter |
| `core/` | sessão do agente e serviços | aceitável (upstream) | manter |
| `experimental/` | só `source-resolver.ts`: resolve aliases de fonte do workspace em processos de desenvolvimento (cabeçalho do arquivo) | enganoso: nada experimental; há cópia em `apps/p2/src/source-resolver.ts` | `src/dev/source-resolver.ts` (A); refs: `packages/coding-agent/package.json`, `nycode-test.sh`, `nycode-test.ps1`, 13 testes, `scripts/fork/post.sh` |
| `extensions/` | extensões embutidas; convive com `core/extensions/` (o runtime de extensões) | dois diretórios `extensions` com papéis diferentes; herdado do upstream (`codemode`, `llama`, `mcp`, `tool-search` já estavam lá em `073b0ba`) | manter o nome; `AGENTS.md` e `docs/` já o citam como `src/extensions/<name>/` |
| `modes/` | modos interativo, RPC, ACP | preciso | manter |
| `utils/` | 48 arquivos sem dono comum (imagem, clipboard, git, shell, fs, texto) | catch-all proibido pela regra de nomes; 220 arquivos do coding-agent o importam | dividir por domínio (lane do coding-agent): `image/` (`image-*`, `exif-orientation`, `photon`, `tool-result-images`), `clipboard/` (`clipboard*`), `git/` (`git*`, `safe-git`), `process/` (`child-process`, `shell`, `cgroup-memory`, `tree-cleanup`, `wsl`), `fs/` (`atomic-write`, `safe-file-io`, `fs-watch`, `output-files`, `paths`, `zip`), `text/` (`ansi`, `text`, `sanitize-invisible`, `json`, `html`, `frontmatter`, `syntax-highlight`, `redact-secrets`); o resto fica com o dono que o usa |

Duplicação de conceito achada pelo nome: há três `atomic-write.ts` (`src/utils/`, `src/core/tools/`,
`src/extensions/_shared/util/`); a lane do coding-agent decide o dono único.

### 3.3 Subdiretórios de `core/` e `modes/interactive/`

Só os que pedem mudança; os demais (`codemode`, `compaction`, `content-safety`, `context-index`, `cwd-switch`,
`export-html`, `extensions`, `lifecycle`, `lsp`, `mcp`, `memory`, `permissions`, `plan`, `plugins`, `question`, `sandbox`,
`session-store`, `structured-read`, `tools`, `web`, `worktree`) dizem o que são.

| Antigo | Novo | Motivo | Raio (caminho) | Contratos |
|---|---|---|---|---|
| `core/bg-sessions` | `core/background-sessions` | abreviação `bg` | 4 (2 código / 2 docs) | B fora do diretório: flag `--bg`, tecla `app.bg.detach`, `meta.json` |
| `core/btw` | `core/side-question` | "btw" é gíria; é o overlay da pergunta lateral (`btw/overlay.ts:1-3`) | 3 (2/1) | B: comando `/btw` e `btw:*` (ficam) |
| `core/cli-bridge` | dividir: `cache-bust.ts` -> `core/extensions/prefix-cache-guard.ts`; `env.ts` -> `core/child-env.ts` | o nome não descreve nenhum dos dois arquivos (`cache-bust.ts:1-3`, `env.ts:1-3`) | 4 (2/2) | nenhum |
| `core/context-history` | `core/compaction-archive` | o conteúdo é o arquivo de compactação (`archive.ts:1-4`) | 6 (5/1) | B fora: arquivo `<session>.archive.ndjson` (fica) |
| `core/context-view` | `core/context-usage` | um conceito, uma palavra: a extensão que o usa é `context-usage` | 4 (2/2) | nenhum |
| `core/subagents` | `core/subagent` | singular como a extensão `extensions/subagent` e a ferramenta `subagent` | 11 (7/4) | nenhum |
| `core/session-wiring` | lane decide (4 arquivos sem tema comum: `hide-denied-tools`, `max-turns-request`, `precompute-host`, `tool-aliases`) | "wiring" é vago | 1 | nenhum |
| `core/render` | `core/mermaid` | só contém `mermaid.ts` | 3 (2/1) | nenhum |
| `modes/interactive/avisos` | `modes/interactive/notices` | português; avisos pt-BR do modo (`avisos/base.ts:1`) | 13 (4/8/1 script) | nenhum |
| `modes/interactive/retomada` | `modes/interactive/resume-divider` | português; divisor de sessão retomada (`retomada/index.ts:1`) | 6 (1/5) | nenhum |
| `modes/interactive/mode` | `modes/interactive/mode-display` | `mode` e `mode-actions` têm o mesmo cabeçalho ("InteractiveMode methods"); `mode` agrupa chrome, diálogos, input, recursos e startup | 22 (0/22) | nenhum |
| `modes/interactive/ui-controls` | `modes/interactive/focus-view` | só contém o filtro de `/focus` (`ui-controls/focus.ts:1-2`) | 5 (1/4) | nenhum |

### 3.4 Todos os diretórios de `src/extensions/`

71 diretórios (`ls -d src/extensions/*/ | wc -l`): 70 extensões mais `_shared`; o registro tem 72 entradas `builtin: true`
(as 70 mais `bypass-permissions`, que vive em `core/permissions/`, e `todo-turn-check`, de `todo/turn-check.ts`). A tabela
tem as 71 linhas (conferido com `diff` contra o `ls`). Colunas: o que faz (comentário de
cabeçalho do `index.ts`), veredito, proposta de diretório (A), e o que é contrato (B).

| Dir (arquivos) | O que faz | Veredito | Diretório novo (A) | Contrato (B) | Raio caminho / rel. |
|---|---|---|---|---|---|
| `apply-patch` (4) | ferramenta `apply_patch` para GPT-5+ | ok | — | — | — |
| `auto-resume` (1) | retoma a sessão após erro transitório | ok | — | — | — |
| `bash-main-guard` (2) | limita timeout e espera do `bash` na sessão principal | ok | — | — | — |
| `chat-margin` (2) | margem dos blocos com fundo | ok | — | — | — |
| `claude-compat` (49) | comandos de compatibilidade com o Claude Code | ok | — | — | — |
| `claude-rules` (2) | carrega `.claude/rules` | ok | — | — | — |
| `code-blocks` (4) | blocos de código com botão copiar | ok | — | — | — |
| `codemode` (7) | ferramenta `codemode` | ok | — | — | — |
| `comandos` (6) | paleta do `/` em pt-BR, painel `?`, `/atalhos` | português; quase-duplicata de `commands`, mas outra responsabilidade (sem código comum): não fundir | `command-palette` | id `comandos`, `NYCODE_COMANDOS`, `/atalhos` | 20 (6/14) / 1 |
| `commands` (3) | registra os comandos de `.claude/commands` (`$ARGUMENTS`, escopo) | vago; a família já usa o prefixo `claude-` | `claude-commands` | id `commands` | 33 (6/27) / ≤9 |
| `commit` (2) | `/commit`, `/conflicts` | ok | — | — | — |
| `completion-gate` (1) | bloqueia fim de turno sem verificação | ok | — | — | — |
| `context-imports` (7) | resolve imports `@path` de CLAUDE.md/AGENTS.md e lê CLAUDE.local.md | vago ("context" tem quatro sentidos aqui) | `context-file-imports` | id `context-imports` | 35 (4/31) / 2 |
| `contexto` (3) | `/contexto` (limite de compactação), ferramenta `compaction_archive`, índice `context_search` | português e nome errado: tudo é controle da compactação (`contexto/index.ts:1-3`, `archive-tool.ts:1-3`, `context-index.ts:1-3`); não fundir com `context-usage` (relatório, outro código) | `compaction-controls` | id `contexto`, `/contexto`, entrada de sessão `"contexto"` (`contexto/index.ts:18`) | 21 (3/18) / 1 |
| `context-usage` (1) | `/context` (uso da janela) e também registra `session_search` | nome ok; a ferramenta `session_search` não pertence ao relatório (lane) | — | — | — |
| `cross-session` (4) | mensagens entre sessões via UDS | ok | — | — | — |
| `dap` (2) | ferramenta `debug` sobre Debug Adapter Protocol | sigla | `debug-adapter` | id `dap`, `NYCODE_DAP`, arquivo `<agent dir>/dap.json` | 4 (1/3) / 1 |
| `dev-commands` (3) | `/copy-code`, `/keybindings` | "dev" engana: não são comandos de desenvolvimento | hipótese (sem código comum provado): `/copy-code` para `code-blocks` e `/keybindings` para `command-palette` (que já tem `teclas.ts`, `atalhos.ts`) | id `dev-commands` | — |
| `devin` (43) | provedor Devin | ok | — | — | — |
| `diagnostico` (12) | painel de diagnóstico, trilha de spans, `/doctor` | português | `diagnostics`; subdir `observabilidade` -> `observability` | id `diagnostico`, `/diagnostico` (`NYCODE_DIAG`, `diag.jsonl` já em inglês) | 82 (17/62/2/1) / 1; subdir 41 |
| `docs-pointer` (2) | troca a seção `docs` do prompt por um ponteiro | ok | — | — | — |
| `effort-sandwich` (1) | `high` nos primeiros turnos do `-p` | jargão, mas com spec (`docs/specs/0009-effort-sandwich.md`) | manter | — | — |
| `env-settings` (1) | injeta `env` do `settings.json` | ok | — | — | — |
| `fallback-chains` (1) | cadeias de fallback de modelos | ok | — | — | — |
| `folha` (5) | confirmações seguras, saídas de `/context` `/memory` `/agents` `/hooks` em folha, `/painel` | português; "folha" não diz o papel | `sheet-dialogs` | id `folha`, `NYCODE_FOLHA`, `/painel` | 19 (7/12) / 7 |
| `footer` (2) | rodapé só com status | ok | — | — | — |
| `git-checkpoint` (5) | `/rewind` em repositório-sombra | ok | — | — | — |
| `goal` (8) | `/goal`, `/guided-goal` | nome ok; o conceito está em três lugares: `core/goal/` (auditor), `extensions/goal/`, `extensions/_shared/goal/` (estado, avaliador, UI; usado por `core`, `goal`, `plan-mode`, `subagent`) | mover `_shared/goal/*` -> `core/goal/` | — | — |
| `hashline-edit` (2) | modo de edição `edit_lines` | ok | — | — | — |
| `headless-lean` (1) | ajustes de custo no `-p` | ok | — | — | — |
| `hook-msgs` (1) | só a exibição das mensagens de hook | abreviação; importa 4 módulos de `ui-visual` (`icons`, `motion/motion`, `motion/shell`, `motion/vivo`: `hook-msgs/index.ts:9-12`) | fundir em `ui-visual/hooks/` (evidência: o acoplamento de imports) ou, se ficar, `hook-message-view` | id `hook-msgs` | 13 (2/11) / 1 |
| `hooks` (15) | executa os hooks de `.claude/settings.json` | vago ao lado de `hook-msgs`; família `claude-*` | `claude-hooks` | id `hooks`, `/hooks` (fica) | 107 (24/81/2) / 5 |
| `image-open` (2) | clique abre imagem no visualizador | ok | — | `/imagem` (português) | — |
| `init` (1) | `/init` | ok | — | — | — |
| `llama` (5) | provedor llama.cpp e `/llama` | dir diverge do id `llama.cpp` | `llama-cpp` | nenhum (o id já é `llama.cpp`) | 10 (3/7) / 1 |
| `lsp` (16) | ferramentas LSP | ok; subdir `_shared/` é catch-all (config, glob, output, paths, runner, template, types) | `lsp/_shared` -> `lsp/server-runtime` (lane confirma) | — | 17 (5/12) |
| `mcp` (17) | integração MCP | ok | — | — | — |
| `memory` (4) | memória persistente | ok | — | — | — |
| `model-identity` (1) | seção `model` no prompt | ok | — | — | — |
| `model-prompt` (2) | prompt base para GPT (`experimental.gptPrompt`) | genérico | `gpt-base-prompt` | id `model-prompt` | 2 (1/1) / 1 |
| `monitor` (2) | ferramenta `monitor` | ok | — | — | — |
| `notebook-edit` (1) | `notebook_edit` | ok | — | — | — |
| `notify` (7) | notificação, som, progresso, `/notifications` | ok | — | alias `/avisos`, arquivo `avisos.json` (português) | — |
| `output-styles` (1) | estilos de saída | ok | — | — | — |
| `plan-gate` (1) | plano aprovado roda até o fim | ok | — | — | — |
| `plan-mode` (14) | modo plano | ok (arquivo `utils.ts` é da lane) | — | — | — |
| `ponytail` (4) | regras "lazy senior dev", porta MIT do projeto homônimo | nome do produto portado; o usuário digita `/ponytail` | manter | — | — |
| `prefix-cache-1h` (1) | cache de 1 h no prefixo | ok | — | — | — |
| `processos` (2) | `/ps`: árvore de processos da sessão | português | `process-tree` | id `processos` | 26 (1/25) / 1 |
| `question` (6) | ferramenta `question` | ok | — | — | — |
| `run` (7) | ferramenta `run` e registro de execuções em segundo plano | ok (nome da ferramenta) | — | — | — |
| `secrets-obfuscator` (3) | troca segredos por placeholders | ok | — | — | — |
| `session-title` (1) | título automático | ok | — | — | — |
| `settings-flags` (1) | `--settings`, `--mcp-config` | ok | — | — | — |
| `skills-compat` (4) | ponte das skills do Claude Code | família `claude-*` | `claude-skills` | id `skills-compat` | 56 (10/46) / 2 |
| `status-line` (4) | `statusLine` do Claude Code | ok | — | — | — |
| `sticky-prompt` (2) | prompt fixo no topo | ok | — | — | — |
| `subagent` (68) | ferramenta `subagent` | ok | — | — | — |
| `syntax-check` (1) | erro de sintaxe após edição | ok | — | — | — |
| `thinking` (1) | `ultrathink` sobe o esforço de um turno | vago | `ultrathink-keyword` | id `thinking` | 13 (0/13) / 1 |
| `todo` (7) | ferramenta `todo` | ok | — | — | — |
| `tool-guards` (5) | guardas contra turnos desperdiçados | ok | — | — | — |
| `tool-search` (2) | `tool_search` | ok | — | — | — |
| `travar-modelos` (1) | trava modelos e esforços da sessão | português; a variável já é inglesa (`NYCODE_MODEL_LOCK`) | `model-lock` | id `travar-modelos`, `/travar-modelos` | 16 (1/14/1) / 1 |
| `ui` (7) | editor (nome, `?`, vim), acessibilidade, título e foco, `/diff`, `/btw`, `/handoff` | vago e com várias responsabilidades | dividir (lane): `editor.ts`+`history.ts` -> `editor-extras`, `terminal.ts` -> `terminal-title`, `btw/` -> `side-question` (par de `core/side-question`), `handoff/` -> `handoff`, `diff.ts` -> `diff-command` | id `ui` | 105 (19/84/2) / 1 |
| `ui-visual` (32) | indicador de trabalho, cabeçalho, renderizadores das ferramentas | vago; subdiretórios em português | `transcript-rendering`; subdirs `memoria` -> `memory`, `moldura` -> `frame`, `pergunta` -> `question`, `plano` -> `plan`, `sub` -> `subagents`, `read` -> `edit-header` (só tem o cabeçalho do Edit e chips) | id `ui-visual` | 79 (37/39/3) / 16 |
| `up-dequeue` (1) | vista das mensagens em fila e seta para cima que as devolve ao editor | descreve a tecla, não o papel | `queued-messages` | id `up-dequeue` | 17 (2/14/1) / 1 |
| `web` (3) | `web_fetch`, `web_search` | ok | — | — | — |
| `workflows` (4) | ferramenta `workflow` | ok | — | — | — |
| `worktree-tools` (1) | `enter_worktree`, `exit_worktree` | ok | — | — | — |
| `_shared` (69) | biblioteca usada por várias extensões **e pelo `core`** (`goal`, `model`, `events`, `seams`, `ui`, `util`, `project`, `rules`, `settings`, `shell`, `commands`, `hooks`, `patch`, `web`, `builtin-styles`) | catch-all proibido; o `core` importá-lo inverte a camada | dissolver por domínio (lane do coding-agent): cada subdir vai para o dono (`_shared/goal` -> `core/goal`, `_shared/web` -> `core/web`, `_shared/settings` -> `core/settings/`, `_shared/util/*` arquivo a arquivo); não cabe numa regra mecânica de prefixo | nenhum | 222 (117/101/3/1) / 143 |

Não há fusão justificada por código entre `comandos`/`commands` nem entre `contexto`/`context-usage`/`context-imports`
(nenhum importa o outro: `rg "\.\./(comandos|commands|contexto|context-usage|context-imports)/"` dentro deles vazio). A
única fusão com evidência é `hook-msgs` em `ui-visual`.

Fora do tema nomes, registrado para a lane: comentários em português em `ui-visual`, `folha`, `comandos`, `chat-margin`,
`code-blocks`, `image-open`, `sticky-prompt`, `syntax-check`, `effort-sandwich`, `headless-lean`, `plan-gate`,
`travar-modelos`, `hook-msgs`, `footer` (o `AGENTS.md`, Languages, exige comentários em inglês), e nomes de arquivo e
identificador em português dentro delas (`teclas.ts`, `atalhos.ts`, `painel.ts`, `paleta.ts`, `espera.ts`, `fundo.ts`,
`notificar.ts`, `progresso.ts`, `turno.ts`, `observabilidade/{exportar,fio,trilha}.ts`, `moldura/{nasce,quadro}.ts`,
`motion/{escrita,marcas,vivo}.ts`, `_shared/model/trava.ts`, identificadores como `sanitizarTextoPlano`, `dicaTecla`).

## 4. Diretórios de topo e arquivos da raiz

Raiz (`git ls-files | awk -F/ 'NF==1'`): `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `SUPPORT.md`,
`CODE_OF_CONDUCT.md`, `LICENSE`, `NOTICE`, configs (`biome.json`, `tsconfig*.json`, `vitest.base.ts`, `.gitleaks.toml`,
`.leak-allow`, `.pre-commit-config.yaml`, `.npmrc`, `.editorconfig`), `test.sh`, `nycode-test.{sh,ps1,bat}`,
`nycode-no-env.keys`. Diretórios: `apps` (1428 arquivos), `bench` (970), `docs` (1010), `packages` (4827), `scripts`
(149), `.github`, `.nycode`, `.claude`, `.husky`.

| Antigo | Novo | Motivo (fonte) | Raio (total: código/docs/scripts/configs) | Grupo |
|---|---|---|---|---|
| `nycode-test.sh`, `.ps1`, `.bat` | `nycode-from-source.sh`, `.ps1`, `.bat` | não testa nada: roda o CLI do fonte com o `source-resolver` (`nycode-test.sh`, últimas linhas: `node --import "$RESOLVER_URL" .../src/cli.ts`) | 13 (4/8/1) | A (script de desenvolvimento, não entregue) |
| `nycode-no-env.keys` | manter | diz o que é (nomes que `--no-env` remove; cabeçalho do arquivo) | — | — |
| `.leak-allow` | manter | allowlist do `check-leaks.sh` (cabeçalho) | — | — |
| `scripts/fork/` | `scripts/upstream-sync/` | o conteúdo é o pipeline de sync com o upstream (`all.sh`, `image.sh`, `rename.py`: `docs/migration/nycode-core/08-sincronizacao-upstream.md:6-7`), não a criação do fork | 25 (1/16/7/1) | A; o hash `Rename-Pipeline` (`image.sh:42-51`) cobre o conteúdo dos arquivos, não o caminho, e o diretório novo tem a mesma profundidade (`$here/../../node_modules`): um `git mv` puro mantém o hash; editar o conteúdo dos scripts no mesmo commit o mudaria |
| `scripts/ci/lint/residuo/` (`residuo.py`, `residuo-allow.txt`, `test_residuo.py`) | `scripts/ci/lint/upstream-name-residue/` (`upstream_name_residue.py`, `upstream-name-residue-allow.txt`, `test_upstream_name_residue.py`) | português; o gate procura nomes do upstream (`pi`, `earendil`, …) no código (`residuo.py:2-7`) | 19 (1/14/4) | A |
| `scripts/ci/lint/criterio2/` (`criterio2.py`, `criterio2-allow.txt`, `test_criterio2.py`) | `scripts/ci/lint/pre-migration-leftovers/` (`pre_migration_leftovers.py`, …) | "critério 2" só faz sentido com o mega-plano aberto; o gate procura restos do harness pré-migração (`criterio2.py:2-4`, `PATTERNS` em `:25-31`) | 14 (0/10/4) | A |
| `scripts/biome/` (1 arquivo: `model-type-comparison.grit`) | `scripts/biome-plugins/` | diz que é plugin GritQL do Biome, não a ferramenta | 5 (0/4/0/1) | A, prioridade baixa |
| `scripts/*` (80 arquivos soltos na raiz de `scripts/`, 78 de código) | agrupar: `scripts/release/` (`release*`, `local-release`, `pack-packages`, `package-*`, `preview-packages`, `sync-versions`, `build-binaries*`), `scripts/checks/` (`check-*`), `scripts/model-catalog/` (`*model-catalog*`, `generate-thinking-capabilities`), `scripts/stats/` (`*-stats*`, `stats.ts`, `cost*`, `session-*`) | o diretório passa do limite de 7 arquivos de código e mistura quatro responsabilidades | referências em `package.json` (scripts), `.github/workflows`, `.husky`, `AGENTS.md`: medir por arquivo na execução | A, mas toca `package.json` e workflows: fazer numa lane própria |
| `bench/power/` | `bench/power-analysis/` | `sim.py` simula poder estatístico; "power" sozinho lê-se como energia | — | A, prioridade baixa |
| `bench/harbor/` | manter | Harbor é o nome do framework externo de avaliação que o diretório integra (`nycode_agent.py`) | — | — |
| `docs/` (subdirs `audits`, `bench`, `fork`, `harness`, `migration`, `perf`, `specs`, `assets`) | manter | docs são pt-BR (`AGENTS.md`, Languages); os nomes de diretório já são ingleses e descritivos | — | — |
| `packages/coding-agent/resources/statusline/` | manter | o caminho está no valor padrão de `statusLine.command` (`src/core/settings-defaults.ts:156`, `${RES}/statusline/statusline.mjs`) e pode estar copiado em `settings.json` de usuários | — | B se mudar (caminho em settings do usuário) |
| `packages/coding-agent/resources/ralph-loop/` | manter | "Ralph loop" é o nome da técnica; o caminho aparece em hooks (`hooks/bridge/ralph-stop.ts:11`) | — | — |

`scripts/ci/lint/residuo` e `criterio2` têm o mesmo mecanismo (busca com `rg`, fallback `git grep`, allowlist
`glob | padrão | classe | motivo`) com padrões diferentes. Hipótese, não provada por código comum: um único gate
`upstream-residue` com duas listas de padrões. Fica para a lane de `scripts/`.

## 5. Abreviações e codinomes

Método: `git ls-files` sem `docs/audits/` e `apps/p3/docs/archive/` (7528 caminhos), componentes de caminho casados com
`(^|/|[-_.])<token>([-_./]|$)`. Os de `apps/` e `bench/suites/*/repo` (repositórios de tarefa do bench, dados de
teste que não se renomeiam) ficam fora das propostas.

| Token | Onde (caminhos) | Alternativa | Grupo |
|---|---|---|---|
| `p2` | `apps/p2` (1200 caminhos), `p2-mac`, `.nycode/skills/p2-ui.md`, docs `p2-notes`, `p2-sandbox`, `p2-tui-port`, `writing-p2-plugins` | ver 1.3 (`durable-web`) ou remoção | B (pacote, env `P2_*`, data dir) |
| `p3` | `apps/p3` (212), docs `p3-features`, `p3-functions`, `p3-handoff`, `p3-reviews`, `p3-walkthrough` | `personal-server` | B (bin `p3`, `@nycode/p3/v1`, data dir) |
| `bg` | `core/bg-sessions/` (4 arquivos) | `background-sessions` | A (dir); flag `--bg`, tecla `app.bg.*`: B |
| `btw` | `core/btw/`, `extensions/ui/btw/` | `side-question` | A (dir); `/btw`: B |
| `dap` | `extensions/dap/` | `debug-adapter` | A (dir); id, `NYCODE_DAP`, `dap.json`: B. Nota: pela mesma regra que mantém `lsp` e `mcp` (siglas de protocolo conhecidas), manter `dap` é defensável; prioridade baixa |
| `msgs` | `extensions/hook-msgs/` | fundir em `ui-visual` ou `hook-message-view` (3.4) | A (dir); id: B |
| `cc`, `omp` | ids de braço do bench: `cc-vanilla` (Claude Code), `omp` (oh-my-pi), `pi-vanilla` em `bench/arms.toml:5,12` e `docs/bench/baseline-vanilla-2026-11/*/{cc-vanilla,omp}/`; `docs/bench/169-poder-cc-2026-11-24.md` | `claude-code-vanilla`, `oh-my-pi` | B: são chaves de resultados guardados que o `AGENTS.md` proíbe rodar de novo (referências do `docs/bench/RUNBOOK.md`); recomendação: manter |
| `utils` (diretório) | `packages/coding-agent/src/utils/` (48), `packages/ai/src/utils/` (33), `packages/agent/test/utils/` (em curso na lane do agent, ver `git status`), `packages/coding-agent/test/utils/` | dividir por domínio (3.2 para o coding-agent) | coding-agent: A. `packages/ai/src/utils/*` é export público (`"./utils/*"` em `packages/ai/package.json` `exports`; 17 arquivos importam `@nycode/ai/utils/`): B |
| `util` (diretório) | `extensions/_shared/util/` (7) | arquivo a arquivo para o dono (3.4) | A |
| `_shared` | `extensions/_shared/` (69), `extensions/lsp/_shared/` | 3.4 | A |
| `utils.ts`, `*-utils.ts`, `helpers.ts` (arquivos fora de testes) | `core/compaction/utils.ts`, `core/tools/path-utils.ts`, `core/tools/render-utils.ts`, `extensions/plan-mode/utils.ts`, `examples/extensions/plan-mode/utils.ts`, `modes/interactive/mode/helpers.ts`, `packages/ai/src/auth/helpers.ts`, `packages/durable/src/tools/path-utils.ts` | nome pelo que o arquivo faz (lane de cada pacote lê e decide) | A, das lanes dos pacotes |
| `v2` | `.nycode/rules/chord-v2.md`, `lsp-v2` e outros docs; `experimental.lspV2`, `experimental.webV2`, `experimental.codemodeV2` | versão de contrato, não codinome: manter | — (as chaves `experimental.*V2` são config: B) |
| português em nomes de código | diretórios `comandos`, `contexto`, `diagnostico`, `diagnostico/observabilidade`, `folha`, `processos`, `travar-modelos`, `modes/interactive/{avisos,retomada}`, `ui-visual/{memoria,moldura,pergunta,plano}`, `scripts/ci/lint/{residuo,criterio2}`; arquivos listados no fim de 3.4 | inglês (3.3, 3.4, 4) | A (dir/arquivo); ids, comandos e env: B |

Codinomes mantidos de propósito (nomes de produto ou de projeto externo, não rótulos internos): `chord` (ver 2, decisão
B), `ponytail` (projeto portado), `devin` (provedor), `harbor` (framework do bench), `ralph-loop` (técnica), `nycode`.

## 6. Grupo A: renomeações internas seguras

Internas = só caminhos, arquivos, identificadores não exportados e docs; nenhum id `builtin:<name>`, comando, flag, env,
chave de config, pacote, `exports` ou caminho em disco muda. Divididas pelo custo de sync (1.4): **A1** = diretórios
criados pelo nycode (não existem em `073b0ba`, a base do fork: `git ls-tree 073b0ba:packages/coding-agent/src/core` só
tem `compaction`, `export-html`, `extensions`, `tools`; `src/extensions` só tem `codemode`, `llama`, `mcp`,
`tool-search`; `modes/interactive` só `assets`, `components`, `theme`), executar agora; **A2** = caminhos herdados do
upstream, executar só junto com a regra de caminho em `scripts/fork/rename.py`.

| # | Antigo -> novo | Motivo (seção) | Raio caminho (total) / imports relativos | Espelho em `test/` | Lote |
|---|---|---|---|---|---|
| 1 | `src/extensions/comandos` -> `src/extensions/command-palette` | 3.4 | 20 / 1 | `test/harness/extensions/comandos` | A1 |
| 2 | `src/extensions/commands` -> `src/extensions/claude-commands` | 3.4 | 33 / ≤9 | `test/harness/commands` | A1 |
| 3 | `src/extensions/contexto` -> `src/extensions/compaction-controls` | 3.4 | 21 / 1 | `test/harness/extensions/contexto` | A1 |
| 4 | `src/extensions/diagnostico` -> `src/extensions/diagnostics`; `.../observabilidade` -> `.../observability` | 3.4 | 82 / 1; 41 | `test/harness/extensions/diagnostico` | A1 |
| 5 | `src/extensions/folha` -> `src/extensions/sheet-dialogs` | 3.4 | 19 / 7 | `test/harness/extensions/folha` | A1 |
| 6 | `src/extensions/processos` -> `src/extensions/process-tree` | 3.4 | 26 / 1 | `test/harness/extensions/processos` | A1 |
| 7 | `src/extensions/travar-modelos` -> `src/extensions/model-lock` | 3.4 | 16 / 1 | `test/harness/extensions/travar-modelos` | A1 |
| 8 | `src/extensions/hooks` -> `src/extensions/claude-hooks` | 3.4 | 107 / 5 | `test/harness/hooks` | A1 |
| 9 | `src/extensions/hook-msgs` -> `src/extensions/hook-message-view` (a fusão em `ui-visual` fica para a lane) | 3.4 | 13 / 1 | `test/harness/extensions/hook-msgs` | A1 |
| 10 | `src/extensions/up-dequeue` -> `src/extensions/queued-messages` | 3.4 | 17 / 1 | `test/harness/extensions/up-dequeue` | A1 |
| 11 | `src/extensions/context-imports` -> `src/extensions/context-file-imports` | 3.4 | 35 / 2 | `test/harness/context-imports` | A1 |
| 12 | `src/extensions/skills-compat` -> `src/extensions/claude-skills` | 3.4 | 56 / 2 | `test/harness/skills-compat` | A1 |
| 13 | `src/extensions/model-prompt` -> `src/extensions/gpt-base-prompt` | 3.4 | 2 / 1 | `test/harness/model-prompt` | A1 |
| 14 | `src/extensions/thinking` -> `src/extensions/ultrathink-keyword` | 3.4 | 13 / 1 | — | A1 |
| 15 | `src/extensions/ui-visual` -> `src/extensions/transcript-rendering`; subdirs `memoria`->`memory`, `moldura`->`frame`, `pergunta`->`question`, `plano`->`plan`, `sub`->`subagents`, `read`->`edit-header` | 3.4 | 79 / 16 | `test/harness/extensions/ui-visual` | A1 |
| 16 | `src/core/bg-sessions` -> `src/core/background-sessions` | 3.3 | 4 | `test/core/bg-sessions` | A1 |
| 17 | `src/core/btw` -> `src/core/side-question`; `src/extensions/ui/btw` -> `src/extensions/ui/side-question` | 3.3 | 3 | — | A1 |
| 18 | `src/core/context-history` -> `src/core/compaction-archive` | 3.3 | 6 | `test/harness/context-history` | A1 |
| 19 | `src/core/context-view` -> `src/core/context-usage` | 3.3 | 4 | — | A1 |
| 20 | `src/core/subagents` -> `src/core/subagent` | 3.3 | 11 | — | A1 |
| 21 | `src/core/render` -> `src/core/mermaid` | 3.3 | 3 | — | A1 |
| 22 | `src/modes/interactive/avisos` -> `.../notices`; `retomada` -> `resume-divider`; `mode` -> `mode-display`; `ui-controls` -> `focus-view` | 3.3 | 13; 6; 22; 5 | `test/harness/modes/avisos`, `test/harness/modes/retomada` | A1 |
| 23 | `scripts/fork` -> `scripts/upstream-sync` (só `git mv`) | 4 | 25 | `scripts/fork/tests` vai junto | A1 |
| 24 | `scripts/ci/lint/residuo` -> `scripts/ci/lint/upstream-name-residue`; `criterio2` -> `pre-migration-leftovers` (e os arquivos de dentro, 4) | 4 | 19; 14 | testes vão junto | A1 |
| 25 | `src/extensions/llama` -> `src/extensions/llama-cpp` | 3.4 | 10 / 1 | — | A2 |
| 26 | `packages/agent` -> `packages/agent-core` (pacote não muda) | 2 | 179; mais `loader.ts:109` (`"agent/dist/index.js"`), `package.json` raiz (`build`), `tsconfig.json` `paths`, `package-lock.json` | — | A2 |
| 27 | `src/experimental/source-resolver.ts` -> `src/dev/source-resolver.ts` | 3.2 | 23 arquivos (`packages/coding-agent/package.json`, `nycode-test.*`, 13 testes, `scripts/fork/post.sh`, docs) | — | A2 |
| 28 | `nycode-test.{sh,ps1,bat}` -> `nycode-from-source.{sh,ps1,bat}` | 4 | 13 | — | A2 |
| 29 | `src/bun` -> `src/standalone` | 3.2 | ~14 (`knip.json`, `packages/ai/src/utils/provider-env.ts`, testes, docs) | — | A2, prioridade baixa |

Fora do mecânico (pedem leitura e decisão da lane do coding-agent): dissolver `extensions/_shared` e
`extensions/lsp/_shared`; dividir `src/utils`, `extensions/ui`, `core/cli-bridge`, `core/session-wiring`; mover
`extensions/_shared/goal` para `core/goal`; escolher o dono único de `atomic-write`; renomear os arquivos `utils.ts`/
`helpers.ts` e os arquivos em português (5 e fim de 3.4); agrupar `scripts/*` (4).

## 7. Grupo B: contratos públicos ou persistentes (decisão do dono)

Nada daqui muda sem aprovação explícita. Cada linha traz a migração que a mudança exigiria.

| # | Contrato | Mudança proposta | Migração necessária | Recomendação |
|---|---|---|---|---|
| B1 | `apps/p2`, `apps/p2-mac` inteiros (pacote `p2`, env `P2_*`, data dirs `~/.nycode/p2`, `~/.nycode/p2-mac/*`, bundle id `com.earendil.nycode`) | **remover** | lista de 1.2: hook, `run-static.sh`, `check-leaks.sh`, `.gitattributes`, `.gitleaks*`, `knip.json`, `.dependency-cruiser.cjs`, `scripts/fork/*.sh`, `AGENTS.md`, `.nycode/skills/p2-ui.md`, `docs/README.md`, `sync-versions.test.mjs`, lockfile, ADR que substitui D-23; dados de usuário em `~/.nycode/p2` ficam (não apagar) | remover; alternativa: renomear para `apps/durable-web`/`apps/durable-web-macos` com `P2_*` -> `DURABLE_WEB_*` aceitando os dois por um ciclo |
| B2 | `apps/p3`: pacote `@nycode/p3`, `bin` `p3`, import de plugins `@nycode/p3/v1`, `/v1/server`, `/v1/worker` | `@nycode/personal-server`, `bin` `nycode-server`, `@nycode/personal-server/v1` | `bin` com os dois nomes por um ciclo; `exports` com os dois especificadores ou bump para `v2` da API; `release:p3:local` e marcador `.p3-release` renomeados; regra de caminho `apps/p3` no `rename.py` | renomear depois de decidir B1 (p3 ainda é headless e sem usuários fora do dono) |
| B3 | data dir do p3 `~/.nycode/p3`, `~/.nycode/p3/pis/<name>` (resíduo "Pis"), env `P3_*`, chave de fio `"p3"` (`apps/p3/src/api/v1/control.ts:37`) | `~/.nycode/personal-server`, `.../instances/<name>`, `PERSONAL_SERVER_*`, chave `"control"` | mover o diretório no primeiro start se o novo não existir (sem apagar o antigo); ler os dois nomes de env; a chave de fio só com bump de versão do protocolo | junto com B2 |
| B4 | ids `builtin:` das extensões: `comandos`, `commands`, `contexto`, `diagnostico`, `folha`, `processos`, `travar-modelos`, `hooks`, `hook-msgs`, `up-dequeue`, `context-imports`, `skills-compat`, `model-prompt`, `thinking`, `ui-visual`, `dap`, `dev-commands`, `ui` | ids iguais aos diretórios novos de 6 | mapa `antigo -> novo` em `core/package-manager.ts` para `builtin:`, `+builtin:`, `-builtin:` e `additionalExtensionPaths`, ou migração de settings em `src/migrations.ts` que reescreve `extensions`; `nycode config` mostra o novo | fazer, com o mapa de alias (custo baixo, poucos usuários desligam extensões) |
| B5 | comandos digitados em português: `/contexto`, `/diagnostico`, `/travar-modelos`, `/atalhos`, `/painel`, `/imagem`, `/avisos` (alias) | nomes ingleses (`/compaction-limit`, `/diagnostics`, `/model-lock`, `/shortcuts`, `/panel`, `/image`) | registrar o nome inglês e manter o português como alias (como `/avisos` já é de `/notifications`) | decisão de produto do dono: a interface é pt-BR de propósito (`comandos` é "paleta em pt-BR") |
| B6 | env `NYCODE_COMANDOS`, `NYCODE_FOLHA`, `NYCODE_DAP` | `NYCODE_COMMAND_PALETTE`, `NYCODE_SHEET_DIALOGS`, `NYCODE_DEBUG_ADAPTER` | ler os dois nomes por um ciclo | junto com B4 |
| B7 | entrada de sessão `"contexto"` (`extensions/contexto/index.ts:18`) e arquivos `avisos.json`, `diag.jsonl`, `dap.json` | `"compaction-limit"`, `notices.json` | leitor aceita os dois, escritor grava o novo; sessões antigas continuam legíveis | `diag.jsonl` e `dap.json` já são ingleses: manter; o resto junto com B4 |
| B8 | pacotes `@nycode/env`, `@nycode/schema`, `@nycode/chord`, `@nycode/durable`, `@nycode/ai`, `@nycode/mcp` | `remote-exec`, `json-schema`, `object-runtime`, `durable-runtime`, `llm`, `mcp-client` | renomear `package.json`, todos os imports (raio em 2), `tsconfig` `paths`, `check-entry-graphs.mjs`, aliases do loader de extensões (`loader.ts:109-118`) com o nome antigo aceito por um ciclo; CHANGELOG `Breaking Changes` | só `env` -> `remote-exec` vale o custo agora; os outros depois de B1 |
| B9 | export `@nycode/ai/utils/*` (`packages/ai/package.json` `exports`) | dividir `packages/ai/src/utils` por domínio | manter `./utils/*` como reexport por um ciclo | lane do `ai` decide |
| B10 | ids de braço do bench `cc-vanilla`, `omp`, `pi-vanilla` | `claude-code-vanilla`, `oh-my-pi` | reescrever resultados guardados e o RUNBOOK | manter (referências guardadas não se rodam de novo) |
| B11 | `resources/statusline/` (caminho no padrão de `statusLine.command`) | `resources/status-line/` | manter o caminho antigo como link ou migrar settings | manter |
| B12 | teclas `app.bg.*`, comando `/btw` (a flag `--bg` já tem o alias `--background`: `src/cli/args.ts:531`) | `app.background.*`, `/side-question` | alias por um ciclo | manter (curtos e documentados) |

## 8. Plano de execução do grupo A

Quando: depois que as lanes que editam `packages/coding-agent` e `scripts/` fecharem (renomear diretórios sob uma lane
viva quebra os imports dela). Um commit por linha da tabela de 6, cada um com `npm run check` verde antes do próximo.

Ordem: (1) A1 de extensões, linhas 1-15, do menor raio ao maior (13, 14, 9, 7, 10, 5, 1, 3, 6, 2, 11, 12, 15, 4, 8);
(2) A1 de `core` e `modes` (16-22); (3) `scripts` (23-24), com `bash scripts/upstream-sync/test_reproduction.sh`
não executado aqui; (4) A2 (25-29), cada um no mesmo commit da regra de caminho em `rename.py`.

Regras de reescrita (aplicáveis por script). `P` = `packages/coding-agent`.

| Regra | Onde aplicar | Antigo | Novo |
|---|---|---|---|
| R1 `git mv` | — | `P/src/<grupo>/<old>` e o espelho `P/test/...` de 6 | `P/src/<grupo>/<new>` e espelho |
| R2 import relativo | arquivos `.ts`, `.tsx`, `.mjs`, `.cjs` de `P/src`, `P/test`, `P/examples`, `packages/*/src` | todo especificador `./...` ou `../...` cujo caminho **resolvido** a partir do arquivo começa com `P/src/<grupo>/<old>/` | o mesmo caminho com `<new>`, relativizado de novo a partir do arquivo (resolver, não substituir texto: `../commands/` dentro de `claude-compat/commands/*` não é `extensions/commands`) |
| R3 caminho no texto | todos os arquivos de texto do repo, exceto `docs/audits/**` (registros históricos), `CHANGELOG.md` de versões lançadas e `package-lock.json` | regex `(src/<grupo>/\|extensions/\|core/\|interactive/)<old>(?=[^A-Za-z0-9_-]\|$)` restrita ao `<grupo>` da linha | o mesmo com `<new>` |
| R4 identificador da fábrica | `P/src/extensions/index.ts` e quem importa a fábrica | `comandosExtension`, `commandsExtension`, `contextoExtension`, `diagnosticoExtension`, `folhaExtension`, `processosExtension`, `travarModelosExtension`, `hooksExtension`, `hookMsgsExtension`, `upDequeueExtension`, `contextImportsExtension`, `skillsCompatExtension`, `modelPromptExtension`, `thinkingExtension`, `uiVisualExtension` | `commandPaletteExtension`, `claudeCommandsExtension`, `compactionControlsExtension`, `diagnosticsExtension`, `sheetDialogsExtension`, `processTreeExtension`, `modelLockExtension`, `claudeHooksExtension`, `hookMessageViewExtension`, `queuedMessagesExtension`, `contextFileImportsExtension`, `claudeSkillsExtension`, `gptBasePromptExtension`, `ultrathinkKeywordExtension`, `transcriptRenderingExtension` (arquivos que usam cada um, `rg -l`: 1, 5, 3, 2, 1, 1, 1, 6, 1, 2, 4, 1, 3, 2, 1) |
| R5 não tocar | `P/src/extensions/index.ts` | `name: "<old>"` de cada entrada | fica (id `builtin:` é B4) |
| R6 não tocar | todo o repo | `registerCommand("<pt>"`, `NYCODE_*`, `customType`/`ENTRY` de sessão, nomes de arquivo em disco | ficam (B5-B7) |
| R7 scripts | `scripts/fork/*`, `scripts/ci/lint/{residuo,criterio2}/*` | `git mv` do diretório e, em 24, dos arquivos (`residuo.py` -> `upstream_name_residue.py`, `residuo-allow.txt` -> `upstream-name-residue-allow.txt`, `test_residuo.py` -> `test_upstream_name_residue.py`, idem `criterio2` -> `pre_migration_leftovers`) | refs em `scripts/ci/run-static.sh`, `.github/workflows`, `docs/` por R3 com `<grupo>` = `scripts/` |
| R8 A2 | `scripts/fork/rename.py` (ou `upstream-sync/`) | — | acrescentar a tabela de caminhos `antigo -> novo` aplicada aos arquivos do upstream antes da fusão, ao lado da regra `pi -> nycode` (`rename.py:210-229`) |

Verificação de cada lote (não executada nesta frente, que não muda código): `rg` do nome antigo com R3 deve voltar
vazio fora de `docs/audits/**` e das exceções R5/R6; `npm run check`; os testes do espelho renomeado; no fim, `./test.sh`.

## Diário

- 2026-12-01: esqueleto criado; base `6fe7959d5`.
- 2026-12-01: seção 1 (apps) completa: identidade, uso em CI/hook/release, raio, recomendação (remover p2 e p2-mac),
  custo de sync. Próximo: seção 2 (packages).
- 2026-12-01: seção 2 (packages) completa, com o fato de que o binário não depende de chord/durable/env. Próximo:
  seção 3 (`coding-agent/src` e extensões).
- 2026-12-01: seção 3 completa (src, core, modes/interactive, 70 diretórios de extensões, contrato `builtin:<name>`).
  Próximo: seção 4 (topo: scripts, bench, docs, resources).
- 2026-12-01: seção 4 completa. Próximo: seção 5 (abreviações e codinomes).
- 2026-12-01: seção 5 completa. Próximo: seções 6-8 (grupos A e B, plano de execução).
- 2026-12-01: seções 6-8 completas; resumo no topo. Nenhum código alterado; nenhum comando de build ou teste rodado.
