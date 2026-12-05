// The /btw overlay: the thread with the answer streaming in, a one-line composer for the next question, Esc in two
// stages (first stops a streaming answer and keeps what arrived, then closes), focus handed back to the editor and a
// full-width view without side borders, so a terminal drag copies only the text. Keys come from the keybindings.
import { Input, type KeybindingsManager, Markdown, truncateToWidth, visibleWidth } from "@nycode/tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { getMarkdownTheme } from "../../modes/interactive/theme/theme.ts";

/** Framed (side borders) or full width without them. */
export type BtwWidthMode = "framed" | "full-borderless";

/** The turn being answered. */
export type BtwTurnState =
	| { readonly kind: "idle" }
	| { readonly kind: "streaming"; readonly controller: AbortController; readonly partialText: string }
	| { readonly kind: "aborted"; readonly partialText: string };

/** What the overlay asks its owner to do. */
export interface BtwOverlayActions {
	ask(question: string): void;
	close(): void;
	releaseFocus(): void;
	widthChanged(mode: BtwWidthMode): void;
}

/** A shown exchange: the question and its answer so far. */
interface Shown {
	question: string;
	answer: string;
}

const KEYS = ["app.btw.toggleFocus", "app.btw.toggleFullWidth"] as const;

export class BtwOverlay {
	private readonly theme: Theme;
	private readonly kb: Pick<KeybindingsManager, "matches" | "getKeys">;
	private readonly actions: BtwOverlayActions;
	private readonly input = new Input();
	private readonly title: string;
	private shown: Shown[] = [];
	private turn: BtwTurnState = { kind: "idle" };
	private width: BtwWidthMode = "framed";
	private error: string | undefined;
	private readonly requestRender: () => void;

	constructor(
		theme: Theme,
		kb: Pick<KeybindingsManager, "matches" | "getKeys">,
		title: string,
		actions: BtwOverlayActions,
		requestRender: () => void,
	) {
		this.theme = theme;
		this.kb = kb;
		this.title = title;
		this.actions = actions;
		this.requestRender = requestRender;
		this.input.onSubmit = (value) => {
			const question = value.trim();
			if (!question || this.turn.kind === "streaming") return;
			this.input.setValue("");
			this.actions.ask(question);
		};
	}

	/** Focus reaches the composer, which shows the cursor only while the overlay has it. */
	get focused(): boolean {
		return this.input.focused;
	}

	set focused(value: boolean) {
		this.input.focused = value;
	}

	get widthMode(): BtwWidthMode {
		return this.width;
	}

	get state(): BtwTurnState {
		return this.turn;
	}

	/** Earlier exchanges of the thread, shown above the new one. */
	setHistory(history: readonly Shown[]): void {
		this.shown = history.map((e) => ({ ...e }));
		this.requestRender();
	}

	/** A question starts streaming; `controller` aborts it. */
	begin(question: string, controller: AbortController): void {
		if (this.turn.kind === "streaming") {
			this.turn.controller.abort();
		}
		this.error = undefined;
		this.shown.push({ question, answer: "" });
		this.turn = { kind: "streaming", controller, partialText: "" };
		this.requestRender();
	}

	/** Text arrived for the answer streaming now. */
	append(delta: string): void {
		const current = this.shown.at(-1);
		if (this.turn.kind !== "streaming" || !current) return;
		current.answer += delta;
		this.turn = { ...this.turn, partialText: current.answer };
		this.requestRender();
	}

	/** The answer ended (or failed with `error`); the composer takes the next question. */
	end(error?: string): void {
		if (this.turn.kind === "streaming") this.turn = { kind: "idle" };
		this.error = error;
		this.requestRender();
	}

	/** Keys: focus and width toggles, Esc in two stages, the composer for the rest. */
	handleInput(data: string): void {
		if (this.kb.matches(data, "app.btw.toggleFullWidth")) {
			this.width = this.width === "framed" ? "full-borderless" : "framed";
			this.actions.widthChanged(this.width);
			this.requestRender();
			return;
		}
		if (this.kb.matches(data, "app.btw.toggleFocus")) {
			this.actions.releaseFocus();
			return;
		}
		if (this.kb.matches(data, "tui.select.cancel")) {
			if (this.turn.kind === "streaming") {
				this.turn.controller.abort();
				this.turn = { kind: "aborted", partialText: this.turn.partialText };
				this.requestRender();
				return;
			}
			this.actions.close();
			return;
		}
		this.input.handleInput(data);
		this.requestRender();
	}

	render(width: number): string[] {
		const framed = this.width === "framed";
		const inner = Math.max(10, framed ? width - 4 : width);
		const body: string[] = [];
		for (const [idx, { question, answer }] of this.shown.entries()) {
			body.push(this.theme.fg("accent", this.theme.bold(truncateToWidth(`› ${question}`, inner))));
			const isActiveStreaming = this.turn.kind === "streaming" && idx === this.shown.length - 1;
			const text = answer || (isActiveStreaming ? "…" : "(sem resposta)");
			body.push(...new Markdown(text, 0, 0, getMarkdownTheme()).render(inner), "");
		}
		if (this.turn.kind === "aborted")
			body.push(this.theme.fg("warning", truncateToWidth("Interrompido; Esc fecha.", inner)));
		if (this.error) body.push(this.theme.fg("error", truncateToWidth(`/btw falhou: ${this.error}`, inner)));
		body.push(...this.input.render(inner));
		body.push(this.theme.fg("dim", truncateToWidth(this.hints(), inner)));
		const title = this.theme.fg("accent", this.theme.bold(truncateToWidth(this.title, inner)));
		if (!framed) return [title, ...body];
		const side = this.theme.fg("accent", "│");
		const pad = (line: string) => `${side} ${line}${" ".repeat(Math.max(0, inner - visibleWidth(line)))} ${side}`;
		const rule = (l: string, r: string) => this.theme.fg("accent", `${l}${"─".repeat(Math.max(0, width - 2))}${r}`);
		return [rule("╭", "╮"), pad(title), ...body.map(pad), rule("╰", "╯")];
	}

	invalidate(): void {}

	private hints(): string {
		const key = (id: (typeof KEYS)[number]) => this.kb.getKeys(id).join("/") || "—";
		const esc = this.turn.kind === "streaming" ? "esc interrompe" : "esc fecha";
		return `⏎ pergunta de novo · ${key("app.btw.toggleFocus")} foco · ${key("app.btw.toggleFullWidth")} largura total · ${esc}`;
	}
}
