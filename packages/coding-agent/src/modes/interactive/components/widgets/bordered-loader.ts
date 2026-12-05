import { CancellableLoader, Container, Loader, Spacer, Text, type TUI } from "@nycode/tui";
import type { Theme } from "../../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint } from "./keybinding-hints.ts";

/** The spinner: a cancellable one aborts its signal on the cancel key; a plain one has a signal that never aborts. */
type Spinner =
	| { kind: "cancellable"; loader: CancellableLoader }
	| { kind: "plain"; loader: Loader; signalController: AbortController };

/** Loader wrapped with borders for extension UI */
export class BorderedLoader extends Container {
	private spinner: Spinner;

	constructor(tui: TUI, theme: Theme, message: string, options?: { cancellable?: boolean }) {
		super();
		const cancellable = options?.cancellable ?? true;
		const borderColor = (s: string) => theme.fg("border", s);
		this.addChild(new DynamicBorder(borderColor));
		const spinnerColor = (s: string) => theme.fg("accent", s);
		const messageColor = (s: string) => theme.fg("muted", s);
		this.spinner = cancellable
			? { kind: "cancellable", loader: new CancellableLoader(tui, spinnerColor, messageColor, message) }
			: {
					kind: "plain",
					loader: new Loader(tui, spinnerColor, messageColor, message),
					signalController: new AbortController(),
				};
		this.addChild(this.spinner.loader);
		if (cancellable) {
			this.addChild(new Spacer(1));
			this.addChild(new Text(keyHint("tui.select.cancel", "cancel"), 1, 0));
		}
		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder(borderColor));
	}

	get signal(): AbortSignal {
		return this.spinner.kind === "cancellable" ? this.spinner.loader.signal : this.spinner.signalController.signal;
	}

	set onAbort(fn: (() => void) | undefined) {
		if (this.spinner.kind !== "cancellable") return;
		if (fn === undefined) delete this.spinner.loader.onAbort;
		else this.spinner.loader.onAbort = fn;
	}

	handleInput(data: string): void {
		if (this.spinner.kind === "cancellable") this.spinner.loader.handleInput(data);
	}

	dispose(): void {
		this.spinner.loader.stop();
	}
}
