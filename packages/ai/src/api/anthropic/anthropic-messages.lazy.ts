import type { ProviderStreams } from "../../types/request-options.ts";
import { lazyApi } from "../lazy.ts";

export const anthropicMessagesApi = (): ProviderStreams => lazyApi(() => import("./anthropic-messages.ts"));
