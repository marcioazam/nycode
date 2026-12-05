// nycode: K20 centred divider for a resumed session (/resume), in place of the plain "Resumed session" status line.
import { Spacer, visibleWidth } from "@nycode/tui";
import { theme } from "../theme/instance/theme-instance.ts";

/** Time since the last activity, short pt-BR; "" for an invalid value. */
export function elapsedLabel(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "";
	const minutes = Math.floor(ms / 60000);
	if (minutes < 1) return "agora há pouco";
	if (minutes < 60) return `há ${minutes} min`;
	const hours = Math.floor(minutes / 60);
	return hours < 24 ? `há ${hours}h` : `há ${Math.floor(hours / 24)}d`;
}

/** Title and details, in order of importance (the end goes first when width is short). */
export function dividerParts(input: { name: string | undefined; lastAt: number; now: number }): string[] {
	const parts = ["sessão retomada"];
	if (input.name?.trim()) parts.push(input.name.trim());
	const ago = elapsedLabel(input.now - input.lastAt);
	if (ago) parts.push(`parada ${ago}`);
	return parts;
}

/** Centres the label, dropping the trailing details first. */
export function centeredLine(
	width: number,
	parts: readonly string[],
	measure: (s: string) => number = (s) => [...s].length,
): string {
	const kept = [...parts];
	let text = kept.join(" · ");
	while (kept.length > 1 && measure(text) > width) {
		kept.pop();
		text = kept.join(" · ");
	}
	for (const c of [...text].reverse()) {
		if (measure(text) <= width) break;
		text = text.slice(0, -c.length);
	}
	return " ".repeat(Math.max(0, Math.floor((width - measure(text)) / 2))) + text;
}

/** The slice of InteractiveMode the divider uses (private fields read structurally). */
export interface ResumeHost {
	sessionManager: { getLeafEntry(): { timestamp: string } | undefined; getSessionName(): string | undefined };
	chatContainer: { addChild(child: { invalidate(): void; render(width: number): string[] } | Spacer): void };
	ui: { requestRender(): void };
}

/** Adds the divider to the chat: called where the core showed "Resumed session". */
export function showResumeDivider(im: ResumeHost): void {
	const sm = im.sessionManager;
	const lastAt = Date.parse(sm.getLeafEntry()?.timestamp ?? "");
	const parts = dividerParts({ name: sm.getSessionName(), lastAt, now: Date.now() });
	im.chatContainer.addChild(new Spacer(1));
	im.chatContainer.addChild({
		invalidate() {},
		render: (width) => [theme.fg("dim", centeredLine(width, parts, visibleWidth))],
	});
	im.ui.requestRender();
}
