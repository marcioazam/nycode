import type { ProviderStreams } from "../../types/request-options.ts";
import { lazyApi } from "../lazy.ts";

export const openAICompletionsApi = (): ProviderStreams => lazyApi(() => import("./openai-completions.ts"));
