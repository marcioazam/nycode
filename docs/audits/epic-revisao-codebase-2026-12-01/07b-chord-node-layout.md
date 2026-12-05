# Lane L07B: layout de packages/chord/src/node e test/node

## Diário

- 2026-12-02: lido o contrato, AGENTS.md e chord-v2.md; inventário feito; mapas escritos em `layout-maps/L07B-*.tsv` (ainda nada movido). Próximo: baseline de testes, depois aplicar os lotes na ordem app, http, plugins, surfaces-workers, reload.

## Árvore alvo (src/node, espelhada em test/node)

- `app/`: núcleo do kit (app.ts, worker.ts, index.ts, files-entry.ts, info.ts, layout.ts; entradas públicas ficam)
- `app/archive/`: arquivos tar de dados por endereço (archive.ts, tar.ts, data.ts)
- `app/files/`: Files v2 (files, files-copy, files-index, folder-views, uploads, blobs)
- `app/auth/`: sign-ins, login do dono, pareamento e segredos
- `app/optional-plugins/`: plugins opcionais (users, invite, ephemeral-login)
- `http/`: núcleo do componente HTTP (index, http, router, node, upgrades)
- `http/request/`: o que se lê de uma requisição (request, incoming, admission, authenticate, cookies)
- `http/response/`: respostas (response, headers, file)
- `plugins/`: componente de plugins (index, runtime, plugins, testing)
- `plugins/scripts/`: build e avaliação dos scripts (build, css-modules, base-inputs, evaluate, stack)
- `plugins/sources/`: plugins em disco (discover, install, watcher)
- `surfaces/`: superfícies web e terminal (index, web, tui, surface-build)
- `surfaces/serving/`: bundles base e scripts publicados servidos (bundle, current, published, served)
- `workers/`: componente de workers (index, child, base, main, process, workers)
- `workers/coordination/`: canal de controle e lock por endereço (control, lock)
- `tui/`, `compression.ts`: já dentro do limite, intactos.
- test/node/reload/rollout/: jobs.test e rollout.test (casos de rollout entre hosts); test/node/reload/ guarda as linhas da tabela do design §21.
- Mantidos: test/node/{js-literal.ts, js-literal.test.ts, compression.test.ts}, fixtures/, web/, react/ (sem espelho em src/node, 5 e 2 arquivos).
- Convenção: `support.ts` de cada área fica na raiz da área (usado por testes de vários subdiretórios).
- Arquivos que as exportações públicas e `paths` do tsconfig/vitest.base apontam não se movem: http/index, workers/index, workers/child, compression, plugins/index, plugins/runtime, app/index, app/files-entry, surfaces/index, tui/index.

## Renomeações

- `app/ephemeral.ts` -> `app/optional-plugins/ephemeral-login.ts` (é o plugin de login efêmero), teste idem.

## Mapa de movimentos (old -> new)

## L07B-app.tsv

packages/chord/src/node/app/archive.ts -> packages/chord/src/node/app/archive/archive.ts
packages/chord/src/node/app/tar.ts -> packages/chord/src/node/app/archive/tar.ts
packages/chord/src/node/app/data.ts -> packages/chord/src/node/app/archive/data.ts
packages/chord/src/node/app/files.ts -> packages/chord/src/node/app/files/files.ts
packages/chord/src/node/app/files-copy.ts -> packages/chord/src/node/app/files/files-copy.ts
packages/chord/src/node/app/files-index.ts -> packages/chord/src/node/app/files/files-index.ts
packages/chord/src/node/app/folder-views.ts -> packages/chord/src/node/app/files/folder-views.ts
packages/chord/src/node/app/uploads.ts -> packages/chord/src/node/app/files/uploads.ts
packages/chord/src/node/app/blobs.ts -> packages/chord/src/node/app/files/blobs.ts
packages/chord/src/node/app/sign-ins.ts -> packages/chord/src/node/app/auth/sign-ins.ts
packages/chord/src/node/app/ephemeral-sign-ins.ts -> packages/chord/src/node/app/auth/ephemeral-sign-ins.ts
packages/chord/src/node/app/owner.ts -> packages/chord/src/node/app/auth/owner.ts
packages/chord/src/node/app/pairing.ts -> packages/chord/src/node/app/auth/pairing.ts
packages/chord/src/node/app/secrets.ts -> packages/chord/src/node/app/auth/secrets.ts
packages/chord/src/node/app/users.ts -> packages/chord/src/node/app/optional-plugins/users.ts
packages/chord/src/node/app/invite.ts -> packages/chord/src/node/app/optional-plugins/invite.ts
packages/chord/src/node/app/ephemeral.ts -> packages/chord/src/node/app/optional-plugins/ephemeral-login.ts
packages/chord/test/node/app/archive.test.ts -> packages/chord/test/node/app/archive/archive.test.ts
packages/chord/test/node/app/tar.test.ts -> packages/chord/test/node/app/archive/tar.test.ts
packages/chord/test/node/app/files.test.ts -> packages/chord/test/node/app/files/files.test.ts
packages/chord/test/node/app/files-copy.test.ts -> packages/chord/test/node/app/files/files-copy.test.ts
packages/chord/test/node/app/files-index.test.ts -> packages/chord/test/node/app/files/files-index.test.ts
packages/chord/test/node/app/folder-views.test.ts -> packages/chord/test/node/app/files/folder-views.test.ts
packages/chord/test/node/app/uploads.test.ts -> packages/chord/test/node/app/files/uploads.test.ts
packages/chord/test/node/app/blobs.test.ts -> packages/chord/test/node/app/files/blobs.test.ts
packages/chord/test/node/app/sign-ins.test.ts -> packages/chord/test/node/app/auth/sign-ins.test.ts
packages/chord/test/node/app/ephemeral-sign-ins.test.ts -> packages/chord/test/node/app/auth/ephemeral-sign-ins.test.ts
packages/chord/test/node/app/owner.test.ts -> packages/chord/test/node/app/auth/owner.test.ts
packages/chord/test/node/app/pairing.test.ts -> packages/chord/test/node/app/auth/pairing.test.ts
packages/chord/test/node/app/secrets.test.ts -> packages/chord/test/node/app/auth/secrets.test.ts
packages/chord/test/node/app/users.test.ts -> packages/chord/test/node/app/optional-plugins/users.test.ts
packages/chord/test/node/app/invite.test.ts -> packages/chord/test/node/app/optional-plugins/invite.test.ts
packages/chord/test/node/app/ephemeral.test.ts -> packages/chord/test/node/app/optional-plugins/ephemeral-login.test.ts

## L07B-http.tsv

packages/chord/src/node/http/request.ts -> packages/chord/src/node/http/request/request.ts
packages/chord/src/node/http/incoming.ts -> packages/chord/src/node/http/request/incoming.ts
packages/chord/src/node/http/admission.ts -> packages/chord/src/node/http/request/admission.ts
packages/chord/src/node/http/authenticate.ts -> packages/chord/src/node/http/request/authenticate.ts
packages/chord/src/node/http/cookies.ts -> packages/chord/src/node/http/request/cookies.ts
packages/chord/src/node/http/response.ts -> packages/chord/src/node/http/response/response.ts
packages/chord/src/node/http/headers.ts -> packages/chord/src/node/http/response/headers.ts
packages/chord/src/node/http/file.ts -> packages/chord/src/node/http/response/file.ts
packages/chord/test/node/http/request.test.ts -> packages/chord/test/node/http/request/request.test.ts
packages/chord/test/node/http/admission.test.ts -> packages/chord/test/node/http/request/admission.test.ts
packages/chord/test/node/http/authenticate.test.ts -> packages/chord/test/node/http/request/authenticate.test.ts
packages/chord/test/node/http/cookies.test.ts -> packages/chord/test/node/http/request/cookies.test.ts
packages/chord/test/node/http/response.test.ts -> packages/chord/test/node/http/response/response.test.ts
packages/chord/test/node/http/headers.test.ts -> packages/chord/test/node/http/response/headers.test.ts
packages/chord/test/node/http/file.test.ts -> packages/chord/test/node/http/response/file.test.ts

## L07B-plugins.tsv

packages/chord/src/node/plugins/build.ts -> packages/chord/src/node/plugins/scripts/build.ts
packages/chord/src/node/plugins/css-modules.ts -> packages/chord/src/node/plugins/scripts/css-modules.ts
packages/chord/src/node/plugins/base-inputs.ts -> packages/chord/src/node/plugins/scripts/base-inputs.ts
packages/chord/src/node/plugins/evaluate.ts -> packages/chord/src/node/plugins/scripts/evaluate.ts
packages/chord/src/node/plugins/stack.ts -> packages/chord/src/node/plugins/scripts/stack.ts
packages/chord/src/node/plugins/discover.ts -> packages/chord/src/node/plugins/sources/discover.ts
packages/chord/src/node/plugins/install.ts -> packages/chord/src/node/plugins/sources/install.ts
packages/chord/src/node/plugins/watcher.ts -> packages/chord/src/node/plugins/sources/watcher.ts
packages/chord/test/node/plugins/build.test.ts -> packages/chord/test/node/plugins/scripts/build.test.ts
packages/chord/test/node/plugins/base-inputs.test.ts -> packages/chord/test/node/plugins/scripts/base-inputs.test.ts
packages/chord/test/node/plugins/evaluate.test.ts -> packages/chord/test/node/plugins/scripts/evaluate.test.ts
packages/chord/test/node/plugins/stack.test.ts -> packages/chord/test/node/plugins/scripts/stack.test.ts
packages/chord/test/node/plugins/discover.test.ts -> packages/chord/test/node/plugins/sources/discover.test.ts
packages/chord/test/node/plugins/install.test.ts -> packages/chord/test/node/plugins/sources/install.test.ts
packages/chord/test/node/plugins/watcher.test.ts -> packages/chord/test/node/plugins/sources/watcher.test.ts

## L07B-reload.tsv

packages/chord/test/node/reload/jobs.test.ts -> packages/chord/test/node/reload/rollout/jobs.test.ts
packages/chord/test/node/reload/rollout.test.ts -> packages/chord/test/node/reload/rollout/rollout.test.ts

## L07B-surfaces-workers.tsv

packages/chord/src/node/surfaces/bundle.ts -> packages/chord/src/node/surfaces/serving/bundle.ts
packages/chord/src/node/surfaces/current.ts -> packages/chord/src/node/surfaces/serving/current.ts
packages/chord/src/node/surfaces/published.ts -> packages/chord/src/node/surfaces/serving/published.ts
packages/chord/src/node/surfaces/served.ts -> packages/chord/src/node/surfaces/serving/served.ts
packages/chord/src/node/workers/control.ts -> packages/chord/src/node/workers/coordination/control.ts
packages/chord/src/node/workers/lock.ts -> packages/chord/src/node/workers/coordination/lock.ts
packages/chord/test/node/surfaces/bundle.test.ts -> packages/chord/test/node/surfaces/serving/bundle.test.ts
packages/chord/test/node/workers/control.test.ts -> packages/chord/test/node/workers/coordination/control.test.ts
packages/chord/test/node/workers/lock.test.ts -> packages/chord/test/node/workers/coordination/lock.test.ts

- 2026-12-02: baseline (test/node app,http,plugins,surfaces,workers,reload; 61 files): 481 passed, 1 failed (workers/child.test.ts, needs dist, pre-existing), 32 skipped (all 8 reload files, browser needed). Summary kept in /tmp/l07b/base.sum.
- 2026-12-02: lote app aplicado.
- 2026-12-02: lote http aplicado.
- 2026-12-02: lote plugins aplicado.
