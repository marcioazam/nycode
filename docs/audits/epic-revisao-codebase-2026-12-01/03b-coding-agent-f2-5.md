# 03b F2-5: coding-agent modes/interactive/{session-sharing,notices,resume-divider,send-now,ui-controls,theme}

Lane F2-5. Prefixo dos achados: U03-F25. Caminhos: `packages/coding-agent/src/modes/interactive/{session-sharing,notices,resume-divider,send-now,ui-controls,theme}/` e o espelho em `test/modes/interactive/`.
OWNER RULE: nada foi executado (sem testes, tsc, build, cobertura nem varredura de estrutura). Só `rg`, `git diff/status` e `biome check --write` nos arquivos tocados. Todo o conteúdo abaixo é por leitura; o gate do orquestrador é quem confirma.

## Inventário

| Arquivo | Linhas (depois) | Lido | Achados |
|---|---|---|---|
| src/.../session-sharing/bug-report.ts | 308 | sim | tipagem estrita, duplicação de UI |
| src/.../session-sharing/session-share.ts | 232 | sim | 001, 002, 003, 008 |
| src/.../session-sharing/flow-ui.ts (novo) | 33 | n/a | 009 |
| src/.../notices/base.ts | ~175 | sim | 010, tipagem estrita |
| src/.../notices/boxes.ts | ~215 | sim | 010, tipagem estrita |
| src/.../notices/causes.ts | ~140 | sim | 010 |
| src/.../notices/compaction.ts | ~190 | sim | 004, 010, tipagem estrita |
| src/.../notices/errors.ts | ~212 | sim | 005, 010, 013 |
| src/.../notices/index.ts | 83 | sim | exports renomeados |
| src/.../notices/reload.ts | ~400 | sim | 010, tipagem estrita |
| src/.../resume-divider/index.ts | 60 | sim | 010 |
| src/.../send-now/index.ts | 222 | sim | sem mudança |
| src/.../send-now/queues.ts | 198 | sim | 010 (`alvo`) |
| src/.../ui-controls/focus.ts | ~125 | sim | 011 |
| src/.../ui-controls/index.ts | ~215 | sim | 011 |
| src/.../theme/nycode-themes.ts | 29 | sim | sem mudança |
| src/.../theme/system-theme.ts | 650 | sim | tipagem estrita |
| src/.../theme/theme-controller.ts | 253 | sim | imports |
| src/.../theme/theme-schema.ts | 146 | sim | sem mudança (ver "não feito") |
| src/.../theme/theme-tokens.ts | 121 | sim | sem mudança |
| src/.../theme/theme.ts | 1112 -> 768 | sim | 006, 007, 012, dividido |
| src/.../theme/{highlight,instance,resolve,terminal}/*.ts (5 novos) | 24-113 | n/a | extraídos de theme.ts |
| test/.../session-sharing/*.test.ts (2) | | sim | 6 testes novos |
| test/.../notices/*.test.ts (2) | | sim | 2 testes novos |
| test/.../resume-divider/index.test.ts | | sim | sem `any` |
| test/.../send-now/index.test.ts | 744 | sim | sem `any` |
| test/.../send-now/native-cli-e2e.test.ts | 399 | sim | sem mudança |
| test/.../ui-controls/index.test.ts | 435 | sim | sem `any` |
| test/.../theme/*.test.ts (7 + detection/2) | | sim | 1 arquivo novo, imports atualizados |

## Diário

- Diário 1-3: contrato, brief e AGENTS lidos; leitura de todos os fontes; session-sharing feito com testes primeiro; ferramenta de renome por identificador (ignora strings, comentários e regex) em /tmp.
- Diário 4: notices renomeado (arquivos + index), tipagem estrita, testes; resume-divider; queues.ts; ui-controls (sem índice de string, testes sem `any`); send-now test sem `any`; system-theme estrito; theme.ts dividido (1112 -> 768) com re-exports e ripples; 2 achados de chaves herdadas (006/007) com teste.
- Nenhum teste foi executado: as colunas "vermelho esperado" abaixo são deduzidas do código antigo (lido), não observadas.

## Achados

| ID | Sev | Arquivo | Descrição | Estado |
|---|---|---|---|---|
| U03-F25-001 | média | session-sharing/session-share.ts | `spawnSync("gh")` não lança com binário ausente: seta `.error`. O fluxo dizia "GitHub CLI is not logged in" quando o `gh` não estava instalado. | corrigido |
| U03-F25-002 | média | session-sharing/session-share.ts | `getAuth` que rejeitava em `tryShareViaRadius` rejeitava `shareSession` inteiro. | corrigido |
| U03-F25-003 | média | session-sharing/session-share.ts | Resposta do Radius era lida sem validação (`canonical_url` e `error` de qualquer tipo). Agora é entrada de rede validada. | corrigido |
| U03-F25-004 | baixa | notices/compaction.ts | `TITULOS[m[2]]` num objeto simples: um título `## constructor` virava o código-fonte de `Object`. Trocado por `Map`. | corrigido |
| U03-F25-005 | baixa | notices/errors.ts | `detalhe` do diag de `retryStart` terminava em "undefined" sem `errorMessage`. | corrigido |
| U03-F25-006 | baixa | theme/theme.ts (extraído) | `extToLang[ext]` num objeto simples: extensão `.constructor` devolvia a função `Object`. `Map`. | corrigido |
| U03-F25-007 | baixa | theme/theme.ts (extraído) | `value in vars` / `name in builtinThemes`: variável `toString` passava o `in` e quebrava com "value.startsWith is not a function". `Object.hasOwn`. | corrigido |
| U03-F25-008 | baixa | session-sharing/session-share.ts | `hyperlink()` (OSC 8) era inerte: `showStatus` (F2-4) remove sequências de terminal. Removido; links em texto puro. | corrigido, follow-up F2-4 |
| U03-F25-009 | baixa | session-sharing/{bug-report,session-share}.ts | `OverlayContext`, `showOverlay`, `restoreEditor`, `errorMessage` duplicados. | extraído para `flow-ui.ts` |
| U03-F25-010 | baixa | notices/*, resume-divider/index.ts, send-now/queues.ts | Identificadores em português. | renomeado (mapa abaixo) |
| U03-F25-011 | baixa | ui-controls/{index,focus}.ts | Casts (`as Record<ColorName, BorderColor>`, `delete (obj as Partial<...>).render`, `globalThis as Record<symbol,...>`) e índice de string em `ChatChild` que obrigava `as never` nos testes. | removidos |
| U03-F25-012 | info | theme/theme.ts | `isLightTheme` exportado sem importador no repo. | removido |
| U03-F25-013 | info | notices/errors.ts | `catch {}` vazio sem justificativa. | comentário adicionado |

Sem teste novo: 009-013 (refatoração coberta pelos testes existentes).

## TDD

Testes novos escritos antes da correção, nenhum executado (OWNER RULE). "Vermelho esperado" = o que o código antigo produziria, lido no fonte.

| Achado | Teste (arquivo) | Vermelho esperado sem a correção |
|---|---|---|
| 001 | `session-sharing/session-share.test.ts` (gh ausente; e EACCES) | "GitHub CLI is not logged in" em vez de "is not installed" / mensagem de execução |
| 002 | mesmo arquivo (token do Radius ilegível) | `shareSession` rejeita |
| 003 | mesmo arquivo (`canonical_url` não string; erro do gateway) | aparece `Share URL: ...` ou outra mensagem |
| 008 | mesmo arquivo (URL em texto puro) | status contém OSC 8 |
| 004 | `notices/runtime.test.ts` (`translateSummary("## constructor")`) | vira `## function Object() { [native code] }` |
| 005 | `notices/hooks.test.ts` (retryStart sem `errorMessage`) | `detalhe` contém "undefined" |
| 006 | `theme/inherited-keys.test.ts` | `notes.constructor` devolve a função `Object` |
| 007 | `theme/inherited-keys.test.ts` | TypeError "value.startsWith is not a function" |

Sem TDD (refatoração/renome): notices, resume-divider, queues, ui-controls, divisão do theme.ts; caracterizados pelos testes existentes. Contagem de `test(`/`it(` por arquivo conferida: nenhuma diminuiu.

## Estrutura

- `theme/theme.ts`: 1112 -> 768 linhas. Novos, em subdiretórios (raiz de `theme/` com 6 arquivos de código):
  - `theme/terminal/terminal-colors.ts`: estado/setters/detecção das cores do terminal, `TerminalTheme`.
  - `theme/highlight/code-highlight.ts` (`highlightCode`, `CodeHighlighter`) e `theme/highlight/language-from-path.ts`.
  - `theme/instance/theme-instance.ts`: proxy `theme`, global theme.
  - `theme/resolve/color-resolution.ts`: `resolveVarRefs`, `resolveThemeColors`, `withThemeTokenFallbacks`, `splitThemeColors`.
- Sem ciclo de runtime novo: os módulos importam `Theme` só como tipo.
- `session-sharing/flow-ui.ts` novo (3 arquivos no diretório). notices: 7 arquivos (no limite); send-now 2; ui-controls 2; resume-divider 1.
- Maior arquivo: theme.ts 768 linhas; maior teste: send-now/index.test.ts 744.
- `theme.ts` mantém re-exports dos símbolos movidos com `// epic-integration: importers move to ...`. O proxy `theme` fica como fachada permanente (muitos importadores), sem ripple.

## Mapa de renomeações

Exports de `notices/index.ts` (importadores fora do escopo: ver ripples):

| Antigo | Novo |
|---|---|
| avisosAtivos / ligarAvisos | noticesActive / setNoticesActive |
| retryInicio / retryFim / retryLinha | retryStart / retryEnd / retryLine |
| erro / interrompido | assistantError / interrupted |
| confianca | untrustedProject |
| recarregado / recarregando | reloaded / reloading |
| caixaNeutra | neutralBox |
| compactada / compactacao | compactedSession / compactionLine |
| semPrefixo / semSugestaoDeBug | withoutPrefix / hidesBugHint |
| corRetry / indicadorRetry | retryColor / retryIndicatorOptions |
| resume-divider: mostrarRetomada, ha, partes, linha | showResumeDivider, elapsedLabel, dividerParts, centeredLine |
| send-now/queues.ts: alvo | target |

Internos de notices: `Anfitriao`->`NoticeHost`, `Celula`->`Cell`, `lerGlobal/gravarGlobal`->`readGlobal/writeGlobal`, `parado`->`reducedMotion`, `coresRecarga`->`noticeColors`, `mistura`->`blend`, `CAUSAS`->`CAUSES`, `causa`->`classifyCause`, `blocoErro`->`errorBlock`, `titulosPt/resumoPt`->`translateTitles/translateSummary`, `limparTela`->`clearScreen`, `chipsAviso`->`noticeChips`, e outros (mapa completo no script de renome, fora do repo).

**Nomes pt-BR mantidos de propósito (contrato de fio com extensões de outras lanes)**: chaves de símbolo global `nycode:cartao-limite`, `nycode:recarga`, `nycode:abertura`, `nycode:diag`, `nycode:retry-cancelado`, `nycode:movimento`, `nycode:tui`, `nycode:avisos-ativos`; campos `erro, hora, encerrado, linhas, redesenhar` (cartão de limite), `desde, avisos, dist, divisor` (marcas de recarga/abertura), `sev, fonte, tipo, detalhe, quieto` (diag); ids de causa `limite, conta, pedido, fora, rede, outro`; chaves globais `__piFilaSel`, `__piAutoResumeCancel`. Renomear exige mudar em conjunto auto-resume, notify, diagnostics, header/transcript-rendering, queued-messages, model-lock e `_shared/ui/a11y`.

## Tipagem estrita

Por leitura, sem `tsc`. Decisão por tipo (ADR-0037):

| Tipo | Decisão | Motivo |
|---|---|---|
| `notices/base.ts` `Cell` | alargado `?: T \| undefined` | leitores tratam undefined como ausente |
| `notices/causes.ts` `exhausted.seconds` | alargado `\| undefined` | lido com `=== undefined` |
| `notices/reload.ts` `OwnNotice` | alargado `\| undefined` | lidos por truthiness |
| `Theme` (campos e opções do construtor) e retorno de `getThemeExportColors` | alargado `\| undefined` | leitores usam truthiness / `?.` |
| `ui-controls/index.ts` `EditorLike.borderColor` | alargado `\| undefined` | o setter grava `undefined` |
| `BugReportOptions.hint` | alargado `\| undefined` | lido só por spread condicional |
| chamadas de API de outros pacotes/lanes (`summarizeForBugReport`, `collectBugReportMetadata`, `exportToHtml`, `uploadBugReport`, `ExtensionSelectorComponent`) | spread condicional | tipos alheios, não alargados |

`noUncheckedIndexedAccess`: `blend`/`luminance` desestruturam tuplas `Rgb`; `translateTitles` itera por valor; `boxes.ts` usa aritmética sobre tuplas; `THINKING` virou lista de tuplas; paleta via `palette.at(slot)` com erro explícito; `noticeChips` checa `name`/`rest`; `focusLines` usa `findLastIndex`; `resolveVarRefs`/`loadThemeJson` usam `Object.hasOwn`. Nenhum `as`/`!` novo para corrigir erro estrito. `theme-controller.ts` (`next: TerminalColors`) não precisou de mudança: o tipo do tui já aceita `undefined`.

Casts que restam por serem leitura estrutural de classes alheias (não erro estrito): `notices/base.ts structuralView`, `theme-instance` (`{} as Theme`), `send-now/index.ts:92`, `compaction.ts CompactionView`.

## Testes

- Novos: 6 em `session-share.test.ts`, 1 em `runtime.test.ts`, 1 em `hooks.test.ts`, `theme/inherited-keys.test.ts` (2).
- `any` removido de `ui-controls/index.test.ts` (fakes tipados, `Reflect`), `send-now/index.test.ts` (`AgentMessage`, `AgentView`, `SendNowHost`) e `resume-divider/index.test.ts`. Testes de notices/theme renomeados junto com o fonte e imports ajustados aos módulos novos.
- Sem teste de UI para `bug-report.ts` (não existe); cobertura de 80% nesse arquivo não medida.
- Nenhum teste executado.

## Achados herdados

| Id | Revalidação |
|---|---|
| S06R2-7 (avisos contava code points, CJK estourava a largura) | confirmado corrigido; teste de largura CJK em `notices/hooks.test.ts` |
| S06R2-6 (URL de gateway malformada derrubava o /bug) | confirmado corrigido e mantido: `URL.canParse` em `bug-report.ts` |
| S02R1-1 (menção a `theme.fg`) | fora do escopo (exemplo em `examples/`) |

## Ripples fora do escopo

Formato: `caminho | antigo | novo | motivo`. O orquestrador aplica; até lá a árvore não compila (exports de `notices/index.ts` e `showResumeDivider` mudaram).

Renomes de `notices/index.ts` e `resume-divider/index.ts` (prefixo `packages/coding-agent/src/modes/interactive/` salvo indicação):

- `mode-actions/commands.ts:59` | `notices.recarregando(this)` | `notices.reloading(this)` | export renomeado
- `mode-actions/commands.ts:121` | `notices.recarregado(this, savedImplicitProjectTrust)` | `notices.reloaded(this, savedImplicitProjectTrust)` | idem
- `mode-actions/lifecycle.ts:457` | `notices.semPrefixo(errorMessage)` | `notices.withoutPrefix(errorMessage)` | idem
- `mode-actions/lifecycle.ts:470` | `notices.semPrefixo(warningMessage)` | `notices.withoutPrefix(warningMessage)` | idem
- `mode-actions/chat.ts:435` | `notices.compactada(this, compactionCount)` | `notices.compactedSession(this, compactionCount)` | idem
- `mode-actions/chat.ts:448` | `notices.confianca(this)` | `notices.untrustedProject(this)` | idem
- `mode-actions/events.ts:414` | `notices.retryInicio(event)` | `notices.retryStart(event)` | idem
- `mode-actions/events.ts:431` | `notices.retryFim(this, event)` | `notices.retryEnd(this, event)` | idem
- `mode-ui/extension-dialogs.ts:338` | `notices.caixaNeutra(this, message, type)` | `notices.neutralBox(this, message, type)` | idem
- `mode-ui/resources.ts:451` | `notices.semSugestaoDeBug()` | `notices.hidesBugHint()` | idem
- `components/input-area/status-indicator.ts:57` | `notices.retryLinha(` | `notices.retryLine(` | idem
- `components/input-area/status-indicator.ts:63` | `notices.corRetry()` | `notices.retryColor()` | idem
- `components/input-area/status-indicator.ts:65` | `notices.indicadorRetry()` | `notices.retryIndicatorOptions()` | idem
- `components/messages/assistant-message.ts:249` | `notices.interrompido(` | `notices.interrupted(` | idem
- `components/messages/assistant-message.ts:254` | `notices.erro(` | `notices.assistantError(` | idem
- `components/messages/compaction-summary-message.ts:93` | `notices.compactacao(content, this)` | `notices.compactionLine(content, this)` | idem
- `packages/coding-agent/src/extensions/notify/index.ts:13` | `import { ligarAvisos } from "../../modes/interactive/notices/index.ts";` | `import { setNoticesActive } from "../../modes/interactive/notices/index.ts";` | idem
- `packages/coding-agent/src/extensions/notify/index.ts:200` | `ligarAvisos(true);` | `setNoticesActive(true);` | idem
- `mode-actions/session-selectors.ts:21` | `import { mostrarRetomada, type ResumeHost } from "../resume-divider/index.ts";` | `import { type ResumeHost, showResumeDivider } from "../resume-divider/index.ts";` | idem
- `mode-actions/session-selectors.ts:420` | `mostrarRetomada(this as unknown as ResumeHost);` | `showResumeDivider(this as unknown as ResumeHost);` | idem

Símbolos movidos de `theme/theme.ts` (os re-exports mantêm o caminho antigo funcionando; estes ripples permitem removê-los). Destinos, sob `modes/interactive/theme/`: `highlightCode`, `CodeHighlighter` -> `highlight/code-highlight.ts`; `getLanguageFromPath` -> `highlight/language-from-path.ts`; `getTerminalTheme`, `markTerminalColorsPending`, `setTerminalColors`, `setTerminalColorScheme`, `detectTerminalTheme`, `detectColorFgBgTheme`, `TerminalTheme` -> `terminal/terminal-colors.ts`. Importadores (9 arquivos; o script `/tmp/f25-ripples.py` gera a linha exata de cada um):

- `packages/coding-agent/src/cli/startup-tui/startup-ui.ts` | importa `getTerminalTheme, markTerminalColorsPending, setTerminalColors` de `theme.ts` | importar os 3 de `.../theme/terminal/terminal-colors.ts` | movidos
- `packages/coding-agent/src/core/tools/renderers/read.ts` | `import { getLanguageFromPath, highlightCode, type Theme } from "../../../modes/interactive/theme/theme.ts";` | `getLanguageFromPath` de `.../highlight/language-from-path.ts`, `highlightCode` de `.../highlight/code-highlight.ts`, `type Theme` de `theme.ts` | movidos
- `packages/coding-agent/src/core/tools/renderers/write.ts` | `import { CodeHighlighter, getLanguageFromPath, highlightCode, type Theme } from ".../theme/theme.ts";` | idem, com `CodeHighlighter` em `code-highlight.ts` | movidos
- `packages/coding-agent/src/extensions/codemode/renderer.ts` | `import { CodeHighlighter, type Theme } from "../../modes/interactive/theme/theme.ts";` | `CodeHighlighter` de `.../highlight/code-highlight.ts` | movido
- `packages/coding-agent/src/extensions/transcript-rendering/tools/builtin.ts` | `import { getLanguageFromPath, highlightCode } from ".../theme/theme.ts";` | cada um do módulo novo | movidos
- `.../components/settings/settings-selector.ts`, `.../components/settings/settings-selector/theme-submenu.ts`, `test/modes/interactive/components/tool-output/code-highlighter.test.ts`, `test/syntax-highlight/syntax-highlight.test.ts` | imports de `theme.ts` com símbolo movido | dividir o import pela tabela de destinos | movidos
- `packages/coding-agent/src/index.ts:573,577` | `getLanguageFromPath,` e `highlightCode,` no `export {...} from "./modes/interactive/theme/theme.ts"` | podem ficar (fachada) ou apontar para os módulos novos; contrato público inalterado | movidos

## Linhas de CHANGELOG

`packages/coding-agent/CHANGELOG.md`, `## [Unreleased]`, `### Fixed`:

- `Fixed /share saying the GitHub CLI is not logged in when it is not installed, and a rejected Radius token lookup rejecting the whole share`.
- `Fixed Radius share replies with a non-string canonical_url being shown as a share link; share links are now plain text`.
- `Fixed compaction summary headings, file extensions and theme variable names that match Object.prototype keys`.

## Docs a corrigir

- Nenhum doc em `docs/` citando os nomes antigos foi encontrado por `rg` (só `plano-remediacao-2026-11-27.md`, histórico imutável, cita `avisos/`).
- ADR: nenhuma entrada nova; a divisão de `theme.ts` segue ADR-0037/0024.

## Candidatos a teste de propriedade

- `blend`/`luminance` (notices/base.ts): `blend(a, b, 0) = a`, `blend(a, b, 1) = b`, resultado em 0..255.
- `centeredLine` (resume-divider): largura visível <= `width`.
- `getLanguageFromPath`: devolve só string ou undefined para qualquer nome.
- Disponibilidade de `fast-check` no pacote não foi verificada.

## O que não foi feito e por quê

- Nenhum teste, `tsc`, build, cobertura ou varredura de estrutura foi executado (OWNER RULE); a conformidade estrita é por leitura.
- Nomes de fio em português mantidos (lista acima): exigem mudar 7 extensões de outras lanes em conjunto.
- `theme/theme-schema.ts`: o cast `json as ValidatedThemeJson` não foi verificado contra o guarda do typebox; mantido.
- Duplicação de `err instanceof Error ? err.message : String(err)` em send-now e ui-controls: existe `extensions/_shared` `errorMessage`, mas o core não deve depender de `_shared` sem decisão de camada.
- Sem teste de UI para `bug-report.ts`; cobertura não medida.
- Follow-up para F2-4: `showStatus` remove sequências de terminal (inclusive OSC 8), então os links de `/share` deixaram de ser clicáveis; links clicáveis exigem allowlist de OSC 8 em `showStatus`.
- `send-now/index.ts:92` continua com cast para `__piAutoResumeCancel`; trocar por módulo de sinal compartilhado exige mexer em `extensions/auto-resume` e `queued-messages`.

## Integração pelo orquestrador (2026-12-03)

Renomes de `notices/` e `resume-divider/` aplicados nos 11 importadores; barrel de `theme.ts` repontado e re-exports
removidos. U03-INT-001: tirar o `hyperlink` do `/share` (porque o `showStatus` saneado tira o OSC 8) era perda de
funcionalidade, não correção. Agora `showStatus` saneia e chama `showTrustedStatus`, que recebe só texto montado pelo
processo a partir de partes saneadas; o `/share` saneia a URL (`linkTo`) e a envolve em OSC 8. TDD: o teste "prints the
canonical URL as a terminal link" e o caso novo do gist falham sem a correção (texto puro, sem `\x1b]8;;`); "drops
terminal sequences from the URL" cobre uma URL com OSC 52 vinda do gateway.
