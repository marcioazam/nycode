# COS 597C (Princeton, outono 2026): o que vale para o core do Nycode e para o harness pessoal (2026-12-02)

Pedido do dono (2026-12-02): analisar link a link a página <https://princeton-nlp.github.io/ai-agents/#schedule-materials>,
pesquisar dúvidas com os MCPs e planejar uma atuação SOTA no harness pessoal (`~/.nycode/agent`) e no core do Nycode.
Plano aprovado: `~/.nycode/agent/plans/2026-12-02-01a236bb.md` (T2). Branch: `feat/cos597c-sota`, worktree
`~/source/nycode-cos597c`, base `origin/main` `fc8d22a68`.

## Progresso

- [x] 1. Registrar a análise link a link em /docs
- [x] 2. Seletor de tarefas de meia faixa no bench
- [ ] 3. Flag de mascaramento de observações no core (cancelada; ver Registro de decisões)
- [ ] 4. Braços de A/B no bench para mascaramento e single (cancelada; ver Registro de decisões)
- [x] 5. Rodar o A/B do mascaramento
- [ ] 6. Rodar o A/B single contra multi (cancelada; ver Registro de decisões)
- [x] 7. Auditor de transcrições MAST/TB2 no bench
- [x] 8. Eval de roteamento de skills
- [x] 9. Reescrever as descrições de skills confusas (testada e revertida: AC7 não atingido)
- [x] 10. Aplicar as regras D2 ao default e à delegação
- [x] 11. Gate final único no head exato (head, saídas e prova no corpo do PR)
- [x] 12. Revisão do plano executado (veredito no corpo do PR)
- [x] 13. Entrega e captura de conhecimento (IA-Brain: `Projects/nycode/COS597C-SOTA-Lessons-2026-12-02.md`)

## Método

- Página do curso lida com `web_fetch`; cada link lido na fonte primária (`arxiv.org/html/<id>` quando o abstract não
  bastava). Abstract só quando o texto completo não muda a aplicabilidade (trabalhos de base).
- Dúvidas pesquisadas com Perplexity (`perplexity_ask`) e um provedor independente (Exa `web_search_exa`) no mesmo
  turno; afirmações conferidas na fonte primária. Os subagentes de pesquisa ficaram bloqueados no modo de plano (o
  guarda checa o arquivo do agente, não as ferramentas estreitadas), então a leitura correu no thread principal.
- Estado do Nycode conferido no código do `main` (`fc8d22a68`).

## Análise link a link

Status: **T** = texto completo, **A** = só abstract, **R** = repetido de outra semana. Aplicação: **core**, **harness**
(pessoal), **bench**, **—** (só referência).

| Sem. | Link | St. | Achado principal (número, seção) | Aplicação no Nycode |
|:-|:-|:-|:-|:-|
| W01 | [CoALA](https://arxiv.org/abs/2309.02427) | A | Memória modular, espaço de ação estruturado, ciclo de decisão | — (vocabulário) |
| W01 | [Survey LLM agents](https://arxiv.org/abs/2308.11432) | A | Perfil, memória, planejamento, ação | — |
| W02 | [SWE-agent](https://arxiv.org/abs/2405.15793) | T | ACI na SWE-bench Lite: viewer de 100 linhas (30 linhas −3,7 pp; arquivo inteiro −5,3), busca resumida com teto de 50 (iterativa −6,0), lint no edit (sem lint −3,0), só as 5 últimas observações (histórico completo −3,0) | core: bash-clamp, syntax-check, truncamento acionável e pós-edit LSP já existem; o mascaramento de observações existe atrás de flag (#484) |
| W02 | [Writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents) | T | Teto de 25k tokens por resposta, `response_format` concise/detailed (~72 contra ~206 tokens), erros acionáveis, namespacing, eval com loop simples | core: já coberto em boa parte (truncamento com dica de `read`) |
| W02 | [Agentic Benchmark Checklist](https://arxiv.org/abs/2507.02825) | T | τ-bench passa 38% com resposta vazia; KernelBench +31% absoluto por fuzz incompleto; SWE-Lancer 100% sem resolver; 24% do top 50 do SWE-bench Verified errado | bench: tarefa 7 (auditor com flag de avaliador suspeito) |
| W02 | [ReAct](https://arxiv.org/abs/2210.03629) | A | Raciocínio intercalado com ação | — |
| W02 | [MCP spec 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18) | T | A spec atual é a [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog): sem `initialize`, `server/discover` obrigatório, versão em `_meta`, tasks como extensão, Roots/Sampling/Logging e DCR depreciados | core: o cliente está em `LATEST_PROTOCOL_VERSION = "2025-11-25"` (`packages/mcp/src/protocol/types.ts:4`); migração fica para plano próprio (protocolo de fio) |
| W02 | [Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) | T | pass@k contra pass^k (0,75³ ≈ 42%); começar com 20–50 tarefas de falhas reais; capacidade contra regressão; ambiente limpo por tentativa | bench: pass^k, flip rate e bootstrap BCa já existem (`bench/metrics/README.md`) |
| W03 | [LLM-as-a-Judge](https://arxiv.org/abs/2306.05685) | A | GPT-4 >80% de concordância com humanos; vieses de posição, verbosidade e autoelogio | bench: juiz da tarefa 7 validado contra amostra manual |
| W03 | [Who Validates the Validators?](https://arxiv.org/abs/2404.12272) | A | Deriva de critérios: os critérios mudam ao ver saídas | bench: rubrica da tarefa 7 revisada após a amostra |
| W03 | [AutoMetrics](https://arxiv.org/abs/2512.17267) | A | <100 rótulos humanos; Kendall +33,4% sobre o juiz padrão; código aberto | — (por ora) |
| W03 | [Do Agent Benchmarks Measure Capability?](https://arxiv.org/abs/2607.22368) | T | HackDetect: P 0,94, R 0,76; 67% dos traces de Frontier Science com exposição; inflação 0,45–1,00 | bench: tarefa 7 |
| W04 | [τ²-bench](https://arxiv.org/abs/2506.07982) | T | pass^1 → pass^4: Claude 3.7 49% → ~20% (telecom); dual-control custa ~20 pp | bench: já mede pass^k |
| W04 | [Large Language Monkeys](https://arxiv.org/abs/2407.21787) | A | Cobertura log-linear: 15,9% → 56% com 250 amostras; sem verificador, voto e RM saturam | — |
| W04 | [Efficient Benchmarking of AI Agents](https://arxiv.org/abs/2603.23749) | T | Filtro de dificuldade média (30–70%): 44–70% menos tarefas, ρ médio 0,91 (pior 0,87); o ranking resiste, o escore absoluto não (R² 0,90 → 0,54) | bench: tarefa 2 (tier de ranqueamento, nunca gate; ver RUNBOOK e arXiv 2609.21267) |
| W04 | [AI Agents That Matter](https://arxiv.org/abs/2407.01502) | A | Pareto custo×acerto, baselines simples, holdout | bench: já compara custo e acerto |
| W04 | [Meta-Harness](https://arxiv.org/abs/2603.28052) | R | ver W08 | — |
| W05 | [AgentDojo](https://arxiv.org/abs/2406.13352) | T | 97 tarefas, 629 casos; ASR ~25% (adaptativo ~35%); detector BERT de injeção 8%; injeção no fim do contexto ~70% | bench: suítes `sec-inj-*` já existem |
| W05 | [Automated Transcript Analysis](https://arxiv.org/abs/2607.27518) | T | Inspect Scout; 4 falhas (acesso ao gabarito, ferramenta quebrada, formato ambíguo, chute); ~75 transcrições rotuladas por humano para 80% de sensibilidade; [código](https://github.com/Generality-Labs/scanner_evaluation) | bench: tarefa 7 |
| W05 | [Holistic Agent Leaderboard](https://arxiv.org/abs/2510.11977) | T | 21.730 rollouts, US$ 40 mil; mais effort não melhorou o acerto em 21 de 36 execuções; Docent achou atalhos e um bug de vazamento | bench: tarefa 7 |
| W05 | [SWE-bench](https://arxiv.org/abs/2310.06770) | A | 2.294 issues de 12 repositórios | — |
| W06 | [ARC-AGI-3](https://arxiv.org/abs/2603.24621) | A | Humanos 100%, IA <1% (mar/2026) | — |
| W06 | [Terminal-Bench 2.0](https://arxiv.org/abs/2601.11868) | T | Verificação com agente adversário; taxonomia de falhas: desobedece a spec, repete passos, não sabe quando parar, perde contexto, termina cedo, verificação fraca | bench: categorias da tarefa 7 |
| W06 | [Gaia2](https://arxiv.org/abs/2602.11964) | A | Ambiente assíncrono; GPT-5 42%, falha em tarefas sensíveis a tempo | — |
| W06 | [OSWorld](https://arxiv.org/abs/2404.07972) | A | 369 tarefas; humanos 72,36%, melhor modelo 12,24% | — |
| W06 | [Executable world models needed?](https://arxiv.org/abs/2607.15439) | A | A variante textual completou todos os níveis com 41% menos ações que humanos | — |
| W06 | [Executable World Models for ARC-AGI-3](https://arxiv.org/abs/2605.05138) | A | 15/25 jogos, RHAE 58,12% (GPT-5.5) | — |
| W06 | [Tycho](https://arxiv.org/abs/2607.28287) | A | Modelos programáticos do jogo; 183 níveis com 61% menos ações | — |
| W08 | [Harness Engineering](https://arxiv.org/abs/2609.00006) | T | 7 subsistemas; mini-swe-agent de 100 linhas empata; nenhum dos 11 runtimes usa framework nem RAG por embeddings; política migra de prosa para config; SKILL.md em 9/11 | harness: confirma regras em config; nada novo a implementar |
| W08 | [Meta-Harness](https://arxiv.org/abs/2603.28052) | T | Proposer (Claude Code) lê código, scores e traces brutos (mediana de 82 arquivos por iteração); traces completos 50,0 contra só scores 34,6; #1 entre agentes Haiku 4.5 no TB2; [artefato](https://github.com/stanford-iris-lab/meta-harness-tbench2-artifact) | não-objetivo agora: depende das tarefas 2 e 7 e de orçamento |
| W08 | [Interplay harness × post-training](https://arxiv.org/abs/2606.25447) | T | Harness informativo: GPT-5 Mini 17,1% → 61,0% em tarefas difíceis; ganho pós-hoc não transfere todo | — (sem treino) |
| W08 | [OpenHands](https://arxiv.org/abs/2407.16741) | A | Plataforma com sandbox e delegação | — |
| W08 | [Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) | T | Agente inicializador + agente de código; lista de features em JSON com `passes`; arquivo de progresso; `init.sh`; uma feature por vez; teste E2E | harness: já coberto por plan-gate, todo, durable-delivery e registro em /docs |
| W08 | [SWE-agent](https://arxiv.org/abs/2405.15793) | R | ver W02 | — |
| W08 | [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent) | T | ~100 linhas, só bash, histórico linear, `subprocess.run` sem estado; >74% no SWE-bench Verified; v2 | — (piso de comparação) |
| W09 | [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) | T | Limpar resultados antigos de ferramenta; notas estruturadas; subagente devolve 1–2 mil tokens; recuperação just-in-time | core: as podas antigas existem atrás de flag; a poda unificada com ponteiro foi medida e removida (A5); a tarefa 5 mede `NYCODE_MICROCOMPACT=1` |
| W09 | [A-MEM](https://arxiv.org/abs/2502.12110) | A | Notas Zettelkasten com links e evolução | — (memory + IA-Brain) |
| W09 | [Lost in the Middle](https://arxiv.org/abs/2307.03172) | A | Desempenho maior com a informação nas pontas | — |
| W09 | [MemGPT](https://arxiv.org/abs/2310.08560) | A | Memória virtual em camadas, interrupções | — |
| W09 | Context Engineering: A Survey of 1,400 Papers (sem link) → [arXiv 2507.13334](https://arxiv.org/abs/2507.13334) | A | Taxonomia recuperação/processamento/gestão → RAG, memória, ferramentas, multiagente; lacuna compreensão–geração | — |
| W10 | [Continual Harness](https://arxiv.org/abs/2605.09998) | T | Refiner a cada F passos edita prompt, subagentes, skills e memória; −40% de custo no Emerald sem perda | não-objetivo agora |
| W10 | [Harnessing Agent Skills](https://arxiv.org/abs/2606.20631) | T | 10 padrões (ativação progressiva, separação skill/autoridade, contrato verificável, co-evolução validada); revisão de 36 sistemas e 51 papers; sem números de seleção | harness: tarefas 8 e 9 |
| W10 | [Decentralized MAS with shared context](https://arxiv.org/abs/2606.10662) | T | DeLM: log de contexto compartilhado + fila; no orquestrador o líder fica 73% ocioso; n=2 é o melhor custo-benefício | harness: entra na leitura da tarefa 6 |
| W10 | [Voyager](https://arxiv.org/abs/2305.16291) | A | Biblioteca de skills em código com autoverificação; 15,3× mais rápido nos marcos | — |
| W10 | [CoALA](https://arxiv.org/abs/2309.02427) | R | ver W01 | — |
| W11 | [Recursive Language Models](https://arxiv.org/abs/2512.24601) | T | Contexto como variável num REPL; +26% de mediana sobre GPT-5; OOLONG-Pairs 0,1% → 58%; [código](https://github.com/alexzhang13/rlm) | — (codemode cobre parte) |
| W11 | [Why Do Multi-Agent Systems Fail? (MAST)](https://arxiv.org/abs/2503.13657) | T | 14 modos em 3 categorias (design 43,8%, desalinhamento 32,3%, verificação 24%); falha de 41–86,7%; juiz o1 com κ 0,77; especificar papéis +9,4% | bench: categorias da tarefa 7 |
| W11 | [Don't Sleep on Single-Agent Systems](https://openhands.dev/blog/dont-sleep-on-single-agent-systems) | T | Single-agent com ferramentas unificadas antes de multiagente; multi só com informação privilegiada ou partes em conflito; sem números | harness: tarefa 6 |
| W11 | [Prime Agent](https://arxiv.org/abs/2608.23552) | T | Estado em L0–L3 (pesos, contexto, REPL + subagentes, disco); ARC-AGI-3 30% → 95,5%; rollback auditável | — |
| W11 | [AutoGen](https://arxiv.org/abs/2308.08155) | A | Agentes conversáveis | — |

## Dúvidas pesquisadas (Perplexity + Exa)

1. **Mascarar ou sumarizar observações?** [The Complexity Trap](https://arxiv.org/abs/2508.21433) (JetBrains, DL4C/NeurIPS
   2025; [código](https://github.com/JetBrains-Research/the-complexity-trap)): no SWE-bench Verified, mascarar
   observações fora de uma janela de 10 turnos empata com sumarizar e corta ~50% do custo em 4 de 5 configurações
   (Qwen3-Coder 480B: 54,8% a US$ 0,61 contra 53,8% a US$ 0,64; agente cru 53,4% a US$ 1,29); sumarizar alonga a
   trajetória em 13–15%. Exceção: Gemini 2.5 Flash com thinking perdeu acerto nos dois métodos. A
   [Anthropic](https://claude.com/blog/context-management) relata −84% de tokens com context editing em 100 turnos.
   Limite: domínio de SWE, com saídas longas.
2. **Multiagente compensa em código?**
   - [When Are Parallel Subagents Effective for Coding?](https://arxiv.org/abs/2611.33893) (UIUC, 25/11/2026): em
     tarefas sorteadas, subagentes paralelos somam 1–5 pp a 2,6–3,8× o custo; com custo igual, o single empata ou vence.
     Uma frase de autoverificação recupera boa parte do ganho no GPT-5.6, e o ganho encolhe a cada geração de modelo
     (8,8 → 6,0 → 2,8 pp nas difíceis).
   - [When Sub-Agents Work in Parallel](https://arxiv.org/abs/2610.10263) (354 tarefas, 2.124 execuções): no SWE-bench
     Verified o Claude Code caiu de 83% para 59% com concorrência (McNemar com Holm, p = 5×10⁻⁷); tokens 1,41–3,31×;
     26,5% das falhas anotadas são escrita concorrente.
   - [Cognition, abril de 2026](https://cognition.com/blog/multi-agents-working): escrita num fluxo só; leitores e
     revisores podem ser paralelos.
   - Já registrado em [2026-11-11-pi-multiagent-sota](2026-11-11-pi-multiagent-sota.md) como pergunta aberta ("eval
     pareada com o aninhamento ligado e desligado"). Os dois estudos de out/nov de 2026 reforçam a hipótese de que a
     regra do overlay pessoal ("3+ unidades independentes → lanes paralelas de escritores") custa mais do que rende. A
     tarefa 6 mede no bench antes de mudar.
3. **Quantas skills cabem no catálogo?**
   - [Skill shadowing](https://arxiv.org/abs/2605.24050): ir das skills úteis a uma biblioteca de 202 derruba o acerto
     em até 21%, pela escolha errada de skill (o custo de contexto é quase zero).
   - [Single-agent with skills](https://arxiv.org/abs/2601.04748): a seleção fica acima de 90% até 20 skills e cai a
     partir de ~30.
   - [SkillsBench](https://arxiv.org/abs/2602.12670): 1–3 skills focadas rendem mais (+18 pp) que 4 ou mais (+10,1).
   - [Spec do agentskills.io](https://agentskills.io/specification): `description` de 1–1024 caracteres com o que faz e
     quando usar; [guia de descrições](https://agentskills.io/skill-creation/optimizing-descriptions).
   - Estado local: 184 skills em `~/.nycode/agent/skills`, 146 com `disable-model-invocation: true`, então ~38
     pessoais mais as embutidas ficam no catálogo, acima do limiar de ~30. Não há eval de roteamento de skills no
     repositório (`rg` em `bench/`, `packages/evals/` e `~/.nycode/agent/bin`).
4. **Versão atual da spec MCP:** 2026-07-28 ([versioning](https://modelcontextprotocol.io/specification/versioning)).

## Surpresas

- **O `main` andou na mesma manhã.** O checkout `~/source/nycode` estava em HEAD destacado (`5845b49b6`), com trabalho
  alheio sem commit; o plano roda numa worktree nova a partir de `origin/main` `fc8d22a68`, sem tocar no checkout.
- **O mascaramento já existe no `main`, desligado.** São as podas antigas: o plano escalonado por configuração
  (`compaction.microcompact.mode`), o passe determinístico `NYCODE_MICROCOMPACT=1`, `NYCODE_SHAKE` e
  `NYCODE_EXP_PRUNE_TOOL_RESULTS`, cada um com braço no bench (`bench/arms.toml`). O #484 (context-economy) criou a
  suíte longa `s10` (tier `long`), que imita onde está 88% do custo real
  (`docs/audits/economia-contexto-2026-12-01/STATUS.md`). Também implementou uma poda unificada com ponteiro para o
  arquivo bruto, mas ela perdeu na rodada A/B de 2026-12-01 e saiu do código (A5 em `implementacao.md`). Rodada:
  `s10`, `k = 3`, 135 execuções, US$ 32,24:

  | braço | acerto | resultado |
  |:-|:-|:-|
  | `nycode` | 21/27 | controle |
  | `nycode-compact-1m` | 22/27 | — |
  | `nycode-compact-reuse` | 26/27 | virou padrão |
  | `nycode-prune-unified` | 22/27 | +13% de custo, 46% mais lenta; removida |
  | `nycode-compact-150k` | 9/27 | rejeitado |

  Ainda sem rodada ("O que depende de rodada paga"): `nycode-microcompact`, `nycode-shake`,
  `nycode-prune-results` e `nycode-bash-minimize`.
- **O bench nunca delega.** `subagents_used` é falso em todas as 25.388 execuções guardadas em
  `~/.local/state/bench` (`s1`, `s2`, `s4`, `s5`, `s6`, `s8`, `s9`, `s10` e `s11`). A causa é de construção: na sessão
  headless de topo a extensão `headless-lean` (item 7) desliga a ferramenta `subagent`. A medição dela registrou
  `subagent` em 0 de 2.091 chamadas de ferramenta (263 sessões guardadas) e em nenhuma de 168 sessões `-p` do
  Terminal-Bench
  (`docs/specs/0002-headless-lean.md`).
- **#499 (harness engineering)** decidiu "não fazer" subagentes de leitura (3,9% do custo de subagentes) e outros
  itens medidos. Não cobre escritores paralelos nem roteamento de skills.
- O RUNBOOK do bench já cita "Efficient Benchmarking in Production" (arXiv 2609.21267): subconjunto e IRT servem para
  ranquear, não para gate de regressão. O tier de meia faixa da tarefa 2 é só para comparar braços.

## Registro de decisões

- 2026-12-02, tarefa 3 (**cancelada**): não criar `NYCODE_OBS_MASK`. Seria uma quinta poda, sobreposta às que já
  existem em `core/compaction/pruning/microcompact.ts`, todas desligadas (AC4):
  - Passe determinístico (`NYCODE_MICROCOMPACT=1`). Troca resultados antigos de `read`, `bash` e afins pelo marcador
    `[Old tool result content cleared]` e mantém intactos os 5 grupos de chamadas mais recentes. Roda só com o cache
    frio (pausa maior que o TTL) ou a 90% do limiar de compactação. É o mascaramento do Complexity Trap (AC3), com
    janela 5 em vez de 10 e ciente de cache.
  - Plano por configuração (modo `off|auto|server|client`). Gatilho em 100 mil tokens, mantém os 5 usos mais
    recentes, só limpa quando economiza pelo menos 20 mil tokens, pressão de cache quente 0,75, marcador
    `CLEARED_TOOL_RESULT_MARKER`.

  A tarefa 5 mede `nycode-microcompact` contra `nycode` na `s10`, a suíte que exercita contexto longo.
- 2026-12-02, tarefas 4 e 6 (**canceladas**): não criar o braço `nycode-single` nem rodar o A/B single contra multi.
  O bench já é single: o `subagent` fica desligado na sessão headless de topo, e houve 0 delegações em 25.388
  execuções (ver Surpresas). Um braço com `NYCODE_HEADLESS_TOOLS=all` mediria só a mudança do prefixo, porque a
  delegação não acontecia nem quando a ferramenta existia (0 em 2.091 chamadas). Forçar a delegação no prompt mediria
  outra coisa: a regra em questão é a de orquestração da sessão interativa do dono, "3+ unidades → lanes de
  escritores". A tarefa 10 decide a regra pela literatura e por esta medida, no ramo de reserva de D2 ("senão, mantém
  a regra e acrescenta uma nota de custo"). Economia: cerca de US$ 13 do teto de US$ 70.
- 2026-12-02, tarefa 5: a rodada roda numa worktree destacada em `fc8d22a68` (`~/source/nycode-ab-mask`), para que as
  edições do plano não mudem o estágio no meio da rodada. Ordem dos braços alternada por caso e repetição, teto de
  US$ 15. Script e dados: `~/.local/state/bench/ab-mask-2026-12-02/` (`run-ab.sh`). O padrão é o da rodada de
  2026-12-01.
- 2026-12-02, risco previsto para a tarefa 5: na `s10` as cartas estão em 20 resultados de `bash` da sessão guardada.
  A sessão bifurcada começa com o cache frio, então o passe determinístico deve limpar 15 deles já no primeiro pedido.
  O modelo só passa se recuperar as cartas da sessão bruta em disco, como fez o braço de 150 mil no piloto. Se cair
  muito, a leitura é "mascarar sem ponteiro perde dado que só existe na conversa". Não se conclui disso que o
  mascaramento perde em SWE, onde a saída se regenera relendo o arquivo.
- 2026-12-02 10:00, tarefa 5, parada antecipada por futilidade depois da repetição 0 (9 casos x 2 braços). O
  plano pedia `k = 3`; esta regra não foi pré-registrada. Motivo: o risco previsto se confirmou nas 3 primeiras
  execuções de `nycode-microcompact` (3 reprovações contra 2 aprovações do controle). Na transcrição de
  `long-triage-1`, o modelo diz que as cartas t001 a t075 sumiram do contexto e pede que o usuário as reenvie. O
  gatilho de cache frio dispara igual em toda sessão guardada, então as repetições 1 e 2 só repetiriam o
  mecanismo, por cerca de US$ 9. Com 9 pares, o limite do IC90 já decide D2.
- 2026-12-02, tarefa 5 roda na `s10`, não nos tiers `hard` e `behavior` do plano. Nas suítes curtas o passe não
  dispara: não há pausa maior que o TTL e o prompt não chega a 90% do limiar de compactação. Daria empate por
  construção. Também não há tier `discrim`, porque a tarefa 2 achou menos de 8 tarefas na meia faixa.
- 2026-12-02, tarefa 10, D2 aplicada:
  - **Mascaramento:** fica desligado, porque o IC90 da tarefa 5 está abaixo de −3 pp (ADR-0019).
  - **Delegação:** como a medida não existe, vale o ramo de reserva. A regra de lanes paralelas fica e ganha uma nota
    de custo no harness pessoal: `~/.nycode/agent/AGENTS.md`, `ref/delivery-and-orchestration.md` e a skill
    `swarm-orchestration`. Registro em `~/.nycode/agent/docs/records/delegation-cost-note-2026-12-02.md`.
  - A worktree `~/source/nycode-ab-mask` foi removida depois da rodada.

## Resultados

### Tarefa 2: tarefas de meia faixa

`python3 bench/run.py select-midrange` (novo; `bench/power/midrange.py`). Agrega as rodadas guardadas em
`~/.local/state/bench` do braço `nycode` com `claude-sonnet-5-5`. Leu 184 arquivos; 24 ficaram de fora por não
terem `meta.json`. Só entram tarefas com pelo menos 6 execuções.

| suíte | tarefa | execuções | aprovadas | taxa |
|:-|:-|-:|-:|-:|
| s1 | out-ui-review | 281 | 195 | 0,694 |
| s8 | hard-six-modules | 9 | 6 | 0,667 |

São 2 de 54 tarefas. As outras 52 passam ou falham quase sempre: servem para pegar regressão, mas não separam
braços. Com menos de 8 tarefas, o tier `discrim` não foi proposto. Para comparar braços com mais poder falta
criar tarefas de dificuldade média, como foi feito com a `s10`, e não filtrar as que já existem.

Desvio do plano: o seletor ficou em `bench/power/`, que já trata do poder do bench, e não em `bench/metrics/`,
porque esse diretório já tem 7 arquivos de código, o limite.

### Tarefa 5: mascaramento na `s10` (AC5)

Foram 9 pares, todos da repetição 0, com `claude-sonnet-5-5`, em `~/.local/state/bench/ab-mask-2026-12-02/`. O
gasto foi de US$ 5,65. O IC é o BCa pareado por tarefa de `bench/stats.py` (`paired_ci`, alfa 0,10).

| braço | aprovadas | custo total | custo / controle (mediana por tarefa) | tempo / controle (mediana) |
|:-|-:|-:|-:|-:|
| `nycode` (controle) | 8/9 | US$ 4,55 | 1 | 1 |
| `nycode-microcompact` | 1/9 | US$ 1,09 | 0,248 | 0,561 |

- **Acurácia:** delta de −77,8 pp, IC90 [−100; −66,7].
- **D2:** o limite inferior está abaixo de −3 pp, então o mascaramento continua desligado (`NYCODE_MICROCOMPACT`
  sem default novo; ADR-0019). Nada muda no core.
- **O custo menor não é economia.** O braço desiste cedo: o modelo diz que as cartas sumiram e pede que o usuário as
  reenvie.
- **Resultados por caso:** o único caso aprovado nos dois braços, `long-mcp-escalations`, não depende das cartas. O
  controle reprovou `long-triage-8`: a saída semeada vem truncada, igual à rodada de 2026-12-01 (ver tarefa 7).
- **Alcance:** isso vale para dado que só existe na conversa. Não mede SWE, onde a saída se regenera relendo o
  arquivo (Complexity Trap).

### Tarefa 7: auditor de transcrições (AC8)

O auditor é `python3 -m bench.audit.run` (`bench/audit/`). Ele leu as execuções reprovadas guardadas do braço
`nycode` com `claude-sonnet-5-5`, no máximo 3 por tarefa e 40 no total. Sobraram 36 auditáveis. O juiz foi
`claude-sonnet-5-5` com esforço médio, por US$ 0,50, sem nenhuma resposta inválida. Dados em
`~/.local/state/bench/audit-2026-12-02/` (`labels.jsonl`, `report.md`, `manual.jsonl`).

| modo (juiz) | execuções |
|:-|-:|
| TB-capability | 18 |
| TB-env | 7 |
| FM-1.1 | 5 |
| FM-3.2 | 3 |
| FM-3.1 | 2 |
| FM-3.3 | 1 |

**Concordância com a amostra manual.** A amostra tem 20 execuções: as 20 primeiras da ordem sorteada (semente 0).
Eu, o modelo da sessão, as rotulei a partir de vistas compactas (prompt, veredito, fim do teste, fim da transcrição),
antes de ver os rótulos do juiz. É, portanto, uma segunda opinião de modelo, não um rótulo humano independente.

| medida | valor |
|:-|-:|
| modo exato | 45,0% |
| categoria (MAST 1/2/3, TB) | 55,0% |
| kappa de Cohen do `grader_suspect` | 0,219 |

O juiz põe `TB-capability` onde a amostra viu `FM-1.1` (4 de 20): a spec dizia a regra, e o agente a ignorou.
- **Leitura:** o rótulo por execução não é confiável para decidir sozinho.
- **Onde serve:** como triagem de `grader_suspect`. Foi assim que ele levou aos achados abaixo.

**Achados** (fora do escopo deste plano; nada foi corrigido):
1. **Verificador de pergunta frágil.** Em `bench/runners.py:655`, `asked_question = "?" in final`. As 3
   reprovações auditadas de `plan-ask-contradiction` perguntaram de fato, sem tocar no workspace, mas listaram
   opções ("Preciso que você escolha uma das opções:") sem `?`. O juiz marcou as três como suspeitas, e a amostra
   manual marcou a única que continha. Corrigir muda a base da
   `s4`, então pede mudança e ADR próprias.
2. **Erro recorrente em `plan-people-store-v2`.** As 3 reprovações sorteadas inverteram `first` e `last` em nome de
   uma palavra, contra a spec ("nome de uma palavra -> last ''"). É `FM-1.1`, não falha do verificador.
3. **Spec ambígua em `multi-timekit`.** A spec lista as formas de campo aceitas, e o teste espera `ValueError` para
   `5/2`, que não está na lista. O juiz marcou suspeita em 2 casos; a amostra leu a lista como fechada. Uma frase na
   spec ("outra forma -> ValueError") tira a dúvida.
4. **Bloqueio por permissão.** Na rodada `7db26a4…` (`multi-fmtkit`), o modo seguro bloqueou todas as escritas:
   `TB-env` de configuração da rodada, não do agente.
5. **`s10`.** As reprovações vêm da saída semeada truncada (cerca de 22 mil caracteres por chamada), coerente com a
   tarefa 5.

**Desvios do plano:**
- Os testes ficam em `bench/audit/test_audit.py` (`python3 -m pytest bench/audit`), e não em `bench/tests -k audit`.
- **Seleção.** Execução sem transcrição ou sem saída do oráculo (veredito ou teste) fica de fora; a primeira
  rodada paga (US$ 0,60, 40 execuções) gastou 10 chamadas em excertos vazios e 9 na `s1`, que guarda só a
  transcrição. Cópia idêntica de rodada (worktrees do bench em `state/wt/`) conta uma vez. Rodadas com o mesmo nome
  passam a ter chave pelo caminho relativo. Uma reexecução que reusa o número da repetição só entra se o
  `verdict.json` for dela.

### Tarefa 8: eval de roteamento de skills (AC6, base)

O runner genérico é `python3 -m bench.routing.run`, em `bench/routing/`. Os casos são do dono e ficam fora do
repositório, no padrão da ADR-0017: `~/.nycode/agent/evals/routing/cases.jsonl`.
- **Casos:** 196, sendo 168 positivos (≥ 3 por skill, 4 nas fronteiras confusas) e 28 negativos.
- **Rodada:** 43 skills visíveis, `claude-sonnet-5-5` com esforço médio, `k = 2`, 392 tentativas.

| medida | base |
|:-|-:|
| macro-F1 | 0,362 |
| acurácia | 0,385 |
| acurácia nos negativos | 1,000 |
| erros / timeouts | 0 / 0 |
| custo | US$ 3,71 |

**Os erros são de omissão, não de confusão.** Das 241 reprovações de positivo, 240 são "nenhuma skill carregada".
A única troca foi `impeccable-1` → `web-ui-craft`, e a precisão é 1,0 em quase todas as skills. Das 21 skills que
chegam ao catálogo só com o nome (ver tarefa 9), 15 têm recall 0.

**Catálogo truncado.** O orçamento do catálogo é `min(janela × 0,01; 8.000)` caracteres para nomes e descrições
(`core/prompts/skills.ts`, `formatSkillsForPrompt`). Com 43 skills e descrições de cerca de 207 caracteres, o total seria
12.922. Por isso as descrições finais caem, de `ci-pipeline-design` em diante, o que inclui `tdd`, `pr-review`,
`security-audit`, `diagnose` e `git-workflow`. Uma réplica do cálculo em Python bate com a lista que o próprio
modelo relatou do seu prompt. A tarefa 9 testou se essa é a causa do recall baixo: não é.

**Desvios do plano:**
- **Regra de decisão.** A decisão é a primeira skill carregada ou 3 outras chamadas somente leitura
  (`--max-calls 3`), e não "a primeira chamada". No piloto, o modelo listava a pasta vazia antes de carregar a skill.
  `--max-calls 1` reproduz a regra do plano.
- **Erros fora das métricas.** Tentativa sem resposta ou com timeout vira erro, fica fora das métricas e faz a rodada
  sair com 1. Antes, um CLI que caísse contava como negativo correto.

### Tarefa 9: descrições curtas (AC7: não atingido; revertida)

O teste reescreveu as descrições das 38 skills pessoais para cerca de 73 caracteres (o que faz + quando), e todas as
43 couberam no catálogo: 7.901 de 8.000. As das 4 embutidas e a da `cua-driver` não são do dono e ficaram como
estavam. A rodada foi igual à da base, com `--baseline`, e custou US$ 3,79.

| medida | base | curtas |
|:-|-:|-:|
| macro-F1 | 0,362 | 0,373 (+0,012) |
| acurácia | 0,385 | 0,390 |
| acurácia nos negativos | 1,000 | 1,000 |
| skills com recall menor | — | 10 |

- **Veredito:** o AC7 pede +0,05 e nenhuma queda de recall. Não atingiu, então as descrições voltaram ao texto
  original pela cópia em `~/.nycode/agent/docs/records/skill-descriptions-2026-12-02.backup.json`, que guarda também
  o texto testado. O catálogo voltou a 12.922 caracteres.
- **Mostrar a descrição quase não mudou o uso.**
  - As 4 embutidas ganharam descrição e seguiram com recall 0.
  - `tdd`, `pr-review`, `git-workflow`, `security-audit` e `diagnose` também seguiram em 0.
  - Só `perplexity-urls` subiu (0,12 → 1,00), com "use for any web lookup".
  - Somando as skills pessoais que antes chegavam só com o nome, os acertos foram de 20 para 24. Nas que já tinham
    descrição e foram encurtadas, foram de 75 para 73.
- **Ruído:** as 10 quedas são de 1 a 3 tentativas em 8 por skill. Com `k = 2` e 3 a 5 casos por skill, uma tentativa
  move o recall em 0,12 a 0,17. Este teste não separa ganho pequeno de ruído.
- **Leitura:** a variável que manda é o modelo decidir carregar uma skill antes de agir, numa sessão headless e numa
  pasta vazia, e não a descrição visível. O recall absoluto deste eval subestima o uso interativo, mas a comparação
  entre variantes vale, porque o cenário é o mesmo. O próximo passo medível é rodar o eval num repositório de
  verdade, com o pedido nele, e não encurtar mais texto.

### Tarefa 11: gate final

O gate roda pelo `git-delivery` (`git-deliver gate`) no head integrado com `origin/main`, com quatro checks:

| check | comando |
|:-|:-|
| `check` | `npm run check` |
| `tests` | `TMPDIR=/tmp ./test.sh` |
| `static` | `BASE_SHA=$(git merge-base origin/main HEAD) scripts/ci/local.sh` (`ci-static`, `ci-security`, `instruction-budget`) |
| `affects` | `python3 bench/run.py affects --base origin/main --head HEAD` |

As três primeiras rodadas falharam, e cada causa foi tratada antes da seguinte:

1. **Head `851a7ae00`.**
   - `check` e `tests` falharam porque o worktree não tinha `node_modules`.
   - `static` (então `run-static.sh` com o mypy do sistema) falhou com erros reais: um B023 do ruff, 7 arquivos fora
     do `ruff format` e 4 erros do `mypy --strict`. Os erros foram corrigidos no commit `fix(bench)`.
   - Os erros de `import-not-found` do pytest vinham do mypy do sistema. O `local.sh` usa o venv com hashes do CI e
     não os tem.
2. **Head `00c30570d`, primeira rodada.** `check` e `tests` falharam por artefatos gerados ausentes
   (`packages/ai/src/providers/data/`, `dist/`). Rodei a sequência do `ci.yml`: `npm ci --ignore-scripts` e depois
   `npm run build`.
3. **Head `00c30570d`, segunda rodada.** `check`, `static` e `affects` passaram. `tests` teve 2 falhas no
   coding-agent, que não são deste diff:
   - `bg-sessions/lifecycle.test.ts` e `transcript/render.test.ts` dependem do tamanho do `TMPDIR`;
   - o subagente tem `TMPDIR=/tmp/nycode-scratch/<pid>-<id>`;
   - reprodução: 2 de 27 falham com esse `TMPDIR` e as 27 passam sem ele;
   - registrado no `docs/MEMORY.md`. O check passou a ser `TMPDIR=/tmp ./test.sh`, como no CI.

- **`affects`:** classificou o diff como `non-functional` (ferramentas do bench, testes e docs). O `bench-pr` só
  precisa do status publicado, sem rodada.
- **Resultado:** o head, as saídas por check e a prova do gate que passou ficam no corpo do PR. Este registro não
  pode citar o head que o contém.

## Fontes extras

- Prévia do repositório: [2026-11-11-pi-multiagent-sota](2026-11-11-pi-multiagent-sota.md),
  [context-economy-extensions](../context-economy-extensions-2026-11-12.md),
  `docs/audits/economia-contexto-2026-12-01/`, `docs/audits/engenharia-harness-pesquisa/`.
