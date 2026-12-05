import type { ProviderStreams } from "../../types/request-options.ts";
import { lazyApi } from "../lazy.ts";

export const googleGenerativeAIApi = (): ProviderStreams => lazyApi(() => import("./google-generative-ai.ts"));
