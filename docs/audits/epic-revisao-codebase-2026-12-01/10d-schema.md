# Unidade 10D: `packages/schema` (lane L04)

Estado: CONCLUÍDO (2026-12-02). Este arquivo é o checkpoint: uma execução retomada começa pelo "Diário".

## Linha de base (antes de qualquer edição)

- `git status --porcelain packages/schema`: vazio (base `6fe7959d5`).
- Testes (`vitest --run`, env limpo): 8 arquivos, 8764 passaram, 9 falhas esperadas (`it.fails` da conformidade), 2 pulados.
- Estrutura: 5 achados
  - `over-800-lines:packages/schema/test/coerce-typebox.test.ts:1329`
  - `over-7-code-files:packages/schema/src:12`
  - `over-7-code-files:packages/schema/src/formats/typebox:21`
  - `over-7-code-files:packages/schema/test:9`
  - `over-7-code-files:packages/schema/test/bench:10`
- `tsc` simples: 0 erros em `packages/schema`.
- `tsc` estrito: 83 erros (48 em `src`, 35 em `test`). Lista em `~/.local/state/nycode-epic/l04/strict-before.txt`.
- `fast-check`: não resolvia a partir de `packages/schema` em 2026-12-01; em 2026-12-02 resolve (`node_modules/fast-check` 4.11.0, içado pela declaração de `packages/coding-agent`), então o passo 11 foi feito (ver "Candidatos a teste de propriedade").

## Inventário

70 arquivos próprios fora de `test/fixtures/` (192 arquivos de dados JSON do JSON-Schema-Test-Suite e meta-schemas, excluídos como dados). Todos lidos por inteiro (63 de código pela execução de 2026-12-01; os editados depois foram relidos no diff).

| arquivo | linhas | lido | achados |
| --- | --- | --- | --- |
| `CHANGELOG.md` | 59 | sim | entradas Fixed de U10D-001..003 |
| `README.md` | 319 | sim | - |
| `THIRD_PARTY_NOTICES/typebox-LICENSE` | 22 | sim | - |
| `package.json` | 60 | sim | - |
| `src/builders/builders.ts` | 240 | sim | - |
| `src/builders/typebox-static.ts` | 89 | sim | U10D-008 |
| `src/coerce.ts` | 799 | sim | U10D-001 |
| `src/compile/annotations.ts` | 208 | sim | - |
| `src/compile/checks.ts` | 608 | sim | U10D-003 |
| `src/compile/compiler.ts` | 616 | sim | - |
| `src/compile/regex-cache.ts` | 33 | sim | - |
| `src/compile/resolver.ts` | 218 | sim | U10D-002 |
| `src/explain.ts` | 438 | sim | - |
| `src/formats/date-time/date-time.ts` | 40 | sim | - |
| `src/formats/date-time/date.ts` | 47 | sim | - |
| `src/formats/date-time/duration.ts` | 38 | sim | - |
| `src/formats/date-time/time.ts` | 56 | sim | - |
| `src/formats/email.ts` | 38 | sim | - |
| `src/formats/hostname/bidi-rule.ts` | 129 | sim | U10D-007 |
| `src/formats/hostname/character-classes.ts` | 106 | sim | U10D-004 |
| `src/formats/hostname/hostname.ts` | 48 | sim | U10D-005 |
| `src/formats/hostname/idn-hostname.ts` | 77 | sim | U10D-005 |
| `src/formats/hostname/label/ascii.ts` | 40 | sim | - |
| `src/formats/hostname/label/punycode.ts` | 53 | sim | - |
| `src/formats/hostname/label/unicode.ts` | 122 | sim | - |
| `src/formats/hostname/punycode.ts` | 168 | sim | U10D-007 |
| `src/formats/idn-email.ts` | 38 | sim | - |
| `src/formats/index.ts` | 53 | sim | U10D-005 |
| `src/formats/ipv4.ts` | 37 | sim | - |
| `src/formats/ipv6.ts` | 38 | sim | - |
| `src/formats/json-pointer/json-pointer-uri-fragment.ts` | 38 | sim | - |
| `src/formats/json-pointer/json-pointer.ts` | 38 | sim | - |
| `src/formats/json-pointer/relative-json-pointer.ts` | 38 | sim | - |
| `src/formats/regex.ts` | 40 | sim | - |
| `src/formats/uri/iri-reference.ts` | 42 | sim | - |
| `src/formats/uri/iri.ts` | 63 | sim | - |
| `src/formats/uri/uri-reference.ts` | 38 | sim | - |
| `src/formats/uri/uri-template.ts` | 40 | sim | - |
| `src/formats/uri/uri.ts` | 38 | sim | - |
| `src/formats/uri/url.ts` | 36 | sim | - |
| `src/formats/uuid.ts` | 38 | sim | - |
| `src/index.ts` | 36 | sim | - |
| `src/types.ts` | 49 | sim | - |
| `src/validator.ts` | 104 | sim | - |
| `test/bench/all.ts` | 40 | sim | - |
| `test/bench/candidates.ts` | 214 | sim | - |
| `test/bench/cases.ts` | 263 | sim | - |
| `test/bench/cli-args.ts` | 10 | sim | novo (leitura de argumentos que as 5 medições repetiam) |
| `test/bench/corpus.ts` | 126 | sim | - |
| `test/bench/measurements/conformance.ts` | 59 | sim | - |
| `test/bench/measurements/memory.ts` | 74 | sim | - |
| `test/bench/measurements/setup.ts` | 55 | sim | - |
| `test/bench/measurements/size.ts` | 53 | sim | - |
| `test/bench/measurements/speed.ts` | 83 | sim | - |
| `test/bench/zod.ts` | 189 | sim | - |
| `test/builders.test.ts` | 163 | sim | - |
| `test/coerce/coerce.test.ts` | 676 | sim | teste de U10D-001 |
| `test/coerce/typebox-convert.ts` | 25 | sim | novo (harness do port) |
| `test/coerce/typebox-literal.test.ts` | 491 | sim | - |
| `test/coerce/typebox-numeric.test.ts` | 429 | sim | U10D-008 |
| `test/coerce/typebox-structure.test.ts` | 403 | sim | - |
| `test/conformance.test.ts` | 51 | sim | - |
| `test/equal.test.ts` | 29 | sim | - |
| `test/formats/punycode.test.ts` | 23 | sim | novo (propriedade) |
| `test/regex-cache.test.ts` | 48 | sim | U10D-006 |
| `test/suite.ts` | 77 | sim | - |
| `test/typebox-static.test.ts` | 90 | sim | - |
| `test/validator.test.ts` | 678 | sim | testes de U10D-002/003 + 2 propriedades |
| `tsconfig.build.json` | 9 | sim | - |
| `vitest.config.ts` | 11 | sim | - |

## Achados

| id | severidade | arquivo:linha | evidência | correção | status |
| --- | --- | --- | --- | --- | --- |
| U10D-001 | alta | `src/coerce.ts:401` | `key in value` lê o `__proto__` herdado quando o schema (JSON do modelo) nomeia `properties.__proto__`; o valor coagido é gravado em `out["__proto__"]` e troca o protótipo da cópia (poluição de protótipo). Teste vermelho em `test/coerce/coerce.test.ts` ("coerces only own properties"). | `Object.hasOwn(value, key)` | corrigido |
| U10D-002 | média | `src/compile/resolver.ts:97` | `$ref: "#%zz"` faz `decodeURIComponent` lançar `URIError: URI malformed`, sem nomear a referência e fora do contrato "Unresolved $ref". Teste vermelho em `test/validator.test.ts`. | `decodeFragment` lança `Unresolved $ref <ref> (malformed percent-encoding)` | corrigido |
| U10D-003 | média | `src/compile/checks.ts:513` | `uniqueItems` compara todos os pares: 300 000 primitivos distintos estouram 3 s (DoS por valor de entrada). Teste vermelho em `test/validator.test.ts`. | acima de 32 itens: Set para primitivos (NaN ignorado, pois `NaN !== NaN`), objetos par a par só entre objetos; teste de equivalência com arrays curtos e propriedade fast-check contra `equal()` par a par | corrigido |
| U10D-004 | baixa | `src/formats/typebox/idna/pattern/pattern.ts` (hoje `hostname/character-classes.ts`) | 6 regex exportadas sem nenhum uso (`RE_ASCII`, `RE_HIGH_SURROGATE`, `RE_REGIONAL_INDICATOR`, `RE_VARIATION_SELECTOR`, `RE_ZERO_WIDTH_JOINER`, `RE_MARK_ENCLOSING`); `rg` no repositório inteiro sem consumidor. | removidas | corrigido |
| U10D-005 | baixa | `src/formats/typebox/{hostname,idn_hostname}.ts`, `idna/index.ts` | três arquivos que só repassavam `IsHostname`/`IsIdnHostname`; `IsValidLabelLength` duplicado em `hostname.ts` e `idn-hostname.ts`. | wrappers apagados (`formats/index.ts` importa direto, docstrings movidas); `IsValidLabelLength` com um dono (`hostname.ts`) | corrigido |
| U10D-006 | baixa | `test/regex-cache.test.ts:35` | a correção estrita da execução anterior pôs `validators[0]` num local `first` da função de teste async; o local vive através dos `await` e segura o validador, então `check.deref()` nunca fica `undefined` (falha determinística na suíte de 2026-12-02). Defeito do teste, não do código: o contrato (o cache não segura o validador) continua certo. | `weakCheckOf()` recebe o validador por chamada, sem local na função async; verde 2/2 | corrigido |
| U10D-007 | baixa | `src/formats/hostname/punycode.ts:135`, `bidi-rule.ts:88,103` | `codePointAt(0)!` sem prova escrita (regra "no non-null assertion without proof"). A prova existe: o iterador de string só entrega code points não vazios. | comentário de uma linha com a prova em cada uso (código derivado do TypeBox mantido) | corrigido |
| U10D-008 | baixa | `src/builders/typebox-static.ts:26`, `test/coerce/typebox-numeric.test.ts:154,268` | `Any: any` sem justificativa; `[] as any[]` nos testes portados. | `Any: any` justificado (TypeBox tipa `Type.Any()` como `any`); testes com `const value: unknown[] = []` | corrigido |

Suspeitas da leitura, todas resolvidas: (a) `key in value` virou U10D-001; (b) ReDoS nos regex de formato falsificada por sonda de tempo (Diário 2026-12-01); (c) exports mortos virou U10D-004. Limite aceito em U10D-003: arrays longos de objetos ainda comparam par a par entre objetos; uma chave canônica duplicaria a regra de igualdade de `deepEqual` (um dono por regra), e um argumento de ferramenta com dezenas de milhares de objetos já esbarra no limite de tokens de saída do modelo.

## Mudanças de comportamento (contrato para quem chama)

Chamadores conferidos: `rg "@nycode/schema" packages apps -l` lista 267 arquivos (p2 133, durable 83, agent 18, chord 14, ai 8, p3 6, coding-agent 3, codemode 2). Os que validam entrada de modelo ou wire com `compile`/`coerce`: `packages/ai/src/utils/validation.ts` (argumentos de ferramenta, `coerce: true`, `unresolvedRefs: "reject"`), `packages/durable/src/harness/tool-calls/tool.ts`, `packages/chord/src/data/validator.ts`, `apps/p2/**` (configs, entradas, plugins). Nenhum depende do comportamento antigo:

1. U10D-001: `coerce` não lê mais propriedades herdadas (`__proto__`, `constructor`, `toString`...). Só muda a saída quando o schema nomeia uma chave herdada que o valor não tem; antes isso trocava o protótipo da cópia. Nenhum chamador depende disso: `rg __proto__` nos 267 chamadores só acha `packages/durable/src/harness/{tool-calls/tool.ts,types.ts}`, que reservam a chave de chamada aninhada e não passam por `coerce`.
2. U10D-002: `compile` de um schema com `$ref` de percent-encoding malformado lança `Error("Unresolved $ref ... (malformed percent-encoding)")` em vez de `URIError`. Continua lançando (e `URIError` já era `Error`); `rg URIError` em `packages apps` fora deste pacote: nenhum `catch` que dependa do tipo.
3. U10D-003: mesmo resultado de `uniqueItems`, só mais rápido acima de 32 itens (provado por teste de equivalência e propriedade).
4. U10D-004/005: só arquivos internos; `exports` do `package.json` (`.` e `./formats`) e nomes exportados inalterados.

## TDD

Vermelho (testes escritos pela execução de 2026-12-01, conferidos: cada um falha pelo motivo pretendido):

```text
FAIL test/coerce.test.ts > pass 3: primitive coercion by type > coerces only own properties: a property the schema names but the value only inherits is not read
AssertionError: expected {} to be {} // Object.is equality
FAIL test/validator.test.ts > options > names the reference whose fragment has malformed percent-encoding
AssertionError: expected [Function] to throw error including 'Unresolved $ref #%zz (malformed perce…' but got 'URI malformed'
FAIL test/validator.test.ts > uniqueItems > checks a long array of distinct primitives without comparing every pair
Error: Test timed out in 3000ms.
Test Files  2 failed (2)   Tests  3 failed | 110 passed (113)
```

Verde: `Test Files  2 passed (2)   Tests  113 passed (113)`.

U10D-006 (teste errado, não bug do código; contrato antigo = novo: o validador coletado some do cache):

```text
FAIL test/regex-cache.test.ts > shared checks > share a pattern's regular expression and drop it with the last schema that uses it
AssertionError: expected [Function] to be undefined
```

Verde depois de `weakCheckOf()`: `Test Files  1 passed (1)   Tests  2 passed (2)`.

## Estrutura

- Antes: 5 achados (ver linha de base).
- Depois: 0 achados para `packages/schema` (`structure.py`, 2026-12-02, após o último edit). `src/coerce.ts` fica em 799 linhas (abaixo de 800).

## Mapa de renomeações

Feitos pela execução de 2026-12-01 com `git mv` (antes de a regra da ferramenta de movimento entrar no contrato, por isso não há `layout-maps/L04-*.tsv`); commitados em `bf03e74c3`. Nenhum caminho de `exports` do `package.json` nem do `tsconfig.json` raiz mudou.

- `src/builders.ts` -> `src/builders/builders.ts`
- `src/typebox-static.ts` -> `src/builders/typebox-static.ts`
- `src/annotations.ts` -> `src/compile/annotations.ts`
- `src/checks.ts` -> `src/compile/checks.ts`
- `src/compiler.ts` -> `src/compile/compiler.ts`
- `src/shared.ts` -> `src/compile/regex-cache.ts`
- `src/resolver.ts` -> `src/compile/resolver.ts`
- `src/formats/typebox/date_time.ts` -> `src/formats/date-time/date-time.ts`
- `src/formats/typebox/date.ts` -> `src/formats/date-time/date.ts`
- `src/formats/typebox/duration.ts` -> `src/formats/date-time/duration.ts`
- `src/formats/typebox/time.ts` -> `src/formats/date-time/time.ts`
- `src/formats/typebox/email.ts` -> `src/formats/email.ts`
- `src/formats/typebox/idna/format/bidi.ts` -> `src/formats/hostname/bidi-rule.ts`
- `src/formats/typebox/idna/pattern/pattern.ts` -> `src/formats/hostname/character-classes.ts`
- `src/formats/typebox/idna/hostname.ts` -> `src/formats/hostname/hostname.ts`
- `src/formats/typebox/idna/idn-hostname.ts` -> `src/formats/hostname/idn-hostname.ts`
- `src/formats/typebox/idna/label/ascii.ts` -> `src/formats/hostname/label/ascii.ts`
- `src/formats/typebox/idna/label/puny.ts` -> `src/formats/hostname/label/punycode.ts`
- `src/formats/typebox/idna/label/unicode.ts` -> `src/formats/hostname/label/unicode.ts`
- `src/formats/typebox/idna/format/puny.ts` -> `src/formats/hostname/punycode.ts`
- `src/formats/typebox/idn_email.ts` -> `src/formats/idn-email.ts`
- `src/formats/typebox/ipv4.ts` -> `src/formats/ipv4.ts`
- `src/formats/typebox/ipv6.ts` -> `src/formats/ipv6.ts`
- `src/formats/typebox/json_pointer_uri_fragment.ts` -> `src/formats/json-pointer/json-pointer-uri-fragment.ts`
- `src/formats/typebox/json_pointer.ts` -> `src/formats/json-pointer/json-pointer.ts`
- `src/formats/typebox/relative_json_pointer.ts` -> `src/formats/json-pointer/relative-json-pointer.ts`
- `src/formats/typebox/regex.ts` -> `src/formats/regex.ts`
- `src/formats/typebox/iri_reference.ts` -> `src/formats/uri/iri-reference.ts`
- `src/formats/typebox/iri.ts` -> `src/formats/uri/iri.ts`
- `src/formats/typebox/uri_reference.ts` -> `src/formats/uri/uri-reference.ts`
- `src/formats/typebox/uri_template.ts` -> `src/formats/uri/uri-template.ts`
- `src/formats/typebox/uri.ts` -> `src/formats/uri/uri.ts`
- `src/formats/typebox/url.ts` -> `src/formats/uri/url.ts`
- `src/formats/typebox/uuid.ts` -> `src/formats/uuid.ts`
- `src/formats/typebox/hostname.ts`, `src/formats/typebox/idn_hostname.ts`, `src/formats/typebox/idna/index.ts` -> apagados (U10D-005)
- `test/bench/{conformance,memory,setup,size,speed}.ts` -> `test/bench/measurements/` (mesmo nome)
- `test/coerce.test.ts` -> `test/coerce/coerce.test.ts`
- `test/coerce-typebox.test.ts` -> dividido em `test/coerce/typebox-{numeric,literal,structure}.test.ts` + `test/coerce/typebox-convert.ts` (paridade conferida: 236 nomes `it`/`describe` e 231 `Assert.` iguais ao original)
- `test/shared.test.ts` -> `test/regex-cache.test.ts`
- novos: `test/bench/cli-args.ts`, `test/formats/punycode.test.ts`

## Tipagem estrita

- Antes: 83 erros em `packages/schema` (48 `src`, 35 `test`).
- Depois: 0 (comando do passo 9, 2026-12-02, após o último edit). `tsc` simples: 0.
- Sem `: any`/`as any`/`@ts-ignore`/`@ts-expect-error` sem justificativa; sem TODO; os três `!` restantes com prova escrita (U10D-007).

## Testes

- Antes (base `6fe7959d5`): 8 arquivos, 8764 passaram, 9 falhas esperadas, 2 pulados.
- Início desta retomada: 10 arquivos, 8767 passaram, 1 falhou (U10D-006), 9 falhas esperadas, 2 pulados.
- Depois: 11 arquivos, 8772 passaram, 0 falharam, 9 falhas esperadas, 2 pulados (8783).
- Cobertura de linhas (v8, pacote inteiro) dos arquivos alterados: `coerce.ts` 97,69; `explain.ts` 99,58; `validator.ts` 100; `compile/annotations.ts` 100; `compile/checks.ts` 99,61; `compile/compiler.ts` 97,91; `compile/regex-cache.ts` 91,66; `compile/resolver.ts` 96,87; `formats/index.ts` 100; `date-time/{date-time,date,time}.ts` 100; `hostname/{bidi-rule,character-classes,hostname,idn-hostname,label/*}.ts` 100; `hostname/punycode.ts` 98,8; total 98,7. `src/index.ts`, `src/types.ts`, `builders/typebox-static.ts` não têm instrução executável (reexportações e tipos).
- Outros checks, todos após o último edit: `biome check packages/schema` limpo; `node scripts/check-ts-relative-imports.mjs` exit 0.

## Achados herdados

`grep -n 'packages/schema' docs/audits/plano-remediacao-2026-11-27.md`: 4 linhas.

| id | marca no plano | veredito | evidência |
| --- | --- | --- | --- |
| S03B0-003 | [FIXED `f3e3432f9`] | corrigido de fato | `src/coerce.ts:208` (`this.c.draft === "7" ? next : this.convertNode(node, b, next)`); teste `test/coerce/coerce.test.ts:246` "coerces draft-2020-12 keywords sibling to $ref while preserving draft-7 replacement" verde |
| S03G3R1-001 | [FIXED `4836b205a`] | corrigido de fato | `src/explain.ts:391-393` formata bigint como `${value}n`; teste `test/validator.test.ts:77` "formats bigint literals in const, enum, nested const, and tagged union errors without throwing" verde |
| S03G3R1-002 | [FIXED `f3e3432f9`] | corrigido de fato | `src/explain.ts:32,350-355` (`strippedUnevaluated` WeakMap por nó); teste "reuses the stripped unevaluated schema copy across repeated errors() calls" verde |
| S03G3R1-003 | [FIXED `49b11cf02`] | corrigido de fato | `src/explain.ts:218-232` reporta `dependentRequired` e `dependencies` em separado; teste "reports dependentRequired errors even when legacy dependencies specifies the same key" verde |

## Ripples fora do escopo

| caminho | texto antigo | texto novo | por quê | estado |
| --- | --- | --- | --- | --- |
| `vitest.base.ts` | (sem alias) | `{ find: /^@nycode\/schema$/, ... schemaIndex }` e `{ find: /^@nycode\/schema\/formats$/, ... schemaFormats }` | testes de outros pacotes resolvem o pacote pelo fonte | aplicado (pelo orquestrador; conferido em `vitest.base.ts:49-50,96-97`) |

Nenhum outro ripple: `rg` dos caminhos antigos fora de `packages/schema` só acha relatórios históricos em `docs/audits/{codex,dsh,zcode}-vs-nycode/`, que descrevem uma revisão passada e não são reescritos. `fast-check` é usado sem declaração em `package.json`, como já fazem `packages/telemetry` e `packages/codemode` (ver riscos).

## Candidatos a teste de propriedade

`fast-check` resolve a partir do pacote desde 2026-12-02, então os testes foram escritos (verdes):

- `test/validator.test.ts` "gives a long array the answer of comparing every pair with equal()": `uniqueItems` em array longo == comparação par a par com `equal()` (cobre o caminho novo de U10D-003).
- `test/validator.test.ts` "resolves a JSON Pointer fragment to any $defs key, escaped and percent-encoded": qualquer chave (code points arbitrários) resolve via `~0`/`~1` + `encodeURIComponent` (cobre `decodeFragment` de U10D-002 e o ponteiro).
- `test/formats/punycode.test.ts`: `Decode(Encode(s)) === s` para qualquer string, mais a amostra (A) da RFC 3492 §7.1.

Candidatos restantes, não escritos (sem oráculo independente barato): os regex de formato (`date`, `time`, `uri`, `email`) contra uma implementação de referência; `coerce` idempotente (`coerce(coerce(v)) == coerce(v)`), cuja validade para todo schema não está provada.

## O que não foi feito e por quê

- Arrays longos de objetos em `uniqueItems` continuam par a par entre objetos (limite aceito em U10D-003; motivo acima).
- Movimentos feitos com `git mv` pela execução de 2026-12-01, antes da regra da ferramenta de movimento; já commitados, não refeitos.
- Nenhum check pesado além dos permitidos (sem `npm run check`, `./test.sh`, build).

## Diário

- 2026-12-01 09:58 linha de base medida (acima). Nenhum arquivo editado. Próximo: ler `src/` inteiro.
- 2026-12-01 10:05 lidos por inteiro: `src/index.ts`, `types.ts`, `shared.ts`, `validator.ts`, `typebox-static.ts`, `annotations.ts`, `builders.ts`, `checks.ts`, `compiler.ts`, `resolver.ts`, `explain.ts`. Nenhuma edição ainda. Próximo: `src/coerce.ts`, `src/formats/**`, depois `test/**`.
- 2026-12-01 10:12 lidos por inteiro: `src/coerce.ts`, `src/formats/index.ts` e os 30 arquivos de `src/formats/typebox/**` (cabeçalho MIT de 27 linhas idêntico em todos, md5 `26a27fc8`). Suspeitas anotadas para confirmar por teste: (a) `coerce.ts:401` usa `key in value` (herdado) em vez de `Object.hasOwn`; (b) ReDoS nos regex de formato (sondagem de tempo); (c) exports mortos em `idna/pattern/pattern.ts`. Nenhuma edição ainda. Próximo: ler `test/**`.
- 2026-12-01 10:25 lidos por inteiro todos os arquivos de `test/**` (9 de teste + 10 de bench). Leitura completa: 63/63 arquivos de código. Nenhuma edição ainda. Próximo: rg de ripples dos caminhos a mover, depois TDD dos bugs, depois lote de `git mv`.
- 2026-12-01 (retomada) execução anterior morreu após escrever 3 testes vermelhos em `test/coerce.test.ts` e `test/validator.test.ts`. Conferidos e corrigidos U10D-001..003 (verde 113/113 nos 2 arquivos). Scripts em `~/.local/state/nycode-epic/l04/` (run-tests.sh, strict.sh, strict-before.txt com 83 erros). Próximo: suspeitas (b) ReDoS e (c) exports mortos, depois estrutura.
- 2026-12-01 (retomada) suspeita (b) ReDoS falsificada: sonda `~/.local/state/nycode-epic/l04/redos-probe.ts` (21 formatos x 11 prefixos x 25 corpos repetidos até 20 000 chars x 9 finais) pior caso 11 ms (`regex`); nenhum quadrático. Suspeita (c) confirmada: 6 regex sem uso em `idna/pattern/pattern.ts` (U10D-004), removidas.
- 2026-12-01 (retomada) lote de movimentos concluído (tsc simples 0, biome limpo, estrutura 0 achados, testes 10 arquivos 8768 ok + 9 falhas esperadas + 2 pulados): `src/formats/typebox/**` -> `src/formats/{date-time,hostname,uri,json-pointer}/` + raiz; wrappers `typebox/hostname.ts`, `typebox/idn_hostname.ts`, `idna/index.ts` apagados (U10D-005); `src/{compiler,checks,annotations,resolver,shared}.ts` -> `src/compile/`; `src/{builders,typebox-static}.ts` -> `src/builders/`; `test/coerce-typebox.test.ts` dividido em `test/coerce/typebox-{numeric,literal,structure}.test.ts` + `typebox-convert.ts`; bench em `test/bench/measurements/`. Próximo: tipagem estrita (83 erros), paridade de nomes de teste, achados herdados, inventário.
- 2026-12-02 (retomada após reboot) edições anteriores já commitadas (bf03e74c3, ab68d66dd). Suíte: 10 arquivos, 1 falha (`regex-cache.test.ts`, a coleta do validador): a correção estrita anterior pôs `validators[0]` num local `first` da função async, que segura o validador através dos `await` (regressão do próprio teste, não do código). Corrigido com `weakCheckOf()`; arquivo verde 2/2. Os 3 testes vermelhos citados pelo orquestrador já estavam verdes (U10D-001..003). Próximo: tsc estrito.
- 2026-12-02 tsc estrito e simples: 0 erros em `packages/schema` (os 83 já tinham sido corrigidos e commitados). Achados herdados (4) conferidos: todos corrigidos de fato. Paridade do split do port TypeBox conferida (236 nomes, 231 asserts). U10D-007 (`!` com prova) e U10D-008 (`any`) corrigidos. `fast-check` passou a resolver: 3 testes de propriedade escritos (uniqueItems, ponteiro de `$ref`, punycode). CHANGELOG com 3 entradas Fixed. Suíte final 11 arquivos, 8772 ok, 0 falhas, 9 falhas esperadas, 2 pulados; estrutura 0; biome limpo; imports relativos ok. Relatório completo. Nada pendente.
