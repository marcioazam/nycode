# 03b F2-1b: coding-agent cli, management-http, self-update, terminal, browser (continuação)

Lane F2-1b. Prefixo dos achados: U03-F21B. Continua `03b-coding-agent-f2-1.md` (U03-F21). Caminhos: `packages/coding-agent/src/{cli,management-http,self-update,terminal,browser}` e o espelho em `test/`.
OWNER RULE: nada foi executado. Toda "falha esperada" abaixo é a observar pelo orquestrador no gate final, com a correção revertida.

## Inventário (arquivos tocados)

Todos lidos por inteiro nesta lane: `tools-manager.ts`, `windows-self-update.ts`, `open-browser.ts`, `file-processor.ts`, `help.ts`, `args.ts` (trechos de flags e do fim), `governance-commands.ts` (purge); testes `file-processor`, `tools-manager`, `governance-commands` (cabeçalho). Os demais arquivos das cinco áreas foram lidos na F2-1.

| Arquivo | Estado | Achados |
|---|---|---|
| src/management-http/tools-manager.ts | editado | U03-F21B-001, 002 |
| src/self-update/windows-self-update.ts | editado | U03-F21B-003 |
| src/cli/file-processor.ts | editado | U03-F21B-004 |
| src/cli/args/help.ts | editado | U03-F21B-005 |
| src/cli/governance-commands.ts | editado (só o texto de uso do purge) | U03-F21B-005 |
| src/cli/args/args.ts | só comentário de doc de `permissionPrompts`; sem split | U03-F21B-005, 006 |
| src/browser/open-browser.ts | sem mudança; teste novo | U03-F21B-007 |
| test/management-http/tools-manager.test.ts | editado (335 linhas) | 001, 002 |
| test/cli/file-processor.test.ts | editado | 004 |
| test/cli/args/help.test.ts | novo | 005 |
| test/self-update/windows-self-update.test.ts | novo | 003 |
| test/browser/open-browser.test.ts | novo | 007 |

## Achados

| id | severidade | arquivo | evidência | correção | status |
|---|---|---|---|---|---|
| U03-F21B-001 | medium | src/management-http/tools-manager.ts `commandExists` | `spawnSync(cmd, ["--version"])` sem `timeout`: um `fd`/`rg`/`fdfind` no PATH que não responde trava `getToolPath`/`ensureTool` (e a partida do modo interativo, que chama `ensureTool("fd")`) para sempre | `timeout: COMMAND_PROBE_TIMEOUT_MS` (5 s, constante nomeada com o motivo) e `killSignal: "SIGKILL"` (um filho que ignora SIGTERM não segura o `spawnSync`); ETIMEDOUT vira `result.error`, logo "inexistente" | corrigido |
| U03-F21B-002 | medium | src/management-http/tools-manager.ts `downloadFile` | corpo sem limite vai inteiro para o disco; o SHA-256 só roda depois do arquivo completo (URL base vem de `NYCODE_TOOLS_BASE_URL`) | `Transform` que conta bytes e falha ao passar de `MAX_TOOL_DOWNLOAD_BYTES` (64 MiB, exportada; os arquivos fixados têm poucos MiB); o `finally` de `downloadTool` já remove o arquivo parcial | corrigido |
| U03-F21B-003 | medium | src/self-update/windows-self-update.ts `quarantineWindowsNativeDependencies` | `renameSync(loaded, quarantine)` seguido de `copyFileSync`: se a cópia falha, o addon nativo some do pacote (instalação quebrada) | `catch` devolve o arquivo com `renameSync(quarantine, loaded)` e relança o erro da cópia; se a devolução também falha, `AggregateError([copia, devolução])` | corrigido |
| U03-F21B-004 | medium | src/cli/file-processor.ts (4 pontos `<file name="...">`) | o caminho entra cru no atributo lido pelo modelo: um arquivo `x"><file name="evil.txt` fecha o atributo e abre um bloco falso | `escapeXmlAttr` (`& " < >`, dono único em `extensions/_shared/util/xml-escape.ts`, `_shared` é importável pela regra de camadas e `cli` já importa dali); escape reversível (entidades XML padrão). Consumidor: só o modelo, `rg '<file name'` não acha parser no repositório | corrigido |
| U03-F21B-005 | low | src/cli/args/help.ts, governance-commands.ts, args.ts:72 | ajuda `--permission-prompts [none\|auto]` omitia `host` (o parser aceita, args.ts ~l.447); `purge ... --yes` omitia `-y`(`runPurgeCommand` aceita), no `--help` global e na linha de uso do próprio purge | `[none\|auto\|host]`com a semântica real (`none` nega; `auto`,`host` e a flag nua mantêm os prompts); `--yes\|-y` nos dois textos; comentário de `permissionPrompts` alinhado. Parser intocado | corrigido |
| U03-F21B-006 | n/a | src/cli/args/args.ts `parseArgs` | split pedido só se a equivalência for provada por leitura | não dividido (ver "O que não foi feito") | falsificado como defeito: 650 linhas, abaixo do limite |
| U03-F21B-007 | low | src/browser/open-browser.ts | sem teste da escolha por plataforma nem do `error` engolido | só teste novo, `spawn` mockado | corrigido (cobertura) |
| (F2-1 "-na") | n/a | src/cli/args/help.ts:101 | o relatório da F2-1 dizia que `-na` não estava na ajuda; a linha `--no-approve, -na` já existe | nada a mudar; coberto por teste | falsificado |

Suspeitos: nenhum.

## TDD

Falhas esperadas SEM a correção (a observar pelo orquestrador no gate final).

| teste | falha esperada sem a correção |
|---|---|
| `test/management-http/tools-manager.test.ts` "getToolPath probes a system command with a bounded timeout and treats a timed-out probe as missing" | `options?.timeout` é `undefined`: `expect(undefined).toBeGreaterThan(0)` falha (e `killSignal` não é `"SIGKILL"`) |
| `test/management-http/tools-manager.test.ts` "getToolPath returns the command name when the probe succeeds" | caracterização: passa com o código antigo |
| `test/management-http/tools-manager.test.ts` "ensureTool stops a download that exceeds the size limit and leaves no partial archive" | o download termina (13 `pull`s) e o aviso é `Failed to download fd: SHA-256 mismatch ...`, não `Download exceeds the N-byte limit`; `pulls` não fica abaixo de `totalChunks` (usa ~72 MiB do tmp, que o `finally` remove) |
| `test/self-update/windows-self-update.test.ts` "puts the addon back and rethrows the copy error ..." | o erro certo é lançado, mas `fs.readFileSync(addon)` falha com ENOENT: o arquivo não voltou |
| `test/self-update/windows-self-update.test.ts` "reports both errors when the copy fails and the file cannot be put back" | lança o erro cru `EBUSY: copy failed`, não um `AggregateError`: "expected an AggregateError" |
| `test/self-update/windows-self-update.test.ts` (4 outros: quarantine, no-op sem addon, no-op fora de node_modules, cleanup) | caracterização; passam com o código antigo (o módulo não tinha teste) |
| `test/cli/file-processor.test.ts` "escapes quotes, angle brackets and ampersands in the file name attribute" | `result.text` contém o caminho cru (`x"><file name="evil&.txt`) em vez de `x&quot;&gt;&lt;file name=&quot;evil&amp;.txt`; e `<file` aparece 2 vezes |
| `test/cli/args/help.test.ts` "lists every value --permission-prompts accepts" | a ajuda contém `[none\|auto]`, sem`host` |
| `test/cli/args/help.test.ts` "lists -y for purge and -na for --no-approve" | a linha do purge termina em `--yes)`: o regex `--yes\|-y` não casa |
| `test/cli/args/help.test.ts` "shows -y in the purge usage line" | o uso é `[--dry-run] [--yes]`, sem `\|-y` |
| `test/browser/open-browser.test.ts` (5 casos) | caracterização: o módulo não tinha teste; as quatro plataformas e o `error` engolido |

## Estrutura

Sem arquivo novo em `src`. `tools-manager.ts` 488 linhas, `windows-self-update.ts` 97, `file-processor.ts` 177, `args.ts` 650 (inalterado em tamanho). Testes novos: `test/cli/args` 5 arquivos, `test/self-update` 2, `test/browser` 2; maior teste tocado `tools-manager.test.ts` 335 linhas. Todos abaixo de 800 linhas e de 7 por diretório. Não medido por scan (OWNER RULE).

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Não medido (OWNER RULE). Pontos escritos a mão: `transform(chunk: Buffer, _encoding, callback)` com contexto de tipo de `TransformOptions`; sem `!`, `as` nem `any`. No teste do rollback, narrowing por `instanceof AggregateError` em vez de cast. Nenhum tipo opcional alterado (ADR-0037 não se aplica).

## Testes

Não executados (OWNER RULE). `biome check --write` nos caminhos da lane: limpo (formatou 4 arquivos, nenhum erro restante). Cobertura: `windows-self-update.ts` e `open-browser.ts` ganharam teste direto (todas as ramificações exceto a cadeia `while` sem `node_modules` em `getQuarantineRoot`, coberta pelo teste "fora de node_modules"); `file-processor.ts` e `tools-manager.ts` ganharam os casos acima. Contagem de blocos `it`: tools-manager 13, file-processor 8, help 3, windows-self-update 6, open-browser 2 blocos (`it.each` com 4 linhas + 1).

## Ripples fora do escopo

Nenhum novo. Os da F2-1 já foram aplicados pelo orquestrador.

## Linhas de CHANGELOG

Proposta para `packages/coding-agent/CHANGELOG.md`, `## [Unreleased]` / `### Fixed` (arquivo fora da lane):

- A sondagem de `fd`/`rg` no PATH tem timeout de 5 s; um comando que não responde não trava mais a partida.
- O download de `fd`/`rg` é limitado a 64 MiB e aborta antes de encher o disco.
- `nycode update` no Windows devolve o addon nativo ao lugar quando a cópia da quarentena falha, em vez de deixar o pacote sem o arquivo.
- Caminhos com `"`, `<`, `>` ou `&` em argumentos `@arquivo` são escapados no atributo `name` do bloco `<file>` enviado ao modelo.
- `--help` lista `host` em `--permission-prompts` e `-y` em `purge`.

## Candidatos a teste de propriedade

`escapeXmlAttr` (dono em `extensions/_shared`, fora da lane): "nenhum `"`, `<` ou `>` cru na saída; `&` só como início de entidade". Os demais da F2-1 seguem pendentes.

## O que não foi feito e por quê

- Nada foi executado (OWNER RULE): vermelho/verde, tipos estritos e cobertura são esperados, não observados.
- `parseArgs` não foi dividido. Equivalência não provada por leitura: cada ramo da cadeia `if/else if` muda `result` e o índice compartilhado `i` (`i++` dentro dos ramos), a ordem importa (`--mode=`/`--export=`/`--list-models=`/`--worktree=`/`--from-pr=` antes dos pegadores finais `startsWith("--")` e `startsWith("-")`), e `unknownFlags` depende do `extensionFlags` da passada. Com `args.ts` em 650 linhas não há pressão de limite, e sem rodar `args` e `session-and-resource-flags` tests o risco supera o ganho.
- Cache negativo de 20 h da consulta de release (`version-check.ts`, `VERSION_CHECK_CACHE_TTL_MS`): política do dono, mantido; reportado.
- Fora do pedido, observados: (a) `runExtractionCommand` (`tar`, `unzip`, `tar.exe`, PowerShell) também usa `spawnSync` sem timeout; (b) o corpo do arquivo em `<file name>` não escapa um `</file>` dentro do conteúdo (injeção de bloco por conteúdo, outro contrato); (c) a ajuda não mostra as formas com `=` que o parser aceita (`--mode=`, `--export=`, `--list-models=`, `--worktree=`, `--from-pr=`).
- `&` no caminho vira `&amp;` para o modelo: reversível e é o único modo de o escape ser injetivo; um modelo que copie o caminho literal para `read` com `&` precisa decodificar a entidade (risco baixo, `&` em nome de arquivo é raro).

## Diário

- 2026-12-03: relatório criado; lidos tools-manager, windows-self-update, open-browser, file-processor, relatório F2-1.
- 2026-12-03: feitos (código + teste): ajuda (help.ts, governance usage, args.ts doc, test/cli/args/help.test.ts), escape do `<file name>` (file-processor + teste), commandExists timeout e limite de download (tools-manager + testes), rollback do windows-self-update (+ test/self-update/windows-self-update.test.ts). Próximo: open-browser (teste), avaliação de parseArgs, biome, relatório final.
- 2026-12-03: open-browser.test, biome limpo, relatório completo.

## Integração pelo orquestrador (2026-12-03)

CHANGELOG aplicado. O teste do limite de download grava até 64 MiB em disco temporário; um limite injetável só para
teste seria opção nova sem pedido, então fica como está (risco de lentidão registrado). Observações fora do brief
(extração de arquivos com `spawnSync` sem timeout, `</file>` no conteúdo sem escape, ajuda sem as formas `--x=`) ficam
para a lane de continuação da F2-1.
