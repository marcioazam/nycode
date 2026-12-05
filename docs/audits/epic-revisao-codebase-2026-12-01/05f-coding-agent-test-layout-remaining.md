# 05f - packages/coding-agent: os 72 testes que ficaram fora do espelho (orquestrador)

Feito pelo orquestrador na drenagem 6 (2026-12-02, noite), sem lane viva: as lanes L05C, L05D e L05E deixaram 72
arquivos de teste fora da árvore espelho porque o destino deles era de outra lane (`05c` "Arquivos de outra lane",
`05e` linhas 86 a 115, `05d` "Riscos"). Regra aplicada: o teste de `src/<caminho>/<arquivo>.ts` mora em
`test/<caminho>/<arquivo>.test.ts`; o teste de um exemplo de `examples/extensions/<grupo>/` mora em
`test/examples/extensions/<grupo>/`.

## Mapa

`layout-maps/L05F-remaining.tsv`: 76 movimentos (os 72 mais 4 arquivos que já estavam no espelho e mudaram para abrir
espaço), aplicados de uma vez com `apply-move-map.py`. Resultado: `test/harness/` não existe mais e a raiz de
`packages/coding-agent/test` não tem arquivo de código.

Ajustes em relação às propostas das lanes, e por quê:

| Proposta | Destino usado | Motivo |
| --- | --- | --- |
| `export-html-cost.test.ts` -> `core/export-html/` | `core/export-html/template/cost-stats.test.ts` | `core/export-html/` já tinha 7 arquivos. `template/` junta os três testes que leem `template.js` ou `template.css` direto do disco (`cost-stats`, `system-messages`, `whitespace`); os quatro que passam por `index.ts` ficam onde estavam. |
| `mcp-manager-view.test.ts` -> `extensions/mcp/ui.test.ts` | `extensions/mcp/ui/manager-view.test.ts` | `extensions/mcp/` já tinha 7. Diretório de um arquivo, aceito porque nenhum grupo irmão serve (`cli/`, `conformance/`, `oauth/`, `runtime/` são outros assuntos). |
| `mcp-oauth-{refresh,store}.test.ts` | `extensions/mcp/oauth/oauth-{refresh,store}.test.ts` | espelha `src/extensions/mcp/oauth/`. |
| `nycode-themes.test.ts` -> `modes/interactive/theme/` | igual, depois de mover `system-theme.test.ts` e `theme-detection.test.ts` para `theme/detection/` | `theme/` tinha 7; os dois movidos testam a detecção do tema do terminal, um assunto só. |
| `export-jsonl-share.test.ts` -> `session-sharing/session-share.test.ts` | `session-sharing/export-session-for-share.test.ts` | o nome proposto já existia (testa `shareSession`); este testa `exportSessionForShare`. |
| `main/`, `package-manager-cli/` (05c) contra `entry-points/` (05e) | `entry-points/` e `entry-points/package-manager-cli/` | um lugar só para os testes de `main.ts`, `index.ts`, do binário e de `package-manager-cli.ts`. |
| `ui-handoff.test.ts` -> `extensions/ui/handoff.test.ts` | `extensions/ui/handoff/index.test.ts` | espelha `src/extensions/ui/handoff/index.ts`. |
| `agent-session-*`, `session-flush-run-end` -> `core/agent-session/` | `core/agent-session/turn/queued-images.test.ts`, `core/agent-session/runtime/tree-navigation.test.ts`, `core/session/session-flush-run-end.test.ts` | `core/agent-session/` tinha 7. |
| `native-cli-e2e.test.ts` | `modes/interactive/send-now/native-cli-e2e.test.ts` | o teste é o E2E do envio imediato (K22); o destino fica quatro níveis abaixo do pacote, como a origem, então o literal `../../../../dist/bundle/cli.js` continua certo sem mudança. |

Renomeações: só o prefixo que o diretório novo já diz (`interactive-mode-`, `examples-`, `agent-session-`,
`mcp-`, `codemode-`, `llama-`) e cinco nomes que passam a dizer o assunto: `cli-governance` ->
`governance-commands` (testa `src/cli/governance-commands.ts`), `config-schemas` -> `scripts/generate-schemas`,
`powershell-tool` -> `powershell` (testa `core/tools/shell/powershell.ts`), `tool-execution-component` ->
`tool-execution`, `examples-misc-lows` -> `questionnaire-summarize-handoff` (os três exemplos que ele cobre),
`examples-plan-mode` -> `plan-mode/regressions` e `plan-mode-extension` -> `plan-mode/index`.

## Literais fora de posição de import

- Linhas `REVIEW` da ferramenta: 3, todas ancoradas no lugar do arquivo e certas depois da reescrita
  (`entry-points/session-id-readonly.test.ts:22,24`, `__dirname`; `rendering/tool-renderer-examples.test.ts:15`,
  `import.meta.dirname`).
- Literal que nenhuma ferramenta vê, corrigido à mão: `scripts/generate-schemas.test.ts:43`,
  `` new URL(`../${relativePath}`, import.meta.url) `` (literal de template) -> `` `../../${relativePath}` ``.
- `".."` com `process.cwd()` em `tool-execution.test.ts:714,716`: não depende do lugar do arquivo; sem mudança.
- `audit-path-literal-rewrites.py --all --prefix packages/coding-agent/test`: `3 CHANGED bare; 37 CHANGED anchored;
  1 NEW bare; 13 NEW anchored`. As três `CHANGED bare` (`claude-compat/runbooks/usage.test.ts:18`,
  `command-palette/catalog.test.ts:34`, `easter-eggs/earendil-announcement.test.ts:23`) são caminhos relativos ao
  próprio arquivo, com alvo existente, já lidos pela L05D; a `NEW bare` é o comentário do teste de regressão de
  `package-manager.test.ts`.
- `audit-anchored-literals.py packages/coding-agent/test`: `0 MOVED, 2 MISSING` (os dois `MISSING` são relativos à
  raiz do pacote por uma variável, `pkgRoot` e `SRC`, e o alvo existe a partir dela).

## Consumidores atualizados

- `rewrite-path-mentions.py`: `tsconfig.json` (o `exclude` do teste do exemplo `subagent`), 2 entradas de
  `.leak-allow`, uma linha de `docs/migration/nycode-core/11-decisoes-e-pendencias.md`.
- À mão: `packages/coding-agent/examples/tsconfig.json` (`include` do mesmo teste: o caminho velho tirava o arquivo do
  `tsc` em silêncio, o mesmo defeito da drenagem 4), `scripts/check-leaks.sh:20` (regex de `web-fetch-guards`),
  `scripts/harness/ui-gates/{nycode-ui-final-gate.sh,lib.sh,terminal-sota/gate.sh,README.md}` (`test/harness` ->
  `test/extensions` e `test/resources`).
- Biome reformatou 7 testes (especificadores mais longos quebraram a linha de 120).

## Testes

Antes (`./test.sh` do checkpoint 5 mais as duas correções): `coding-agent` 9353 passam, 56 pulados, 940 arquivos;
`node --test` 129/129. Depois: ver a seção "Drenagem 6" de `progresso.md`.

## Achado registrado

`docs/migration/nycode-core/11-decisoes-e-pendencias.md` P-14: o caso "escalates SIGTERM to SIGKILL" de
`examples/extensions/agent-workflows/subagent.test.ts` é instável (falhou em 1 de 3 execuções e em três CIs). Teste
instável é defeito: entra na lane que revisar os exemplos de `agent-workflows`.
