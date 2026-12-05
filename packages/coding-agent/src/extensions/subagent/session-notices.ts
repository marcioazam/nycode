// Session-lifecycle plumbing of the subagent extension: registers the child env source and the two custom messages
// that tell the model about running subagents (fork-notice, subagents-checkpoint). Both are experimental, off by default.
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { experimentalEnabled } from "../../core/settings/settings-nycode.ts";
import { activeRuns } from "./checkpoint/active-runs.ts";
import { buildRunsCheckpoint } from "./checkpoint/runs-checkpoint.ts";
import { configureChildEnv } from "./env/child-env.ts";
import { buildForkNotice } from "./fork/fork-notice.ts";

/** Wires the session_start and session_compact handlers; call once while the extension loads. */
export function registerSessionNotices(nycode: ExtensionAPI): void {
	nycode.on("session_start", (event, ctx) => {
		configureChildEnv(nycode, ctx.sessionManager);
		// /clone shares the "fork" reason; resume and reload never get a notice. The session is idle here, so the
		// message is appended and persisted at once (no deliverAs, no triggerTurn).
		if (event.reason !== "fork" || !experimentalEnabled(nycode.getSettings(), process.env, "forkNotice")) return;
		const text = buildForkNotice(activeRuns());
		if (text) nycode.sendMessage({ customType: "fork-notice", content: text, display: false });
	});
	nycode.on("session_compact", () => {
		if (!experimentalEnabled(nycode.getSettings(), process.env, "compactRunsCheckpoint")) return;
		// Also on willRetry: the message lands before the interrupted turn is repeated.
		const text = buildRunsCheckpoint(activeRuns());
		if (text) nycode.sendMessage({ customType: "subagents-checkpoint", content: text, display: false });
	});
}
