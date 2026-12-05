import { isOfflineEnvValue } from "@nycode/ai/utils/provider-env";

/** Whether `NYCODE_OFFLINE` asks for offline mode (the rule lives in nycode-ai's `isOfflineEnvValue`; `--help` documents it). */
export function isOfflineModeEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
	return isOfflineEnvValue(env.NYCODE_OFFLINE);
}
