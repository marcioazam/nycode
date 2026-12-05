# 01b - packages/coding-agent core: restantes B (lane CORE-REST-B, prefixo U01-RB)

Lane `CORE-REST-B` (segunda metade dos diretórios restantes de `packages/coding-agent/src/core/`).
Regra do dono em vigor (`OWNER RULE`): apenas leitura, edição de código e escrita de testes; nenhum teste, `tsc`, build, cobertura ou varredura de estrutura executado nesta lane (apenas `biome check --write` nos arquivos da lane).

## Escopo e mapeamento de diretórios

Diretórios nomeados no brief (todos existem exatamente com o mesmo nome em `src/core/`):
- `goal`, `structured-read`, `codemode`, `plan`, `mermaid`, `content-safety`, `question`, `export-html`, `bug-report`, `http`

Diretório adicional em `src/core/` não reivindicado por CORE-RES, CORE-CMP, CORE-SET, CORE-MOD, CORE-REST-A nem pelas lanes já concluídas (`agent-session`, `permissions`, `tools`, `extensions`, `session`/`trust`/`cwd-switch`):
- `package-install` (`src/core/package-install/npm-backup.ts`, trazido pelo merge de `origin/main`)

Diretórios de teste espelhados criados para domínios antes sem `test/core/<dir>/`:
- `test/core/goal/goal-hardening.test.ts`
- `test/core/codemode/speculation-and-payloads.test.ts`
- `test/core/plan/drift-watch.test.ts`
- `test/core/mermaid/mermaid-hardening.test.ts`
- `test/core/question/normalize.test.ts`
- `test/core/package-install/npm-backup-hardening.test.ts`
- `test/core/http/http-proxy-policy.test.ts`

Testes soltos fora do escopo (não movidos nem editados; listados em ripples): `test/goal-print-exit-code.test.ts`, `test/npm-backup.test.ts`, `test/export-html-embedded-scripts.test.ts`.

## Inventário

| arquivo | linhas | lido | achados |
|---|---:|---|---|
| `src/core/goal/auditor.ts` | 120 | sim | U01-RB-001, U01-RB-002 |
| `src/core/goal/checks.ts` | 39 | sim | - |
| `src/core/goal/progress.ts` | 26 | sim | U01-RB-003 (defensivo) |
| `src/core/goal/result.ts` | 80 | sim | U01-RB-003 (defensivo) |
| `src/core/goal/verify.ts` | 131 | sim | U01-RB-003 |
| `src/core/structured-read/archive.ts` | 96 | sim | U01-RB-005 |
| `src/core/structured-read/index.ts` | 74 | sim | strict-tsc (3) |
| `src/core/structured-read/json-query.ts` | 66 | sim | - |
| `src/core/structured-read/sqlite.ts` | 69 | sim | U01-RB-006 |
| `src/core/codemode/payloads.ts` | 43 | sim | U01-RB-008 |
| `src/core/codemode/speculation.ts` | 184 | sim | U01-RB-008, strict-tsc (1) |
| `src/core/plan/framing.ts` | 123 | sim | U01-RB-009 |
| `src/core/plan/phase-profile.ts` | 64 | sim | - |
| `src/core/mermaid/mermaid.ts` | 217 | sim | U01-RB-010 |
| `src/core/content-safety/scan.ts` | 64 | sim | U01-RB-007 |
| `src/core/content-safety/shrink.ts` | 37 | sim | U01-RB-007 |
| `src/core/question/normalize.ts` | 32 | sim | - |
| `src/core/export-html/ansi-to-html.ts` | 318 | sim | U01-RB-019, strict-tsc (18) |
| `src/core/export-html/index.ts` | 307 | sim | U01-RB-019, strict-tsc (9) |
| `src/core/export-html/template-assets.ts` | 21 | sim (novo) | divisão ADR-0035 |
| `src/core/export-html/template.html` | 56 | sim | - |
| `src/core/export-html/styles/layout-and-sidebar.css` | 464 | sim (dividido de `template.css`) | divisão ADR-0035 |
| `src/core/export-html/styles/messages-and-content.css` | 621 | sim (dividido de `template.css`) | divisão ADR-0035 |
| `src/core/export-html/scripts/01-data-and-tree.js` | 559 | sim (dividido de `template.js`) | divisão ADR-0035 |
| `src/core/export-html/scripts/02-filters-and-format.js` | 498 | sim (dividido de `template.js`) | divisão ADR-0035 |
| `src/core/export-html/scripts/03-rendering.js` | 550 | sim (dividido de `template.js`) | divisão ADR-0035 |
| `src/core/export-html/scripts/04-navigation-and-init.js` | 488 | sim (dividido de `template.js`) | divisão ADR-0035 |
| `src/core/export-html/tool-renderer.ts` | 183 | sim | U01-RB-019, strict-tsc (2) |
| `src/core/export-html/vendor/highlight.min.js` | 1213 | vendor | terceiros (minificado) |
| `src/core/export-html/vendor/marked-cjk-friendly.min.js` | 6 | vendor | terceiros |
| `src/core/export-html/vendor/marked.min.js` | 79 | vendor | terceiros |
| `src/core/bug-report/bug-report.ts` | 413 | sim | U01-RB-011, U01-RB-012, U01-RB-013, U01-RB-014 |
| `src/core/bug-report/bug-report-upload.ts` | 40 | sim | U01-RB-013 |
| `src/core/bug-report/crash-log.ts` | 187 | sim | U01-RB-015 |
| `src/core/http/http-dispatcher.ts` | 317 | sim | U01-RB-018 |
| `src/core/http/http-proxy-policy.ts` | 234 | sim | U01-RB-017 |
| `src/core/http/ip-address-ranges.ts` | 145 | sim | U01-RB-016 |
| `src/core/package-install/npm-backup.ts` | 80 | sim | U01-RB-004 |
| `test/core/goal/goal-hardening.test.ts` | 137 | sim (novo) | U01-RB-001..003 |
| `test/core/structured-read/structured-read.test.ts` | 238 | sim | U01-RB-005, U01-RB-006, leak de tmpdir |
| `test/core/codemode/speculation-and-payloads.test.ts` | 24 | sim (novo) | U01-RB-008 |
| `test/core/plan/drift-watch.test.ts` | 35 | sim (novo) | U01-RB-009 |
| `test/core/mermaid/mermaid-hardening.test.ts` | 39 | sim (novo) | U01-RB-010 |
| `test/core/content-safety/content-safety.test.ts` | 220 | sim | U01-RB-007 |
| `test/core/question/normalize.test.ts` | 36 | sim (novo) | propriedades |
| `test/core/export-html/ansi-links.test.ts` | 48 | sim | U01-RB-019, propriedades |
| `test/core/export-html/cjk.test.ts` | 66 | sim | - |
| `test/core/export-html/deep-tree.test.ts` | 97 | sim | strict-tsc (`?.`) |
| `test/core/export-html/skill-block.test.ts` | 196 | sim | remove `!` |
| `test/core/export-html/xss.test.ts` | 349 | sim | `loadExportTemplateJs` |
| `test/core/export-html/template/cost-stats.test.ts` | 52 | sim | `loadExportTemplateJs` |
| `test/core/export-html/template/system-messages.test.ts` | 224 | sim | `loadExportTemplateJs`, remove `!` |
| `test/core/export-html/template/whitespace.test.ts` | 45 | sim | `loadExportTemplateCss`, remove `"fs"` |
| `test/core/bug-report/bug-report.test.ts` | 253 | sim | propriedades `redactUrl` |
| `test/core/bug-report/crash-log.test.ts` | 159 | sim | U01-RB-015 |
| `test/core/bug-report/redact-secrets.test.ts` | 149 | sim | U01-RB-011, U01-RB-012 |
| `test/core/http/http-dispatcher.test.ts` | 268 | sim | - |
| `test/core/http/http-proxy-policy.test.ts` | 37 | sim (novo) | U01-RB-017, propriedades |
| `test/core/http/ip-address-ranges.test.ts` | 127 | sim | U01-RB-016, propriedades |
| `test/core/http/ssl-cert-file.test.ts` | 93 | sim | U01-RB-018 |
| `test/core/package-install/npm-backup-hardening.test.ts` | 62 | sim (novo) | U01-RB-004, propriedades |

## Diário

- 2026-12-04: Contrato (`contrato-de-lane.md`), `AGENTS.md`, ADRs 0034-0039 e modelo `01b-coding-agent-core-session.md` lidos. Escopo confirmado (10 diretórios nomeados + `package-install`). Baseline salvo inspecionado (35 erros em `tsc-strict-3.txt`, 3 violações em `structure-7.json`, 0 em `fragments-5.txt`, 7 achados herdados em `plano-remediacao-2026-11-27.md`).
- 2026-12-04: Todos os 46 arquivos próprios originais (código e testes) lidos na íntegra, além dos callers externos (`session-reporting.ts`, `modes/interactive/session-sharing/bug-report.ts`, `permissions/guard/decide.ts`, `test/extensions/...`, `test/export-html-embedded-scripts.test.ts`, `package.json`, `scripts/create-source-archive.sh`).
- 2026-12-04: Aplicadas as correções U01-RB-001..U01-RB-019 em 4 lotes, escritos testes TDD e testes de propriedade com `fast-check`, divididos `export-html/template.css` (2 arquivos) e `template.js` (4 arquivos + `template-assets.ts` com verificação byte-a-byte), corrigidos todos os erros de tipagem estrita ADR-0037 e executado `biome check --write` em todos os arquivos da lane (0 erros, 0 avisos). `CHANGELOG.md` e relatório finalizados.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| `U01-RB-001` | high | `src/core/goal/auditor.ts:36,61-71` | O auditor equipa `read`, `grep`, `find` e `ls`, mas `GUARDED` só mapeava `read` e `grep`, deixando `find` e `ls` listarem diretórios de segredos (`~/.ssh`, `~/.aws`) sem passar por `decide(...)`. | Incluídos `find: "Find"` (com `{ path, pattern }`) e `ls: "LS"` (com `{ path }`) em `GUARDED` e no `beforeToolCall`. | resolvido |
| `U01-RB-002` | medium | `src/core/goal/auditor.ts:46,74-78` | `runReadonlyAudit` registrava listener em `o.signal` mas não verificava `o.signal?.aborted`, executando `agent.prompt(...)` com sinal já abortado. | Retorno imediato `undefined` quando `o.signal?.aborted`. | resolvido |
| `U01-RB-003` | medium | `src/core/goal/verify.ts:71-97`, `progress.ts:11`, `result.ts:39` | `runVerifyCommand` não verificava `options.signal?.aborted` antes de `spawn("sh", ...)`; `progress.ts` fazia cast sem validar elementos de `content`; `result.ts` fazia cast `as GoalDetails` sem validar tipos de `turn`/`summary`. | Guard de `options.signal?.aborted` antes do `spawn`; validação estrutural de blocos desconhecidos em `progress.ts` e `result.ts` sem `as` inseguro. | resolvido |
| `U01-RB-004` | medium | `src/core/package-install/npm-backup.ts:40` | `` `${installRoot}.backup...` `` criava o backup **dentro** de `installRoot` (`<root>/.backup...`) quando `installRoot` tinha separador final (`/`), violando a invariante de diretório irmão. | Normalizado `const root = resolve(installRoot)` e usado `root` em todo `backupNpmProject`. | resolvido |
| `U01-RB-005` | high | `src/core/structured-read/archive.ts:24-27,38-63,75-81` | `tarEntries` aceitava tamanho octal negativo (`-1000` => `-512`, loop infinito DoS) ou lixo não-octal; `readArchive` só validava `entry.size` declarado no cabeçalho zip, nunca `content.length` real; `zipEntries` não checava bounds do central directory, assinatura local `0x04034b50` nem `start + compressed > data.length` ou `compressed > MAX_MEMBER_BYTES` em `method === 0`. | Validado `/^[0-7]+$/` e `size >= 0` no tar; validados bounds/assinaturas no zip, limite `MAX_MEMBER_BYTES` em `method === 0` e no `content.length` final. | resolvido |
| `U01-RB-006` | medium | `src/core/structured-read/sqlite.ts:24-39`, `test/core/structured-read/structured-read.test.ts:15` | Tabela vazia ou `offset` fora do fim imprimia `rows 1-0 of 0` / `rows 100-99 of 60`; `offset <= 0` era clampado só no SQL e ficava dessincronizado no header/hint; `t.sql` pode ser `null`; teste vazava `mkdtempSync`. | Normalizados `startRow = Math.max(1, Math.trunc(offset))` e `pageLimit`, formato `0 rows (of N)` quando vazio, `(t.sql ?? "")` e `afterAll(() => rmSync(dir, ...))`. | resolvido |
| `U01-RB-007` | high | `src/core/content-safety/scan.ts:31,47-55`, `shrink.ts:24` | `contentAdvisory` interpolava `f.excerpt` e `source` crus em `<security_advisory source="...">...</security_advisory>`, permitindo breakout do delimitador com `</security_advisory>`; `invisible[0]` falhava sob `noUncheckedIndexedAccess`; `shrink.ts` usava `path.basename` que falha em `sub\\AGENTS.md` no POSIX. | Adicionados `escapeXmlAttr`/`escapeXmlText` em `contentAdvisory`, `invisible[0]?.codePointAt(0)` e `parts.at(-1)` em `shrink.ts`. | resolvido |
| `U01-RB-008` | medium | `src/core/codemode/speculation.ts:72,162`, `payloads.ts:11` | `parseLiteralObject` usava `out[key] = ...` em `{}` e aceitava `"__proto__"` (propriedade descartada, dessincronizando `callKey` dos args em runtime) além de `as string` e `{ signal }` quebrando `exactOptionalPropertyTypes`; `payloadPrelude` não escapava U+2028/U+2029. | Recusa de `key === "__proto__"`, remoção de `as string`, spread condicional de `signal`, e escape de `\u2028`/`\u2029` em `payloadPrelude`. | resolvido |
| `U01-RB-009` | medium | `src/core/plan/framing.ts:98-100` | `DriftWatch.check` não limpava `this.notified` quando o arquivo voltava ao conteúdo aprovado, silenciando um segundo drift para o mesmo conteúdo. | Reset de `this.notified = ""` quando `current === snapshot.sha256`. | resolvido |
| `U01-RB-010` | medium | `src/core/mermaid/mermaid.ts:33,42,49,110-121,148` | Rótulos de nós e arestas aceitavam caracteres de controle C0/C1 (`\x1b`, `\n`,`\t`), permitindo injeção de sequências ANSI/sobrescrita de linha no terminal; 3 asserções`!` e 2 casts `as string`. | Fallback (`warnings`) para rótulos com `/[\u0000-\u001f\u007f-\u009f]/`; removidos todos os `!` e `as string`. | resolvido |
| `U01-RB-011` | high | `src/core/bug-report/bug-report.ts:74` | O fallback `catch` de `redactSessionJsonl` (linhas JSONL truncadas/corrompidas, comuns após crash) chamava `sanitizeErrorText(redactUrl(line), ...)` sem `redactSecretsText`, vazando chaves API/tokens em `session.jsonl`. | Aplicado `redactSecretsText(redactUrl(line))` antes de `sanitizeErrorText`. | resolvido |
| `U01-RB-012` | high | `src/core/bug-report/bug-report.ts:300-305` | `bugReportFiles` gravava `bundle.summary` (gerado por LLM com instrução de citar erros literalmente) em `summary.md` sem passar por `redactSecretsText`. | Aplicado `redactSecretsText(bundle.summary)` antes de gravar `summary.md`. | resolvido |
| `U01-RB-013` | medium | `src/core/bug-report/bug-report.ts:30,341,380-390`, `bug-report-upload.ts:25-27` | Erros potenciais sob ADR-0037 (`noUncheckedIndexedAccess` em `nested[1..2]` e `messages[index]`; `exactOptionalPropertyTypes` em `SimpleStreamOptions` e `RequestInit` do `fetch`). | Guardas de índice e spreads condicionais; opções externas ampliadas com `\| undefined` conforme callers. | resolvido |
| `U01-RB-014` | low | `src/core/bug-report/bug-report.ts:85` | JSDoc de `collectNycodeEnvVariableNames` afirmava coletar `PI_*` legado, contradizendo o código e o teste (S01R0-008). | JSDoc atualizado para refletir apenas `NYCODE_*`. | resolvido |
| `U01-RB-015` | medium | `src/core/bug-report/crash-log.ts:32-47` | `readCrashLog` só validava `timestamp` e `message`, deixando passar `stack` não-string/null (crash em `collectBugReportDiagnostics`) ou `kind` inválido; `writeCrashLog` criava diretório sem `mode: 0o700`. | Adicionado `isValidCrashRecord` validando todos os campos de `CrashRecord` e `mode: 0o700` em `mkdirSync`. | resolvido |
| `U01-RB-016` | high | `src/core/http/ip-address-ranges.ts:13-68` | Strings inválidas contendo `:` (`"not:an:ip"`, `":::"`) falhavam **abertas** (`isPrivateAddress` retornava `false`), violando fail-closed; regexes `^fe[89ab]`/`^f[cd]`/`ff` davam falso positivo em grupos curtos (`fe8::1`, `fc::1`); faltavam `::0.0.127.1`, `64:ff9b::0.0.0.1`, `::ffff:0:127.0.0.1` (RFC 2765), `64:ff9b:1::/48` (RFC 8215), `2002::/16` (6to4), `100::/64` e `2001:db8::/32`. | Reescrito com `isIP` de `node:net`, expansão exata em 8 grupos de 16 bits, máscaras binárias exatas e extração unificada de IPv4 embutido; falha fechada para qualquer entrada inválida. | resolvido |
| `U01-RB-017` | high | `src/core/http/http-proxy-policy.ts:39-69` | `isLoopbackHost` duplicava detecção de loopback IP (perdendo `0::1`, `[0:0:0:0:0:ffff:127.0.0.1]`, `[::1%eth0]`, `::127.0.0.1`, `localhost.`) e usava `!`; `redactProxyUrl` vazava credenciais só-senha (URL de proxy com senha e usuário vazio). | Delegada verificação IP a `isLoopbackAddress`, aceito ponto final em `localhost.`, removida `!`, e regex de `redactProxyUrl` estendida para `:pass@`. | resolvido |
| `U01-RB-018` | medium | `src/core/http/http-dispatcher.ts:89-129,295` | `resolveMergedCaCertificates` duplicava parsing PEM com regex lazy (risco ReDoS) e ignorava `TRUSTED CERTIFICATE`; `parseCaBundle` aceitava bloco `CERTIFICATE` vazio; `createPolicyHttpDispatcher` ignorava `env.NODE_EXTRA_CA_CERTS`. | `resolveMergedCaCertificates` reutiliza `parseCaBundle(raw)`, `parseCaBundle` exige `der.length > 0` e `createPolicyHttpDispatcher` passa `env.NODE_EXTRA_CA_CERTS`. | resolvido |
| `U01-RB-019` | medium | `src/core/export-html/{ansi-to-html,index,tool-renderer}.ts`, `test/core/export-html/**` | `color256ToHex` e RGB em `ansi-to-html.ts` emitiam CSS inválido para índices/canais fora de `0..255` (`38;5;999` -> `#1dfe1dfe1dfe`); interface `ToolHtmlRenderer` duplicada entre `index.ts` e `tool-renderer.ts`; 2 `: any` em `tool-renderer.ts`; imports bare `"fs"`/`"path"`; 29 erros de strict-tsc. | Validação estrita `0..255` para 256-color e RGB, deduplicação de `ToolHtmlRenderer`, remoção de `: any` e `!`, protocolo `node:`, e zero erros sob ADR-0037. | resolvido |

## TDD

Regra do dono: testes não foram executados nesta lane; abaixo a falha esperada em vermelho antes de cada correção.

| id | teste | falha esperada sem a correção |
|---|---|---|
| `U01-RB-001` | `test/core/goal/goal-hardening.test.ts` — `denies ls and find calls targeting secret directories through the permission guard` | `toolResults[0]` e `toolResults[1]` contêm a listagem do diretório ou erro de sistema em vez de `"LS em área de segredos bloqueado"` e `"Find em área de segredos bloqueado"`. |
| `U01-RB-002` | `test/core/goal/goal-hardening.test.ts` — `returns undefined immediately without streaming when the signal is already aborted` | `expect(streamCalls).toBe(0)` falha com `1` porque `agent.prompt` dispara uma chamada de stream antes de notar o abort. |
| `U01-RB-003` | `test/core/goal/goal-hardening.test.ts` — `fails immediately without spawning when the signal is already aborted` | `expect(existsSync(marker)).toBe(false)` falha com `true` porque `sh -c` é criado e grava `ran.txt`. |
| `U01-RB-004` | `test/core/package-install/npm-backup-hardening.test.ts` — `places the backup beside installRoot even when installRoot has a trailing separator` | `expect(dirname(backup.dir)).toBe(resolve(parent))` falha porque `backup.dir` fica em `<installRoot>/.backup.<ts>-<id>` (`dirname === resolve(installRoot)`). |
| `U01-RB-005` | `test/core/structured-read/structured-read.test.ts` — `rejects tar headers with negative or non-octal sizes...` e `rejects zip members whose inflated or stored content exceeds MAX_MEMBER_BYTES...` | Tar com `-0000001000` entra em loop infinito (timeout do teste); zip com tamanho forjado `0` retorna 1 MiB + 1 byte em vez de lançar `/over the .* limit/`; zip com assinatura local inválida lê dados corrompidos em vez de lançar `"corrupt zip entry m.txt"`. |
| `U01-RB-006` | `test/core/structured-read/structured-read.test.ts` — `reports empty tables and clamps non-positive offsets cleanly in sqlite pagination` | `readSqlite(emptyPath, "empty_items", 1, 10)` retorna `\"empty_items: rows 1-0 of 0\\n\"` e `offset=0` retorna `"users: rows 0-1 of 60"` com `[Use offset=2 to continue.]`. |
| `U01-RB-007` | `test/core/content-safety/content-safety.test.ts` — `escapes XML delimiters in advisory excerpts and source attributes` e `recognizes curated document basenames with Windows path separators on POSIX` | `advisory.match(/<\/security_advisory>/g)` tem comprimento `2` (breakout) e `isCuratedDocument("sub\\AGENTS.md")` retorna `false` no Linux. |
| `U01-RB-008` | `test/core/codemode/speculation-and-payloads.test.ts` — `skips speculative calls whose literal args contain __proto__` | `calls` inclui a chamada com `__proto__` (comprimento `2` em vez de `1`) com `args` sem `__proto__`. |
| `U01-RB-009` | `test/core/plan/drift-watch.test.ts` — `re-reports drift when a plan file reverts to the approved content and drifts again to the same content` | O último `watch.check(snapshot)` retorna `undefined` em vez de conter `"[PLAN DRIFT]"`. |
| `U01-RB-010` | `test/core/mermaid/mermaid-hardening.test.ts` — `falls back when node or edge labels contain terminal control characters` | `renderMermaid` retorna `{ kind: "rendered", ... }` contendo `\x1b[31m`, `\n` e `\t` crus em vez de `{ kind: "fallback", reason: "warnings" }`. |
| `U01-RB-011` | `test/core/bug-report/redact-secrets.test.ts` — `redacts secrets from malformed or truncated JSONL lines in session.jsonl` | `redacted` mantém `OPENAI_SAMPLE`, `GITHUB_SAMPLE` e `secret987654321` intactos. |
| `U01-RB-012` | `test/core/bug-report/redact-secrets.test.ts` — `redacts secrets echoed into the LLM-generated summary.md file` | `summaryFile.data` contém `ANTHROPIC_SAMPLE` e `AWS_SAMPLE` sem redação. |
| `U01-RB-015` | `test/core/bug-report/crash-log.test.ts` — `drops corrupted crash log entries with invalid stack, kind, or metadata types` | `readCrashLog(path)` retorna `3` registros (incluindo `stack: 123` e `kind: "other"`) em vez de `1`. |
| `U01-RB-016` | `test/core/http/ip-address-ranges.test.ts` — `IPv6 edge cases and fail-closed classification (U01-RB-016)` | `isPrivateAddress("not:an:ip")` retorna `false`, `isPrivateAddress("fe8::1")` retorna `true`, `isPrivateAddress("::ffff:0:127.0.0.1")` e `isPrivateAddress("2002:7f00:1::1")` retornam `false`. |
| `U01-RB-017` | `test/core/http/http-proxy-policy.test.ts` — `http-proxy-policy hardening (U01-RB-017)` | `isLoopbackHost("0::1")` e `isLoopbackHost("localhost.")` retornam `false`; `redactProxyUrl` de uma URL com senha e usuário vazio mantém a senha. |
| `U01-RB-018` | `test/core/http/ssl-cert-file.test.ts` — `ignores empty CERTIFICATE blocks and merges TRUSTED CERTIFICATE blocks in resolveMergedCaCertificates` | `parseCaBundle` retorna 1 PEM vazio em vez de `[]`; `resolveMergedCaCertificates(file)` retorna `undefined` para arquivo contendo `TRUSTED CERTIFICATE`. |
| `U01-RB-019` | `test/core/export-html/ansi-links.test.ts` — `ignores out-of-range 256-color and RGB SGR parameters instead of emitting malformed CSS` | `ansiToHtml("\x1b[38;5;999mtext\x1b[0m")` emite `<span style="color:#1dfe1dfe1dfe">text</span>` e `38;2;300;0;0` emite `rgb(300,0,0)`. |

## Estrutura

Baseline salvo (`structure-7.json`): 3 violações `over-800-lines`, 0 `over-7-files`.
- `src/core/export-html/template.css` (1085 linhas) -> dividido em:
  - `src/core/export-html/styles/layout-and-sidebar.css` (464 linhas)
  - `src/core/export-html/styles/messages-and-content.css` (621 linhas)
- `src/core/export-html/template.js` (2098 linhas) -> dividido em 4 arquivos JS sintaticamente válidos + loader:
  - `src/core/export-html/scripts/01-data-and-tree.js` (559 linhas)
  - `src/core/export-html/scripts/02-filters-and-format.js` (498 linhas)
  - `src/core/export-html/scripts/03-rendering.js` (550 linhas)
  - `src/core/export-html/scripts/04-navigation-and-init.js` (488 linhas)
  - `src/core/export-html/template-assets.ts` (21 linhas; recompõe exatamente o CSS e o IIFE do JS original, verificado byte-a-byte)
- `src/core/export-html/` passa a ter 5 arquivos diretos (`ansi-to-html.ts`, `index.ts`, `template-assets.ts`, `template.html`, `tool-renderer.ts`, limite 7) e subdiretórios `styles/` (2), `scripts/` (4) e `vendor/` (3).
- Todos os arquivos próprios da lane ficam abaixo de 800 linhas (máximo: 621 linhas) e todos os diretórios abaixo de 7 arquivos diretos.
- Exceção de terceiros remanescente em `structure-7.json`: `src/core/export-html/vendor/highlight.min.js` (1213 linhas) é biblioteca minificada de terceiros já listada em `scripts/ci/lint/residuo/residuo-allow.txt:63` (não modificada).

## Mapa de renomeações

- Removidos: `packages/coding-agent/src/core/export-html/template.css`, `packages/coding-agent/src/core/export-html/template.js`
- Substituídos por:
  - `packages/coding-agent/src/core/export-html/template-assets.ts`
  - `packages/coding-agent/src/core/export-html/styles/layout-and-sidebar.css`
  - `packages/coding-agent/src/core/export-html/styles/messages-and-content.css`
  - `packages/coding-agent/src/core/export-html/scripts/01-data-and-tree.js`
  - `packages/coding-agent/src/core/export-html/scripts/02-filters-and-format.js`
  - `packages/coding-agent/src/core/export-html/scripts/03-rendering.js`
  - `packages/coding-agent/src/core/export-html/scripts/04-navigation-and-init.js`

## Tipagem estrita

Baseline salvo (`tsc-strict-3.txt`): 35 erros nos arquivos da lane (+ erros adicionais em arquivos novos do merge inspecionados manualmente). Depois das edições: 0 erros estimados sob `--noUncheckedIndexedAccess --exactOptionalPropertyTypes --noImplicitOverride --noFallthroughCasesInSwitch` (a validar na lane de integração).

Escolhas por tipo sob ADR-0037:
- `src/core/codemode/speculation.ts`: `ExecuteToolOptions` (externo) não aceita `signal: undefined` -> **spread condicional** `signal === undefined ? {} : { signal }` no call site (`speculationHost`).
- `src/core/export-html/index.ts`:
  - `ExportOptions` recebe `{ outputPath, themeName, toolRenderer }` diretamente de `src/core/agent-session/user-actions/session-reporting.ts:208` -> **ampliado com `| undefined`** nos campos opcionais de `ExportOptions`.
  - `RenderedToolHtml` e `SessionData` são internos -> **spread condicional** para `resultHtmlCollapsed`, `resultHtmlExpanded`, `systemPrompt`, `tools`, `renderedTools`; removidos `systemPrompt: undefined, tools: undefined` em `exportFromFile`.
  - `parseColor` (`hexMatch[1..3]`, `rgbMatch[1..3]`): guardas de captura antes de `Number.parseInt`.
- `src/core/export-html/ansi-to-html.ts` (18 erros): guarda `if (code === undefined) break`, `ANSI_COLORS[...] ?? null`, validação de `params[i + 2..4]` e `(hyperlink[1] ?? "")`.
- `src/core/export-html/tool-renderer.ts` (2 erros + 2 `: any`): loops com captura `const line = lines[...]; if (line === undefined || ...)` e `Record<string, unknown>` no lugar de `any`.
- `src/core/structured-read/index.ts` (3 erros): `if (sqlite?.[1])` + spread condicional para `table`, `query`, `member` em `Target`.
- `src/core/bug-report/bug-report.ts` & `bug-report-upload.ts`:
  - `CollectBugReportMetadataOptions`, `GenerateBugReportSummaryOptions`, `UploadBugReportOptions` são bolsas de opções com callers externos (`session-reporting.ts:234` passa `hint: options.hint`) -> **ampliados com `| undefined`**.
  - `SimpleStreamOptions` (`requestOptions`) e `RequestInit` (`fetch`) são tipos externos -> **spread condicional** para `apiKey`, `headers`, `env`, `sessionId`, `signal`.
  - `nested[1..2]` e `messages[index]`: guardas explícitas contra `undefined`.
- `src/core/goal/auditor.ts` (`AuditOptions`) e `verify.ts` (`runVerifyCommand` `options`): bolsas de opções com campos opcionais **ampliados com `| undefined`**.
- `src/core/content-safety/scan.ts`: `invisible[0]?.codePointAt(0) ?? 0`.
- `src/core/mermaid/mermaid.ts` e `test/core/export-html/{deep-tree,skill-block,template/system-messages}.test.ts`: removidas todas as asserções `!` e casts `as string` em capturas/índices.

## Testes

- Regra do dono: nenhuma suíte executada nesta lane.
- `node_modules/.bin/biome check --write` executado em todos os diretórios da lane (51 arquivos `.ts`): 0 erros, 0 avisos.
- Testes novos adicionados (7 arquivos) e 6 arquivos existentes expandidos, incluindo testes de propriedade com `fast-check` em: `npm-backup`, `structured-read` (`parseStructuredPath`, `parsePath`), `content-safety` (`contentAdvisory`), `codemode` (`payloadPrelude`), `mermaid` (`renderMermaid`), `question` (`normalizeLineTerminators`, `prepareQuestionArguments`), `bug-report` (`redactUrl`), `http` (`isPrivateAddress`, `redactProxyUrl`) e `export-html` (`ansiToHtml`).

## Achados herdados

Revalidação dos 7 itens de `docs/audits/plano-remediacao-2026-11-27.md` ligados a esta lane:
1. `S01R0-007` (Azure SAS em `redactUrl`): **confirmado corrigido** — `src/core/bug-report/bug-report.ts:13-22` cobre `sig`/`se`/`sp`/`sv` e `test/core/bug-report/bug-report.test.ts` verifica assinaturas SAS; reforçado com teste de propriedade.
2. `S01R0-008` (`NYCODE_*` vs `PI_*`): **confirmado corrigido no código**, mas o JSDoc em `src/core/bug-report/bug-report.ts:85` ainda mencionava `PI_*` legado -> corrigido em `U01-RB-014`.
3. `S01R0-010` (metacaracteres `$` no JS embutido do export HTML): **confirmado corrigido** — `src/core/export-html/index.ts:165-179` usa funções `() => ...` em todos os `.replace()`, coberto por `test/core/export-html/xss.test.ts:336` e `test/export-html-embedded-scripts.test.ts`.
4. `S06R2-6` (URL malformada do gateway Radius no fluxo `/bug`): **fora da lane** (`src/modes/interactive/session-sharing/bug-report.ts`), verificado que `src/core/bug-report/bug-report-upload.ts:17-23` valida ausência de gateway e delega `new URL("/v1/bug-reports", gatewayUrl)`.
5. `T01R17-1` (teste de system messages no export HTML): **confirmado corrigido** — `test/core/export-html/template/system-messages.test.ts` executa `exportFromFile` e avalia o viewer via `node:vm` (`renderEntry`, `renderHeader`, `getTreeNodeDisplayHtml`).
6. `T01R17-6` (suíte XSS do export HTML): **confirmado corrigido** — `test/core/export-html/xss.test.ts` gera HTML real via `exportFromFile` e executa o viewer em `node:vm` contra payloads maliciosos.
7. `T01R18-1` (testes de skill block no export HTML): **confirmado corrigido** — `test/core/export-html/skill-block.test.ts` executa `exportFromFile` e valida o HTML renderizado de `renderEntry` e `getTreeNodeDisplayHtml`.

## Ripples fora do escopo

| arquivo | texto antigo exato | texto novo exato | motivo |
|---|---|---|---|
| `packages/coding-agent/package.json` | `"copy-assets": "node ../../scripts/package-files.mjs copy "src/modes/interactive/theme/*.json" dist/modes/interactive/theme && node ../../scripts/package-files.mjs copy "src/modes/interactive/assets/*.png" dist/modes/interactive/assets && node ../../scripts/package-files.mjs copy src/core/export-html/template.html src/core/export-html/template.css src/core/export-html/template.js dist/core/export-html && node ../../scripts/package-files.mjs copy "src/core/export-html/vendor/*.js" dist/core/export-html/vendor && node ../../scripts/package-files.mjs copy "src/extensions/_shared/builtin-styles/*.md" dist/extensions/_shared/builtin-styles && node ../../scripts/package-files.mjs copy "src/extensions/subagent/agents/*.md" dist/extensions/subagent/agents && node ../../scripts/package-files.mjs copy "src/extensions/antigravity-acp/assets/*" dist/extensions/antigravity-acp/assets",` | `"copy-assets": "node ../../scripts/package-files.mjs copy "src/modes/interactive/theme/*.json" dist/modes/interactive/theme && node ../../scripts/package-files.mjs copy "src/modes/interactive/assets/*.png" dist/modes/interactive/assets && node ../../scripts/package-files.mjs copy src/core/export-html/template.html dist/core/export-html && node ../../scripts/package-files.mjs copy "src/core/export-html/styles/*.css" dist/core/export-html/styles && node ../../scripts/package-files.mjs copy "src/core/export-html/scripts/*.js" dist/core/export-html/scripts && node ../../scripts/package-files.mjs copy "src/core/export-html/vendor/*.js" dist/core/export-html/vendor && node ../../scripts/package-files.mjs copy "src/extensions/_shared/builtin-styles/*.md" dist/extensions/_shared/builtin-styles && node ../../scripts/package-files.mjs copy "src/extensions/subagent/agents/*.md" dist/extensions/subagent/agents && node ../../scripts/package-files.mjs copy "src/extensions/antigravity-acp/assets/*" dist/extensions/antigravity-acp/assets",` | Divisão de `template.css` e `template.js` em `styles/*.css` e `scripts/*.js` (ADR-0035). |
| `packages/coding-agent/package.json` | `node ../../scripts/package-files.mjs copy src/core/export-html/template.html dist/export-html && node ../../scripts/package-files.mjs copy "src/core/export-html/vendor/*.js" dist/export-html/vendor` | `node ../../scripts/package-files.mjs copy src/core/export-html/template.html dist/export-html && node ../../scripts/package-files.mjs copy "src/core/export-html/styles/*.css" dist/export-html/styles && node ../../scripts/package-files.mjs copy "src/core/export-html/scripts/*.js" dist/export-html/scripts && node ../../scripts/package-files.mjs copy "src/core/export-html/vendor/*.js" dist/export-html/vendor` | Empacotar `styles/*.css` e `scripts/*.js` também em `copy-binary-assets` (antes omitia CSS/JS no binário). |
| `scripts/create-source-archive.sh` | `"packages/coding-agent/src/core/export-html/template.css"` | `"packages/coding-agent/src/core/export-html/styles/layout-and-sidebar.css"` | `template.css` foi dividido em `styles/{layout-and-sidebar,messages-and-content}.css`. |
| `packages/coding-agent/test/export-html-embedded-scripts.test.ts` | `"template.js",` | ``"scripts/01-data-and-tree.js"`, `"scripts/02-filters-and-format.js"`, `"scripts/03-rendering.js"`, `"scripts/04-navigation-and-init.js"`` | `template.js` foi dividido em 4 scripts em `src/core/export-html/scripts/` (e `loadExportTemplateJs` os envolve no IIFE); alternativa: importar `loadExportTemplateJs` para o caso do viewer. |
| `packages/coding-agent/test/goal-print-exit-code.test.ts` | (arquivo solto em `test/`) | Mover para `packages/coding-agent/test/core/goal/goal-print-exit-code.test.ts` (ajustando imports relativos `../src/` -> `../../../src/`) | Alinhamento opcional de layout de testes fora do escopo da lane. |
| `packages/coding-agent/test/npm-backup.test.ts` | (arquivo solto em `test/`) | Mover para `packages/coding-agent/test/core/package-install/npm-backup.test.ts` (ajustando imports relativos `../src/` -> `../../../src/`) | Alinhamento opcional de layout de testes fora do escopo da lane. |

## Candidatos a teste de propriedade

`fast-check` (`4.11.0`) já está instalado em `packages/coding-agent/package.json`; foram escritos testes de propriedade para todos os parsers/sanitizers/classificadores próprios desta lane:
- `backupNpmProject` (validação de nomes com travessia) -> `test/core/package-install/npm-backup-hardening.test.ts`
- `parseStructuredPath` e `parsePath` -> `test/core/structured-read/structured-read.test.ts`
- `contentAdvisory` / `scanUntrustedContent` -> `test/core/content-safety/content-safety.test.ts`
- `payloadPrelude` -> `test/core/codemode/speculation-and-payloads.test.ts`
- `renderMermaid` -> `test/core/mermaid/mermaid-hardening.test.ts`
- `normalizeLineTerminators` e `prepareQuestionArguments` -> `test/core/question/normalize.test.ts`
- `redactUrl` -> `test/core/bug-report/bug-report.test.ts`
- `isPrivateAddress` / `isLoopbackAddress` -> `test/core/http/ip-address-ranges.test.ts`
- `redactProxyUrl` -> `test/core/http/http-proxy-policy.test.ts`
- `ansiToHtml` -> `test/core/export-html/ansi-links.test.ts`

## O que não foi feito e por quê

- Execução de `vitest`, `tsc`, `npm run build`, cobertura e `structure.py`: proibidos nesta lane pela `OWNER RULE` (ficam para a lane de integração).
- Edição de `packages/coding-agent/package.json`, `scripts/create-source-archive.sh`, `test/export-html-embedded-scripts.test.ts`, `test/goal-print-exit-code.test.ts` e `test/npm-backup.test.ts`: fora dos caminhos desta lane; registrados como ripples exatos acima.
- Divisão de `src/core/export-html/vendor/highlight.min.js`: biblioteca minificada de terceiros já permitida em `residuo-allow.txt`.
