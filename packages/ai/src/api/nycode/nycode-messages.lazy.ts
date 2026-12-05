import type { ProviderStreams } from "../../types/request-options.ts";
import { lazyApi } from "../lazy.ts";

export const nycodeMessagesApi = (): ProviderStreams => lazyApi(() => import("./nycode-messages.ts"));
