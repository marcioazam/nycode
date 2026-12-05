import { Container, hyperlink, Text, type TUI } from "@nycode/tui";
import { displayUrl, webUrl } from "../../../../browser/web-url.ts";
import { copyToClipboard } from "../../../../clipboard/clipboard.ts";
import { sanitizeDisplayLine } from "../../mode-ui/display-text/sanitize-display-text.ts";
import { theme } from "../../theme/instance/theme-instance.ts";
import { keyHint } from "../widgets/keybinding-hints.ts";

/**
 * A sign-in URL with a click hint and a copy hint. Hosts call `copy()` when `app.message.copy` is
 * pressed, since a long URL wraps and often cannot be selected or clicked as a whole (SSH, tmux).
 */
export class AuthUrlComponent extends Container {
	readonly url: string;
	private readonly linkTarget: string | undefined;
	private readonly tui: TUI;
	private readonly hint: Text;

	constructor(tui: TUI, url: string) {
		super();
		this.tui = tui;
		this.linkTarget = webUrl(url);
		this.url = this.linkTarget ?? displayUrl(url);
		const urlText = this.linkTarget ? hyperlink(this.url, this.linkTarget) : this.url;
		this.addChild(new Text(theme.fg("accent", urlText), 1, 0));
		this.hint = new Text("", 1, 0);
		this.addChild(this.hint);
		this.setHint(keyHint("app.message.copy", "to copy"));
	}

	private setHint(suffix: string): void {
		if (this.linkTarget) {
			const clickHint = process.platform === "darwin" ? "Cmd+click to open" : "Ctrl+click to open";
			this.hint.setText(
				`${theme.fg("dim", hyperlink(clickHint, this.linkTarget))} ${theme.fg("dim", "•")} ${suffix}`,
			);
		} else {
			this.hint.setText(suffix);
		}
		this.tui.requestRender();
	}

	async copy(): Promise<void> {
		try {
			await copyToClipboard(this.url);
			this.setHint(theme.fg("success", "Copied URL to clipboard"));
		} catch (error) {
			// Clipboard tools report their own stderr.
			this.setHint(theme.fg("error", sanitizeDisplayLine(error instanceof Error ? error.message : String(error))));
		}
	}
}
