import type { ProviderStreams } from "../../types/request-options.ts";
import { lazyApi } from "../lazy.ts";

export const mistralConversationsApi = (): ProviderStreams => lazyApi(() => import("./mistral-conversations.ts"));
