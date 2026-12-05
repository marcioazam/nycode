// The ACP client as Nycode's confirmation UI (audit finding 20): a `confirm` (the permission gate's "Allow bash?", a
// guard's question) becomes `session/request_permission` on the tool call that is running, with allow-once and
// reject-once options. Anything but a selected allow is a denial, and every other dialog (select, input, editor,
// custom components) answers as a session without a UI does, so nothing is ever approved by default.

import { noOpUIContext } from "../../core/extensions/runner/no-op-ui.ts";
import type { ExtensionUIContext } from "../../core/extensions/types.ts";

/** A tool call that started and has not ended, as the permission request names it. */
export interface OpenCall {
	toolCallId: string;
	toolName: string;
}

const ALLOW = "allow-once";
const OPTIONS = [
	{ optionId: ALLOW, name: "Allow once", kind: "allow_once" },
	{ optionId: "reject-once", name: "Reject", kind: "reject_once" },
];

/** The `session/request_permission` params for a confirmation while `open` calls run (newest last). */
export function permissionParams(
	sessionId: string,
	open: readonly OpenCall[],
	title: string,
	message: string,
): Record<string, unknown> {
	// The gate asks "Allow <tool>?": pick the newest running call of that tool, else the newest running call.
	const named = open.findLast((call) => title.includes(` ${call.toolName}?`)) ?? open.at(-1);
	const text = message ? `${title}\n${message}` : title;
	return {
		sessionId,
		toolCall: {
			toolCallId: named?.toolCallId ?? `confirm-${Date.now().toString(36)}`,
			title,
			content: [{ type: "content", content: { type: "text", text } }],
		},
		options: OPTIONS,
	};
}

/** Whether the client's answer selected the allow option. Wire input: anything else is a denial. */
export function permissionAllowed(result: unknown): boolean {
	const outcome = (result as { outcome?: { outcome?: unknown; optionId?: unknown } } | null)?.outcome;
	return outcome?.outcome === "selected" && outcome.optionId === ALLOW;
}

/** `answer`, or a denial as soon as `signal` aborts (a cancelled tool call must not wait for a client that never replies). */
function denyOnAbort(answer: Promise<boolean>, signal: AbortSignal | undefined): Promise<boolean> {
	if (!signal) return answer;
	return new Promise<boolean>((resolve, reject) => {
		const onAbort = () => resolve(false);
		signal.addEventListener("abort", onAbort, { once: true });
		answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

/** The UI context of an ACP session: confirmations go to the client, the rest is the no-UI behavior. */
export function acpUiContext(confirm: (title: string, message: string) => Promise<boolean>): ExtensionUIContext {
	return {
		...noOpUIContext,
		confirm: async (title, message, opts) => {
			if (opts?.signal?.aborted) return false;
			try {
				return await denyOnAbort(confirm(title, message), opts?.signal);
			} catch {
				return false; // a transport error or a client error response is a denial
			}
		},
	};
}
