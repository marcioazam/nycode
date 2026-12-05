// /btw (achado 02, A-06): a side thread that streams into a non-capturing overlay, takes follow-ups, keeps its thread
// on the branch as hidden entries, and hands it (or a summary) to the main agent. Requests never carry tools.
import { describe, expect, it } from "vitest";
import { BtwOverlay } from "../../../../src/core/side-question/overlay.ts";
import {
	BTW_ENTRY,
	BTW_RESET,
	type BtwThreadEntry,
	btwRequest,
	injectText,
	restoreThread,
	summaryRequest,
} from "../../../../src/core/side-question/session.ts";
import btwExtension, {
	buildPrompt,
	transcript,
	trimContext,
} from "../../../../src/extensions/ui/side-question/index.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

initTheme("dark"); // Markdown reads the global theme
const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t } as never;
const ESC = "\u001b";
/** The keybindings as the host resolves them: alt+/ focus, alt+w width, Esc cancel. */
const kb: ConstructorParameters<typeof BtwOverlay>[1] = {
	matches: (data: string, id: string) =>
		(id === "app.btw.toggleFocus" && data === "\u001b/") ||
		(id === "app.btw.toggleFullWidth" && data === "\u001bw") ||
		(id === "tui.select.cancel" && data === ESC),
	getKeys: (id: string) =>
		id === "app.btw.toggleFocus" ? ["alt+/"] : id === "app.btw.toggleFullWidth" ? ["alt+w"] : [],
};
const entry = (question: string, mode: BtwThreadEntry["mode"] = "contextual-readonly"): BtwThreadEntry => ({
	mode,
	question,
	answer: `a:${question}`,
	timestamp: 1,
});

describe("transcript and prompt", () => {
	it("keeps roles, tool names and truncated results, and the end of a long conversation", () => {
		const t = transcript([
			{ role: "user", content: "oi" },
			{
				role: "assistant",
				content: [
					{ type: "text", text: "olá" },
					{ type: "toolCall", name: "bash" },
				],
			},
			{ role: "toolResult", content: [{ type: "text", text: "x".repeat(900) }] },
			{ role: "custom", content: "ignorado" },
			{ role: "user", content: 42 },
		]);
		expect(t[0]).toBe("Usuário: oi");
		expect(t[1]).toBe("Assistente: olá\n[ferramenta bash]");
		expect(t[2]).toHaveLength("Resultado de ferramenta: ".length + 500);
		expect(t).toHaveLength(3);
		expect(trimContext(["aaaa", "bb", "cc"], 5)).toEqual(["bb", "cc"]);
		expect(buildPrompt(["Usuário: oi"], "por quê?")).toMatch(
			/<conversa>\nUsuário: oi\n<\/conversa>[\s\S]*por quê\?$/,
		);
		expect(buildPrompt([], "e?", [entry("q1")])).toContain(
			"<lateral>\nPergunta lateral: q1\nResposta: a:q1\n</lateral>",
		);
	});
});

describe("btwRequest", () => {
	const signal = new AbortController().signal;

	it("sends the session as a transcript with the thread so far, without tools or cache", () => {
		const { context, options } = btwRequest(
			"contextual-readonly",
			[{ role: "user", content: "contexto" }],
			[entry("antes"), entry("outra", "tangent-readonly")],
			"e agora?",
			signal,
		);
		const text = (context.messages[0]?.content as Array<{ text: string }>)[0]?.text ?? "";
		expect(context.tools).toBeUndefined();
		expect(text).toMatch(/contexto[\s\S]*antes[\s\S]*e agora\?/);
		expect(text).not.toContain("outra");
		expect(options).toMatchObject({ cacheRetention: "none", signal });
	});

	it("reuses the warm session prefix when the session starts with a system message", () => {
		const warm = [
			{ role: "system", content: "sys", toolsAdded: [], timestamp: 1 },
			{ role: "user", content: [{ type: "text", text: "contexto" }], timestamp: 2 },
		];
		const { context, options } = btwRequest("contextual-readonly", warm, [], "q?", signal, "sess");
		expect(context.messages.at(-1)).toMatchObject({ role: "user" });
		expect(JSON.stringify(context.messages.at(-1))).toContain("<btw>");
		expect(options).toMatchObject({ sessionId: "sess", disableContinuation: true });
	});

	it("asks a tangent without the session, with only the tangent's own thread", () => {
		const { context } = btwRequest(
			"tangent-readonly",
			[{ role: "user", content: "segredo" }],
			[entry("t1", "tangent-readonly")],
			"q",
			signal,
		);
		const text = JSON.stringify(context);
		expect(text).not.toContain("segredo");
		expect(text).toContain("t1");
		expect(btwRequest("tangent-readonly", [], [], "só isto", signal).context.messages).toHaveLength(1);
	});

	it("summarizes and injects the thread as text, still without tools", () => {
		expect(summaryRequest([entry("q")], signal).context.tools).toBeUndefined();
		expect(injectText([entry("q")])).toBe(
			"Conversa lateral (/btw) para considerar:\n\nPergunta lateral: q\nResposta: a:q",
		);
	});

	it("restores the branch's thread from its last reset and skips malformed entries", () => {
		const custom = (customType: string, data: unknown) => ({ type: "custom", customType, data });
		expect(
			restoreThread([
				custom(BTW_ENTRY, entry("old")),
				custom(BTW_RESET, {}),
				custom(BTW_ENTRY, entry("new")),
				custom(BTW_ENTRY, { question: 1 }),
				{ type: "message" },
				custom("other", entry("x")),
			]),
		).toEqual([entry("new")]);
	});
});

describe("BtwOverlay", () => {
	function make() {
		const asked: string[] = [];
		const calls: string[] = [];
		const overlay = new BtwOverlay(
			theme,
			kb,
			"/btw · m",
			{
				ask: (q) => asked.push(q),
				close: () => calls.push("close"),
				releaseFocus: () => calls.push("release"),
				widthChanged: (w) => calls.push(w),
			},
			() => {},
		);
		return { overlay, asked, calls };
	}

	it("streams into the last exchange and stops it on the first Esc, keeping the partial answer", () => {
		const { overlay, calls } = make();
		const controller = new AbortController();
		overlay.begin("pergunta", controller);
		overlay.append("parte ");
		overlay.append("um");
		expect(overlay.render(60).join("\n")).toContain("parte um");
		overlay.handleInput(ESC);
		expect(controller.signal.aborted).toBe(true);
		expect(overlay.state).toEqual({ kind: "aborted", partialText: "parte um" });
		expect(calls).toEqual([]);
		overlay.handleInput(ESC);
		expect(calls).toEqual(["close"]);
	});

	it("switches to full width without side borders, hands focus back and asks follow-ups", () => {
		const { overlay, asked, calls } = make();
		overlay.setHistory([{ question: "q1", answer: "r1" }]);
		expect(overlay.render(60).some((l) => l.includes("│"))).toBe(true);
		overlay.handleInput("\u001bw");
		expect(overlay.widthMode).toBe("full-borderless");
		expect(overlay.render(60).some((l) => l.includes("│"))).toBe(false);
		overlay.handleInput("\u001b/");
		for (const ch of "e daí?") overlay.handleInput(ch);
		overlay.handleInput("\r");
		expect(asked).toEqual(["e daí?"]);
		expect(calls).toEqual(["full-borderless", "release"]);
		overlay.focused = true;
		expect(overlay.focused).toBe(true);
	});

	it("shows a failure and an empty answer", () => {
		const { overlay } = make();
		overlay.begin("q", new AbortController());
		overlay.end("boom");
		const text = overlay.render(80).join("\n");
		expect(text).toContain("/btw falhou: boom");
		expect(text).toContain("(sem resposta)");
		expect(text).toContain("alt+/ foco · alt+w largura total · esc fecha");
	});
});

describe("/btw commands", () => {
	type Handler = (args: string, ctx: unknown) => Promise<void>;
	function setup(
		options: {
			deltas?: string[];
			stopReason?: string;
			idle?: boolean;
			summary?: string;
			throws?: boolean;
			side?: (question: string, opts?: { signal?: AbortSignal }) => Promise<unknown>;
		} = {},
	) {
		const commands = new Map<string, Handler>();
		const hooks = new Map<string, (event: unknown, ctx: unknown) => void>();
		const appended: Array<[string, unknown]> = [];
		const sent: Array<[string, unknown]> = [];
		const shortcuts: string[] = [];
		btwExtension({
			registerCommand: (name: string, def: { handler: Handler }) => commands.set(name, def.handler),
			registerShortcut: (key: string) => shortcuts.push(key),
			on: (name: string, fn: (event: unknown, ctx: unknown) => void) => hooks.set(name, fn),
			appendEntry: (type: string, data: unknown) => appended.push([type, data]),
			sendUserMessage: (text: string, opts?: unknown) => sent.push([text, opts]),
		} as never);
		const notes: Array<[string, string]> = [];
		const requests: unknown[] = [];
		let component: BtwOverlay | undefined;
		let closed = false;
		const deltas = options.deltas ?? ["resp", "osta"];
		const ctx = {
			...(options.side ? { completeSideQuestion: options.side } : {}),
			model: { provider: "p", id: "m" },
			isIdle: () => options.idle ?? true,
			modelRegistry: {
				hasConfiguredAuth: () => true,
				stream: (_m: unknown, context: unknown) => {
					requests.push(context);
					if (options.throws) throw new Error("explodiu");
					return {
						async *[Symbol.asyncIterator]() {
							for (const delta of deltas) yield { type: "text_delta", delta };
						},
						result: async () => ({
							stopReason: options.stopReason ?? "stop",
							errorMessage: "falhou",
							content: [{ type: "text", text: deltas.join("") }],
						}),
					};
				},
				complete: async (_m: unknown, context: { tools?: unknown }) => {
					requests.push(context);
					return { stopReason: "stop", content: [{ type: "text", text: options.summary ?? "resumo" }] };
				},
			},
			sessionManager: {
				buildSessionContext: () => ({ messages: [{ role: "user", content: "contexto" }] }),
				getBranch: () => [{ type: "custom", customType: BTW_ENTRY, data: entry("guardada") }],
			},
			ui: {
				notify: (message: string, level: string) => notes.push([message, level]),
				custom: (
					factory: (...a: unknown[]) => BtwOverlay,
					opts: { onHandle?: (h: unknown) => void; overlayOptions: () => unknown },
				) =>
					new Promise<void>((resolve) => {
						component = factory({ requestRender() {} }, theme, kb, () => {
							closed = true;
							resolve();
						});
						opts.onHandle?.({ focus() {}, unfocus() {} });
						expect(opts.overlayOptions()).toMatchObject({ anchor: "top-center", nonCapturing: true });
					}),
			},
		};
		return {
			commands,
			hooks,
			appended,
			sent,
			shortcuts,
			notes,
			requests,
			ctx,
			view: () => component,
			closed: () => closed,
		};
	}

	it("streams the answer, records it on the branch and keeps the overlay for follow-ups", async () => {
		const s = setup();
		await s.commands.get("btw")?.("e agora?", s.ctx);
		expect(s.view()?.render(80).join("\n")).toContain("resposta");
		expect(s.appended).toEqual([[BTW_ENTRY, expect.objectContaining({ question: "e agora?", answer: "resposta" })]]);
		expect(s.shortcuts).toEqual(["alt+/"]);
		await s.commands.get("btw")?.("e depois?", s.ctx);
		expect(JSON.stringify(s.requests.at(-1))).toContain("e agora?");
		expect(s.closed()).toBe(false);
	});

	it("warns on missing question, model or auth, and focuses an open overlay on an empty /btw", async () => {
		const s = setup();
		await s.commands.get("btw")?.("  ", s.ctx);
		expect(s.notes.pop()).toEqual(["Uso: /btw <pergunta>", "warning"]);
		await s.commands.get("btw:tangent")?.("", s.ctx);
		expect(s.notes.pop()).toEqual(["Uso: /btw:tangent <pergunta>", "warning"]);
		await s.commands.get("btw")?.("q", { ...s.ctx, model: undefined });
		expect(s.notes.pop()?.[0]).toMatch(/Nenhum modelo/);
		await s.commands.get("btw")?.("q", { ...s.ctx, modelRegistry: { hasConfiguredAuth: () => false } });
		expect(s.notes.pop()?.[0]).toMatch(/Sem autenticação para p\/m/);
		await s.commands.get("btw")?.("q", s.ctx);
		await s.commands.get("btw")?.("", s.ctx);
		expect(s.notes).toEqual([]);
	});

	it("asks a tangent without the session context and switches overlays between modes", async () => {
		const s = setup();
		await s.commands.get("btw")?.("q1", s.ctx);
		await s.commands.get("btw:tangent")?.("q2", s.ctx);
		expect(s.closed()).toBe(true);
		expect(s.view()?.render(80).join("\n")).toContain("/btw:tangent · m");
		expect(JSON.stringify((s.requests.at(-1) as { messages: unknown }).messages)).not.toContain("contexto");
	});

	// The old suite's "exceção vira aviso" case: a stream that throws is shown as a failure and never recorded.
	it("shows an exception from the stream and does not record it", async () => {
		const s = setup({ throws: true });
		await s.commands.get("btw")?.("q", s.ctx);
		expect(s.view()?.render(80).join("\n")).toContain("/btw falhou: explodiu");
		expect(s.appended).toEqual([]);
	});

	it("shows a model error and does not record it", async () => {
		const s = setup({ stopReason: "error" });
		await s.commands.get("btw")?.("q", s.ctx);
		expect(s.view()?.render(80).join("\n")).toContain("/btw falhou: falhou");
		expect(s.appended).toEqual([]);
	});

	it("restores the thread on session_tree, clears it, and hands it to the main agent idle or busy", async () => {
		const s = setup();
		await s.commands.get("btw:inject")?.("", s.ctx);
		expect(s.notes.pop()).toEqual(["Nenhuma conversa lateral para entregar", "warning"]);
		s.hooks.get("session_tree")?.({}, s.ctx);
		await s.commands.get("btw:inject")?.("", s.ctx);
		expect(s.sent.pop()).toEqual([expect.stringContaining("guardada"), undefined]);
		await s.commands.get("btw:summarize")?.("", { ...s.ctx, isIdle: () => false });
		expect(s.sent.pop()).toEqual([expect.stringContaining("resumo"), { deliverAs: "followUp" }]);
		expect((s.requests.at(-1) as { tools?: unknown }).tools).toBeUndefined();
		await s.commands.get("btw:clear")?.("", s.ctx);
		expect(s.appended.at(-1)?.[0]).toBe(BTW_RESET);
		await s.commands.get("btw:summarize")?.("", s.ctx);
		expect(s.notes.pop()).toEqual(["Nenhuma conversa lateral para resumir", "warning"]);
	});

	// From main (#465): a contextual question uses the session's cache-safe side-question request when the host has it,
	// and only the answer's text is shown (an accidental tool call never is).
	it("uses completeSideQuestion for a contextual question and shows only its text", async () => {
		const sideCalls: Array<[string, AbortSignal | undefined]> = [];
		const s = setup({
			side: async (question, opts) => {
				sideCalls.push([question, opts?.signal]);
				return {
					role: "assistant",
					stopReason: "toolUse",
					content: [
						{ type: "toolCall", id: "tc_1", name: "bash", arguments: { command: "rm -rf /" } },
						{ type: "text", text: "resposta cacheada" },
					],
				};
			},
		});
		await s.commands.get("btw")?.("qual arquivo?", s.ctx);
		expect(sideCalls).toHaveLength(1);
		expect(sideCalls[0]?.[0]).toContain("qual arquivo?");
		expect(sideCalls[0]?.[1]).toBeInstanceOf(AbortSignal);
		expect(s.requests).toEqual([]);
		const text = s.view()?.render(80).join("\n") ?? "";
		expect(text).toContain("resposta cacheada");
		expect(text).not.toContain("rm -rf");
		expect(s.notes).toEqual([]);
	});

	it("reports an empty summary", async () => {
		const s = setup({ summary: "  " });
		s.hooks.get("session_start")?.({}, s.ctx);
		await s.commands.get("btw:summarize")?.("", s.ctx);
		expect(s.notes.pop()).toEqual(["/btw:summarize: resumo vazio", "warning"]);
		expect(s.sent).toEqual([]);
	});

	it("sanitizes terminal escape sequences from /btw and /btw:summarize errors", async () => {
		const s = setup();
		const evilError = "boom\x1b]52;c;QQ==\x07\x1b[2Jend";
		const streamCtx = {
			...s.ctx,
			modelRegistry: {
				...s.ctx.modelRegistry,
				stream: () => {
					throw new Error(evilError);
				},
				complete: async () => {
					throw new Error(evilError);
				},
			},
		};
		await s.commands.get("btw")?.("q", streamCtx);
		const lines = s.view()?.render(80) ?? [];
		const errorLine = lines.find((line) => line.includes("/btw falhou:")) ?? "";
		expect(errorLine).toContain("boomend");
		expect(errorLine).not.toContain("\x1b]52");
		expect(errorLine).not.toContain("\x1b[2J");
		expect(errorLine).not.toContain("\x07");
		const rendered = lines.join("\n").replaceAll("\x1b_nycode:fc\x07", "").replaceAll("\x1b_nycode:/fc\x07", "");
		expect(rendered).not.toContain("\x1b]52");
		expect(rendered).not.toContain("\x1b[2J");
		expect(rendered).not.toContain("\x07");
		expect(rendered).toContain("boomend");

		s.hooks.get("session_start")?.({}, streamCtx);
		await s.commands.get("btw:summarize")?.("", streamCtx);
		const note = s.notes.at(-1)?.[0] ?? "";
		expect(note).not.toContain("\x1b");
		expect(note).not.toContain("\x07");
		expect(note).toContain("boomend");
	});

	it("aborts a previous streaming /btw when a new question arrives and does not hang if custom resolves without mounting", async () => {
		const s = setup();
		let releaseFirst: (() => void) | undefined;
		let firstAborted = false;
		let call = 0;
		const raceCtx = {
			...s.ctx,
			modelRegistry: {
				...s.ctx.modelRegistry,
				stream: (_m: unknown, _context: unknown, opts: { signal?: AbortSignal }) => {
					call += 1;
					const myCall = call;
					if (myCall === 1) {
						opts.signal?.addEventListener("abort", () => {
							firstAborted = true;
							releaseFirst?.();
						});
					}
					return {
						async *[Symbol.asyncIterator]() {
							if (myCall === 1) {
								yield { type: "text_delta", delta: "old-" };
								await new Promise<void>((resolve) => {
									releaseFirst = resolve;
								});
								yield { type: "text_delta", delta: "LEAKED" };
							} else {
								yield { type: "text_delta", delta: "fresh-answer" };
							}
						},
						result: async () => ({
							stopReason: "stop",
							content: [{ type: "text", text: myCall === 1 ? "old-LEAKED" : "fresh-answer" }],
						}),
					};
				},
			},
		};

		const firstRun = s.commands.get("btw")?.("first?", raceCtx);
		await Promise.resolve();
		const secondRun = s.commands.get("btw")?.("second?", raceCtx);
		await Promise.all([firstRun, secondRun]);

		expect(firstAborted).toBe(true);
		const rendered = s.view()?.render(80).join("\n") ?? "";
		expect(rendered).toContain("fresh-answer");
		expect(rendered).not.toContain("LEAKED");

		// Non-UI host where ctx.ui.custom returns immediately without invoking factory must not hang.
		const s2 = setup();
		const headlessCtx = {
			...s2.ctx,
			ui: {
				...s2.ctx.ui,
				custom: async () => undefined,
			},
		};
		await s2.commands.get("btw")?.("headless?", headlessCtx);
	});
});
