# Relatório da lane CH09 (`packages/chord`: `host/members`, `host/routines`, `host/reload`, `host/routing`)

Célula: `CH09`
Prefixo de achados: `U07-CH09`
Caminhos próprios (`packages/chord/src/X` e `packages/chord/test/X`): `host/members/**`, `host/routines/**`, `host/reload/**`, `host/routing/**`

Nota de mapeamento: a partição citava os arquivos pré-divisão `test/host/members/adapted.test.ts` (1644) e `test/host/routines/routines.test.ts` (1230); ambos já foram divididos nas árvores `test/host/members/adapted/` e `test/host/routines/routines/` (com suporte `adapted-test-support.ts` / `routines-test-support.ts`). Revisei os caminhos atuais.

## Diário

- `2026-12-04 início`: lane iniciada. Inventário: 38 arquivos, 10 688 linhas; nenhum arquivo acima de 800 linhas (máx. 776 em `test/host/routines/routines/on.test.ts`). Relatório criado como checkpoint.
- `2026-12-04`: leitura integral dos 14 fontes (`src`) e 24 arquivos de teste. Suspeitos investigados: `sameAddress` com `===` por campo — falsificado (params de host kind são escalares por política de declaração: "a flat record of required `str()`, `int()`, `bool()` and `oneOf(...)`", `contracts/host-kind.ts`); `#trigger` obsoleto em `OnRoutine.#failure` — falsificado (`#frame` sempre o sobrescreve antes de qualquer `#next`); timer de `settling` após abort — falsificado (`#next` verifica `#aborted()` e `#end` limpa o timer). Confirmado U07-CH09-001 (TypeError cru) com teste vermelho.
- `2026-12-04`: TDD de U07-CH09-001 — vermelho (`app.empty-return: Cannot convert undefined or null to object`), correção em `checkImplementation`, verde (12/12 em `members.test.ts`). U07-CH09-002 e U07-CH09-003 corrigidos (sem mudança de comportamento). Biome limpo nos 38 arquivos. tsc simples limpo nos caminhos. tsc estrito: 5 erros pré-existentes em `members.test.ts` com uma só raiz (`gives: undefined` vs `exactOptionalPropertyTypes`) — correção correta fora dos meus caminhos, vira ripple R1. Suíte focada: 21 arquivos, 305 testes, todos verdes. Cobertura medida; estrutura 0; fragmentos de caminho 0.

## Inventário

| Arquivo | Linhas | Lido | Achados |
|---------|-------:|------|---------|
| `src/host/members/adapted.ts` | 335 | sim | nenhum |
| `src/host/members/events.ts` | 261 | sim | `U07-CH09-002` |
| `src/host/members/members.ts` | 507 | sim | `U07-CH09-001`, `U07-CH09-003` |
| `src/host/reload/old-work.ts` | 69 | sim | nenhum |
| `src/host/reload/readiness.ts` | 148 | sim | nenhum |
| `src/host/reload/reload-cycle.ts` | 97 | sim | nenhum |
| `src/host/reload/staging.ts` | 622 | sim | nenhum |
| `src/host/routines/backoff.ts` | 83 | sim | nenhum |
| `src/host/routines/routines.ts` | 505 | sim | nenhum |
| `src/host/routines/sleep.ts` | 43 | sim | nenhum |
| `src/host/routing/destination.ts` | 116 | sim | suspeito falsificado |
| `src/host/routing/route.ts` | 429 | sim | nenhum |
| `src/host/routing/unbound-clock.ts` | 76 | sim | nenhum |
| `src/host/routing/unbound.ts` | 98 | sim | nenhum |
| `test/host/members/adapted/adapted-test-support.ts` | 91 | sim | nenhum |
| `test/host/members/adapted/events.test.ts` | 141 | sim | nenhum |
| `test/host/members/adapted/older-consumers.test.ts` | 228 | sim | nenhum |
| `test/host/members/adapted/reload-last-values.test.ts` | 489 | sim | nenhum |
| `test/host/members/adapted/reload-topology.test.ts` | 370 | sim | nenhum |
| `test/host/members/adapted/reload-versions.test.ts` | 374 | sim | nenhum |
| `test/host/members/adapted/removed-and-granted.test.ts` | 547 | sim | nenhum (`@ts-expect-error` intencional e justificado na linha 357) |
| `test/host/members/events.test.ts` | 325 | sim | nenhum |
| `test/host/members/members.test.ts` | 288→300 | sim | caso novo p/ `U07-CH09-001` |
| `test/host/reload/old-work.test.ts` | 81 | sim | nenhum |
| `test/host/reload/readiness.test.ts` | 248 | sim | nenhum |
| `test/host/reload/reload-cycle.test.ts` | 226 | sim | nenhum |
| `test/host/reload/staging.test.ts` | 625 | sim | nenhum |
| `test/host/routines/backoff.test.ts` | 87 | sim | nenhum |
| `test/host/routines/routines/on-live-end-and-spans.test.ts` | 343 | sim | nenhum |
| `test/host/routines/routines/on.test.ts` | 776 | sim | nenhum |
| `test/host/routines/routines/routines-test-support.ts` | 148 | sim | nenhum |
| `test/host/routines/sleep.test.ts` | 74 | sim | nenhum |
| `test/host/routing/route-fixtures.ts` | 23 | sim | nenhum |
| `test/host/routing/route-resolve.test.ts` | 393 | sim | nenhum |
| `test/host/routing/route-suspend.test.ts` | 418 | sim | nenhum |
| `test/host/routing/route.test.ts` | 621 | sim | nenhum |
| `test/host/routing/unbound-clock.test.ts` | 185 | sim | nenhum |
| `test/host/routing/unbound.test.ts` | 198 | sim | nenhum |

## Achados

| id | severidade | file:line | evidência | correção | status |
|----|-----------|-----------|-----------|----------|--------|
| `U07-CH09-001` | low | `src/host/members/members.ts:293` (pré-correção) | Uma fábrica que retorna `undefined`/`null` (erro comum: esquecer o `return`) caía em `Object.hasOwn(undefined, member)`, que lança `TypeError: Cannot convert undefined or null to object` — o consumidor via `app.empty-return: Cannot convert undefined or null to object` em vez do erro de declaração que nomeia o membro. Fronteira de confiança (declaration policy: o member check é exatamente o lugar que valida o retorno de plugin). Teste vermelho reproduzido. | `checkImplementation` normaliza `(implementation ?? {})` antes do cast de fronteira: uma fábrica que não retorna nada é um objeto sem nenhum membro, e cada membro declarado falha com sua mensagem (`go: a method is a function`). | corrigido |
| `U07-CH09-002` | low | `src/host/members/events.ts:250` | `this.#subscriptions!.delete(subscription)` — asserção não-nula sem o "porquê" curto que o estilo chord-v2 exige para casts. | Reestruturado sem nenhum cast: o mapa é lido numa local, `undefined` e a ausência do tap saem cedo, `delete` na local estreitada. Comportamento idêntico. | corrigido |
| `U07-CH09-003` | low | `src/host/members/members.ts:378,382` | `this.#values[index]!` (duas posições em `MemberValues`) — índice garantido sem o comentário curto que a regra estrita do chord exige. | Comentários curtos do porquê (as posições do mapa de índices são as de uma iteração: todo índice tem seu valor). Sem mudança de código. | corrigido |
| `U07-CH09-004` | low (tipagem estrita) | `test/host/members/members.test.ts:65` | 5 erros sob `exactOptionalPropertyTypes` com uma raiz: `ticks: { show: { gives: undefined } }` não é atribuível a `gives?: readonly G[]` sob EOPT, com cascata para `state`/`plain.photo`. O runtime trata `undefined` como ausente (`readTick`: `if (gives === undefined) return { label, gives: NO_NAMES }` — idêntico a chave ausente), e o design de tipos já prevê `gives?: undefined` (`GivesKnown`, `evolve.ts:140`). | A correção correta (ADR-0037, primeiro caso: todo leitor trata undefined como ausente) é alargar a propriedade na declaração de tipos — fora dos meus caminhos: ripple R1. Nada no teste foi enfraquecido. | diferido (ripple R1) |

Suspeitos falsificados (sem achado): `sameAddress` por `===` (params de host kind são escalares por política de declaração); `#trigger` obsoleto após `#failure` (sempre sobrescrito por `#frame` antes de uso); timer de `settling` após abort (`#next` verifica `#aborted()`, `#end` limpa o timer); reentrância do sweep do `UnboundClock` (iteração de Map em JS é bem definida e `since` segue a ordem de inserção).

## TDD

`U07-CH09-001` — teste `the member check (Q14) > fails broken naming the member for a factory that returned nothing, never a raw TypeError` (`test/host/members/members.test.ts`).

- Vermelho (sem a correção): `AssertionError: expected [Function] to throw error including 'app.empty-return: go: a method is a f…' but got 'app.empty-return: Cannot convert unde…'` — `Test Files 1 failed (1)`, `Tests 1 failed | 11 skipped (12)`.
- Verde (com a correção): `Test Files 1 passed (1)`, `Tests 12 passed (12)` (`test/host/members/members.test.ts`).

Sem a correção, a asserção que quebra é a mensagem de erro: `Object.hasOwn(undefined, member)` lança TypeError cru no lugar de `app.empty-return: go: a method is a function`.

## Estrutura

- Antes: 0 violações nos caminhos próprios (máx. 776 linhas; diretórios com no máximo 7 arquivos de código diretos).
- Depois: 0 violações — `structure.py` filtrado para os caminhos próprios não imprime nada.
- Fragmentos de caminho obsoletos: `check-path-fragments.py` sobre os 8 diretórios próprios: 0 STALE.

## Mapa de renomeações

Nenhuma.

## Tipagem estrita

Comando do passo 9 filtrado para os caminhos próprios:

- Antes: 5 erros (todos em `test/host/members/members.test.ts`, raiz única `gives: undefined` — ver `U07-CH09-004`).
- Depois: 5 erros, os mesmos, dependentes do ripple R1 (a correção é de uma linha em `src/contracts/contract/declare.ts`, caminho de outra célula). Nenhum erro novo introduzido; tsc simples (sem as flags) imprime nada para os meus caminhos.

Escolhas ADR-0037: nenhuma decisão de narrowing foi necessária nos meus arquivos; os dois `!` de índice garantido receberam o porquê curto (`U07-CH09-003`) e o `!` injustificado foi eliminado por reestruturação (`U07-CH09-002`).

## Testes

- Antes: baseline não executada pela lane antes da primeira edição (a lane começou pela leitura; a contagem pré-edição é derivada: 304 testes nos 21 arquivos — os mesmos 305 menos o caso novo; `members.test.ts` tinha 11 testes, verificados verdes no primeiro run focado).
- Depois: `clean-env.sh node ../../node_modules/vitest/dist/cli.js --run test/host/members test/host/routines test/host/reload test/host/routing` — **21 arquivos, 305 testes, 0 falhas** (2,5 s, sem build de `dist/`; nenhum teste dos meus caminhos sobe processo Node nem empacota com esbuild).
- Cobertura (v8, medida com os testes próprios mais `test/host/queries`, já que `members.ts` é exercido pelos testes de queries da célula CH08): `members.ts` 93,61% linhas, `events.ts` 97,26%, `adapted.ts` 99,21%, `routines.ts` 92,65%, `backoff.ts` 100%, `sleep.ts` 100%. Os arquivos alterados (`members.ts`, `events.ts`) ficam acima de 80%; as linhas alteradas especificamente estão cobertas (o caso novo cobre `implementation ?? {}`; os testes de subscrição cobrem a reestruturação de `events.ts`).

## Achados herdados

`grep` de `chord/(src|test)/host` em `docs/audits/plano-remediacao-2026-11-27.md` traz três linhas, nenhuma nos meus caminhos atuais: `S04R2-1` (`host/route-admission.ts`, hoje `host/admission/` — célula CH11), `S04F-DIFFBASE` (`host/reference-source.ts` — CH11), `S04F-GIVENQUERY-BATCH` (`host/reference.ts` — CH11/CH08). Nenhum achado herdado a revalidar nesta célula.

## Linhas de CHANGELOG

Para a CH01 aplicar em `packages/chord/CHANGELOG.md`, sob `## [Unreleased]` / `### Fixed`:

```text
Fixed the member check reporting a raw `TypeError: Cannot convert undefined or null to object` when a factory returns nothing; it now reports each missing member by name (for example `app.store: go: a method is a function`)
```

## Ripples fora do escopo

| # | path | exact old text | exact new text | why |
|---|------|----------------|----------------|-----|
| R1 | `packages/chord/src/contracts/contract/declare.ts` |  `readonly gives?: readonly G[];` |  `readonly gives?: readonly G[] \| undefined;` | ADR-0037, primeiro caso: sob `exactOptionalPropertyTypes`, `gives: undefined` (forma que o design de tipos prevê — `GivesKnown` testa `D extends { readonly gives?: undefined }` e `evolve.ts` já usa `gives?: undefined`) deixa de ser atribuível; o único leitor do runtime (`readTick`) trata `undefined` como ausente, byte a byte idêntico a chave ausente. Sem o alargamento restam 5 erros estritos em `test/host/members/members.test.ts` (U07-CH09-004). |

## Candidatos a teste de propriedade

`fast-check` é resolvível a partir de `packages/chord`, mas os caminhos próprios não têm parser, sanitizador ou serializador próprio (a validação de endereços e ticks mora em `contracts/`, fora da célula). Nenhum candidato.

## O que não foi feito e por quê

- Os 5 erros de tipagem estrita de `U07-CH09-004` ficam abertos até o orquestrador aplicar o ripple R1 (uma linha fora dos meus caminhos; a regra de fronteira proíbe a edição pela lane).
- Baseline de testes "antes" não foi medida em run próprio (ver nota em Testes); nenhuma edição anterior à primeira medição alterou comportamento além do achado corrigido com TDD.
