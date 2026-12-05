# 03b F2-2: coding-agent image, clipboard, git, process, fs, text, syntax-highlight, async

Lane F2-2. Prefixo dos achados: U03-F22. Caminhos: `packages/coding-agent/src/{image,clipboard,git,process,fs,text,syntax-highlight,async}/**` e o espelho em `test/`.
OWNER RULE: nada foi executado (sem testes, tsc, build, cobertura, estrutura). Só leitura, `rg`, `biome check --write` (formatação) nos arquivos da lane e a ferramenta de mapa de renomeações. Todo "falha esperada" abaixo é raciocínio sobre o código antigo, não execução.

## Inventário

| Área | Arquivos (src) | Linhas (src, depois) | Lido | Achados |
|---|---|---|---|---|
| image | exif-orientation, photon, image-convert, image-process, tool-result-images, decode-limit (novo), resize/{core,worker,image-resize} | 1 038 | sim | F22-002, F22-010, F22-012 |
| clipboard | clipboard, clipboard-command, clipboard-image, wsl | 443 | sim | F22-008, F22-009 |
| git | git-url (ex git.ts), hardened-git (ex safe-git.ts), git-safe (casca) | 432 | sim | F22-011 |
| process | shell, child-process, cgroup-memory, tree-cleanup | 904 | sim | F22-004, F22-013 |
| fs | atomic-write, fs-watch, mime, output-files, paths, safe-file-io, zip | 1 151 | sim | F22-003, F22-005, F22-007, F22-014, F22-015 |
| text | ansi, bom, frontmatter, json-comments, redact-secrets, sanitize-invisible | 346 | sim | F22-006, F22-016 |
| syntax-highlight | syntax-highlight, html-entities, highlight-js.d.ts | 322 | sim | F22-017 |
| async | sleep, abort | 70 | sim | F22-001 |
| test/** espelho | lidos onde toquei | | parcial | |

Nenhum arquivo passa de 800 linhas (maior: process/shell.ts, 483). Nenhum diretório passa de 7 arquivos de código (src/fs tem 7: sem arquivo novo; `isPathInsideRoot` foi para `fs/paths.ts`).

## Diário

- Leitura de todo o código-fonte do escopo. Contrato, brief e AGENTS.md lidos.
- Mapa de renomeações (layout-maps/F2-2-1.tsv): `git/git.ts` -> `git/git-url.ts`; `git/safe-git.ts` -> `git/hardened-git.ts`. `hardened-git.ts` é o dono único do endurecimento de git; `git-url.ts` só analisa URLs; `git-safe.ts` virou casca epic-integration.
- git/fs/paths: `isPathInsideRoot` em `fs/paths.ts` (corrige `..env`).
- async: `sleep` sem vazamento de listener; `abort` sem código morto. Testes novos.
- fs: `atomic-write` unificado (uma escrita síncrona, ELOOP fecha), `safe-file-io` (argv absoluto do leitor de FIFO, credenciais sem distinção de caixa em darwin/win32), `mime` (`baseMimeType` exportado), `zip`.
- process: guarda de pid em `killProcessTree*`, código morto removido, `sanitizeBinaryOutput` movido, `cgroup-memory` sem `!`.
- text: `isSafePromptPath` e `sanitizeBinaryOutput` em `sanitize-invisible.ts`; delimitadores de frontmatter estritos; `!` removidos.
- image: `decode-limit.ts` (limite de pixels pelo conteúdo, BMP incluído) aplicado em `processImage`, `convertImageBytesToPng` e `resizeImageInProcess`; resposta do worker virou união etiquetada; `tryEncodings` sem `!`.
- clipboard: conversão PNG por `convertImageBytesToPng` (uma implementação, com limite); `quotePowerShellString` em `wsl.ts` (aspas tipográficas); mock de `@nycode/tui` do teste BMP preserva o resto do módulo.
- syntax-highlight: `ignoreIllegals` repassado só quando definido.
- Biome (formatação) rodado nos arquivos da lane; sem erros restantes reportados.

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
|---|---|---|---|---|---|
| U03-F22-001 | média | async/sleep.ts | o timer disparava e o listener de `abort` ficava no signal; N sleeps no mesmo signal acumulavam N listeners (aviso MaxListeners, vazamento) | remove o listener ao disparar, `{ once: true }` | corrigido, teste |
| U03-F22-002 | média | image/image-process.ts (antes `probeDimensions`) | o limite de 100 M pixels lia o cabeçalho pelo mime **declarado**: PNG-bomba declarado `image/jpeg` ou `application/octet-stream` passava; BMP (que o photon decodifica) nunca era sondado; `convertImageBytesToPng` e `resizeImageInProcess` não tinham guarda | `image/decode-limit.ts`: formato pelos bytes (declarado só como reserva), parser de BMP próprio, guarda nas três entradas | corrigido, teste |
| U03-F22-003 | média | fs/safe-file-io.ts (leitor de FIFO) | `node -e <script> <filePath>` com `filePath` relativo começando por `-` (FIFO chamado `-pipe`) chegava ao node como opção | passa `path.resolve(filePath)` | corrigido, teste |
| U03-F22-004 | baixa | process/shell.ts `killProcessTree*` | `process.kill(-0, sig)` é `kill(0, sig)`: sinaliza o grupo do próprio nycode; pid 0, negativo, fracionário ou NaN eram aceitos | `isSignalablePid` (inteiro > 0) | corrigido, teste |
| U03-F22-005 | baixa | git/git-safe.ts `isPathInsideRoot` | `relative(root, "root/..env")` começa com `..`, e o teste por prefixo tratava `..env` como fora da raiz (falso negativo) | `escapesBase` exato (`..` ou `../`), em `fs/paths.ts`, compartilhado com `getCwdRelativePath` | corrigido, teste |
| U03-F22-006 | baixa | text/frontmatter.ts | `---- regra` ou `--- texto` no topo abria um cabeçalho que fechava no próximo `---`, engolindo o texto | delimitador é linha inteira `---` (espaços finais aceitos) | corrigido, teste |
| U03-F22-007 | média | fs/safe-file-io.ts `isCredentialFilePath` | comparação exata de caixa: `~/.SSH/ID_RSA` ou `AUTH.JSON` em macOS/Windows (volumes sem distinção de caixa) não era credencial | `foldCase` em darwin e win32 | corrigido, teste |
| U03-F22-008 | média | clipboard/clipboard-image.ts, clipboard.ts | o caminho do Windows entrava em literal PowerShell com só `'` duplicado; PowerShell também fecha o literal em U+2018 a U+201B, então um caminho com `‘` quebrava o literal e injetava comando | `quotePowerShellString` (wsl.ts) dobra os cinco | corrigido, teste |
| U03-F22-009 | baixa | clipboard/clipboard-image.ts | `convertToPng` local duplicava `image/image-convert.ts` sem EXIF e sem limite de pixels; `baseMimeType` duplicado | usa `convertImageBytesToPng` e `fs/mime.ts` | corrigido (coberto por F22-002 e teste BMP existente) |
| U03-F22-010 | baixa | image/resize/image-resize.ts | `"error" in message` discriminava união por `in`; `catch {}` vazio | união etiquetada `ok: true/false`; comentário no catch | corrigido |
| U03-F22-011 | média (duplicação) | git/git-safe.ts, git/safe-git.ts, git/git.ts | dois módulos de endurecimento com flags e envs duplicados; `git.ts` misturava URL e endurecimento | `hardened-git.ts` único dono (renomeado), `git-url.ts` só URL; `SAFE_GIT_READONLY_FLAGS` sem duplicata; `safeGitEnv` sobre `cleanGitEnv` | corrigido |
| U03-F22-012 | baixa | image/resize/image-resize-core.ts | `photon!`/`image!` em `tryEncodings` aninhada | função de módulo recebe `photon` e `image` | corrigido |
| U03-F22-013 | baixa | process/shell.ts | variável `signaled` morta, ternário `isAbsolute` com dois ramos iguais, `sanitizeBinaryOutput` (texto) fora de `text/` | removidos; função movida para `text/sanitize-invisible.ts` | corrigido |
| U03-F22-014 | baixa | fs/zip.ts, fs/mime.ts | ternário com ramos idênticos; laço por índice com `head[i]` | `Buffer.from(entry.data)`; `for...of` | corrigido |
| U03-F22-015 | média | fs/atomic-write.ts | duas escritas síncronas (`writeFileAtomicSync` e `atomicWriteFileSync`) com lógica duplicada; a síncrona substituía um laço de symlink por arquivo comum (a assíncrona falha fechada) | uma implementação (`newFileMode` e `mode`), ELOOP relançado | corrigido, teste |
| U03-F22-016 | baixa | text/ansi.ts, text/sanitize-invisible.ts | `isSafePromptPath` (política de caminho em prompt) em `ansi.ts`; `codePointAt()!`, `fenceMatch[1]!`, `ticks[0]!`, `line[i]!` | `isSafePromptPath` em `sanitize-invisible.ts` (sem ciclo); `charCodeAt`/`charAt`/`?.[1]` | corrigido |
| U03-F22-017 | baixa | syntax-highlight/syntax-highlight.ts | `ignoreIllegals: options.ignoreIllegals` envia `undefined` explícito (exactOptionalPropertyTypes) | spread condicional | corrigido |

Estilo e tipagem sem id próprio: `match[2]!` em `cgroup-memory.ts`, `match[1]` indexado em `normalizeWindowsShellPath`, doc comment de `normalizeToolResultImages` colado em `stripImageDataUri`, import morto em `atomic-write.ts`, `if (signal.aborted) onAbort()` morto em `abort.ts`.

## TDD

Ordem: teste escrito antes da correção. Nenhum foi executado (OWNER RULE). "Falha esperada" é a asserção que o código antigo quebraria.

| teste | falha esperada sem a correção |
|---|---|
| test/async/sleep.test.ts (listener removido ao disparar) | `signal` ainda tem listener de `abort` depois que o timer dispara; contagem de listeners > 0 |
| test/async/abort.test.ts | caracterização (sem bug): comportamento mantido |
| test/fs/paths.test.ts `isPathInsideRoot` com `..env` | `isPathInsideRoot(root, root/..env)` devolve `false`, esperado `true` |
| test/fs/atomic-write.test.ts `fails closed on a symlink loop` | `atomicWriteFileSync` não lança ELOOP; troca o link por arquivo comum (`isSymbolicLink()` `false`) |
| test/fs/atomic-write.test.ts demais | caracterização do async e do backup (sem bug) |
| test/fs/safe-file-io-hardening.test.ts FIFO | argumento passado ao `spawn` é relativo (`-pipe`), `isAbsolute(pathArg)` `false` |
| test/fs/safe-file-io-hardening.test.ts credenciais darwin/win32 | `isCredentialFilePath(~/.SSH/ID_ed25519)` `false`, esperado `true` |
| test/process/shell-kill-process-tree.test.ts `pid guard` | `process.kill` chamado com `[-0, "SIGKILL"]`/`[0, ...]`, `not.toHaveBeenCalled` falha |
| test/process/cgroup-memory.test.ts `512constructor` | caracterização: a unidade que nomeia membro de `Object.prototype` não vira multiplicador |
| test/text/frontmatter.test.ts `treats only a whole --- line` | `--- not frontmatter\ntext\n---\nmore` devolve `body: "more"`, esperado o texto inteiro |
| test/text/sanitize-invisible.test.ts (`isSafePromptPath`, `sanitizeBinaryOutput`, fence) | caracterização (movidos e ampliados) |
| test/image/image-pixel-limit.test.ts `reads the format from the bytes` | PNG-bomba declarado `image/jpeg` devolve `ok: true` ou outro motivo, esperado `pixel-limit` |
| test/image/image-pixel-limit.test.ts BMP | `oversizedImageDimensions(bmpHeader(30000,30000))` `undefined`, esperado `{30000,30000}` |
| test/image/image-pixel-limit.test.ts `never hands a bomb to photon` | `new_from_byteslice` chamado (`not.toHaveBeenCalled` falha) |
| test/clipboard/wsl.test.ts | `quotePowerShellString` não existia; o código antigo só dobrava `'` e deixaria `‘` sem dobrar |
| test/clipboard/clipboard-image-bmp-conversion.test.ts | caracterização: o caminho BMP agora passa por `image-convert` |
| test/text/text-sanitizers.property.test.ts | propriedades (ver abaixo) |

## Estrutura

Antes: `src/fs` 7 arquivos, `src/text` 5, `src/git` 3, `src/image` 5 (+resize), `src/process` 4. Depois: `src/fs` 7 (sem mudança), `src/text` 6, `src/git` 3, `src/image` 6 (+resize), `src/process` 4. Testes: `test/async` 2 (novo), `test/fs` 4, `test/clipboard` 5, `test/text` 6, `test/image` 5 + resize, `test/process` 6. Maior arquivo da lane: `process/shell.ts` com 483 linhas. Varredura de estrutura não executada (OWNER RULE); as contagens vêm de `git ls-files` e `ls`.

## Mapa de renomeações

| de | para |
|---|---|
| `src/git/git.ts` | `src/git/git-url.ts` |
| `src/git/safe-git.ts` | `src/git/hardened-git.ts` |

Importers reescritos pela ferramenta (fora dos meus caminhos, só o caminho do import): `core/footer-data-provider.ts`, `core/resources/package-manager.ts`, `core/subagent/surfaces.ts`, `core/tools/search/format.ts`, `core/worktree/git.ts`, `extensions/git-checkpoint/shadow.ts`, `extensions/ui/diff.ts`, `extensions/ui/handoff/index.ts`, `test/core/footer-data-provider.test.ts`, `test/core/audit-regressions/security-and-io-hardening.test.ts`.

## Tipagem estrita

Antes/depois: não medido (OWNER RULE). Escolhas por tipo:

| tipo | escolha | motivo |
|---|---|---|
| `HighlightOptions.ignoreIllegals` repassado ao hljs | spread condicional | não provei que o hljs trata `undefined` como ausente |
| `ResizeImageWorkerResponse` | união etiquetada `ok` (sem `in`) | a guarda `isResizeImageWorkerResponse` continua só em `type`, na fronteira (mensagem `unknown`) |
| `AtomicWriteSyncOptions` | propriedades `?:` sem `\| undefined` | leitores usam `options?.x ?? ...` |
| `!` e índices | `charAt`, `?.[n]`, `for...of`, parâmetros explícitos | sem `as`, `!` nem `any` novos |

Resíduo (não tocado): `!` em testes antigos (`convert-to-png-and-resize.test.ts`, `exif-orientation.test.ts`, `git-ssh-url.test.ts`) e `as` em `image-resize-callers.test.ts`, `clipboard-image.test.ts`; o `typeof` de `stripAnsi` fica porque um teste exige o `TypeError`.

## Testes

Não executados (OWNER RULE). Arquivos novos: `test/async/{sleep,abort}.test.ts`, `test/fs/{atomic-write,safe-file-io-hardening}.test.ts`, `test/clipboard/wsl.test.ts`, `test/text/text-sanitizers.property.test.ts`. Ampliados: `test/fs/paths`, `test/process/{shell-kill-process-tree,cgroup-memory}`, `test/text/{ansi,frontmatter,sanitize-invisible}`, `test/image/image-pixel-limit`, `test/clipboard/clipboard-image-bmp-conversion`, `test/git/internal-git-hardening`.

## Achados herdados

`docs/audits/plano-remediacao-2026-11-27.md` não cita caminhos de `src/{image,clipboard,git,process,fs,text,syntax-highlight,async}` com o prefixo atual (os caminhos antigos eram `utils/`). Uma linha casa por nome de arquivo:

| id | marca | veredito | evidência |
|---|---|---|---|
| S01R0-015 (`utils/exif-orientation.ts:64`, laço infinito em chunk WebP malformado) | FIXED `4836b205a` | confirmado corrigido em `image/exif-orientation.ts` | `findWebpTiffOffset` recusa `dataStart + chunkSize > length` e `nextOffset <= offset`; o laço JPEG avança ao menos 2 bytes; teste existente em `test/image/exif-orientation.test.ts` |

## Ripples fora do escopo

`path | texto antigo | texto novo | motivo`

| path | antigo | novo | motivo |
|---|---|---|---|
| core/resources/package-manager.ts:53, core/worktree/git.ts, core/subagent/surfaces.ts, core/footer-data-provider.ts, extensions/ui/diff.ts, extensions/ui/handoff/index.ts, core/tools/search/format.ts, extensions/git-checkpoint/shadow.ts, test/core/footer-data-provider.test.ts, test/core/audit-regressions/security-and-io-hardening.test.ts | `import { readOnlyGitEnv, SAFE_INTERNAL_GIT_CONFIG_ARGS, scrubRepoLocalGitEnv ... } from ".../git/git-url.ts"` | `from ".../git/hardened-git.ts"` | dono único do endurecimento; depois remover o re-export `epic-integration` de `git-url.ts` |
| extensions/ui/diff.ts, extensions/ui/handoff/index.ts | `from ".../git/git-safe.ts"` | `isPathInsideRoot` de `../fs/paths.ts`; `SAFE_GIT_DIFF_ARGS`, `SAFE_GIT_READONLY_FLAGS`, `safeGitEnv` de `../git/hardened-git.ts` | depois apagar `src/git/git-safe.ts` |
| extensions/ui/diff.ts:13 | `isSafePromptPath` de `text/ansi.ts` | de `text/sanitize-invisible.ts` | depois remover o re-export de `ansi.ts` |
| core/exec/bash-executor.ts:12, core/tools/renderers/format.ts:6 | `sanitizeBinaryOutput` de `process/shell.ts` | de `text/sanitize-invisible.ts` | depois remover o re-export de `shell.ts` |
| core/memory/standing.ts, extensions/output-styles/index.ts, core/goal/verify.ts, core/mcp/catalog-cache.ts, extensions/memory/index.ts, extensions/_shared/settings/plugins.ts, extensions/_shared/project/external-imports.ts, test `atomic-write-and-read-state.test.ts` | `from "extensions/_shared/util/atomic-write.ts"` | `from "fs/atomic-write.ts"` | o arquivo da extensão é só re-export; apagar depois |
| modes/interactive/mode-ui/input.ts:463 | (sem mudança) | | verificado: `readClipboardImage()` roda dentro de `try/catch` que mostra o erro; a rejeição do `getImage()` nativo é tratada |

## Linhas de CHANGELOG

Para `packages/coding-agent/CHANGELOG.md`, `## [Unreleased]` (a integração aplica):

### Fixed

- Fixed images declared as another type (or BMP) bypassing the decode pixel limit, and the conversion and resize entries decoding oversized images (U03-F22-002).
- Fixed `sleep` leaking its abort listener after the timer fired (U03-F22-001).
- Fixed a FIFO whose relative name starts with `-` being read as a node option (U03-F22-003).
- Fixed `killProcessTree` signalling nycode's own process group for pid 0 or a negative pid (U03-F22-004).
- Fixed `isPathInsideRoot` rejecting names that start with `..` such as `..env` (U03-F22-005).
- Fixed frontmatter opening on `--- text` and `---- rule` lines (U03-F22-006).
- Fixed credential file detection ignoring case on macOS and Windows (U03-F22-007).
- Fixed PowerShell path quoting for typographic single quotes in WSL clipboard calls (U03-F22-008).
- Fixed the synchronous atomic writer replacing a symlink loop with a regular file (U03-F22-015).

### Changed

- Unified git hardening in `git/hardened-git.ts` and the synchronous atomic writers in `fs/atomic-write.ts`.

## Docs a corrigir

Nenhum doc de `/docs` cita os caminhos renomeados (`git/git.ts`, `git/safe-git.ts`) além dos relatórios de auditoria 03a, que são históricos.

## Candidatos a teste de propriedade

fast-check 4.11.0 está em `devDependencies` e já é usado. Adicionado `test/text/text-sanitizers.property.test.ts`: `sanitizeBinaryOutput` idempotente e sem controle removível; `isSafePromptPath` aceito implica `stripInvisibleChars` inalterado e sem controle; `stripAnsi` nunca cresce (não é idempotente de propósito: `"\x1b[\x1b[31m31m"`). Ainda candidatos: `sanitizeDiffDisplayText`, `parseMemoryLimit`, `stripJsonComments`, `redactSecretsText`, `parseGitUrl` (nunca lança, saída sem `..` nem `\0`).

## O que não foi feito e por quê

- Nada foi executado (OWNER RULE): sem tsc, testes, cobertura nem varredura de estrutura. Os erros estritos antes/depois não foram medidos.
- Propostas só relatadas (fora do escopo desta lane ou com muitos importadores): `process/tree-cleanup.ts` para `extensions/subagent/` (um único consumidor); `fs/zip.ts` ao lado de `core/bug-report`; separar de `process/shell.ts` o código de matar e rastrear árvores em `process-tree.ts` (muitos importadores).
- `!` e `as` em testes antigos não tocados (ver Tipagem estrita).
- Limites conhecidos, sem prova de defeito: detecção de credencial por hardlink ou inode; a escrita síncrona não tem checagem de identidade nem tratamento de hardlink (a assíncrona tem); `highlight()` não filtra ESC em código não confiável; `resizeImageInProcess` devolve o original sem girar quando está dentro dos limites e o EXIF não é 1; `markPathIgnoredByCloudSync` sem `--` (chamadores passam caminho absoluto); `parseGitUrl` não rejeita ref começando por `-` (`package-manager.refuseGitOperand` protege); detecção de APNG só nos primeiros 4100 bytes; marcadores JPEG sem comprimento (RSTn) em `findJpegTiffOffset`; YAML de frontmatter não objeto não alterado (defeito não provado).
- Os re-exports `epic-integration` (`git-url.ts`, `git-safe.ts`, `ansi.ts`, `shell.ts`) ficam até a integração mover os importadores.

## Integração pelo orquestrador (2026-12-03)

Importadores repontados por `repoint-barrel-imports.py`; `git/git-safe.ts` (só re-exports) apagado; os re-exports
temporários de `git/git-url.ts`, `process/shell.ts` e `text/ansi.ts` saíram. Os imports de namespace de
`process/shell.ts` em cinco testes não usam `sanitizeBinaryOutput`. Superfície de `src/index.ts` igual à de HEAD.
O teste de `isSafePromptPath` saiu de `ansi.test.ts` e os cinco casos estão cobertos (com mais) em
`sanitize-invisible.test.ts`. CHANGELOG aplicado (a linha "Changed" é interna e ficou de fora).
