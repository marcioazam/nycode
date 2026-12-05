---
name: add-llm-provider
description: Checklist for adding a new LLM provider to packages/ai. Covers core types, provider implementation, lazy registration, model generation, the full test matrix, coding-agent wiring, and docs.
---

# Adding a New LLM Provider (packages/ai)

A new provider touches multiple files. Work through these steps in order.

## 1. Core Types (`packages/ai/src/types/model-types.ts` and `request-options.ts`)

- Add the provider name to the `KnownProvider` union.
- Only for a new API: add the API identifier to `KnownApi` (e.g. `"bedrock-converse-stream"`) and its options type to `ApiOptionsMap`.

## 2. API Implementation (`packages/ai/src/api/`, only for a new API)

Most providers reuse an existing API such as `openai-completions`; skip this step then.

- `src/api/<group>/<api-id>.ts` exports exactly `stream` and `streamSimple`, plus an options interface extending `StreamOptions`. `<group>` is the vendor directory (`anthropic`, `openai`, `google`, ...).
- Convert messages and tools to the provider format. Read the prompt and tools from the transcript with `getInitialSystemMessage()`, `getCurrentTools()`, and `resolveTranscript()`.
- Parse responses into standardized events (`text`, `tool_call`, `thinking`, `usage`, `stop`).
- Add a lazy wrapper `src/api/<group>/<api-id>.lazy.ts` (`<name>Api()` via `lazyApi()`) so providers can reference the implementation without importing its SDK.
- Register the lazy wrapper in the builtin API list in `src/compat.ts`.
- Add `export type` re-exports in `src/index.ts` for option types that should be available from the root entry.
- The `./api/*` subpath export in `package.json` covers only the files directly in `src/api/`. For a module under `src/api/<group>/`, add explicit `./api/<api-id>` and `./api/<api-id>.lazy` keys to `exports` (the Vitest source aliases in `vitest.base.ts` derive from them). A new `<group>` directory also needs its entry in the `@nycode/ai/api/*` paths of `tsconfig.json`, `apps/p2/tsconfig.json`, `packages/coding-agent/examples/tsconfig.json` and `packages/coding-agent/tsconfig.build.json`.

## 3. Model Catalog (`packages/ai/catalog/providers/<group>/<id>.ts`)

- Add a provider definition with `defineProvider()` and register it in `catalog/providers/index.ts`. Read `packages/ai/catalog/README.md` first.
- For a models.dev provider, use `modelsDevModels()`; set compat defaults per API in `compat` and provider-specific behavior in `finalize`.
- Regenerate with `npm run generate-models` in `packages/ai`. This writes the stable catalog wrapper `src/providers/models/<family>/<id>.models.ts` (exporting `<ID>_MODELS`, `<family>` is the catalog group directory) that the provider factory imports, and updates `src/models.generated.ts`.

## 4. Provider Factory and Auth (`packages/ai/src/providers/<family>/`)

- Create `src/providers/<family>/<id>.ts` (same `<family>` as the catalog group) exporting `<id>Provider()`, which calls `createProvider({ id, name, baseUrl, auth, models, api })`. `name` is the display name shown by `/login` and related UI. See `deepseek.ts` for a minimal example.
- Auth: `envApiKeyAuth()` for standard API keys, a custom `ApiKeyAuth` for ambient credentials (AWS profiles, ADC), `lazyOAuth()` where an OAuth flow exists.
- Pass the lazy API wrapper (e.g. `openAICompletionsApi()`) as `api`; do not statically import API implementation modules.
- Register the factory in `src/providers/all.ts`. Add explicit `./providers/<id>` and `./providers/<id>.models` keys in `package.json` `exports` (the moved files are no longer covered by the `./providers/*` wildcard target layout).
- Add the env var to `src/env-api-keys.ts` so the compat `getEnvApiKey()` finds it.

## 5. Tests (`packages/ai/test/`)

Placement rule: the test of `src/<path>/<file>.ts` lives in `test/<path>/`, in a subdirectory named for the behaviour when that directory would pass 7 code files. A provider's own tests go in `test/providers/<provider id>/`; the cross-provider matrix lives in `test/provider-conformance/`.

- Always add the provider to `test/provider-conformance/stream-lifecycle/stream/` (the part for its kind: `major-providers`, `open-model-hosts` or `subscription-and-cloud-providers`) with at least one representative model, even if it reuses an existing API impl such as `openai-completions`.
- Add the provider to the broader matrix where applicable, all under `test/provider-conformance/`: `stream-lifecycle/abort.test.ts`, `stream-lifecycle/empty/providers.test.ts`, `usage-and-limits/{tokens,context-overflow}.test.ts`, `usage-and-limits/total-tokens/`, `message-replay/unicode-surrogate/providers.test.ts`, `message-replay/{tool-call-without-result,image-tool-result,cross-provider-handoff}.test.ts`.
- For `message-replay/cross-provider-handoff.test.ts`, add at least one provider/model pair. If the provider exposes multiple model families (e.g. GPT and Claude), add at least one pair per family.
- For non-standard auth, add a credential-detection module to `test/live-credentials/` (e.g. `bedrock.ts`) and import it from the live tests.

## 6. Coding Agent (`packages/coding-agent/`)

- `src/core/models/model-resolver.ts`: add default model ID to `defaultModelPerProvider`.
- `src/cli/args/args.ts`: add env var documentation.
- `docs/providers.md`: add setup instructions, env var, and `auth.json` key.

## 7. Documentation

- `packages/ai/README.md`: add to providers table, document options/auth, add env vars.
- `packages/ai/CHANGELOG.md`: add entry under `## [Unreleased]`.
