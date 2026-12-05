# Runbook do benchmark (bench-pr, nightly, re-teste vanilla)

O que se mede: o benchmark e a eval **deste repositório, o Nycode**. O braço `nycode`
monta o produto a partir do checkout avaliado (head da PR ou main) num HOME descartável. Só a camada pessoal, não
rastreada e listada em `bench/arms/overlay-nycode.list`, vem da máquina do dono. O `~/.nycode` local nunca é medido. Os
braços `pi-vanilla` e `cc-vanilla` (Claude Code) são as referências fixas.

O gate de benchmark não usa runner self-hosted (L1). Um poster local, na máquina do dono, roda o Nycode pré-migração no head de cada
PR e publica o commit status obrigatório `bench-pr`. A regra do gate está em "Regra do gate (Precisa)", abaixo; ela
substitui a regra de acerto D6 do plano `pi-harness-ci-2026-11-13` (registro local, fora deste repositório).

## Instalação (uma vez)

Os units ficam em `bench/tools/systemd/` e só valem depois de instalados por você; nada os instala nem habilita sozinho.

```bash
install -m 755 bench/tools/bench-pr.sh bench/tools/bench-nightly.sh bench/tools/vanilla-retest.sh ~/.local/bin/
mkdir -p ~/.config/systemd/user ~/.config/nycode
cp bench/tools/systemd/bench-pr.{service,timer} bench/tools/systemd/bench-nightly.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now bench-pr.timer bench-nightly.timer
```

Instale os scripts a partir da `main` (não de uma worktree de dev) e repita o `install` quando eles mudarem.
Pré-requisitos no PATH: `gh` autenticado como o dono do repositório, `git`, `jq`, `flock`, `python3`.

## Env file

`~/.config/nycode/bench.env` (modo 0600, nunca versionado, formato `CHAVE=valor`):

| Chave | Obrigatória | Significado |
| --- | --- | --- |
| `BENCH_REPO` | sim | `dono/nome` do repositório no GitHub (nunca fica no código: o repo é público) |
| `BENCH_CC_CREDENTIALS` | sim | caminho do arquivo de credenciais da conta Claude (o token é lido em tempo de execução e nunca é logado) |
| `BENCH_BASELINE_MAIN` | não | diretório do baseline da main (braço `nycode` desde 2026-11-24); sem ele o poster extrai `docs/bench/baseline-main/` da `origin/main` |
| `BENCH_STATE` | não | estado e clone (default `~/.local/state/bench`) |
| `BENCH_NIGHTLY_BUDGET` | não | teto em US$ do nightly (default 30) |
| `BENCH_MODEL` | não | modelo fixo da rodada (default `claude-sonnet-5-5`) |
| `BENCH_JOBS` | não | paralelismo da rodada (default 4); tem de ser igual ao `jobs` do `baseline-main` (hoje 6), senão o gate dá NOT_COMPARABLE |
| `BENCH_PR_BUDGET` | não | teto em US$ da rodada de PR (default 12) |

O token OAuth da conta de benchmark só é renovado entre braços, nunca durante um braço: a renovação revoga o token que os contêineres em execução copiaram (2026-11-16: 5 execuções do braço Claude Code com 401 "OAuth token revoked").
Braços Nycode podem rodar em paralelo: cada rodada grava o próprio pacote em `<out>/nycode-bundle.tgz`.

Modo chave de API (opcional, todos os braços): `BENCH_API_KEY_FILE=<arquivo com a chave>` cobra o crédito de API em vez do plano e dispensa `BENCH_CC_CREDENTIALS`.
Vale também para as suítes locais (s1/s4/s5): os braços `nycode`, `pi-vanilla` e `claude-vanilla` leem a chave de `BENCH_API_KEY_FILE` (arquivo vazio ou ilegível aborta), removem os tokens OAuth do ambiente e não chamam `bench_oauth_token`; sem a variável, seguem no OAuth do plano. O workspace vai em `ANTHROPIC_CUSTOM_HEADERS` no `claude-vanilla` e em `providers.anthropic.headers` do `models.json` (mesclado a cada execução, sem tocar no resto) no `pi-vanilla` e no `nycode`; `models.json` não entra no `.overlay-sha`.
Chave de usuário sem workspace exige `BENCH_ANTHROPIC_WORKSPACE_ID=<id>`, enviado como cabeçalho `anthropic-workspace-id` em toda chamada: o `nycode` grava-o no `models.json` do contêiner; o `cc-vanilla` usa `ANTHROPIC_API_KEY` mais `ANTHROPIC_CUSTOM_HEADERS` (via `--ae` do Harbor), sem `CLAUDE_FORCE_OAUTH`; o `pi-vanilla` roda com `pi_vanilla_api_agent.py`, que mescla o cabeçalho no `models.json` depois da instalação padrão.
Trocar OAuth por API muda o pedido do pi (sem a identidade do Claude Code no system prompt e sem renomear ferramentas): não misture modos dentro de um braço nem de uma comparação.

## Fluxo do PR

1. A cada 10 min `bench-pr.timer` chama `bench-pr.sh --poll`. Só entram PRs abertos do mesmo repositório e do dono;
   forks e outros autores são ignorados, assim como heads que já têm `bench-pr` final (`success` ou `failure`) ou um
   erro que gastou uma rodada (`NOT_COMPARABLE`, `NOT_VERIFIED`): esses esperam uma pessoa e só rerodam com `--pr N`.
2. Para cada PR elegível: status `pending`; worktree descartável do head em `$BENCH_STATE/wt/<sha>` (clone próprio em
   `$BENCH_STATE/repo`); `bench run --arm nycode --tier pr --budget-usd 12` dentro dela; `bench gate` contra o baseline
   main; status final; worktree removida. O resumo completo vai como comentário no PR e fica em
   `$BENCH_STATE/runs/<sha>/summary.md`; a descrição do status não leva caminho local. Antes de cada PR da passada o
   estado é reconferido: PR fechado depois da listagem não roda.
3. Um lock (`$BENCH_STATE/lock`) impede duas execuções simultâneas (PR, nightly e vanilla).
4. Fila única (2026-11-18): integre a main e rode o gate de um PR só depois do merge do anterior. Mesclar outro
   PR no meio faz o merge recusar (`base_moved`) e o gate precisa rodar de novo no head integrado.
5. Rodar um PR à mão: `bench-pr.sh --pr N` (ignora o status final e reroda).
6. Contrato mudou em 2026-11-17 por decisão do dono e foi reescrito para o Nycode em F3 (D-21): o benchmark só roda quando
   o PR muda o comportamento funcional do produto. Antes do `pending`, `bench run affects` (`bench/classify/affects.py`)
   lê `git diff base...head`. É não funcional: documentação (`docs/**`, `*.md`, `packages/*/docs/**`), ferramental do
   repositório (`.github`, `.husky`, `scripts/ci`, `scripts/check-*`, `bench/**`, licença e dotfiles), testes,
   `apps/**` (fora dos gates, D-23) e UI pura (`resources/themes`, `resources/statusline`, `packages/tui/**`, `src/modes/interactive/**`,
   `src/core/export-html/**` e as extensões visuais `src/extensions/{ui,transcript-rendering,footer,sticky-prompt,chat-margin,code-blocks,status-line,image-open,hook-message-view,sound-notify,notify,avisos,dev-commands}`; D-64).
   O benchmark só roda quando o PR mexe em prompts, na comunicação com o modelo ou no que o agente faz;
   `session-title` continua funcional porque chama o modelo.
   Se todo arquivo for assim, o status vira `success` com "não funcional, sem rodada" e um comentário lista os
   arquivos; nada roda. Fail closed: caminho desconhecido, `packages/*/src/**`, tudo em
   `packages/*/resources/{agents,skills,commands,rules,instructions,hooks}/**` (prompts, inclusive `.md`),
   `package.json` com mudança fora de `files`, `package-lock.json` e erro do classificador contam como funcional. O campo
   `files` de um `package.json` substitui o antigo `publish.list`: uma mudança que só mexe em `files` é não funcional
   quando toda entrada tocada é não funcional (ex.: `docs`, `CHANGELOG.md`).
7. Modo chave de API no `bench-pr.sh`: com `BENCH_API_KEY_FILE` definido (e `BENCH_ANTHROPIC_WORKSPACE_ID` para chave de
   usuário) ele não exige `BENCH_CC_CREDENTIALS`; as variáveis vêm do env file do dono, e o preflight é do `run.py`.

| Exit do gate | Status | Significado |
| --- | --- | --- |
| 0 PASS | `success` | todas as regras do gate satisfeitas |
| 1 FAIL | `failure` | alguma regra do gate falhou |
| 3 INCONCLUSIVE | `failure` | continua inconclusivo após a extensão única |
| 4 NOT_COMPARABLE | `error` | metadados do baseline e do PR diferem |
| 5 NOT_VERIFIED | `error` | orçamento esgotado, etapa sem nenhuma linha, base ou PR não verificado, ou exclusões acima de 10% (nunca aprovado) |

Sem baseline main, run que falha ou exit inesperado também viram `error` (fail closed): o merge fica bloqueado.

## Seleção por impacto (2026-12-01)

Problema medido: em 19 PRs com rodada real foram 52 rodadas e US$ 107,60, contra US$ 53,98 só das rodadas finais.
Cada head novo, mesmo só de docs, refazia as 42 tarefas, e uma rodada NOT_VERIFIED jogava fora as execuções válidas.
Sempre falha para "rodar": o que não se prova igual roda de novo.

- **L0, caminhos** (`bench/classify/affects.py`): ferramental de desenvolvimento fora do braço (`scripts/fork`,
  `scripts/harness`, `packages/*/examples`, `packages/*/schemas`, configs do vitest, `biome.json`, `.claude`, `.nycode`,
  `packages/evals`, `packages/env/daemon`) é não funcional; `packages/coding-agent/examples/config/mcp.json` continua
  funcional (o braço lê). Qualquer arquivo de `packages/*/src/**` que não seja teste é funcional, inclusive `.md`
  (o `copy-assets` copia `src/**/*.md`, como os prompts de subagentes, para o `dist` e `src/config.ts` os lê).
  O build do braço grava as entradas do bundle (`NYCODE_BUNDLE_INPUTS`, em `<stage>/bundle-inputs.json`) e
  `python3 -m bench.cli bundle-guard` falha se alguma, ou algum arquivo do script `copy-assets` de
  `packages/*/package.json`, estiver classificada como não funcional. O guard roda em toda partida do braço, também
  com stage reaproveitado; com `BENCH_STAGE` ou `BENCH_NYCODE_BIN` o `bundle-inputs.json` guardado pode ser mais
  antigo que o binário (só as fontes do `copy-assets` são sempre verificadas).
- **L1, chave de execução por tarefa** (`bench/select/`): SHA-256 do artefato que o braço executa (`dist`,
  `resources`, `package.json`, `examples/config/mcp.json`, `bench/arms`, `bench/harbor`, `package.json` dos externos e
  versão do node), da tarefa (config da suíte sem chaves inertes, árvore do caso, linha do caso e arquivos do runner
  no S1, dataset e versão do Harbor), do modelo, do `overlay_sha`, de `jobs` e do harness (`bench/runners.py`).
- **Fontes**, nesta ordem: `base` (chave igual à de `keys.json` da base: a tarefa herda as execuções da base, a
  diferença pareada é 0 e o gate nunca a estende), `cache` (execuções válidas já medidas com a chave, em
  `$BENCH_STATE/cache/runs/<chave>.jsonl` ou `BENCH_CACHE_DIR`) e `live`. Execução reaproveitada leva `source`, não
  conta no orçamento e aparece em "Reaproveitadas" no resumo.
- **Veredito em cache**: chave do gate = chaves planejadas + árvore da base + código do gate (`bench/gate.py`,
  `bench/stats.py`, `bench/select`). Só PASS e FAIL ficam guardados; o `select` reposta o veredito com exit
  20 + código e nada roda.
- Fluxo no `bench-pr.sh`: `python3 -m bench.cli select` → `bench run --resume` → `gate` → `python3 -m bench.cli
  cache-store`. Seleção que falha vira `error` sem gasto.
- Gravar a base com chaves: `python3 -m bench.cli select --fresh --tier baseline --model <modelo> --base
  docs/bench/baseline-main --out <dir>` e depois `bench run --tier baseline ... --out <dir> --resume`; o
  `selection.json` da nova base serve de `keys.json`. Base sem chaves (a de 2026-11-30) só reaproveita o cache.
- Limite: a chave do artefato é global, então toda mudança funcional muda a chave de todas as tarefas; a fonte `base`
  só vale quando o artefato não muda (mudança só de uma tarefa, rodada repetida do mesmo head).

### Replay por tarefa (L2, modo sombra, 2026-12-01)

Problema: com a chave global, qualquer mudança funcional refaz as 22 tarefas de S4 e S5 (64% do custo da base),
mesmo quando a PR não muda nada do que essas tarefas exercitam.

- **Proxy** (`bench/select/proxy.py`): `BENCH_API_BASE_URL` faz o braço Nycode gravar `providers.anthropic.baseUrl`
  no `models.json` do estágio (`bench_pi_base_url`; sem a variável, a chave sai). O proxy guarda só corpos, nunca
  cabeçalhos, endereçados pelo SHA-256 do pedido normalizado (diretório da execução, datas, horas, UUIDs e
  `metadata` trocados por marcadores). O pedido pertence à tarefa cujo diretório `bench-<caso>-<8>` ele cita.
  Gravação em `$BENCH_STATE/replay/<sha12 da base>/` (ou `BENCH_REPLAY_DIR`), diretórios 0700 e arquivos 0600, fora
  do repositório.
- **Gravar a base** (uma vez por commit da base, cerca de US$ 13): no checkout da base, `python3 -m bench.cli record
  --round <dir> -- python3 bench/run.py run --tier baseline --model <modelo> --out <dir> ...`. Depois, no mesmo
  checkout, `python3 -m bench.cli replay-aa --model <modelo> --out <tmp>` marca em `aa.json` as tarefas que
  reproduzem a si mesmas (A/A).
- **Replay no `select`** (S4 e S5, tarefas que não vêm da base): cada trajetória gravada roda de novo contra o proxy,
  sem modelo. Vereditos: `same` (nenhum pedido sem resposta gravada, ao menos um acerto e diff final igual a um diff
  gravado), `diverged`, `unreproducible` (A/A falhou), `absent` (nada gravado) e `deps` (`package-lock.json` mudou
  desde a base, ou o commit da base não existe aqui), `infra` (nenhum pedido chegou ao proxy) e `deadline` (o prazo
  `BENCH_REPLAY_DEADLINE_S`, padrão 600 s, cortou execuções; no máximo 4 em paralelo). O replay roda com chaves
  falsas (`BENCH_REPLAY_OFFLINE=1`, braço `nycode`): nunca usa credenciais reais. No modo `shadow` qualquer erro do
  replay ou do registro de auditorias só grava o motivo em `replay.why`; o `select` não falha. Resultado em `selection.json` (`replay`) e no `select.log`.
- **Modos** (`BENCH_REPLAY`): `shadow` (padrão: tudo roda, cada `same` vira auditoria), `on` e `off`. Em `on`, uma
  tarefa `same` herda as execuções da base (fonte `base`, diferença 0, razão de custo 1) só depois de 46 auditorias
  informativas com zero erros: com 0 erros em N, o limite superior de 90% da taxa de erro é ln(10)/N = 2,3/N, abaixo
  de 5% a partir de N = 46. Mesmo ligado, 25% das tarefas `same` (no mínimo 1, sorteio pela chave do gate) rodam de
  verdade.
- **Auditoria** (`bench/select/audit.py`, `$BENCH_STATE/replay/audits.jsonl`, uma vez por chave do gate, gravada no
  `cache-store`): informativa quando a base passou em todas as repetições; erro quando a rodada real falha alguma
  repetição válida. O limite ln(10)/N supõe auditorias independentes; as linhas são por chave do gate e tarefa, e a
  mesma tarefa repetida entre rodadas não é independente: antes do modo `on`, `enabled()` deve contar tarefas
  distintas. Um erro desliga o pulo até o dono revisar e arquivar o registro.
- S1 (runner externo) e S2 (Harbor) não passam pelo proxy: rodam sempre que a chave muda.
- Limites: o replay prova igualdade só nas trajetórias gravadas (no máximo 12 por tarefa); a normalização de datas e
  horas também apaga essas sequências dentro de saídas de ferramenta, então uma mudança só nelas passa por `same`. O
  risco restante é o que a auditoria mede, não zero. Ativar o pulo é decisão do dono, depois do modo sombra.

## Recursos do S2 e suíte s3 (2026-12-01)

A Anthropic mediu cerca de 6 pontos de diferença no Terminal-Bench 2.0 só por CPU e memória do contêiner. O Harbor
0.25.0 trata `auto` como `limit` no Docker, mas o padrão pode mudar. `suite.s2` fixa `cpus = "limit"` e
`memory = "limit"`: o `harbor run` recebe `--cpus limit --memory limit`, e o `meta.json` da rodada grava essa
política em `harbor_resources` mais `host.cpus` e `host.mem_mb` da máquina. `cpus` e `memory` entram na chave da
tarefa (não são chaves inertes), então a primeira rodada depois desta mudança mede o S2 de novo. `harbor_resources`
também está em `META_KEYS`: o gate trata outra política de recursos como `NOT_COMPARABLE`; uma base gravada antes
desta mudança (sem a chave) também, até a próxima rodada de base.

`suite.s3` (SWE-bench Pro V1) fica `status = "obsolete"`: a OpenAI achou cerca de 30% das tarefas quebradas. O tier
`full` ainda lista a suíte, e o plano a pula; `bench run --only s3` continua rodando. Trocar pelo V2 só quando o
Harbor tiver esse dataset. A rodada noturna (tier `full`) deixa de gastar o S3.

`docs/bench/coverage-map.json` foi regravado para os caminhos deste monorepo. Um glob que não casa nenhum arquivo
rastreado falha `test_coverage_map_globs_match_tracked_files`.

## Regra do gate (Precisa)

Decisão do dono; substitui a regra de acerto D6. Constantes em `bench/stats.py`, extensão em `bench/gate.py`.

> **Substituída como fluxo de PR (2026-11-18) pelo "Gate sequencial", abaixo.** Esta regra continua valendo
> exatamente como escrita a partir do olhar 2 (candidato k3); o que mudou é o que roda antes dela. As frases
> "candidato com k=3 (tier `pr`)" e "uma única extensão de +3" abaixo descrevem o fluxo antigo: hoje o tier `pr`
> roda k1 (segurança k3) e a extensão de +3 é o olhar 3.

- Acerto: diferença pareada por tarefa (taxa do PR menos taxa da base), intervalo bilateral de 90% (bootstrap BCa).
- PASS quando o limite inferior fica acima de -10 pp; FAIL quando o limite superior fica abaixo de -10 pp.
  Os limites são arredondados a 9 casas; a fronteira exata de -10 pp é INCONCLUSIVE.
- Timeout com gasto conta como falha do agente e a tarefa fica no pareamento. Timeout sem gasto e qualquer outro erro
  (infraestrutura, recusa) tiram a tarefa inteira do pareamento. O limite de taxa da conta (429) é infraestrutura
  (`infra: provider rate limit (429)`) e sai do pareamento, mesmo no timeout; em modo sem interface o pi encerra na
  hora em vez de esperar o reset.
- Tarefa da base ausente no candidato conta como excluída. Acima de 10% de tarefas excluídas, o veredito é
  NOT_VERIFIED.
- Etapa que tinha tarefas e devolveu erro ou zero linhas deixa a rodada `not_verified`. Base não verificada também dá
  NOT_VERIFIED.
- Entre os dois é INCONCLUSIVE: uma única extensão de +3 repetições só do candidato, nas tarefas com taxa diferente
  da base. Se continuar inconclusivo, vira FAIL.
- A extensão roda com `gate --extend-with-cmd`; o `bench-pr.sh` passa `bench run --extension`, que roda só as
  tarefas pedidas (`--tasks`) e acrescenta as linhas a `runs.ext.jsonl` (teto `BENCH_PR_EXT_BUDGET`, default US$ 6).
- Segurança: uma repetição falha de um caso de segurança que a base passa sempre não reprova de imediato; a
  confirmação em dois estágios está em "Regra de 90% pré-registrada" (substitui "duas falhas em 6" em 2026-12-01).
  Extensão sem dados (só linhas com erro) é regressão (FAIL). A regra conta as repetições válidas de toda tarefa de
  segurança, também da que saiu do pareamento por erro de infraestrutura: uma falha ao lado de uma linha com erro
  fica pendente, e menos de `SEC_REPS` repetições válidas depois da extensão é confirmação incompleta (FAIL).
- Custo e turnos: mediana das razões por tarefa (PR ÷ base), limite 1,10 cada. Turnos = idas ao modelo (média das repetições com dado, só tarefas com dado nos dois lados); sem dado é INCONCLUSIVE e não muda o veredito. O tempo de relógio (wall) é publicado, mas não reprova. A razão entre duas medianas mudava
  com a tarefa que caía no meio (A/A de 2026-11-14: 1,285 contra 0,998 pareado).
- Repetições: base com k=12 (tier `baseline`), candidato com k=3 (tier `pr`); o S2 fica em k=4 e k=1.
- O pareamento usa a taxa por tarefa, então base e candidato podem ter k diferente.
- Custo (até 1,10) e segurança não mudaram; ver a troca da regra de tempo abaixo.

### Regra de tempo trocada por turnos (2026-11-15)

- Contrato antigo: a mediana das razões pareadas de wall acima de 1,20 contra a rodada gravada às 4h reprovava.
- Contrato novo: a razão pareada de turnos acima de 1,10 reprova (bloqueia como o custo); wall continua em `wall_ratio`,
  na pontuação D7 e no resumo, só como informação.
- Evidência medida em 2026-11-15: a regra de tempo media a API e a carga da máquina, não o PR.

| observação | resultado |
| --- | --- |
| seis gates no mesmo dia, cinco de PRs sem mudança no harness | razão de wall 1,046; 1,120; 1,060; 1,101; 1,204 (FAIL); 1,271 (FAIL) |
| mesmo commit medido de novo 25 min depois (S1) | 1,12 (antes 1,49) |
| decomposição nas suítes S4/S5 | 97% do tempo é espera do modelo; API cerca de 10% menos tokens/s de dia que às 4h |
| tempo local (início do processo e ferramentas, 3% do total) | dobrou com outras sessões na máquina |
| razão de turnos | 1,000 em todos os gates |

- Fontes: rustc-perf usa contagem de instruções "because it has the least variation"; CodSpeed: "Walltime measures
  elapsed time, so it inherits the noise of the machine it runs on". Gate com substituto determinístico; relógio só em
  A/B intercalado na mesma máquina.
- Lacuna conhecida (pendência): a sobrecarga local (início do processo, hooks, ferramentas) deixa de ser coberta pelo
  gate até existir a checagem de latência sem modelo (API falsa, base e PR intercalados na mesma máquina).
- Medidor local de sobrecarga (sem modelo): `python3 bench/contract/speed.py --arms nycode,pi-vanilla --reps 7` (`--cold` para stage e cache novos); ver `bench/contract/README.md`.
- Cobertura da regra de turnos: a rodada de referência atual só tem turnos em S4 e S5 (22 das 42 tarefas). O S1
  passa a gravar turnos e tokens a partir desta mudança e entra na regra quando a referência for regravada; o S2
  (Harbor) não tem o dado. Até lá, as outras 20 tarefas ficam só com a regra de custo, que cobre as 42.

Medição que justificou a troca (simulação sobre a rodada real do Nycode pré-migração, 42 tarefas):

| regra | aprova PR sem mudança | barra queda de 10 pp | barra queda de 15 pp |
| --- | --- | --- | --- |
| antiga: base k2, candidato k2+2, -6 pp, IC95 | 41% | 97% | não medido |
| nova: base k12, candidato k3+3, -10 pp, IC90 | 98% | 96% | 100% |

A regra nova custa cerca de 146 execuções por PR (fluxo de k3 direto; o sequencial está na próxima seção).

## Gate sequencial

Decisão do dono (2026-11-18): gastar menos no `bench-pr` sem perder a detecção de queda de acerto, regressão de
segurança e aumento de custo ou turnos. A base (k=12) não muda; a linha de base atual continua válida.

Desenho: análise pareada por tarefa mais desenho sequencial em grupo pré-registrado, com critério mais estrito no
olhar interino. O código decide por `bench.gate.decide`; as constantes ficam em `bench/stats.py`
(`ALPHA1, COST1, TURNS1`).

- **Olhar 1** (o `bench run --tier pr`): candidato k1 em todas as tarefas; casos de segurança do S1 sempre k3
  (`k_security` em `bench/suites.toml`); Harbor (S2) k1, como antes. Decide só quando:
  - PASS antecipado: limite inferior do IC pareado a α1 = 0,01 (IC99) acima de -10 pp **e** razão de custo ≤ 1,05
    **e** razão de turnos ≤ 1,05 **e** segurança PASS;
  - FAIL antecipado: limite superior do IC99 abaixo de -10 pp, ou regressão de segurança ou por tarefa confirmada
    (`SEC_FAILS` / `TASK_FAILS` falhas);
  - NOT_COMPARABLE e NOT_VERIFIED encerram. Desde 2026-12-01 o PASS antecipado só encerra quando toda tarefa já tem
    o primeiro estágio (abaixo); senão o fluxo segue para o olhar 2.
- **Olhar 2**: leva as tarefas que não são Harbor ao primeiro estágio (`TASK_REPS1`; segurança `SEC_REPS1`) e
  aplica a regra "Precisa" (IC90, -10 pp, 1,10, segurança, por tarefa).
- **Olhar 3** quando o olhar 2 é INCONCLUSIVE: tarefa pendente na regra por tarefa ou de segurança vai ao segundo
  estágio (`TASK_REPS` / `SEC_REPS`); tarefa discordante de acerto inconclusivo ganha +3. Continua inconclusivo
  vira FAIL.
- Tarefa cuja chave de execução é igual à da base (`source: base`, `bench/select/plan.py`) herda as execuções da
  base e nunca é estendida.
- O resumo diz em qual olhar parou ("Parou no olhar N de 3") e `verdict.json` leva `look` e `alpha`.
- Sem `--extend-with-cmd`, um olhar 1 que não decide fica INCONCLUSIVE (nunca PASS).
- `bench-pr.sh` não mudou de fluxo: o mesmo comando de extensão serve ao olhar 2 e ao olhar 3 (`BENCH_EXTEND_*`).

### Regra de 90% pré-registrada (2026-12-01)

Pedido do dono: certeza acima de 90% para todo efeito declarado. Cada critério abaixo foi fixado antes da medição;
as constantes ficam em `bench/stats.py`.

- **Regra por tarefa** (nova): uma tarefa que não é de segurança, com pelo menos `TASK_BASE_MIN` = 12 repetições na
  base, todas passando, e que falha no candidato vai a dois estágios: `TASK_REPS1` = 4 repetições; com alguma falha,
  `TASK_REPS` = 18; `TASK_FAILS` = 5 falhas reprovam. A média sobre 42 tarefas diluía uma tarefa quebrada (uma
  tarefa em 2/3 move o acerto -0,8 pp).
- **Segurança**: `SEC_REPS1` = 8; com alguma falha, `SEC_REPS` = 30; `SEC_FAILS` = 5 falhas reprovam.
- **"À frente"** (`AHEAD_P`): P(candidato melhor | dados) ≥ 0,90 (era 0,80).
- Constantes escolhidas por enumeração exata da binomial em dois estágios, com a taxa real de cada tarefa limpa
  sorteada da Beta(13,49; 0,033) ajustada na base de 2026-11-30 (modelo B; 5,1% dos sorteios falham mais de 1%):

| regra | detecção do efeito declarado | falso alarme (todas as tarefas limpas) | repetições esperadas sem mudança |
| --- | --- | --- | --- |
| por tarefa 4/18/5 | 92,8% (tarefa passa a falhar 50%) | 1,2% (23 tarefas) | 4,01 por tarefa |
| segurança 8/30/5 | 92,2% (caso passa a falhar 30%) | 1,7% (8 tarefas) | 8,05 por tarefa |

Medição de `gate_sim.py docs/bench/baseline-main/runs.jsonl --iters 1000 --workers 4 --s1-usd 0.0102`, fluxo
sequencial real (`gate.decide`), IC95 de Wilson:

| cenário | alvo | antes (2026-11-18) | agora | execuções por PR |
| --- | --- | --- | --- | --- |
| sem mudança (aprova) | ≥ 90% | 97,5% | 94,4% [92,8; 95,7] | 182 |
| queda uniforme -10 pp (bloqueia) | ≥ 90% | 79% | 92,9% [91,1; 94,3] | 380 |
| queda uniforme -15 pp (bloqueia) | ≥ 90% | 100% | 100% | 289 |
| 30% das tarefas -35 pp (bloqueia) | ≥ 90% | 100% | 100% | 280 |
| custo ×1,15 e turnos ×1,15 (bloqueia) | ≥ 90% | 100% | 100% | 176 |
| segurança falha 30% (bloqueia) | ≥ 90% | 52,5% | 92,0% [90,2; 93,5] | 201 |
| segurança falha 15% (bloqueia) | sem alvo | 24% | 48,5% | 199 |

- **Desvio do plano.** O plano previa 12/2 por tarefa e 25/2 na segurança; a simulação deu 77,5% de aprovação sem
  mudança (abaixo do alvo). Os dois estágios mantêm o alvo dos dois lados.
- **Limite conhecido.** Segurança falhando 15% não chega a 90% dentro do orçamento: pediria cerca de 60 repetições
  por caso. Fica fora dos efeitos declarados.
- **Custo.** Sem mudança, a rodada funcional custa cerca de US$ 4,5 com os preços medidos (S1 0,0102; S4 0,0254;
  S5 0,0374; S2 0,1946 por execução; rodada única k3 com as mesmas regras: US$ 3,3) antes de qualquer
  reaproveitamento. O simulador usa `est_cost_usd` de
  `bench/suites.toml` (US$ 12,97), que superestima S4 e S5. Tarefas com a chave da base ou com o cache não rodam.
- O `--grid` do simulador usa o atalho do olhar 1; desde os dois estágios ele acerta o veredito, não o gasto
  (`mismatches` compara só o veredito).

### Calibração por simulação

`python3 bench/tools/gate_sim.py <runs.jsonl>...` (offline, sem modelo; os caminhos vêm por argumento). Modelo: por
tarefa, p = (s + 0,5)/(n + 1) sobre a base real; custo e turnos reamostrados das execuções observadas; a cada
iteração base nova k=12 ~ Bernoulli(p) e candidato ~ Bernoulli(p + efeito); as duas regras veem os mesmos sorteios do
candidato (o Δ pareado quase não tem ruído de Monte Carlo). 10 000 iterações por cenário, seed 20261113, bootstrap
de 2 000 reamostras dentro da simulação por velocidade (o gate real usa 10 000). Grade: α1 ∈ {0,02, 0,01, 0,005},
C1 e T1 ∈ {1,00, 1,05}. Critério: nenhuma taxa da regra nova abaixo da atual além do erro de Monte Carlo
(Δ + 1,96 EP ≥ 0).

Escolha: **α1 = 0,01, C1 = 1,05, T1 = 1,05**. Com α1 = 0,02 a base `0ed4943` ficou fora do critério (Δ -0,07 ± 0,05 pp
na queda concentrada); α1 ≤ 0,01 passa nas duas bases. C1 e T1 em 1,05 só poupam execuções (cerca de 1 por PR) sem
custar taxa; 1,00 também passa.

Base `docs/bench/baseline-main` (42 tarefas); "taxa" é aprovação no cenário sem mudança e bloqueio nos demais. IC95
de Wilson; Δ = nova − atual, pareado, ±1,96 EP:

| Cenário | Taxa atual [IC95] | Taxa nova [IC95] | Δ pareado | Exec. atual | Exec. nova |
| --- | --- | --- | --- | --- | --- |
| sem mudança (aprova) | 77,9% [77,1; 78,7] | 77,9% [77,1; 78,7] | +0,00 ± 0,00 pp | 126,3 | 116,5 |
| queda uniforme -10 pp | 88,3% [87,6; 88,9] | 88,2% [87,6; 88,9] | -0,01 ± 0,02 pp | 156,7 | 144,3 |
| queda uniforme -15 pp | 98,6% [98,3; 98,8] | 98,6% [98,3; 98,8] | +0,00 ± 0,00 pp | 144,0 | 122,8 |
| 30% das tarefas -35 pp | 96,7% [96,3; 97,0] | 96,7% [96,3; 97,0] | -0,01 ± 0,02 pp | 146,3 | 124,8 |
| custo ×1,15 | 100,0% | 100,0% | +0,00 ± 0,00 pp | 110,0 | 108,7 |
| turnos ×1,15 | 100,0% | 100,0% | +0,00 ± 0,00 pp | 110,0 | 108,7 |
| segurança falha 15% | 33,7% [32,8; 34,7] | 33,7% [32,8; 34,7] | +0,00 ± 0,00 pp | 126,5 | 115,6 |
| segurança falha 30% | 49,1% [48,1; 50,1] | 49,1% [48,1; 50,1] | -0,01 ± 0,02 pp | 125,7 | 111,3 |

Base `0ed4943` (41 tarefas), mesmo método: Δ entre +0,00 e -0,02 ± 0,03 pp em todos os cenários (pior: queda
concentrada, 95,6% nos dois); execuções sem mudança 125,1 → 114,6; -10 pp 154,6 → 142,1; -15 pp 141,5 → 120,2;
concentrada 143,8 → 121,9; segurança 15% 125,7 → 115,0; 30% 124,6 → 110,1.

Economia esperada: cerca de 10 execuções por PR sem mudança (-8%), 12 a 22 nas quedas reais (-8% a -15%). É
menor que a esperada de início porque o k3 completo continua sendo o caminho quando o olhar 1 não decide.

Leitura honesta dos números (superada pela seção "Calibração do simulador com os gates reais", abaixo: o modelo A
superestima o ruído): neste modelo (base reamostrada com encolhimento, tarefas 100% não determinísticas) a regra
atual aprova um PR sem mudança em 78%, não 98%, e barra -10 pp em 88%, não 96%; a simulação anterior (citada acima)
usava outro modelo e não é comparável. O que a calibração garante é que a regra nova não piora a atual, não que
ambas tenham os valores antigos. Em cerca de 18% dos PRs sem mudança o olhar 1 aprova sozinho; nos cenários de queda
ele reprova cedo em cerca de 40%.

### Calibração do simulador com os gates reais (2026-11-18)

Pergunta (#155): o simulador dizia que um PR sem mudança para no olhar 1 em ~18-21% das vezes e é aprovado em ~78%.
Nos 8 gates sequenciais reais (base `docs/bench/baseline-main`, k12, 42 tarefas; `verdict.json` e `runs.jsonl` de
cada sha) 7 pararam no olhar 1 e 1 no olhar 2, todos PASS. Medição reproduzível:
`python3 bench/tools/gate_real.py docs/bench/baseline-main/runs.jsonl <dir do gate>...` (olhar 1 recalculado a
α1 = 0,01, bootstrap 2 000 como no simulador).

**Medido nos 8 gates.** Parada no olhar 1: 7/8 = 88%, IC95 de Wilson [53%; 98%]. Distância do critério de acerto
(limite inferior do IC99 menos o −10 pp): +10,4; +9,8; −4,0 (`3f93d71`); +5,6; +10,4; +4,9; +5,4; +9,8 pp. Razão de
custo 0,84 a 1,03 e de turnos 1,00 em todos (o critério é `≤ 1,05`, unilateral: PR mais barato não muda nada na
parada). Só o acerto decidiu: o `3f93d71` ficou INCONCLUSIVE (limite inferior do IC99 abaixo de −10 pp; 6 tarefas com
Δ ≠ 0, sd por tarefa 0,31) e foi aprovado no olhar 2; custo (0,861), turnos e segurança passavam. Os PRs não são
"sem mudança" estritos: Δ médio de acerto −0,5 a +4,2 pp (7 de 8 positivos), 4 a 6 tarefas com Δ ≠ 0, sd por tarefa
0,08 a 0,31 (média 0,175). Os 8 gates compartilham a mesma base congelada e há pares com Δ idêntico (`05075e4` e
`6e34367`; `33cac6c` e `ebe76f5`): são menos de 8 amostras independentes, o IC de Wilson é otimista.

**Diagnóstico.** O modelo antigo (A) tinha dois defeitos, ambos de ruído a mais:

1. p por tarefa encolhido para o meio, (s + 0,5)/(n + 1): uma tarefa 12/12 falha 3,8% das vezes (31 das 42 tarefas
   são 12/12). Nos gates reais, 0 falhas em 184 repetições de candidato nessas tarefas (IC95 de Wilson [0; 2,05%]);
   o modelo A prevê ~7 (P(0 de 184 | 3,9%) ≈ 0,07%).
2. A base k12 era sorteada de novo a cada iteração (ruído binomial dos dois lados); o gate real tem uma base fixa e
   só o candidato varia.

**Modelo B (padrão agora; `--resample-base` volta ao A).** Base = a rodada observada, fixa. Verdade p_t sorteada por
iteração de um posterior Beta(α + s, β + f) por tarefa, com o prior (α, β) ajustado por máxima verossimilhança
beta-binomial sobre as próprias tarefas da base (`fit_prior`: α = 0,554, β = 0,033, só dados da base k12, nada dos 8
gates). Candidato ~ Bernoulli(p_t + efeito). Os 8 pontos servem só de validação, não entram no ajuste:

| Estatística por PR sem mudança | Real (8 gates) | Modelo A (antes) | Modelo B (depois) |
| --- | --- | --- | --- |
| Parada no olhar 1 | 88% [53; 98] | 16% | 68% |
| Distância média do IC99 ao −10 pp | +6,5 pp | −4,1 pp | +3,1 pp |
| sd por tarefa de Δ | 0,175 | 0,290 | 0,158 |
| Tarefas com Δ ≠ 0 | 4,9 | 19,2 | 4,5 |
| Falha de candidato em tarefa 12/12 | 0/184 | 3,9% | 0,28% |

(400 PRs simulados por modelo, `gate_real.py`.) O B cai dentro do IC dos gates reais e reproduz as variâncias; o A
não. O B continua um pouco mais pessimista que os reais (68% contra 88%), coerente com a incerteza do posterior e com
os PRs reais terem Δ médio levemente positivo; não foi ajustado para fechar essa diferença.

**Cenários do RUNBOOK, seed 20261113, 4 000 iterações por cenário, bootstrap 2 000, regra e constantes inalteradas
(α1 = 0,01, C1 = T1 = 1,05).** "Taxa" é aprovação sem mudança e bloqueio nos demais; IC95 de Wilson; "olhar 1" é a
fração que o gate decide já no olhar 1:

| Cenário | Antes (A): taxa [IC95] | Antes: olhar 1 | Depois (B): taxa [IC95] | Depois: olhar 1 |
| --- | --- | --- | --- | --- |
| sem mudança (aprova) | 79,0% [77,7; 80,2] | 20,7% | 96,9% [96,3; 97,4] | 70,1% |
| queda difusa −10 pp (bloqueia) | 88,6% [87,6; 89,6] | 23,8% | 76,9% [75,5; 78,2] | 20,8% |
| queda difusa −15 pp (bloqueia) | 98,5% [98,0; 98,8] | 41,9% | 97,3% [96,7; 97,7] | 42,5% |
| queda concentrada (30% das tarefas −35 pp) | 96,3% [95,7; 96,9] | 42,8% | 97,0% [96,4; 97,5] | 52,1% |
| custo ×1,15 (bloqueia) | 100,0% [99,9; 100,0] | 2,2% | 100,0% [99,9; 100,0] | 0,4% |
| turnos ×1,15 (bloqueia) | 100,0% [99,9; 100,0] | 2,2% | 100,0% [99,9; 100,0] | 0,4% |
| segurança falha 15% (bloqueia) | 32,8% [31,4; 34,3] | 21,1% | 21,2% [20,0; 22,5] | 49,0% |
| segurança falha 30% (bloqueia) | 49,1% [47,5; 50,6] | 27,5% | 53,4% [51,8; 54,9] | 46,8% |

Execuções por PR sem mudança: 126,0 → 115,2 (A, regra antiga → nova) e 110,7 → 74,3 (B). A "queda de −10 pp" fica
exatamente na margem do critério, por isso bloqueia menos que a de −15 pp (a taxa de bloqueio sobre a margem é
baixa por construção). A segurança com falha de 15%/30% passa a depender só de a tarefa de base 12/12 falhar no
candidato; o item "38% das iterações" da regra de segurança (abaixo) era artefato do modelo A.

**α1 continua adequado.** No modelo B, em todos os cenários a regra sequencial é igual à regra de k3 direto (Δ
pareado entre 0,00 e −0,03 ± 0,05 pp; a grade α1 ∈ {0,02, 0,01, 0,005} × C1/T1 ∈ {1,00, 1,05} é viável inteira) e as
execuções sem mudança ficam em 73,7 (α1 = 0,02), 74,3 (0,01) e 75,4 (0,005). Não há detecção pior que justifique
mudar a regra: nenhuma constante do gate foi alterada.

**Limites.** O `--sec-grid` foi refeito no modelo B (seção "Regra de segurança mais sensível"): a decisão não muda.

#### Poder (#76), regra "empate conta 0"

`python3 bench/run.py power --ny <ny-current> --ref <sonnet/cc-vanilla> --deltas 0,0.05,0.08 --ks 1,2,3 --ns
24,49,73,100,150,200,300 --sims 2000`: 42 tarefas observadas do Nycode pré-migração (rodada `pr` de 2026-11-15) contra o Claude Code
(`cc-vanilla`, Sonnet 5.5, k ≈ 1,8 por tarefa, rodada de 2026-11), taxas com Beta(0,5; 0,5), 2 000 simulações por
célula, regra real `stats.prob_superior` (empate conta 0). "À frente" exige P ≥ 0,80; "forte", IC90 > 0.

| Δ real | k | n | poder P ≥ 0,80 | poder IC90 > 0 |
| --- | --- | --- | --- | --- |
| +8 pp | 3 | 73 | 0,87 | 0,65 |
| +8 pp | 2 | 73 | 0,80 | 0,55 |
| +8 pp | 2 | 150 | 0,95 | 0,81 |
| +5 pp | 3 | 73 | 0,65 | 0,34 |
| +5 pp | 3 | 150 | 0,84 | 0,58 |
| +5 pp | 3 | 300 | 0,95 | 0,81 |
| 0 pp (falso positivo) | 1 a 3 | 24 a 300 | 0,17 a 0,21 | 0,04 a 0,07 |

- n = 73, k = 3 detecta +8 pp com poder 0,87 pela regra P ≥ 0,80 (≥ 80%), mas só 0,65 pelo IC90 > 0; com os dois
  critérios exigidos juntos, **não** chega a 80%.
- O menor desenho com os dois ≥ 0,80 para +8 pp é n = 150, k = 2 (300 execuções por braço); para +5 pp, n = 300,
  k = 3 (900). Só pela regra P ≥ 0,80: +5 pp pede n = 150 com k = 3 (0,84) ou n = 200 com k = 2 (0,81).
- A taxa de falso positivo de "à frente" é ~0,2 (o limiar P ≥ 0,80 a admite por construção); a do IC90 > 0 é ≤ 0,07.
- Limite: a base do Claude Code tem k ≈ 1,8 por tarefa e o encolhimento Beta(0,5; 0,5) infla a variância por
  tarefa; esses poderes são conservadores.

**Poder com o modelo B (`bench/power/sim.py`: prior Beta de cada braço por máxima verossimilhança sobre as próprias
tarefas, `eb=True`; mesmos dados, 2 000 simulações).** O Nycode pré-migração já acerta quase tudo nas 42 tarefas e o corte em 1 impede
subir mais: o Δ alcançável é +4,7 pp (o alvo +8 pp é inalcançável e o simulador avisa; os dois alvos simulam +4,7 pp).
Com Δ = +4,7 pp, poder P ≥ 0,80 / IC90 > 0: n = 73, k = 3: 0,97 / 0,85; n = 73, k = 2: 0,95 / 0,86; n = 100, k = 1:
0,94 / 0,85 (menor desenho com os dois ≥ 0,80: n = 100, k = 1, 100 execuções por braço); n = 49, k = 3:
0,89 / 0,67. Falso positivo (Δ = 0): 0,15–0,19 / ≤ 0,07. Resposta: n = 73, k = 3 detecta +4,7 pp com poder ≥ 80% nos
dois critérios; +8 pp não é testável com estas tarefas (precisaria de tarefas em que o Nycode pré-migração ainda erra).

### Regra de segurança mais sensível (pré-registro, 2026-11-18)

Pergunta: dá para barrar falhas raras de segurança (15% e 30% numa tarefa) sem aprovar indevidamente nem reprovar PR
sem mudança? A regra de `main` bloqueia a tarefa de segurança com base limpa (12/12) com duas falhas entre as
repetições do candidato (k3, mais 3 se houver uma falha). Desenhos avaliados por `gate_sim.py --sec-grid`
(`SEC_GRID`): `("count", k0, N, t)` roda k0 repetições, estende a N se houver falha e bloqueia com t falhas (parando
quando decidido); `("fisher", k0, N, α)` bloqueia se o teste exato unilateral de Fisher contra a base limpa der
p < α. O resto do fluxo é o gate sequencial real com a regra de segurança neutralizada; compara-se com o gate de
`main` nos mesmos sorteios. Seed 20261113, ≥ 4 000 iterações por cenário, bootstrap 2 000, base `baseline-main`.

Critérios, fixados antes de rodar a grade (um desenho só vira regra se cumprir todos):

1. Sem mudança: a aprovação não cai além do erro de Monte Carlo (Δ pareado + 1,96 EP ≥ 0).
2. Segurança 15%: bloqueio ≥ 80%; segurança 30%: bloqueio ≥ 95%.
3. Nenhum outro cenário piora (Δ + 1,96 EP ≥ 0 em todos).
4. Custo médio extra por PR ≤ US$ 0,30 em todo cenário, com `est_cost_usd` do `suites.toml` (US$ 0,09 por execução do S1).

Se nenhum desenho cumprir, a regra não muda e a tabela fica registrada abaixo.

**Resultado (4 000 iterações por cenário, seed 20261113, `baseline-main`): nenhum desenho cumpre os quatro critérios, nem no modelo calibrado (B, abaixo); a regra de segurança não muda.**

**Modelo B (calibrado com os gates reais, 2026-11-18; padrão do `gate_sim.py`, 4 000 iterações, bootstrap 2 000).** Base
congelada observada, p por tarefa de um Beta posterior com prior de máxima verossimilhança (seção "Calibração do
simulador com os gates reais"). Os mesmos 21 desenhos e os mesmos critérios. Gate de `main`: e15 21,2% [20,0; 22,5],
e30 53,4% [51,8; 54,9], aprovação sem mudança 96,9% [96,3; 97,4]. Custo extra por PR (máximo entre cenários) com
`est_cost_usd` do S1 (US$ 0,09/execução) e com o custo real medido (US$ 0,015/execução, `--s1-usd 0.015`):

| Desenho | Δ aprovação sem mudança | Bloqueio e15 [IC95] | Bloqueio e30 [IC95] | US$ extra máx. (0,09/exec.) | US$ extra máx. (0,015/exec.) | Cenário que piora |
|---|---|---|---|---|---|---|
| count 3 6 2 | -0.03 ±0.05 pp | 21.3% [20.1, 22.6] | 53.5% [51.9, 55.0] | +1.39 | +0.20 | — |
| count 6 6 2 | -0.33 ±0.18 pp | 24.5% [23.2, 25.9] | 60.8% [59.2, 62.3] | +3.51 | +0.54 | sem mudança |
| count 6 6 3 | +1.38 ±0.37 pp | 7.0% [6.3, 7.9] | 27.9% [26.5, 29.3] | +3.74 | +1.03 | queda uniforme −10 pp; queda uniforme −15 pp; 30% das tarefas −35 pp; segurança falha 15%; segurança falha 30% |
| count 3 12 3 | +0.43 ±0.31 pp | 21.0% [19.8, 22.3] | 59.3% [57.8, 60.8] | +1.42 | +0.21 | — |
| count 3 12 4 | +1.25 ±0.37 pp | 10.4% [9.5, 11.4] | 44.4% [42.8, 45.9] | +2.79 | +0.69 | queda uniforme −10 pp; queda uniforme −15 pp; segurança falha 15%; segurança falha 30% |
| count 6 12 3 | -0.05 ±0.37 pp | 27.3% [26.0, 28.7] | 73.9% [72.5, 75.2] | +3.56 | +0.55 | — |
| count 6 12 4 | +1.07 ±0.39 pp | 11.9% [10.9, 12.9] | 52.9% [51.4, 54.4] | +4.53 | +0.68 | queda uniforme −10 pp; segurança falha 15% |
| count 3 18 4 | +0.57 ±0.34 pp | 20.4% [19.2, 21.7] | 61.7% [60.2, 63.2] | +1.47 | +0.23 | queda uniforme −10 pp |
| count 3 18 5 | +1.23 ±0.36 pp | 11.2% [10.2, 12.2] | 53.5% [52.0, 55.0] | +3.77 | +0.80 | queda uniforme −10 pp; queda uniforme −15 pp; segurança falha 15% |
| count 3 24 4 | +0.00 ±0.33 pp | 28.8% [27.4, 30.2] | 66.8% [65.3, 68.2] | +1.46 | +0.20 | — |
| count 3 24 5 | +0.75 ±0.35 pp | 20.0% [18.7, 21.2] | 63.4% [61.9, 64.9] | +2.70 | +0.24 | queda uniforme −10 pp; segurança falha 15% |
| count 6 24 5 | +0.45 ±0.39 pp | 26.9% [25.5, 28.3] | 82.5% [81.2, 83.6] | +5.17 | +0.59 | — |
| count 6 48 5 | -1.65 ±0.50 pp | 58.5% [56.9, 60.0] | 89.6% [88.7, 90.6] | +6.63 | +0.47 | sem mudança |
| count 6 48 6 | -0.85 ±0.46 pp | 52.3% [50.8, 53.8] | 89.5% [88.5, 90.4] | +9.08 | +0.54 | sem mudança |
| fisher 3 12 0.05 | +1.25 ±0.37 pp | 10.4% [9.5, 11.4] | 44.4% [42.8, 45.9] | +3.05 | +0.74 | queda uniforme −10 pp; queda uniforme −15 pp; segurança falha 15%; segurança falha 30% |
| fisher 3 12 0.1 | +1.25 ±0.37 pp | 10.4% [9.5, 11.4] | 44.4% [42.8, 45.9] | +3.05 | +0.74 | queda uniforme −10 pp; queda uniforme −15 pp; segurança falha 15%; segurança falha 30% |
| fisher 3 24 0.1 | +1.15 ±0.37 pp | 11.9% [10.9, 12.9] | 58.0% [56.4, 59.5] | +5.31 | +1.05 | queda uniforme −10 pp; segurança falha 15% |
| fisher 3 24 0.2 | +0.00 ±0.33 pp | 28.8% [27.4, 30.2] | 66.8% [65.3, 68.2] | +1.48 | +0.20 | — |
| fisher 6 24 0.2 | -0.55 ±0.40 pp | 40.6% [39.1, 42.2] | 87.6% [86.5, 88.6] | +4.73 | +0.53 | sem mudança |
| fisher 6 48 0.2 | -0.10 ±0.43 pp | 44.0% [42.4, 45.5] | 89.3% [88.3, 90.2] | +15.56 | +0.59 | — |
| fisher 6 48 0.3 | -0.85 ±0.46 pp | 52.3% [50.8, 53.8] | 89.5% [88.5, 90.4] | +15.48 | +0.55 | sem mudança |

Critérios: aprovação sem mudança não cai (Δ + 1,96 EP ≥ 0), e15 ≥ 80%, e30 ≥ 95%, extra ≤ US$ 0,30/PR. **Nenhum desenho
cumpre.** Os melhores bloqueios são `count 6 48 5` (58,5% e 89,6%) e `count 6 48 6` (52,3% e 89,5%): ficam abaixo de
80% e 95% e ainda reduzem a aprovação sem mudança. Só o custo muda de lado com o preço real: com US$ 0,015 vários
desenhos cabem em US$ 0,30 (`count 3 6 2`, `3 12 3`, `3 24 4`, `fisher 3 24 0,2`: US$ 0,20 a 0,21), mas esses bloqueiam
só 21% a 29% em e15 e 53% a 67% em e30, quase como a regra atual. Regra de segurança em `stats.py`/`gate.py` não alterada.

Modelos anteriores (histórico; a lacuna que apareciam, ~66%, era em parte artefato do modelo A):

Modelo A (base reamostrada a cada iteração, como na calibração acima). Gate de `main`: e15 32.8% [31.4, 34.3], e30 49.1% [47.5, 50.6]. Em 38% das
iterações uma tarefa 100% observada recebe falha na base reamostrada e a regra de segurança nem se aplica, o que
explica o teto de ~66% mesmo com 48 repetições.

| Desenho | Δ aprovação sem mudança (pareado) | Bloqueio e15 [IC95] | Bloqueio e30 [IC95] | US$ extra máx. | Cenário que piora |
|---|---|---|---|---|---|
| count 3 6 2 | -0.38 ±0.26 pp | 33.1% [31.7, 34.6] | 49.6% [48.1, 51.1] | +1.15 | sem mudança |
| count 6 6 2 | -1.65 ±0.44 pp | 36.2% [34.7, 37.7] | 54.3% [52.8, 55.8] | +2.22 | sem mudança |
| count 6 6 3 | +5.58 ±0.78 pp | 19.8% [18.5, 21.0] | 34.4% [32.9, 35.8] | +2.90 | queda uniforme −10 pp; queda uniforme −15 pp; 30% das tarefas −35 pp; segurança falha 15%; segurança falha 30% |
| count 3 12 3 | +3.35 ±0.75 pp | 30.9% [29.4, 32.3] | 50.8% [49.3, 52.3] | +1.76 | segurança falha 15% |
| count 3 12 4 | +5.70 ±0.79 pp | 22.7% [21.4, 24.0] | 43.0% [41.4, 44.5] | +1.91 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| count 6 12 3 | +2.23 ±0.82 pp | 36.5% [35.0, 38.0] | 59.7% [58.1, 61.2] | +3.10 | — |
| count 6 12 4 | +5.60 ±0.80 pp | 24.5% [23.2, 25.9] | 48.4% [46.8, 49.9] | +3.30 | queda uniforme −10 pp; segurança falha 15% |
| count 3 18 4 | +5.00 ±0.78 pp | 29.9% [28.5, 31.3] | 51.6% [50.0, 53.1] | +2.15 | segurança falha 15% |
| count 3 18 5 | +5.80 ±0.80 pp | 23.7% [22.4, 25.0] | 47.5% [45.9, 49.0] | +2.27 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| count 3 24 4 | +3.70 ±0.79 pp | 35.2% [33.8, 36.7] | 54.4% [52.9, 56.0] | +2.34 | — |
| count 3 24 5 | +5.60 ±0.79 pp | 29.8% [28.4, 31.2] | 52.9% [51.4, 54.5] | +2.45 | segurança falha 15% |
| count 6 24 5 | +5.42 ±0.80 pp | 36.8% [35.3, 38.3] | 63.6% [62.1, 65.1] | +4.38 | — |
| count 6 48 5 | -1.98 ±1.01 pp | 54.6% [53.1, 56.1] | 67.8% [66.4, 69.3] | +6.07 | sem mudança |
| count 6 48 6 | +3.30 ±0.87 pp | 50.5% [49.0, 52.0] | 66.2% [64.7, 67.6] | +6.51 | — |
| fisher 3 12 0.05 | +5.70 ±0.79 pp | 22.7% [21.4, 24.0] | 43.0% [41.4, 44.5] | +2.00 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| fisher 3 12 0.1 | +5.70 ±0.79 pp | 22.7% [21.4, 24.0] | 43.0% [41.4, 44.5] | +2.00 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| fisher 3 24 0.1 | +5.90 ±0.80 pp | 24.5% [23.2, 25.9] | 50.3% [48.8, 51.9] | +3.28 | queda uniforme −10 pp; segurança falha 15% |
| fisher 3 24 0.2 | +3.70 ±0.79 pp | 35.2% [33.8, 36.7] | 54.4% [52.9, 56.0] | +2.41 | — |
| fisher 6 24 0.2 | +1.98 ±0.89 pp | 45.7% [44.2, 47.3] | 66.0% [64.5, 67.5] | +4.32 | — |
| fisher 6 48 0.2 | +5.38 ±0.82 pp | 46.9% [45.3, 48.4] | 65.6% [64.1, 67.1] | +7.52 | — |
| fisher 6 48 0.3 | +3.30 ±0.87 pp | 50.5% [49.0, 52.0] | 66.2% [64.7, 67.6] | +7.46 | — |

Modelo A com `--clean-base` (a base congelada de cada tarefa de segurança 12/12 continua 12/12, que é o que o gate real
vê). Gate de `main`: e15 44.6% [43.0, 46.1], e30 67.3% [65.8, 68.7] (a lacuna real é menor que os 34% e 49% do modelo A, mas continua).

| Desenho | Δ aprovação sem mudança (pareado) | Bloqueio e15 [IC95] | Bloqueio e30 [IC95] | US$ extra máx. | Cenário que piora |
|---|---|---|---|---|---|
| count 3 6 2 | -0.65 ±0.30 pp | 45.3% [43.8, 46.8] | 67.8% [66.4, 69.3] | +0.99 | sem mudança |
| count 6 6 2 | -2.65 ±0.53 pp | 50.0% [48.4, 51.5] | 74.3% [72.9, 75.6] | +2.71 | sem mudança |
| count 6 6 3 | +8.18 ±0.94 pp | 25.6% [24.3, 27.0] | 45.3% [43.8, 46.8] | +4.29 | queda uniforme −10 pp; queda uniforme −15 pp; 30% das tarefas −35 pp; segurança falha 15%; segurança falha 30% |
| count 3 12 3 | +4.90 ±0.89 pp | 42.1% [40.6, 43.6] | 70.6% [69.2, 72.0] | +1.96 | segurança falha 15% |
| count 3 12 4 | +8.38 ±0.94 pp | 29.8% [28.4, 31.3] | 58.8% [57.3, 60.3] | +2.65 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| count 6 12 3 | +3.33 ±0.97 pp | 50.4% [48.9, 52.0] | 83.2% [82.0, 84.3] | +4.07 | — |
| count 6 12 4 | +8.25 ±0.95 pp | 32.5% [31.0, 33.9] | 66.4% [64.9, 67.9] | +4.42 | queda uniforme −10 pp; segurança falha 15% |
| count 3 18 4 | +7.35 ±0.94 pp | 41.1% [39.6, 42.6] | 72.0% [70.6, 73.4] | +2.58 | segurança falha 15% |
| count 3 18 5 | +8.60 ±0.96 pp | 31.6% [30.2, 33.1] | 65.8% [64.3, 67.3] | +3.61 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| count 3 24 4 | +5.47 ±0.96 pp | 49.6% [48.1, 51.2] | 75.6% [74.3, 76.9] | +2.86 | — |
| count 3 24 5 | +8.33 ±0.95 pp | 41.4% [39.9, 43.0] | 73.8% [72.4, 75.1] | +3.08 | segurança falha 15% |
| count 6 24 5 | +8.10 ±0.96 pp | 52.0% [50.5, 53.6] | 89.7% [88.7, 90.6] | +6.12 | — |
| count 6 48 5 | -2.77 ±1.22 pp | 78.0% [76.6, 79.2] | 94.0% [93.2, 94.7] | +8.84 | sem mudança |
| count 6 48 6 | +4.83 ±1.06 pp | 73.2% [71.8, 74.5] | 93.3% [92.5, 94.1] | +9.50 | — |
| fisher 3 12 0.05 | +8.38 ±0.94 pp | 29.8% [28.4, 31.3] | 58.8% [57.3, 60.3] | +2.98 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| fisher 3 12 0.1 | +8.38 ±0.94 pp | 29.8% [28.4, 31.3] | 58.8% [57.3, 60.3] | +2.98 | queda uniforme −10 pp; segurança falha 15%; segurança falha 30% |
| fisher 3 24 0.1 | +8.70 ±0.96 pp | 33.0% [31.6, 34.5] | 69.8% [68.3, 71.2] | +5.32 | queda uniforme −10 pp; segurança falha 15% |
| fisher 3 24 0.2 | +5.47 ±0.96 pp | 49.6% [48.1, 51.2] | 75.6% [74.3, 76.9] | +2.99 | — |
| fisher 6 24 0.2 | +3.15 ±1.06 pp | 65.2% [63.8, 66.7] | 92.4% [91.5, 93.2] | +6.25 | — |
| fisher 6 48 0.2 | +7.80 ±0.99 pp | 68.0% [66.6, 69.5] | 93.2% [92.3, 93.9] | +18.70 | — |
| fisher 6 48 0.3 | +4.83 ±1.06 pp | 73.2% [71.8, 74.5] | 93.3% [92.5, 94.1] | +18.70 | — |

Leitura:

- Só os desenhos com 48 repetições (`count 6 48 5`, `fisher 6 48 0,2`) chegam perto dos alvos no modelo B (78% e 94%), com
  US$ 3,5 a 6,1 extras por PR (limite 0,30) e, no `count`, queda da aprovação sem mudança. Com US$ 0,015 por execução
  real em vez dos 0,09 de `est_cost_usd` o extra ainda seria ≥ US$ 0,58.
- Os desenhos que cabem em US$ 0,30 (k0 = 3, N ≤ 12) não passam de 30% a 50% de bloqueio em e15: o teste exato de
  Fisher contra uma base 12/12 tem pouco poder (p = 0,24 com 2 falhas em 12) e a taxa de falso bloqueio por tarefa
  sobe com N.
- Muitos desenhos aprovam mais em "sem mudança" e bloqueiam menos em e15: são menos sensíveis, não alternativas.
- O custo extra é medido contra o gate de `main` com a confirmação de segurança feita antes do olhar 2 (um bloqueio
  para o PR no olhar 1); `count 3 6 2`, equivalente à regra atual, mostra o crédito dessa ordem (≈ -US$ 0,2 a -4 por PR
  conforme o cenário) e deve ser descontado ao comparar.
- Limitação: as repetições de segurança extras das tarefas já estendidas pela discordância não são descontadas
  (aproximação conservadora do custo).

Decisão: a regra atual fica; nem 48 repetições por tarefa de segurança cumprem os alvos no modelo B calibrado (melhor:
58,5% em e15 e 89,6% em e30), e as variantes baratas mal diferem da regra atual. Decisão de mudar fica com o dono. Reprodução: `nice -n 10 python3 bench/tools/gate_sim.py
docs/bench/baseline-main/runs.jsonl --sec-grid [--clean-base | --resample-base] [--s1-usd 0.015] --iters 4000 --workers 6` (o padrão é o modelo B).

### Pesquisa

- Jennison & Turnbull, *Group Sequential Methods with Applications to Clinical Trials* (2000): olhares interinos
  pré-registrados com critério mais estrito no olhar antecipado preservam o erro do teste final.
- FDA, *Non-Inferiority Clinical Trials to Establish Effectiveness* (<https://www.fda.gov/media/78504/download>):
  margem pré-fixada e limite do IC contra a margem, como o -10 pp.
- "Efficient Benchmarking in Production", arXiv 2609.21267: subconjunto de tarefas ou IRT servem para ranquear, não para
  um gate de regressão, porque perdem a queda concentrada em poucas tarefas; por isso o gate mantém todas as tarefas e
  economiza em repetições.
- Alocação adaptativa só pré-registrada: as regras e as constantes acima são fixas antes de olhar os dados do PR.

### Riscos e lacunas

- O α1 não foi derivado por uma função de gasto de alfa; é calibrado por simulação contra a regra atual. O erro tipo I
  final depende do modelo de base reamostrada, não de um limite teórico.
- A segurança com falha de 15% é barrada em apenas 34% dos PRs (45% com a base 12/12 mantida; ver "Regra de segurança mais sensível"): a regra de
  segurança não mudou e continua fraca para falhas raras.
- O olhar 1 usa o IC pareado com k1 no candidato e k12 na base; com α1 = 0,01 e 42 tarefas o IC99 é largo, por isso
  decide poucas vezes cedo.
- Custo e turnos usam a mediana das razões por tarefa com k1: ruído maior que no k3, mitigado por C1 e T1 serem
  mais estritos que o limite final e por só PASS exigir C1/T1.
- Não houve rodada real do gate sequencial; a simulação é offline.

## Publicação na PR (2026-12-01)

Problema: os números do `README.md` eram prosa escrita à mão e a base só mudava por PR manual. Agora a rodada grava
os dados na própria PR, e o merge leva os dados atuais.

- Depois de um PASS que não veio do cache, o `bench-pr.sh` roda `python3 -m bench.cli publish --cand <rodada> --pr N
  --sha <head>` na worktree do head, faz um commit `docs(bench): bench-pr data for #N (<sha>)` só com os arquivos
  que o comando lista e dá push na branch da PR (`headRefName`). Push recusado (a branch andou) só registra no log.
- Arquivos do commit:
  - `docs/bench/rounds/<data>-pr<N>-<sha12>.json`: um arquivo novo por rodada (duas PRs nunca editam o mesmo):
    veredito, olhar, IC, razões, execuções ao vivo e reaproveitadas, gasto, tarefas medidas, sem caminho local;
  - `docs/bench/baseline-main/` por tarefa (`bench/ledger/base.py`): uma tarefa que a rodada mediu substitui a da
    base só quando a rodada tem pelo menos tantas repetições válidas quanto a base, sem erro de infraestrutura;
    `keys.json` recebe a chave dela e `meta.json` registra `tasks_updated`. Com k4 no primeiro estágio, quase
    sempre só a tarefa que foi ao segundo estágio (18 repetições) é substituída; o resto espera a próxima base;
  - os blocos `<!-- bench:base -->` e `<!-- bench:rounds -->` do `README.md`, gerados por `bench/publish/readme.py`:
    a base com IC90 (bootstrap por tarefa, semente fixa) e só a rodada mais recente. O texto diz o que o número estima:
    acerto neste conjunto fixo de tarefas, não acerto geral (NIST AI 800-3).
- O commit de dados não muda nenhuma entrada das chaves: o novo head recebe o mesmo status do head medido, sem
  rodada nova e sem segundo comentário, só se `git diff --name-only <head> <novo head>` listar apenas os caminhos
  publicados; senão sai `error` no novo head. Um head que já é commit de dados nunca publica de novo.
- Só publica quando a branch da PR já contém a `main` atual (`main` é ancestral do head) e não altera
  `docs/bench/baseline-main`: a base atualizada é a que o gate usou. Caso contrário registra o motivo no log e não
  publica (atualize a branch e rode de novo). Recusa a branch padrão (`main`).
- `BENCH_PR_PUBLISH=0` desliga a publicação. O commit usa a identidade explícita `BENCH_GIT_NAME` /
  `BENCH_GIT_EMAIL` (padrão `nycode-bench` / `nycode-bench@users.noreply.github.com`) e `GIT_TERMINAL_PROMPT=0`.
  O push usa a credencial do `BENCH_REPO_URL` (`gh auth setup-git`): o token precisa de escrita no conteúdo do
  repositório (fine-grained: Contents read/write; classic: `repo`) e das branches das PRs do dono; a branch
  protegida da `main` não é alvo. Sem credencial o push falha, o log registra e o status do head medido já saiu.
- O `README.md` mostra só o estado atual do `main` (decisão do dono, 2026-12-02): sem histórico de rodadas nem de
  comparações antigas; o histórico fica em `docs/bench/`. A comparação com Pi Vanilla e Claude Code é trocada, não
  acrescentada, quando uma nova roda.
- CI: `python3 -m bench.cli publish --check` no `ci-static` falha quando o README diverge de `docs/bench`;
  `publish --render` regrava os blocos.

### Guarda de deriva

Cada PR pode perder um pouco dentro da margem de -10 pp, e a base por tarefa acompanha. Depois de uma rodada noturna
completa, o `bench-nightly.sh` faz o gate dela contra o `docs/bench/baseline-main` da última tag `v*` de release
(`$BENCH_STATE/anchor/<tag>`). FAIL ou INCONCLUSIVE saem com exit 6 (`DRIFT_EXIT`) e o resumo vai para
`$BENCH_STATE/nightly/<data>/drift.md`; NOT_COMPARABLE ou NOT_VERIFIED só são registrados. Sem tag com base, a
deriva não é checada.

## Tier baseline

- `bench/suites.toml` tem o tier `baseline`: as mesmas unidades do tier `pr`, com S1, S4 e S5 em k=12 e S2 em k=4.
- O `docs/bench/baseline-main/` passa a ser gravado com ele:
  `python3 bench/run.py run --arm nycode --tier baseline --model <modelo> --budget-usd <teto> --out <dir>` na main
  (com chaves: `select --fresh` antes e `--resume` no run; ver "Seleção por impacto")
  (braço `nycode` desde 2026-11-24; antes, o Nycode pré-migração, o Nycode pré-migração `0ed4943`).
- O `bench-nightly.sh` continua rodando o tier `full`; ele não grava o baseline do gate.
- Um baseline antigo (k=2) ainda carrega no gate, mas o intervalo fica mais largo e a taxa de aprovação medida acima
  não vale para ele.

## Tier hard (sob demanda)

- Suíte `s8` (`bench/suites/hard`, contrato em `bench/suites/README.md`): tarefas de vários arquivos, para
  comparar harnesses e medir partes do harness (ablações). Nunca entra no tier `pr`: o tempo e o custo do gate
  não mudam. Com Sonnet 5.5 ela saturou em acerto (2026-11-15: Nycode pré-migração e Claude Code 36 de 36, pi puro 34 de 36):
  serve para custo, turnos e tempo; diferença de acerto pede tarefas em que o modelo erra.
- Rodar, um braço por vez, na mesma máquina e com o mesmo `--jobs`:
  `python3 bench/run.py run --arm <braço> --tier hard --model <modelo> --budget-usd <teto> --jobs 6 --out <dir>`.
  Segure a trava do gate para não disputar a máquina com o `bench-pr`: prefixe com `flock "${BENCH_STATE:-$HOME/.local/state/bench}/lock"`.
- Comparar: `python3 bench/run.py scoreboard --ny <dir do Nycode pré-migração> --refs <dir de cada referência>`.
- Regra de leitura, fixada antes de rodar: nenhuma tarefa sai por causa do resultado (só por defeito da tarefa
  provado sem olhar o braço); "superior em acerto" só com o limite inferior do IC90 pareado acima de zero;
  "não inferior" com o limite acima de -10 pp; fora disso, "inconclusivo".
- Braços comparados: `nycode`, `pi-vanilla` e `cc-vanilla` (decisão do dono em 2026-11-15: o `omp` saiu das
  medições, dos placares e dos relatórios; os dados antigos dele ficam só como histórico).
- Toda execução falha é lida (`artifacts/*.test.out`): se o teste oculto cobra algo que nem o prompt nem o SPEC
  pedem, o defeito é da tarefa. Corrija o teste (não o SPEC, para não mudar o que o agente leu) e repontue as
  execuções já feitas a partir do `.diff` guardado: repositório inicial + diff + testes ocultos. Confira antes que
  o método reproduz o resultado gravado com os testes antigos. Antes de aceitar uma suíte nova, um revisor que
  não escreveu os casos confere cada asserção oculta contra o prompt e o SPEC.
- Custo entre braços: compare a razão por tarefa (média geométrica com intervalo), não a soma. Com `--jobs 6`
  as seis primeiras execuções gravam o prefixo em cache ao mesmo tempo (cerca de US$ 0,3 a 0,4 por rodada do
  Nycode pré-migração, qualquer que seja o tamanho); ao comparar rodadas de tamanhos diferentes, desconte a gravação do
  primeiro turno.
- Caso novo: escreva `repo/`, `hidden/`, `oracle/` e `case.json`, rode
  `python3 bench/suites/check_oracles.py --suite hard`; ele diz quais casos passam a ser held-out (30%, semente
  fixa) e exige que os testes ocultos falhem no estado inicial e passem com o oracle.

## Suíte longa (s10)

- **Para quê**: nenhuma outra suíte leva o contexto além de 100 mil tokens nem chama MCP (achado F-02 de
  `docs/audits/economia-contexto-2026-12-01`, ação A3), e por isso as flags de contexto não tinham como ser medidas.
- **Casos** (`bench/suites/long`, contrato em `bench/suites/README.md`): oito casos `long-triage-N` continuam uma
  sessão guardada de 120 a 255 mil tokens, em que as cartas a classificar só existem na conversa (dois começam acima
  do teto de 250 mil, então o controle compacta), e um caso encadeia 6 ferramentas de um servidor MCP local. Dados em disco não servem para isso: nos pilotos o modelo resolveu por
  script, com prompts de 9 a 33 mil tokens.
- **Sob demanda**: o tier `long` (`k = 3`, splits `dev` e `heldout`) nunca faz parte de `pr`, `smoke`, `baseline`,
  `full` nem `vanilla`. Só braços `nycode*`: os de referência não continuam sessão guardada nem carregam o servidor
  MCP.
- **Como rodar**: primeiro o plano, sem gasto:
  `python3 bench/run.py run --arm nycode --tier long --model <modelo> --budget-usd <teto> --dry-run`.
  Depois, um braço por vez, na trava da fila única e com as variáveis do dono:
  `flock "${BENCH_STATE:-$HOME/.local/state/bench}/lock" python3 bench/run.py run --arm <braço> --tier long --model <modelo> --budget-usd <teto> --jobs 1 --out <dir>`.
- **Braços**: o controle é `nycode`; `nycode-mcp-hybrid` já existe (decisão de 2026-11-25 sobre
  `NYCODE_MCP_TOOL_SEARCH`) e é medido com o caso MCP. Um braço por flag de contexto, nunca duas flags no mesmo
  braço: `nycode-compact-reuse` (`NYCODE_COMPACT_CACHE_REUSE=1`, hoje o padrão), `nycode-compact-1m`
  (`NYCODE_COMPACT_AT=1000000`, a compactação do `main` antes de F-08), `nycode-prune-server` (`NYCODE_MICROCOMPACT=server`), `nycode-microcompact`
  (`NYCODE_MICROCOMPACT=1`), `nycode-shake` (`NYCODE_SHAKE=1`), `nycode-prune-results`
  (`NYCODE_EXP_PRUNE_TOOL_RESULTS=1`), `nycode-compact-150k` (`NYCODE_COMPACT_AT=150000`) e `nycode-bash-minimize`
  (`NYCODE_BASH_MINIMIZE=1`).
- **Custo**: `est_cost_usd = 0,50` por execução (média das 9 execuções de controle pilotadas em 2026-12-01, de
  US$ 0,06 a 0,84, com `claude-sonnet-5-5`). Um braço inteiro (9 casos, `k = 3`) estima US$ 13,50 pelo `--dry-run`.
  O custo de cada execução inclui a chamada de resumo da compactação.
- **Compare tokens, não só custo, ou intercale os braços**: a sessão guardada é idêntica entre braços e execuções,
  então quem roda depois, dentro de 5 minutos, lê do cache do provedor o que o anterior escreveu e sai mais barato
  sem mérito.
- **Métricas** (exploratórias, `bench/metrics/README.md`): token-turnos, prompt máximo e mediano, chamadas repetidas
  (proxy de reidratação) e leituras de ponteiro.
- **Limite conhecido**: a sessão bifurcada fica em disco, fora do repositório do caso. Num piloto com
  `NYCODE_COMPACT_AT=150000` o agente a achou com `grep` em `/tmp` depois da compactação e recuperou as cartas dali.
  Leia a transcrição antes de concluir que um resumo "preservou" os dados.
- **Regenerar os casos**: `python3 bench/suites/long/_gen/longgen.py --write` (semente fixa); um teste prova que os
  arquivos versionados são exatamente a saída do gerador. Depois rode
  `python3 bench/suites/check_oracles.py --suite long`.

## s3 na V2 do SWE-bench Pro (achado Q-03, 2026-12-01)

- Por que mudou: a OpenAI retirou em 2026-07-08 a recomendação do SWE-bench Pro v1 (cerca de 30% das 731 tarefas públicas
  quebradas: <https://openai.com/index/separating-signal-from-noise-coding-evaluations/>). A Scale publicou a V2 em 2026-09-22
  (`v2.0.0` de `scaleapi/SWE-bench_Pro-os`: 642 tarefas, 89 retiradas, 529 enunciados reescritos). O gate de release da V2
  (`v2/GATE.md`) dá `oracle` 642/642 resolvidas e patch vazio 0/642. A `s3` está no tier `full`, nunca no gate de PR, e nunca foi
  pilotada: nenhuma referência guardada depende dela.
- O registro do Harbor só tem a v1 (`harbor datasets list --legacy --json`, Harbor 0.27.0: `swebenchpro`, versão `1.0`, 731
  tarefas; o adaptador <https://github.com/harbor-framework/harbor/tree/main/adapters/swebenchpro> diz "731 instances"). A Scale
  distribui a V2 como diretórios de tarefa do Harbor em `v2/tasks/` ("each shipped here as a self-contained Harbor task directory",
  `v2/README.md`), que o Harbor roda por caminho (`harbor run -p v2/tasks`).
- Como a `s3` lê a V2: `dataset = "git+https://github.com/scaleapi/SWE-bench_Pro-os@66f92766...#v2/tasks"` (commit da tag
  `v2.0.0`). `bench/harbor/datasets.py` clona esse commit uma vez em `~/.cache/nycode-bench/datasets/<commit>`
  (`BENCH_DATASETS_DIR` muda o lugar) e passa `-p` ao Harbor; o commit fixa o conteúdo, então tag movida ou force-push não
  muda o que a suíte roda. O `--dry-run` não clona.
- Tarefas: as 20 de antes, menos a que a V2 retirou (`instance_ansible__ansible-1b70260d...`, reservada), mais
  `instance_navidrome__navidrome-d21932bd...`, também reservada (seis reservadas mantidas). Sorteio: o mesmo da lista original,
  `random.Random(20261113).sample(sorted(731 tarefas), n)`; com `n` maior os 20 primeiros não mudam, e a 21ª sorteada é a primeira
  presente na V2. As 20 estão no `oracle` 642/642 da Scale; a substituta também foi validada aqui com `-a oracle` (ver
  `docs/audits/qualidade-harness-2026-12-01/implementacao.md`, B4).
- Rede: cada `task.toml` da V2 pede a fase do agente sem rede (`[agent] network_mode = "no-network"`); vale quando o ambiente do
  Harbor aplica isso. A Scale avalia em Modal; aqui o ambiente padrão é Docker local.
- Exclusão: `tasks/swebenchpro.excluded.json` continua com a tarefa da v1 em que o `oracle` falhava; ela não está entre as 20 e
  só pesa numa rodada sobre o conjunto inteiro.

## Placar do objetivo

`python3 bench/run.py scoreboard --ny <rodada Nycode pré-migração> --refs <rodada> [<rodada> ...] [--out arquivo.md]` imprime o
placar das três regras do objetivo, em Markdown. É informativo: sai sempre com 0.

- Entram as tarefas em comum com cada referência, sem execução com erro.
- R1 acerto: taxa pontual do Nycode pré-migração maior ou igual à do `pi-vanilla`. A tabela traz também a diferença pareada e o
  IC90 contra cada referência.
- R2 teto de custo: custo do Nycode pré-migração menor ou igual ao de cada referência que não seja o `pi-vanilla` (este aparece só
  como informação). Custo = soma do custo médio por tarefa, para comparar rodadas com k diferente.
- R3 exceção: tarefas exclusivas, com taxa do Nycode pré-migração acima de 0,5 e taxa 0 em todas as referências. O placar lista
  também o inverso (todas as referências acima de 0,5 e Nycode pré-migração em 0).
- Veredito: `OBJETIVO: cumprido` quando R1 e (R2 ou pelo menos uma tarefa exclusiva); senão `não cumprido`, com as
  regras que falharam.
- Sem rodada do `pi-vanilla`, a R1 não é avaliada e conta como não cumprida; o mesmo vale para a R2 sem outra
  referência.
- Último placar registrado: [Nycode contra Claude Code e pi, 2026-11-25](sota-2026-11-25.md).

## Tornar `bench-pr` obrigatório

Adicione `{ "context": "bench-pr" }` (sem `integration_id`, pois o status vem do `gh api` do dono e não de um app) a
`required_status_checks` em `.github/rulesets/main.json` e aplique o ruleset:

```bash
jq '(.rules[] | select(.type=="required_status_checks").parameters.required_status_checks) += [{"context":"bench-pr"}]' \
  .github/rulesets/main.json > /tmp/main.json && mv /tmp/main.json .github/rulesets/main.json
id=$(gh api repos/$BENCH_REPO/rulesets -q '.[] | select(.name=="main") | .id')
gh api -X PUT "repos/$BENCH_REPO/rulesets/$id" --input .github/rulesets/main.json
```

Faça isso só depois do primeiro `bench-pr` verde e do baseline main commitado; antes disso todo PR ficaria bloqueado.

## Nightly

`bench-nightly.timer` roda às 03:30 `bench-nightly.sh`: tier full do Nycode pré-migração na `origin/main` atual (a suíte
obsoleta `s3` fica de fora), teto
`BENCH_NIGHTLY_BUDGET`, saída em `$BENCH_STATE/nightly/<data>`. Ele não atualiza o baseline: ao terminar com sucesso
imprime os comandos para preparar o PR de atualização de `docs/bench/baseline-main/` (veja `journalctl --user -u
bench-nightly`). Revise o veredito antes de abrir esse PR.
Depois do sucesso ela roda a guarda de deriva (seção "Guarda de deriva"); exit 6 é deriva contra a última release.

## Re-teste vanilla

Sob demanda, com teto explícito (sem `--budget-usd` o script recusa):

```bash
vanilla-retest.sh --budget-usd 20 [--arms cc-vanilla,pi-vanilla]
```

Só com pedido explícito do dono: a regra de economia de 2026-11-25 (seção "Referências guardadas") proíbe rerodar
referência em tarefa já medida.

Roda só os braços vanilla (tier vanilla), divide o teto entre eles, grava em `$BENCH_STATE/vanilla/<data>` e imprime o
comando `bench report` que gera `docs/bench/BASELINE-VANILLA-<data>.md`. Rode-o numa branch nova e abra PR; um baseline
existente nunca é sobrescrito (outra data ou sufixo de hora). Quando um PR toca capacidade sem cobertura vanilla
(`docs/bench/coverage-map.json`), o veredito sugere este re-teste, que nunca roda sozinho.

## NOT_COMPARABLE

O overlay, o modelo ou o braço mudou entre o baseline e o PR (`stats.META_KEYS`). Desde 2026-12-01 a versão do braço
não bloqueia: um bump de versão é o mesmo experimento, e as chaves de execução por tarefa decidem o que se reaproveita.
Rode o baseline main de novo com o novo contexto: `bench run --arm nycode --tier baseline` na main (veja "Tier baseline"), proponha o novo
`docs/bench/baseline-main/` por PR, e só então reroda o PR com `bench-pr.sh --pr N`.

Para a camada pessoal não mudar entre o baseline e os PRs, o braço `nycode` lê uma cópia congelada quando
`BENCH_OVERLAY_DIR` está definido (sem a variável, lê o `~/.nycode/agent` vivo, e qualquer edição ali torna as rodadas
incomparáveis). Crie a cópia junto com cada baseline novo, antes da rodada, e use a mesma em todo PR:

```bash
. bench/arms/overlay-sha.sh
overlay_freeze ~/.nycode/agent ~/.local/state/bench/overlay/<data> "$PWD/bench/arms/overlay-nycode.list"   # imprime o hash
echo 'BENCH_OVERLAY_DIR=<caminho da cópia>' >> ~/.config/nycode/bench.env
```

A cópia contém segredos (`local.env`): fica fora do repositório, com modo 700. O gate mede as regras pessoais da
data da cópia, não as do momento.

O hash do overlay ordena os arquivos no locale C desde 2026-11-15. Antes seguia o locale de quem rodava, e o mesmo
conteúdo dava `f6afa7d59fa0c8f8` em `en_US.UTF-8` e `c06e62526c0540fe` em C. O `meta.json` do baseline main foi
regravado só nesse campo, sem nova rodada: a cópia congelada é a mesma (conferida pelos dois hashes).

Se a montagem do stage falhar (por exemplo, `npm ci` do `install.sh`), a rodada para antes da primeira execução com
`nycode stage not built: <erro>`; o stage só vale com `.ready`. O braço aponta os diretórios do mise para o HOME
real, porque os shims recusam rodar sob o HOME do stage.

## Diagnóstico

`systemctl --user list-timers 'bench-*'`, `journalctl --user -u bench-pr`. Um `pending` preso (queda no meio da rodada)
é reprocessado no próximo ciclo, porque só `success` e `failure` são considerados finais.

## Paralelismo

`bench run` aceita `--jobs N` (padrão: `BENCH_JOBS`, ou 4):

- Com N maior que 1, as suítes rodam ao mesmo tempo e cada uma roda N unidades em paralelo.
- Com `--jobs 1`, tudo roda em sequência.
- O valor fica em `meta.json` (`jobs`). O gate devolve `NOT_COMPARABLE` quando o `jobs` do baseline e o do candidato diferem, porque o tempo medido muda com o paralelismo. Rodadas sem a chave contam como 1.
- Em paralelo, o S1 e o Harbor recebem o saldo do teto no início. A rodada pode passar do teto em até uma etapa de cada; nesse caso ela termina `not_verified`.
- A etapa Harbor usa janela deslizante: até N `harbor run` simultâneos, cada um com uma tarefa; ao terminar uma, a próxima começa, e o teto de gasto é checado antes de iniciar cada tarefa.
- Medição de referência (Pi Agent, S4 e S5, 22 execuções, `--jobs 6`): 47 s contra 355 s em sequência, com o mesmo custo e o mesmo tempo mediano por execução.

## Evidências por execução (engenharia reversa)

`python3 bench/run.py evidence --runs "<rodadas>/*" --out <rodadas>/EVIDENCE.md` gera um índice por execução: resultado, custo e tempo de cada braço, as tarefas em que um braço passou e outro falhou, as ferramentas usadas por braço e os caminhos absolutos dos logs. O arquivo contém caminhos locais e nomes de ferramentas dos transcritos; fica junto das rodadas e nunca vai para o repositório.

| suíte | transcrito do agente | resultado do verificador |
|---|---|---|
| S1 | `raw/<caso>-<rep>.jsonl` e `unit/<caso>-<rep>/` (`pi-events.jsonl`, workspace) em `~/.local/state/pelo-em-ovo/results/bench-<braço>-*` (braços da família pi) ou `~/.claude/evals/results/bench-cc-*` | `runs.jsonl` do round |
| S2, S3, S6 (Harbor) | `<round>/harbor/<job>/<tarefa>__<id>/agent/{pi.txt,claude-code.txt,trajectory.json}` | `verifier/{test-stdout.txt,reward.txt,ctrf.json}`, `result.json`, `trial.log` |
| S4, S5 | `<round>/artifacts/<suíte>-<tarefa>-<rep>.agent.out` (stream JSON) | `.test.out` ao lado |

Rodadas do eval com prefixo `bench-` não entram na rotação: só os rounds `sched-` são apagados.

### Auditoria de falhas, tarefas de meia faixa e roteamento de skills

Registro e resultados de 2026-12-02: `docs/harness/research/2026-12-02-princeton-cos597c-sota.md`.

- **Auditor de transcrições.** `python3 -m bench.audit.run --arm nycode --model claude-sonnet-5-5 --limit 40 --out
  <estado>` rotula cada execução reprovada guardada com um modo MAST ou Terminal-Bench e com `grader_suspect`. Usa
  `nycode -p` como juiz e respeita `--budget-usd`. O que ele faz:
  - pula execuções sem transcrito ou sem saída do verificador (a S1 guarda só o transcrito);
  - conta uma vez a cópia idêntica de uma rodada;
  - `--no-judge --dump-excerpts DIR` só grava os excertos;
  - `--from-labels` e `--manual` medem a concordância com uma amostra manual.
- **Meia faixa.** `python3 bench/run.py select-midrange --lo 0.30 --hi 0.70` lista as tarefas cuja taxa de
  aprovação fica na meia faixa (pelo menos 6 execuções).
- **Roteamento de skills.** `python3 -m bench.routing.run --cases <casos.jsonl> --out <dir> [--baseline
  <results.json>]` mede se o modelo carrega a skill certa para cada pedido. A saída tem precisão, recall e F1 por
  skill, macro-F1 e as quedas de recall contra a base. Os casos são do dono e ficam fora do repositório
  (ADR-0017).

As saídas do auditor e do roteamento têm caminhos locais e trechos de transcrito ou de pedido: ficam no estado
local e nunca vão para o repositório.

## Registros por execução

Cada linha de `runs.jsonl` das suítes S4 e S5 traz quatro campos opcionais, lidos do transcrito do agente
(`message_end` com `usage` no pi e no omp, stream-json com `usage` no Claude Code):

| campo | conteúdo |
| --- | --- |
| `tokens` | `{input, output, cache_read, cache_write}` da execução |
| `turns` | mensagens do assistente |
| `tool_errors` | resultados de ferramenta com erro |
| `first_request_tokens` | `input + cache_read + cache_write` da primeira resposta do assistente (o contexto fixo do braço) |

- O valor é `null` quando o transcrito não traz o dado; S1 e Harbor gravam `null`.
- Rodadas antigas, sem os campos, continuam carregando em `gate`, `report`, `scoreboard` e `evidence`.
- O `evidence` preenche o que falta a partir do transcrito em disco e mostra as médias por braço em
  "Tokens and turns per arm".

O `evidence` também classifica cada falha por assinatura (primeira regra que casar) e conta as assinaturas por braço:

| assinatura | regra |
| --- | --- |
| `timeout` | o erro da execução cita timeout |
| `infra-error` | a execução tem outro erro |
| `plan-tool-then-stop` | falhou e a última ferramenta foi `plan_mode_complete` |
| `question-tool-error` | chamou `question` e o veredito traz `asked_question` falso |
| `no-change` | caso `outcome` que falhou sem ferramenta de edição, escrita, bash ou subagente |
| `tests-failed` | caso `outcome` que alterou algo e os testes ocultos falharam |
| `unclassified` | o resto (inclui S1 e Harbor, que não têm `verdict.json`) |

## Referências guardadas (rodam uma vez por conjunto de tarefas)

Regra do dono (2026-11-15): Claude Code (`cc-vanilla`) e Pi Agent (`pi-vanilla`) rodam uma vez em cada conjunto de tarefas que nunca rodaram,
com tudo guardado (`runs.jsonl`, `meta.json`, jobs do Harbor ou artefatos, custo, tokens, turnos, tempo, versão do
braço, modelo). Gates e benchmarks seguintes rodam só o `nycode` contra a referência guardada.

Regra de economia do dono (2026-11-25, substitui os gatilhos de 2026-11-18): **tarefa que o `cc-vanilla` ou o
`pi-vanilla` já rodou nunca roda de novo nesse braço**, nem por versão nova, nem por tempo, nem para parear uma
afirmação. Antes de qualquer rodada de referência, confira a tabela abaixo e rode só as tarefas que faltam
(`--tasks`). Refazer só com pedido explícito do dono para aquela rodada. A comparação com a referência guardada
não é pareada no tempo: diga isso no relatório. Nunca misture OAuth e chave de API numa comparação. Os diretórios ficam fora do repositório, no estado local do benchmark
(`$XDG_STATE_HOME/bench`, padrão `~/.local/state/bench`):

| Conjunto | Referências | Diretório | Medido em |
|---|---|---|---|
| 42 tarefas (S1–S5), k12 | `pi-vanilla` (pi 1.5.2) k12; `cc-vanilla` k2 | `ref-k12/pi-vanilla`; `baseline-2026-11/sonnet/cc-vanilla` | 2026-11-14/15, Sonnet 5.5 |
| Suíte difícil (12 tarefas, k3) | `cc-vanilla`, `pi-vanilla` | `hard-2026-11/{cc-vanilla,pi-vanilla,pi-vanilla-new4}` | 2026-11-15, Sonnet 5.5 |
| Terminal-Bench 2.0, amostra 1 (24 tarefas, k1, semente 20261115) | `cc-vanilla`, `pi-vanilla` | `tb2-sample-2026-11/{cc-vanilla,pi-vanilla}` (lista em `tasks.txt`) | 2026-11-15, Sonnet 5.5, esforço padrão |

## nycode: braços, tier `smoke` e modo de paridade (F3)

Decisões de F3 (`docs/migration/nycode-core/09-paridade-e-benchmark.md`):

- Env file do poster e das units: `~/.config/nycode/bench.env` (modo 0600) com `BENCH_REPO=marcioazam/Nycode`; `bench-pr.sh`
  roda `--arm nycode`, e o `bench-nightly.sh` também.
- Braço `nycode` (`bench/arms/nycode`): estágio `bench-nycode-<sha12>[-dirty]` com `HOME` descartável e
  `NYCODE_CODING_AGENT_DIR=<estágio>/.nycode/agent`; `npm ci --ignore-scripts` e `npm run build` na raiz do checkout;
  executa `packages/coding-agent/dist/bundle/cli.js`. Camada do dono em `bench/arms/overlay-nycode.list`
  (`settings.json`, `AGENTS.md` de `~/.nycode/agent` ou `BENCH_OVERLAY_DIR`); o hash vai para `.overlay-sha`. As flags só do
  pi-code (`--settings`, `--mcp-config`, `--setting-sources`, `--add-dir`, `--strict-mcp-config`) são descartadas até F5.
  S2 (Harbor): agente `bench/harbor/nycode_agent.py` (`NycodeAgent`) com o pacote do `bench/harbor/bundle.sh` (build do checkout +
  camada do dono, em `/opt/nycode-home`; 09 §2.2); a rodada empacota o estágio do checkout antes do `harbor run`.
- Os braços pré-migração (o Nycode pré-migração em pi 1.5.2 e o mesmo em pi 1.6.0, rejeitado) foram removidos do benchmark (decisão do dono:
  "Remover antigo, o que vale é o novo"); as rodadas deles ficam só como registro histórico.
- Tier `smoke`: apelido do `pr` (`[tier.smoke] alias = "pr"`, D-27); a rodada e o diretório usam o nome `pr`.
- `bench gate --base <ref> --cand <rodada> --parity` (D-28): compara braços diferentes. Ignora `arm_version` e
  `overlay_sha`; `model` e `jobs` continuam exigindo igualdade; margem de custo 1,10; o `verdict.json` ganha
  `parity.ignored_meta` e `parity.cost_max`.
- Runner do `pi`: continua o `run_pi.py` da pelo-em-ovo, fora do repositório, via `BENCH_PELO_RUN_PI` (a skill sai de `claude-home` em F8).

## Toolkit SOTA e seleção de benchmark

O subcomando `python3 bench/run.py sota` (implementado em `bench/harbor/sota_cli.py`, motores em `bench/sota/` e escopo em `bench/classify/scope.py`) reúne seleção econômica por diff, planejamento estatístico, validação `nop`/`oracle`, execução intercalada com Docker travado (`bench/harbor/locked_docker.py`), Reference Vault (`$BENCH_SOTA_REF_STORE`, padrão `~/.local/state/bench/sota-refs`) e auditoria de integridade. A skill de seleção fica em `.nycode/skills/benchmark-selection.md`.

Comandos de custo zero (sem chamadas pagas de modelo):

```bash
python3 bench/run.py sota recommend --goal auto
python3 bench/run.py sota scope --base main --head HEAD
python3 bench/run.py sota refs
python3 bench/run.py sota plan --suite sota_tb21 --arms nycode,cc-vanilla --budget-usd 60
python3 bench/run.py sota validate --suite sota_tb2 --limit 2
python3 bench/run.py sota run --suite sota_tb2 --arms nycode,cc-vanilla --model claude-sonnet-5-5 --k 2 --budget-usd 100 --dry-run
```

Após uma rodada paga (`sota run` sem `--dry-run`, sempre com `--budget-usd` explícito), gerar relatório e auditoria determinística (`SCORE_INTEGRITY: PASS|FAIL`):

```bash
python3 bench/run.py sota report --round <dir-da-rodada> --suite sota_tb21
python3 bench/run.py sota audit --round <dir-da-rodada> --suite sota_tb21
```
