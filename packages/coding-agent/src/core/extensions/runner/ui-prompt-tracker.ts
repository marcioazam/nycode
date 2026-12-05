import type { ExtensionUIContext, UIPromptKind } from "../types.ts";
import type { UIPromptEvent } from "./dispatch/event-types.ts";

/**
 * Wraps a UI so each outermost dialog emits `ui_prompt_start` / `ui_prompt_end` (nested dialogs do not), and tells the
 * `tool_call` watchdog whether a dialog is open.
 */
export class UIPromptTracker {
	readonly #emit: (event: UIPromptEvent) => void;
	#depth = 0;
	#active: { kind: UIPromptKind; title?: string | undefined } | undefined;

	constructor(emit: (event: UIPromptEvent) => void) {
		this.#emit = emit;
	}

	get isOpen(): boolean {
		return this.#depth > 0;
	}

	wrap(ui: ExtensionUIContext): ExtensionUIContext {
		return {
			...ui,
			select: (title, options, opts) => this.#run("select", title, () => ui.select(title, options, opts)),
			confirm: (title, message, opts) => this.#run("confirm", title, () => ui.confirm(title, message, opts)),
			input: (title, placeholder, opts) => this.#run("input", title, () => ui.input(title, placeholder, opts)),
			editor: (title, prefill) => this.#run("editor", title, () => ui.editor(title, prefill)),
			custom: (factory, options) => this.#run("custom", undefined, () => ui.custom(factory, options)),
		};
	}

	#run<T>(kind: UIPromptKind, title: string | undefined, run: () => Promise<T>): Promise<T> {
		const outerPrompt = this.#depth++ === 0;
		if (outerPrompt) {
			this.#active = { kind, title };
			this.#emitLater({ type: "ui_prompt_start", reason: "ui_prompt", kind, ...(title ? { title } : {}) });
		}

		const finish = () => {
			if (--this.#depth > 0) return;
			this.#depth = 0;

			const prompt = this.#active ?? { kind, title };
			this.#active = undefined;
			this.#emitLater({
				type: "ui_prompt_end",
				reason: "ui_prompt",
				kind: prompt.kind,
				...(prompt.title ? { title: prompt.title } : {}),
			});
		};

		try {
			return run().finally(finish);
		} catch (err) {
			finish();
			throw err;
		}
	}

	#emitLater(event: UIPromptEvent): void {
		queueMicrotask(() => this.#emit(event));
	}
}
