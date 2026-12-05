/**
 * /btw <pergunta>: pergunta lateral como no Claude Code, agora uma conversa: a resposta chega em streaming num overlay
 * que não prende o teclado, aceita perguntas de seguimento, e a thread fica no ramo como entradas ocultas (nunca vão ao
 * modelo principal). /btw:tangent pergunta sem o contexto da sessão; /btw:clear zera a thread; /btw:inject e
 * /btw:summarize entregam a thread (ou um resumo dela) ao agente principal. Nada aqui tem ferramentas.
 * Comandos de extensão rodam na hora, mesmo durante o streaming (agent-session.js prompt()).
 */

import type { OverlayHandle } from "@nycode/tui";
import { getAgentDir } from "../../../config.ts";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "../../../core/extensions/types.ts";
import { KeybindingsManager } from "../../../core/keybindings/keybindings.ts";
import { BtwOverlay } from "../../../core/side-question/overlay.ts";
import {
	BTW_ENTRY,
	BTW_RESET,
	type BtwHandoffAction,
	type BtwMode,
	type BtwThreadEntry,
	btwRequest,
	buildWarmBtwPrompt,
	injectText,
	restoreThread,
	summaryRequest,
} from "../../../core/side-question/session.ts";
import { sanitizeInline } from "../../../core/tools/renderers/format.ts";

export {
	buildPrompt,
	buildWarmBtwPrompt,
	MAX_CONTEXT_CHARS,
	transcript,
	trimContext,
} from "../../../core/side-question/session.ts";

interface Msg {
	role?: string;
	content?: unknown;
}

/** The open overlay and its handle; undefined while none is shown. */
interface Open {
	overlay: BtwOverlay;
	handle: OverlayHandle | undefined;
	close: () => void;
	mode: BtwMode;
}

export default function (nycode: ExtensionAPI): void {
	let thread: BtwThreadEntry[] = [];
	let open: Open | undefined;

	const reload = (ctx: ExtensionContext) => {
		thread = restoreThread(ctx.sessionManager.getBranch());
		open?.close();
	};
	nycode.on("session_start", (_event, ctx) => reload(ctx));
	nycode.on("session_tree", (_event, ctx) => reload(ctx));
	nycode.on("session_shutdown", () => open?.close());

	/** Asks `question` in the open overlay, streaming the answer in, and records the exchange on the branch. */
	async function ask(ctx: ExtensionCommandContext, mode: BtwMode, question: string): Promise<void> {
		const model = ctx.model;
		const view = open;
		if (!model || !view) return;
		if (view.overlay.state.kind === "streaming") view.overlay.state.controller.abort();
		const controller = new AbortController();
		view.overlay.begin(question, controller);
		// ctx.sessionManager is typed ReadonlySessionManager, without buildSessionContext(); at runtime it is the SessionManager.
		const sm = ctx.sessionManager as unknown as {
			buildSessionContext(): { messages: Msg[] };
			getSessionId?: () => string;
		};
		const { context, options } = btwRequest(
			mode,
			mode === "tangent-readonly" ? [] : sm.buildSessionContext().messages,
			thread,
			question,
			controller.signal,
			sm.getSessionId?.(),
		);
		try {
			// Contextual questions go through the session's own side-question request when the host offers it: the exact
			// cached prefix (system prompt, tools, thinking), no history change. It does not stream, so the answer lands
			// whole; tangents and hosts without it stream.
			const completeSideQuestion = mode === "contextual-readonly" ? ctx.completeSideQuestion : undefined;
			let result: Awaited<ReturnType<typeof ctx.modelRegistry.complete>>;
			if (completeSideQuestion) {
				result = await completeSideQuestion(
					buildWarmBtwPrompt(
						question,
						thread.filter((e) => e.mode === mode),
					),
					{
						signal: controller.signal,
					},
				);
				if (!controller.signal.aborted && open === view) view.overlay.append(textOf(result.content));
			} else {
				const stream = ctx.modelRegistry.stream(model, context, options);
				for await (const event of stream) {
					if (controller.signal.aborted || open !== view) break;
					if (event.type === "text_delta") view.overlay.append(event.delta);
				}
				result = await stream.result();
				if (result.usage) nycode.appendUsage?.("btw", model.provider, model.id, result.usage);
			}
			const isStale = open !== view || (controller.signal.aborted && view.overlay.state.kind === "streaming");
			if (isStale) return;
			const answer = view.overlay.state.kind === "aborted" ? view.overlay.state.partialText : textOf(result.content);
			if (result.stopReason === "error" && !controller.signal.aborted) {
				view.overlay.end(sanitizeInline(result.errorMessage ?? "erro do modelo"));
				return;
			}
			view.overlay.end();
			if (answer.trim()) record({ mode, question, answer: answer.trim(), timestamp: Date.now() });
		} catch (error) {
			if (open !== view || (controller.signal.aborted && view.overlay.state.kind === "streaming")) return;
			view.overlay.end(
				controller.signal.aborted
					? undefined
					: sanitizeInline(error instanceof Error ? error.message : String(error)),
			);
		}
	}

	function record(entry: BtwThreadEntry): void {
		thread.push(entry);
		nycode.appendEntry(BTW_ENTRY, entry);
	}

	/** Opens the overlay (or focuses the one open) and asks the first question. */
	async function start(args: string, ctx: ExtensionCommandContext, mode: BtwMode): Promise<void> {
		const question = args.trim();
		if (!question) {
			if (open?.handle) return open.handle.focus();
			return ctx.ui.notify(
				mode === "tangent-readonly" ? "Uso: /btw:tangent <pergunta>" : "Uso: /btw <pergunta>",
				"warning",
			);
		}
		const model = ctx.model;
		if (!model) return ctx.ui.notify("Nenhum modelo selecionado", "warning");
		if (!ctx.modelRegistry.hasConfiguredAuth(model))
			return ctx.ui.notify(`Sem autenticação para ${model.provider}/${model.id}`, "warning");
		if (open && open.mode !== mode) open.close();
		if (!open) await show(ctx, mode, model.id);
		await ask(ctx, mode, question);
	}

	/** Shows the overlay; resolves once it exists (the host may build it after `custom` returns). */
	function show(ctx: ExtensionCommandContext, mode: BtwMode, modelId: string): Promise<void> {
		const title = `/btw${mode === "tangent-readonly" ? ":tangent" : ""} · ${sanitizeInline(modelId)}`;
		let fullWidth = false;
		let ready: () => void = () => {};
		const shown = new Promise<void>((resolve) => {
			ready = resolve;
		});
		void Promise.resolve(
			ctx.ui.custom<void>(
				(tui, theme, kb, done) => {
					const view: Open = {
						handle: undefined,
						mode,
						close: () => {
							if (open !== view) return;
							if (view.overlay.state.kind === "streaming") view.overlay.state.controller.abort();
							open = undefined;
							done();
						},
						overlay: new BtwOverlay(
							theme,
							kb,
							title,
							{
								ask: (question) => void ask(ctx, mode, question),
								close: () => view.close(),
								releaseFocus: () => view.handle?.unfocus(),
								widthChanged: (width) => {
									fullWidth = width === "full-borderless";
								},
							},
							() => tui.requestRender(),
						),
					};
					view.overlay.setHistory(thread.filter((e) => e.mode === mode));
					open = view;
					ready();
					return view.overlay;
				},
				{
					overlay: true,
					overlayOptions: () => ({ anchor: "top-center", width: fullWidth ? "100%" : "80%", nonCapturing: true }),
					onHandle: (handle) => {
						if (open) open.handle = handle;
						handle.focus();
					},
				},
			),
		).finally(() => ready());
		return shown;
	}

	nycode.registerCommand("btw", {
		description: "Pergunta lateral sobre a conversa, em streaming, sem ferramentas <pergunta>",
		handler: (args, ctx) => start(args, ctx, "contextual-readonly"),
	});
	nycode.registerCommand("btw:tangent", {
		description: "Pergunta lateral sem o contexto da sessão <pergunta>",
		handler: (args, ctx) => start(args, ctx, "tangent-readonly"),
	});
	nycode.registerCommand("btw:clear", {
		description: "Apaga a conversa lateral deste ramo",
		handler: async (_args, ctx) => {
			thread = [];
			nycode.appendEntry(BTW_RESET, { timestamp: Date.now() });
			open?.close();
			ctx.ui.notify("Conversa lateral apagada", "info");
		},
	});
	nycode.registerCommand("btw:inject", {
		description: "Entrega a conversa lateral ao agente principal",
		handler: async (_args, ctx) => {
			if (thread.length === 0) return ctx.ui.notify("Nenhuma conversa lateral para entregar", "warning");
			deliver(ctx, { kind: "inject", transcript: injectText(thread) });
		},
	});
	nycode.registerCommand("btw:summarize", {
		description: "Resume a conversa lateral e entrega o resumo ao agente principal",
		handler: async (_args, ctx) => {
			const model = ctx.model;
			if (thread.length === 0) return ctx.ui.notify("Nenhuma conversa lateral para resumir", "warning");
			if (!model) return ctx.ui.notify("Nenhum modelo selecionado", "warning");
			const { context, options } = summaryRequest(thread, new AbortController().signal);
			try {
				const result = await ctx.modelRegistry.complete(model, context, options);
				if (result.usage) nycode.appendUsage?.("btw", model.provider, model.id, result.usage);
				if (result.stopReason === "error") throw new Error(result.errorMessage ?? "erro do modelo");
				const summary = textOf(result.content).trim();
				if (!summary) return ctx.ui.notify("/btw:summarize: resumo vazio", "warning");
				deliver(ctx, { kind: "summarize", summary: `Resumo da conversa lateral (/btw):\n\n${summary}` });
			} catch (error) {
				ctx.ui.notify(
					`/btw:summarize falhou: ${sanitizeInline(error instanceof Error ? error.message : String(error))}`,
					"error",
				);
			}
		},
	});

	/** Hands text to the main agent: now when it is idle, after the current run when it is busy. */
	function deliver(ctx: ExtensionCommandContext, action: BtwHandoffAction): void {
		const text = action.kind === "inject" ? action.transcript : action.summary;
		if (ctx.isIdle()) nycode.sendUserMessage(text);
		else nycode.sendUserMessage(text, { deliverAs: "followUp" });
		ctx.ui.notify(
			action.kind === "inject" ? "Conversa lateral entregue ao agente" : "Resumo entregue ao agente",
			"info",
		);
	}

	// Focus moves to the open overlay from the editor with app.btw.toggleFocus, as configured in keybindings.json.
	for (const key of KeybindingsManager.create(getAgentDir()).getKeys("app.btw.toggleFocus")) {
		nycode.registerShortcut(key, {
			description: "Foco no /btw aberto",
			keybinding: "app.btw.toggleFocus",
			handler: () => open?.handle?.focus(),
		});
	}
}

const textOf = (content: ReadonlyArray<{ type: string; text?: string }>): string =>
	content
		.map((c) => (c.type === "text" ? (c.text ?? "") : ""))
		.join("")
		.trim();
