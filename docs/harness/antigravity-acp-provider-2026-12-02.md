<!-- markdownlint-disable -->
# Provider `antigravity-acp` no core (registro da tarefa)

Plano aprovado em 2026-12-02 (`~/.nycode/agent/plans/2026-12-02-01a2387b.md`). Worktree `~/source/nycode-acp-core`, branch `feat/antigravity-acp-core`. Autorização em vigor: executar o plano; PR aberto sem merge; `bench-pr` obrigatório.

## Progresso

- [x] 1. Pesquisa de versões e política
- [x] 2. Porte do código para o core
- [x] 3. Arquivos de apoio no build e no binário
- [x] 4. Testes do porte
- [x] 5. Padrões seguros e ambiente
- [x] 6. Tool de permissão só com modelo ACP ativo
- [x] 7. Convivência com o pacote pessoal
- [x] 8. Documentação
- [ ] 9. Gate completo
- [ ] 10. Fumaça no binário compilado
- [ ] 11. Revisão de código e de segurança
- [ ] 12. Fumaça com a conta real
- [ ] 13. PR e bench-pr
- [x] 14. Remover o ACP do harness pessoal
- [ ] 15. plan-reviewer e registro

## Pesquisa (tarefa 1, 2026-12-02)

Fontes: registry npm (`npm view`), OSV (`api.osv.dev/v1/query`), GitHub releases; política por Perplexity + Exa/Keenable/Brave, páginas lidas.

| pacote | pin do pacote pessoal | estável atual | licença | script de instalação | OSV | veredito |
|---|---|---|---|---|---|---|
| `@agentclientprotocol/sdk` | 2.8.0 | 2.12.0 (2026-11-24) | Apache-2.0 | não | nada | atualizar para 2.12.0; `/unstable` continua exportado |
| `@modelcontextprotocol/sdk` | 1.32.2 | 1.32.2 (`latest`) | MIT | não (nem transitivos) | nada | manter; o 2.x são pacotes novos (`@modelcontextprotocol/server`), migração opcional |
| `unzipper` | 0.12.5 | 0.12.5 (2026-06-21) | MIT | não | nada | manter; o repo não tem outro extrator de zip |
| `zod` | 4.6.7 | 4.6.7 | MIT | não | nada | já no repo (`packages/schema`) |
| `proper-lockfile` | 4.1.2 | 4.1.2 | MIT | não | nada | já no repo (`packages/coding-agent`) |

Nenhuma dependência reprova (sem script de instalação, licenças permissivas, versões exatas).

Runtime: `agy` 1.5.22 (2026-12-02, <https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.22>), sem mudança da versão do protocolo ACP nem da invocação `agy acp`. O catálogo assinado do runtime é publicado e assinado pelo upstream `zacbemis` (chave Ed25519 embutida); o Nycode não tem a chave privada, então novas versões do runtime só entram quando o upstream as assina (limite registrado).

Política do Google:
- Termos do Antigravity §6, atualizados em 2026-11-30/12-01 (<https://antigravity.google/terms>; <https://9to5google.com/2026/11/30/google-antigravity-terms-account-bans/>): rodar o harness do Antigravity sem modificação "wrapping it with a third-party user interface (e.g., via agent client protocol), calling it as a tool or subagent from another harness" é permitido; proíbe usar tokens OAuth fora do runtime, proxy de modelo bruto e compartilhar contas; a punição é suspensão do acesso ao Antigravity, com recurso.
- Doc oficial de ACP (<https://antigravity.google/docs/ide/extensions/acp/>): qualquer cliente ACP pode lançar `agy acp`; métodos `oauth-personal`, `gemini-api-key`, `agent-platform`; modelos de terceiros só para JetBrains, Android Studio, Android Performance Analyzer, Zed e Xcode.
- Posts de 2026-11-19/20 (`discuss.ai.google.dev/t/202556`, `/t/202970`) vetavam harness que injeta prompt de sistema em `oauth-personal`; são anteriores ao §6 novo e nenhuma fonte lida os revoga ou confirma. Por isso o portão de cliente fino continua o padrão.
- Declarar outra superfície (`zed`) para liberar modelos: o T3 Code deixou de fazer isso por violar a regra "use Antigravity only as itself" (<https://github.com/pingdotgg/t3code/pull/43087>, afirmação do mantenedor, não do Google). Confirma A2 (identidade honesta por padrão).

## Surpresas

- O pacote pessoal tinha só 3 testes; o upstream tem 45 arquivos de teste offline. Os portados aqui (43 + `wizard`,
  `constants`, `thought-level`) cobrem 88,8% das linhas do diretório; ficaram abaixo de 80% por arquivo `index.ts`
  (72,8%), `acp/setup/setup.ts` (74%) e `acp/process/credential-storage.ts` (74%), medidos antes das mudanças da fase 2.
- Não portados (pedem conta real, rede, o `agy` real ou publicação): `live-authenticated`, `live-qualification`,
  `real-cli`, `dispatched-ci-report`, `runtime-publication`.
- Defeito do fork pessoal achado pelos testes do upstream: `sessionModels` copiava uma lista legada com id repetido e
  perdia o nível `off`. Corrigido em `acp/protocol/session-state.ts` (lista com id repetido cai no produto cruzado;
  níveis declarados pelo `thought_level` contam), com os dois casos do upstream de volta.
- Dois testes instáveis sob carga paralela (vigia de 80 ms e fim de prompt do agente falso em 350 ms) falharam 1 em 3;
  os tempos passaram a 250 ms e 1000 ms, abaixo dos atrasos que os cenários exercitam.
- `acp/setup/setup.ts` passou de 800 linhas no porte: o cache do manifesto e do registro foi para `runtime-cache.ts`.

- 2026-12-03: o binário instalado `2.0.3-be0f055be-acp` não tinha `antigravity-acp/` ao lado do executável
  (`scripts/build-binaries.sh` não copiava os assets; só o `copy-binary-assets` do `package.json` copiava). Em binário
  Bun, `getAntigravityAcpAssetsDir()` aponta para lá, o spawn do `supervisor.mjs` falhava na hora e todo prompt ACP
  (inclusive de subagentes) terminava com `ACP connection closed`, sem log do servidor. Corrigido no script (com
  `builtin-styles/` e `builtin-agents/`, que faltavam pelo mesmo motivo) e reparado na instalação copiando os três
  diretórios; uma sonda `gemini-4-neon` passou em seguida.

## Decisões

- As suposições A1-A10 do plano valem como decisões (aprovadas com o plano); ADR-0023.
- Contratos que mudaram em relação ao pacote pessoal (testes atualizados junto):
  - identidade do cliente: padrão `honest` (antes `zed`); `NYCODE_AGY_CLIENT` escolhe superfície parceira (A2);
  - `NYCODE_ACP_UNSAFE_OAUTH_AUTOMATION` e `NYCODE_AGY_CLIENT` vêm do ambiente, e o core carrega os dois do `local.env`
    (`LOCAL_ENV_KEYS`); a leitura direta do `local.env` por caminho relativo saiu (A3);
  - permissões do agy: `default`, ou `yolo` sob bypass, lido quando o runtime nasce; valor salvo vence (A4);
  - atualizações do runtime: `manual` (antes `notify`); a inicialização não toca rede nem processo (A6);
  - variáveis `PI_ANTIGRAVITY_*` viraram `NYCODE_ANTIGRAVITY_ACP_*` (`OAUTH_CAPTURE_FILE`, `OAUTH_MODE`, `MAX_BINDINGS`,
    `BINDING_IDLE_MS`, `DEBUG`, `PROXY`), sem fallback (A8);
  - a tool `antigravity_acp_permission` só é declarada ao modelo com um modelo de API `antigravity-acp` selecionado (A7);
  - convivência: `Symbol.for("nycode:antigravity-acp:runtime")` guarda o dono (`core` ou `package`); o segundo a carregar
    retorna cedo, e o `/reload` do mesmo dono registra de novo. O pacote pessoal recebeu a mesma guarda.
- Entrega (ordem do dono, 2026-12-02): terminar, subir a branch e abrir o PR, sem CI, gates nem merge. As tarefas 9-13
  (gate completo, fumaça no binário, revisões, fumaça com conta real, `bench-pr`) ficam para antes do merge; a 14
  (tirar o pacote pessoal) espera o dono instalar um build com o core.

## Resultado

- Extensão `antigravity-acp` no core (`packages/coding-agent/src/extensions/antigravity-acp/`), 46 arquivos de teste em
  `packages/coding-agent/test/antigravity-acp/`, 559+ testes verdes no diretório (rodados por arquivo durante o
  trabalho; a suíte `./test.sh` e o gate não rodaram, por ordem do dono).
- Pacote pessoal removido do harness em 2026-12-02 a pedido do dono (entrada de `settings.json` e pasta movida para
  `~/.local/share/nycode-removed/antigravity-acp-2026-12-02`; estado `antigravity-acp-provider/` mantido). Até instalar um
  build com este PR, o binário instalado fica sem o provider.
- Pendente antes do merge: gate completo, fumaça no binário, `code-reviewer` + `security-reviewer`, fumaça com a conta
  real, `bench-pr` (muda tools do agente: sem waiver), cobertura de 80% em `index.ts`, `setup.ts` e
  `credential-storage.ts`.

## Plano


# Antigravity ACP (Gemini) do harness pessoal para o Core do Nycode

Objetivo: o provider `antigravity-acp` deixa de ser o pacote pessoal `~/.nycode/agent/packages/antigravity-acp` (0.1.23, porte de `zacbemis/pi-antigravity-acp-provider@755259c9`, MIT, ~7,5 mil linhas) e passa a ser extensão embutida do Nycode, classe `core`, como o `devin`. Depois: revisão, versões estáveis atuais e prova de funcionamento.

Requisitos: R1 código no core; R2 nada do ACP no harness pessoal; R3 revisão após implementar; R4 dependências e práticas no estável atual; R5 funcionando de ponta a ponta.

Não usei a ferramenta de perguntas (preferência registrada do dono: decidir e registrar). As escolhas abaixo marcadas com ⚠ são minhas e ficam abertas a veto na aprovação deste plano; aprovar o plano as aprova.

## Suposições e decisões

A1 (~90%, único produto com "Core" no contexto; precedente `docs/harness/devin-provider-2026-11-26.md`): "Core do Nylla" = núcleo do Nycode (`packages/coding-agent/src/extensions/antigravity-acp/`).
A2 ⚠ (~80%, registro `docs/records/antigravity-acp-2026-11-29.md` e resposta da equipe do Google): identidade de cliente padrão passa de `zed` (falsa) para `honest`. As superfícies de parceiro continuam só por `NYCODE_AGY_CLIENT`. Alternativa rejeitada: manter `zed` como padrão num produto público.
A3 ⚠ (~80%): `NYCODE_ACP_UNSAFE_OAUTH_AUTOMATION` continua existindo, desligada por padrão. Alternativa: tirar do core (perde o que o dono já usa).
A4 ⚠ (~85%): modo de permissão padrão = `default` (pergunta); `yolo` quando o bypass está ligado; escolha salva em `config.json` vence. Hoje o padrão é `yolo`.
A5 (~95%, sessões e roteamento já citam esses nomes): diretório de estado `<agentDir>/antigravity-acp-provider/`, id `antigravity-acp`, comandos `/antigravity-acp` e `/gemini-acp` e tool `antigravity_acp_permission` não mudam. Sem migração; o login atual continua valendo.
A6 ⚠ (~80%, regra 4 do porte do devin): nada de rede nem de processo na inicialização. `runtimeUpdates` padrão = `manual`; o catálogo assinado (chave Ed25519 mantida) só é buscado em `/antigravity-acp update|setup` e `/login`.
A7 ⚠ (~85%, pilar de economia): a tool de permissão só fica ativa enquanto o modelo selecionado é `antigravity-acp*`; as outras sessões não pagam tokens por ela.
A8 (~90%, regra do repo "sem compatibilidade retroativa" e D-30): variáveis `PI_ANTIGRAVITY_*` viram `NYCODE_ANTIGRAVITY_ACP_*`, sem fallback.
A9 (~90%): a leitura tolerante de `multi-accounts.json` e do evento `multi-accounts:changed` fica (o dono usa `antigravity-acp2`); arquivo ausente = sem contas extras. As extensões pessoais `multi-accounts` e `subagent-accounts` não são tocadas.
A10 (~95%): PR aberto, sem merge; `bench-pr` obrigatório (muda ferramentas do agente).

Não-objetivos: latência do loop do agy; suporte ao `agy` CLI como backend; mudar `multi-accounts`; publicar release.

## Critérios de aceite

AC1: WHEN o Nycode inicia sem o pacote pessoal THE SYSTEM SHALL registrar o provider `antigravity-acp`, os comandos `/antigravity-acp` e `/gemini-acp` e listar a extensão como embutida.
AC2: WHEN o Nycode inicia THE SYSTEM SHALL não abrir conexão de rede nem iniciar processo do agy ou do supervisor.
AC3: WHEN `NYCODE_AGY_CLIENT` não está definido THE SYSTEM SHALL enviar a identidade honesta no `initialize`.
AC4: IF o login é `oauth-personal` e o turno não foi digitado por uma pessoa THEN THE SYSTEM SHALL recusar o envio, salvo com `NYCODE_ACP_UNSAFE_OAUTH_AUTOMATION=1` vindo do ambiente ou do `local.env`.
AC5: WHEN não há modo salvo THE SYSTEM SHALL usar `default` com bypass desligado e `yolo` com bypass ligado, avaliado no momento do uso.
AC6: WHEN o modelo ativo não é `antigravity-acp*` THE SYSTEM SHALL deixar `antigravity_acp_permission` fora das ferramentas ativas sem alterar as demais.
AC7: WHEN o binário compilado roda `/antigravity-acp status` e inicia uma conexão THE SYSTEM SHALL achar `supervisor.mjs` e `runtime-manifest.json` em disco.
AC8: IF o catálogo de runtime tem assinatura inválida ou hash diferente THEN THE SYSTEM SHALL recusar a instalação.
AC9: WHEN o pacote pessoal e a extensão embutida estão ambos presentes THE SYSTEM SHALL manter um único provider, uma tool e um runtime ativos.
AC10: WHEN o dono tem login salvo em `<agentDir>/antigravity-acp-provider/` THE SYSTEM SHALL usá-lo sem novo login.

## Fase 1: pesquisa e porte sem mudança de comportamento

Saída: código no worktree `~/source/nycode-acp-core` (branch `feat/antigravity-acp-core` a partir de `origin/main`), testes atuais verdes.

1. Pesquisa de versões e política
   - agente: `research-scout` (esforço alto); só leitura
   - ação: último estável de `@agentclientprotocol/sdk`, `@modelcontextprotocol/sdk`, `unzipper`, `zod`; release atual do servidor ACP do agy e do catálogo assinado; política atual do Google para clientes de terceiros (fontes primárias, Perplexity + um provedor independente); diferenças do upstream `zacbemis` depois de `755259c9`
   - reprova dependência com script de ciclo de vida, licença fora de MIT/Apache-2.0/ISC/BSD ou sem versão exata
   - AC4, AC8; check: tabela com versão, data, URL e veredito em `docs/harness/antigravity-acp-provider-2026-12-02.md`
   - pronto quando cada versão a usar tem fonte

2. Porte do código para o core
   - agente: `swarm-worker`; dono: `packages/coding-agent/src/extensions/antigravity-acp/**`, `src/extensions/index.ts`, `packages/coding-agent/package.json`, `package-lock.json`, `install-lock/`
   - ler antes: `src/extensions/devin/index.ts`, `provider.ts`; pacote pessoal inteiro
   - ação: copiar `src/**` e `extensions/*`; topo com `index.ts`, `command-completions.ts`, `auth.ts`, `config.ts`, `constants.ts`, `models.ts`, `provider.ts`; `wizard.ts` vai para `acp/setup/`; `LICENSE` junto
   - imports: só os relativos trocam `.js` por `.ts`; `ExtensionAPI` e tipos vêm de `../../core/extensions/types.ts`; `@nycode/ai` continua por pacote; `resolvePiAgentDir` vira `getAgentDir` de `src/config.ts`; `rg '@nycode/coding-agent'` na pasta nova = 0
   - dependências exatas (versões da tarefa 1): `@agentclientprotocol/sdk`, `@modelcontextprotocol/sdk`, `unzipper`, `zod`; `npm install --package-lock-only --ignore-scripts`, `node scripts/package-artifacts/generate-coding-agent-install-lock.mjs`
   - registrar `{ name: "antigravity-acp", factory, builtin: true }`
   - after: 1; AC1, AC10
   - check: `python3 ~/.nycode/agent/bin/structure/structure.py --project-root . --json` sem violação nova; `lsp_diagnostics` limpo
   - pronto quando a pasta compila sem mudança de comportamento

3. Arquivos de apoio no build e no binário
   - agente: `swarm-worker`; dono: `src/config.ts`, scripts `copy-assets` e `copy-binary-assets` do `package.json`, `acp/process/process.ts`, `acp/setup/runtime-manifest.ts`
   - ação: helper `getAntigravityAcpAssetsDir()` no padrão `isBunBinary` de `getBuiltinAgentsDir`; `supervisor.mjs` e `runtime-manifest.json` copiados para `dist/` nos dois scripts; fim do `import.meta.url` nesses dois pontos
   - after: 2; AC7; check: teste unitário do helper nos dois modos
   - pronto quando os dois arquivos saem no `dist/`

4. Testes do porte
   - agente: `test-author`; dono: `packages/coding-agent/test/antigravity-acp/**`
   - ação: portar os 3 testes atuais; adicionar config, modelos, mapeamento de stream e uso, broker de permissão, session-store, verificação do manifesto (chave de teste, sem rede), esquema da ponte MCP, registro da extensão com `registerAntigravityAcp(pi, connectionFactory)` falso, recarga sem duplicar provider ou tool
   - sem rede, sem agy real, sem credencial
   - after: 2; AC1, AC8
   - check: `node node_modules/vitest/dist/cli.js --run test/antigravity-acp --coverage` em `packages/coding-agent`; relatar a cobertura por arquivo (meta 80%; abaixo disso fica declarado, não escondido)
   - pronto quando verde; commit local "porte sem mudança de comportamento"

## Fase 2: mudanças de comportamento (commit separado, teste antes)

5. Padrões seguros e ambiente
   - agente: `swarm-worker`; dono: `acp/policy/*`, `config.ts`, `acp/process/*`, `runtime/binding-pool.ts`, `acp/policy/headless-oauth.ts`, `src/core/local-env.ts`
   - ação A2: padrão `honest`. A3: `compliance.ts` lê só `process.env`; `NYCODE_AGY_CLIENT` e `NYCODE_ACP_UNSAFE_OAUTH_AUTOMATION` entram em `LOCAL_ENV_KEYS`; some a conta de caminho da linha 57. A4: `isBypassOn()` de `core/permissions/bypass-state.ts`, chamado ao resolver o modo. A6: padrão `manual`. A8: renomear as variáveis
   - after: 4; AC3, AC4, AC5, AC2
   - check: testes novos vermelhos antes, verdes depois (`test/antigravity-acp/policy`)
   - pronto quando os quatro padrões têm teste

6. Tool de permissão só com modelo ACP ativo
   - agente: `swarm-worker`; dono: `index.ts` da extensão
   - ler antes: `monitor/index.ts:165`, `plan-mode/index.ts:192-211`, evento de troca de modelo em `core/extensions/types.ts`
   - ação: no início da sessão e na troca de modelo, incluir ou tirar só `antigravity_acp_permission` de `getActiveTools()`
   - after: 5; AC6
   - check: teste com modelo ACP e não ACP, e subagente com `tools:` fixo sem ganhar a tool
   - pronto quando o conjunto das outras ferramentas não muda

7. Convivência com o pacote pessoal
   - agente: sessão principal; dono: `runtime/shared-runtime.ts` (chave `Symbol.for("nycode:antigravity-acp:runtime")`) e, no harness, `~/.nycode/agent/packages/antigravity-acp/extensions/index.ts`
   - ação: o pacote pessoal retorna cedo quando a chave da extensão embutida já existe em `globalThis`; confirmar no loader que as embutidas carregam antes dos pacotes; se não, a remoção da tarefa 14 acontece junto com a instalação do build
   - after: 2; AC9; check: sessão com os dois presentes mostra um provider e um runtime
   - pronto quando não há registro duplicado

## Fase 3: documentação, gate e revisão

8. Documentação
   - agente: `docs-architect`
   - arquivos: `docs/harness/antigravity-acp-provider-2026-12-02.md` (pt-BR: uso, limites do Google, mudanças A2-A8, riscos), entrada na `docs/ADR.md`, `NOTICE` (origem `zacbemis/pi-antigravity-acp-provider@755259c9`, MIT), linha `core` em `docs/specs/0005-core-scope.md`, linhas em `comandos/catalog.ts`, `### Added` do CHANGELOG, `DIAGNOSTICS`, `RUNTIME-UPDATES` e registros do pacote sob `docs/harness/antigravity-acp/`
   - after: 6; AC1; check: `python3 scripts/ci/lint/core_scope.py`
   - pronto quando o lint de escopo passa

9. Gate completo
   - agente: `gate-runner`
   - ação: `npm run build`, `npm run check`, `./test.sh`, commit, `scripts/ci/run-static.sh`, `python3 bench/run.py affects --base main --head HEAD`
   - after: 8; AC1-AC8; check: todos com saída 0
   - pronto quando verde no head exato

10. Fumaça no binário compilado
   - agente: sessão principal
   - ação: `build:binary` em `build.slice`; com `HOME` descartável: `/antigravity-acp doctor`, `status` e uma conexão com fábrica real apontando para um agy falso em script, para exercitar o spawn do supervisor
   - after: 9; AC2, AC7; check: saída sem erro de arquivo ausente e nenhuma conexão de rede na inicialização (`strace -f -e trace=connect`)
   - pronto quando o supervisor sobe a partir do binário

11. Revisão de código e de segurança
   - agentes: `code-reviewer` e `security-reviewer` em paralelo sobre o diff
   - foco: token e ambiente passados ao agy, ponte MCP em loopback, download e extração (`unzipper`, limites de tamanho e caminho), OAuth por colagem, broker de permissão
   - after: 9; AC4, AC8; check: achados corrigidos, checks afetados rodados de novo e gate final no head
   - pronto com zero achado crítico ou alto aberto; um relatório único

12. Fumaça com a conta real
   - agente: sessão principal
   - ação: cópia 0700 do agent dir em `~/.cache/nycode-acp-smoke` (sem a entrada do pacote no settings), `NYCODE_AGENT_DIR` apontando para ela, build do worktree: `doctor`, `status`, `setup` (descoberta de modelos e cota). Nenhum prompt automatizado no login pessoal. Apagar a cópia depois, alvo a alvo
   - o prompt digitado por pessoa fica para o dono, com roteiro de 3 passos no relatório; se houver `GEMINI_API_KEY`, um prompt real por ela
   - after: 11; AC10, AC5; check: modelos listados e cota lida com o login existente
   - pronto quando o login salvo funciona sem novo login

## Fase 4: entrega e saída do harness

13. PR e bench-pr
   - agente: `git-delivery`; título `feat(coding-agent): built-in Google Antigravity ACP provider`
   - ação: push, PR aberto, `bench/tools/bench-pr.sh --pr <N>` na fila única do RUNBOOK; sem merge
   - after: 12; AC1; check: `bench-pr` em `success` no head final
   - pronto com PR aberto e status postado

14. Remover o ACP do harness pessoal
   - agente: sessão principal; só depois de o dono instalar um build com a extensão
   - ação: tirar `"packages/antigravity-acp"` de `~/.nycode/agent/settings.json` (cópia antes), `mv` do diretório do pacote para `~/backups/antigravity-acp-package-2026-12-02/`; o estado `antigravity-acp-provider/` fica; atualizar notas do harness que citem o pacote
   - after: 13 e confirmação do dono; AC1, AC9, AC10; check: `nycode` novo lista o provider embutido e `/antigravity-acp status` responde
   - pronto quando `rg antigravity-acp ~/.nycode/agent/settings.json` = 0

15. plan-reviewer e registro
   - agente: `plan-reviewer`; depois captura no IA-Brain pelo `capture.py`
   - after: 13; AC1-AC10; check: veredito `PLAN_REVIEW complete`
   - pronto com o registro em `/docs` atualizado (Progresso, Surpresas, Decisões, Resultado)

Riscos: (1) o Google pode suspender a conta por uso fora do cliente fino; por isso A2, A3 e a fumaça sem prompt automatizado. (2) `supervisor.mjs` não é legível dentro do binário Bun; tarefa 3 e 10. (3) quatro dependências novas aumentam o binário e a superfície de cadeia de suprimentos; tarefa 1 reprova as ruins. (4) cobertura de 80% por arquivo em 7,5 mil linhas pode não fechar; fica medida e declarada. (5) os dois ACP juntos durante a transição; tarefa 7. (6) a cópia do agent dir duplica o token por alguns minutos; diretório 0700 e apagado ao fim. (7) `bench-pr` custa dinheiro; acima de US$ 15 pede o "aprovo".
Rollback: antes do merge, nada muda para o dono (o pacote pessoal segue ativo). Depois: reverter o PR e recolocar `"packages/antigravity-acp"` no settings a partir de `~/backups/antigravity-acp-package-2026-12-02/`; o estado e o login nunca são movidos.
Estimativa: 15 tarefas, uma sessão longa; o grosso é o porte (2) e os testes (4).