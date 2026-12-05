// K19: ui-controls runtime (/focus, /color) against structural fakes and the real core components.
import assert from "node:assert/strict";
import { Spacer } from "@nycode/tui";
import { test } from "vitest";
import { ThemedText } from "../../../../src/modes/interactive/components/widgets/themed-text.ts";
import { InteractiveMode } from "../../../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";
import {
	type ChatChild,
	classify,
	focusLines,
	summarize,
} from "../../../../src/modes/interactive/ui-controls/focus.ts";
import {
	COLORS,
	type ControlsHost,
	createControls,
	installUiControls,
	KEY,
} from "../../../../src/modes/interactive/ui-controls/index.ts";

// updateEditorBorderColor reads the theme: initialize it here so the file also passes alone.
initTheme("dark");

const lines = (text: string) => (w: number) => text.split("\n").map((l) => l.slice(0, w));
const user = (text: string) => ({ text, markdownTransformers: [], render: lines(text) });
const assistant = (text: string) => ({ lastMessage: { content: [] }, hasToolCalls: false, render: lines(text) });
const tool = (toolName: string, extra: Record<string, unknown> = {}) => ({
	toolName,
	toolCallId: `${toolName}-1`,
	args: {},
	render: lines(`[${toolName} cru]`),
	...extra,
});
const spacer = () => ({ lines: 1, setLines() {}, render: () => [""] }); // shape of the tui Spacer
const strip = (a: string[]) => a.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
const custom = (customType = "plan-gate", content = "aviso") => ({
	customRenderer: undefined,
	message: { role: "custom", customType, content, display: true },
	render: lines("[ext cru]"),
});
// texto real de backgroundCompletionText (subagent registry text)
const bgText = (state: string) => `Background subagent run r1 (swarm-worker) ${state} after 3 turns.\n\nsaída`;
const bg = (state: string) => custom("subagent-background", bgText(state));
const bash = () => ({ command: "ls", setComplete() {}, render: lines("[bash cru]") });

type EditorLike = NonNullable<ControlsHost["editor"]>;
type Mode = "regular" | "fullscreen";
interface FakeContainer {
	children: ChatChild[];
	render(width?: number): string[];
}
interface FakeEditor extends EditorLike {
	render(width?: number): string[];
}
interface FakeHost extends ControlsHost {
	ui: { mode: Mode; requestRender(): void };
	chatContainer: FakeContainer;
	editorContainer: FakeContainer;
	editor: FakeEditor;
	defaultEditor: EditorLike;
	isBashMode: boolean;
	renders: number;
	errors: string[];
	overlay: boolean;
	updateEditorBorderColor(): void;
}

/** `?.` because the controls may leave the editor without a border colour. */
const paint = (e: EditorLike, s: string) => e.borderColor?.(s);

function mkHost({ mode = "fullscreen", children = [] }: { mode?: Mode; children?: ChatChild[] } = {}): FakeHost {
	const chatContainer: FakeContainer = {
		children,
		render() {
			return this.children.flatMap((c) => c.render(40));
		},
	};
	const editor: FakeEditor = {
		render() {
			return [paint(this, "─") ?? "─"];
		},
	};
	const host: FakeHost = {
		ui: {
			mode,
			requestRender() {
				host.renders++;
			},
		},
		renders: 0,
		chatContainer,
		editorContainer: {
			children: [],
			render(w) {
				return host.editor.render(w);
			},
		},
		editor,
		defaultEditor: {},
		isBashMode: false,
		errors: [],
		overlay: false,
		showError: (m) => host.errors.push(m),
		// espelha updateEditorBorderColor do core: atribui a cor nativa do nível/bash
		updateEditorBorderColor() {
			host.editor.borderColor = host.isBashMode ? (s) => `<bash>${s}` : (s) => `<think>${s}`;
		},
	};
	return host;
}

test("classify distingue componentes pela estrutura", () => {
	assert.deepEqual([user("a"), assistant("b"), tool("edit"), bash(), custom(), spacer()].map(classify), [
		"user",
		"assistant",
		"tool",
		"bash",
		"custom",
		"other",
	]);
	assert.equal(classify(bg("completed")), "bg-notice");
});

test("summarize conta ferramentas, diff de edit, subagentes e notificações dos dados reais", () => {
	const edit = tool("edit", { result: { details: { diff: "--- a\n+++ b\n+1 x\n+2 y\n-3 z\n 4 ctx" } } });
	const subs = tool("subagent", { args: { tasks: [{}, {}, {}] } });
	const one = tool("Agent");
	const bgBlocks = {
		...bg("completed"),
		message: { customType: "subagent-background", content: [{ type: "text", text: bgText("completed") }] },
	};
	assert.equal(
		summarize([edit, subs, one, bash(), bg("completed"), bgBlocks]),
		"⏺ 4 ferramentas · edições +2 −1 · 4 subagentes · 2 notificações em segundo plano concluídas",
	);
	assert.equal(summarize([tool("read")]), "⏺ 1 ferramenta");
	assert.equal(summarize([edit].map((e) => ({ ...e, result: { details: { diff: 42 } } }))), "⏺ 1 ferramenta");
	assert.equal(summarize([spacer(), assistant("x")]), "");
});

test("summarize não chama de concluída a falha, o erro ou a mensagem de outra extensão", () => {
	assert.equal(summarize([bg("failed")]), "⏺ 1 erro");
	assert.equal(
		summarize([bg("completed"), bg("failed"), bg("cancelled")]),
		"⏺ 1 notificação em segundo plano concluída · 2 erros",
	);
	assert.equal(summarize([custom("subagent-background", "texto fora do formato")]), "⏺ 1 erro");
	assert.equal(summarize([custom(), custom("claude-stop-hook", "x")]), "⏺ 2 mensagens de extensão ocultas");
	assert.equal(
		summarize([tool("bash", { result: { isError: true } }), tool("read", { result: { isError: false } })]),
		"⏺ 2 ferramentas · 1 erro",
	);
});

test("setTuiMode usa o switchTuiMode do core, valida e não finge sucesso", () => {
	const host = mkHost({ children: [user("p"), assistant("fim")] });
	const calls: Mode[] = [];
	host.switchTuiMode = (m) => {
		calls.push(m);
		if (host.overlay) return false;
		host.ui.mode = m;
		return true;
	};
	const c = createControls(host);
	c.setFocus(true);
	host.overlay = true;
	assert.throws(() => c.setTuiMode("regular"), /recusou/);
	assert.equal(c.mode(), "fullscreen");
	assert.equal(c.isFocus(), true);
	host.overlay = false;
	c.setTuiMode("regular");
	assert.equal(c.mode(), "regular");
	assert.equal(c.isFocus(), false);
	assert.deepEqual(host.chatContainer.render().length, 2); // nativo em regular
	assert.throws(() => c.setFocus(true), /fullscreen/);
	c.setTuiMode("fullscreen");
	assert.equal(c.isFocus(), false); // sem estado oculto: foco não volta sozinho
	assert.deepEqual(calls, ["regular", "regular", "fullscreen"]);
	assert.throws(() => createControls(mkHost()).setTuiMode("regular"), /switchTuiMode/);
});

test("focusLines mostra só o último prompt, uma linha de resumo e a resposta final", () => {
	const kids = [
		user("antigo"),
		assistant("resposta antiga"),
		spacer(),
		user("novo prompt"),
		assistant("narração intermediária"),
		tool("read"),
		tool("edit"),
		spacer(),
		assistant("resposta final"),
	];
	const out = focusLines(kids, 80);
	assert.deepEqual(
		out?.map((l) => l.replace(/\x1b\[[0-9;]*m/g, "")),
		["novo prompt", "", "⏺ 2 ferramentas", "", "resposta final"],
	);
	assert.equal(focusLines([assistant("x")], 80), null);
	assert.deepEqual(focusLines([user("só prompt")], 80), ["só prompt"]);
});

test("setFocus filtra só o render, não os filhos reais; off e reset restauram o descritor", () => {
	const kids = [user("p"), tool("read"), assistant("fim")];
	const host = mkHost({ children: kids });
	const before = Object.getOwnPropertyDescriptor(host.chatContainer, "render");
	const c = createControls(host);
	c.setFocus(true);
	assert.equal(c.isFocus(), true);
	assert.equal(host.chatContainer.render().length, 5);
	assert.equal(host.chatContainer.children, kids);
	assert.equal(kids.length, 3);
	c.setFocus(false);
	assert.deepEqual(host.chatContainer.render(), ["p", "[read cru]", "fim"]);
	c.setFocus(true);
	c.reset();
	assert.equal(Object.getOwnPropertyDescriptor(host.chatContainer, "render")?.value, before?.value);
	assert.equal(c.isFocus(), false);
});

// /reload sem salto (2026-11-24): a /color embrulha o editorContainer no session_start; o /reload embrulha por cima para
// mostrar `recarregando`; o session_shutdown da sessão velha chamava reset(), que devolvia o descritor antigo e jogava fora a
// camada do /reload. O editor reaparecia sozinho ~1 s antes do resto da tela, que depois o empurrava para cima.
test("reset não desfaz um embrulho que outro pôs por cima do nosso; o nosso fica e não embrulha de novo", () => {
	const host = mkHost();
	const c = createControls(host);
	c.setPromptColor("red");
	const ours = host.editorContainer.render;
	const reloadLayer = function (this: FakeContainer, w?: number) {
		return ["recarregando", ...ours.call(this, w)];
	};
	host.editorContainer.render = reloadLayer;
	c.reset();
	assert.equal(host.editorContainer.render, reloadLayer, "a camada de cima sobrevive ao reset");
	c.setPromptColor("red");
	assert.equal(host.editorContainer.render, reloadLayer, "não empilha outro embrulho");
	assert.equal(host.editorContainer.render(40).at(0), "recarregando");
});

test("foco acompanha streaming: filhos novos entram no próximo render", () => {
	const host = mkHost({ children: [user("p"), assistant("parcial")] });
	const c = createControls(host);
	c.setFocus(true);
	host.chatContainer.children.push(tool("bash"), assistant("parcial mais longo"));
	assert.deepEqual(
		host.chatContainer.render(40).map((l: string) => l.replace(/\x1b\[[0-9;]*m/g, "")),
		["p", "", "⏺ 1 ferramenta", "", "parcial mais longo"],
	);
});

test("modo regular, valor não booleano e exceção do filtro: erro explícito e render nativo", () => {
	const regular = mkHost({ mode: "regular" });
	const rc = createControls(regular);
	assert.throws(() => rc.setFocus(true), /fullscreen/);
	rc.setFocus(false);

	const bad = tool("edit");
	Object.defineProperty(bad, "result", {
		get() {
			throw new Error("resultado ilegível");
		},
	});
	const broken = mkHost({ children: [user("p"), bad, assistant("a")] });
	const c = createControls(broken);
	c.setFocus(true);
	assert.deepEqual(broken.chatContainer.render(), ["p", "[edit cru]", "a"]); // render nativo, chat não quebra
	assert.equal(c.isFocus(), false);
	assert.match(broken.errors.at(0) ?? "", /Modo foco desligado: resultado ilegível/);
});

test("cor: validação, uso por accessor, efeito bash preservado, default restaura o nativo", () => {
	const host = mkHost();
	const c = createControls(host);
	host.updateEditorBorderColor();
	assert.equal(host.editor.render().at(0), "<think>─");
	assert.throws(() => Reflect.apply(c.setPromptColor, c, ["magenta"]), TypeError);
	assert.throws(() => Reflect.apply(c.setPromptColor, c, ["\x1b[31m"]), TypeError);
	c.setPromptColor("cyan");
	assert.equal(c.getPromptColor(), "cyan");
	assert.equal(host.editorContainer.render().at(0), `\x1b[38;5;${COLORS.cyan}m─\x1b[39m`);
	assert.equal(paint(host.editor, "x"), `\x1b[38;5;${COLORS.cyan}mx\x1b[39m`);
	host.isBashMode = true;
	host.updateEditorBorderColor(); // core escreve a cor de bash como nativa
	assert.equal(paint(host.editor, "x"), "<bash>x");
	host.isBashMode = false;
	assert.equal(paint(host.editor, "x"), `\x1b[38;5;${COLORS.cyan}mx\x1b[39m`);
	host.updateEditorBorderColor(); // nível de raciocínio muda: override continua
	assert.equal(paint(host.editor, "x")?.includes("38;5;80"), true);
	c.setPromptColor("default");
	assert.equal(paint(host.editor, "x"), "<think>x");
});

test("cor sobrevive à troca de editor e a cópia do core não vira valor nativo", () => {
	const host = mkHost();
	const c = createControls(host);
	host.updateEditorBorderColor();
	c.setPromptColor("red");
	host.defaultEditor.borderColor = host.editor.borderColor; // estado antes da troca: ambos com accessor
	const replacement: FakeEditor = {
		render() {
			return [paint(this, "─") ?? ""];
		},
	};
	replacement.borderColor = host.defaultEditor.borderColor; // core copia defaultEditor.borderColor
	host.editor = replacement;
	host.chatContainer.render();
	host.editorContainer.render(); // reconcile no render do container
	assert.equal(paint(replacement, "y"), `\x1b[38;5;${COLORS.red}my\x1b[39m`);
	c.setPromptColor("default");
	assert.equal(paint(replacement, "y"), "<think>y"); // a cópia da cor escolhida não ficou como nativa
});

test("reset devolve o campo borderColor como propriedade de dados com o valor nativo atual", () => {
	const host = mkHost();
	const c = createControls(host);
	host.updateEditorBorderColor();
	c.setPromptColor("pink");
	host.updateEditorBorderColor();
	c.reset();
	const d = Object.getOwnPropertyDescriptor(host.editor, "borderColor");
	assert.equal(typeof d?.value, "function");
	assert.equal(d?.value("z"), "<think>z");
	assert.equal(c.getPromptColor(), "default");
});

test("installUiControls registra o controlador global congelado, uma vez por host", () => {
	const host = mkHost();
	const a = installUiControls(host);
	assert.equal(installUiControls(host), a);
	assert.equal(Reflect.get(globalThis, KEY), a);
	assert.ok(Object.isFrozen(a));
	assert.equal(a.apiVersion, 1);
	assert.equal(a.mode(), "fullscreen");
	Reflect.deleteProperty(globalThis, KEY);
});

test("SDK real: showError/showWarning (Spacer + ThemedText) aparecem no foco, na ordem, sem Spacer", () => {
	assert.equal(classify(new ThemedText(() => "x")), "other");
	const kids = [
		user("antigo"),
		new Spacer(1),
		new ThemedText(() => "Erro antigo"),
		user("prompt"),
		assistant("resp"),
		new Spacer(1),
		new ThemedText(() => "Warning: provedor lento"),
		new Spacer(1),
		new ThemedText(() => "Error: falha real"),
	];
	const out = strip(focusLines(kids, 80) ?? []).map((l) => l.trim());
	assert.ok(out.includes("Warning: provedor lento") && out.includes("Error: falha real"));
	assert.ok(
		out.indexOf("resp") < out.indexOf("Warning: provedor lento") &&
			out.indexOf("Warning: provedor lento") < out.indexOf("Error: falha real"),
	);
	assert.ok(!out.some((l) => l.includes("antigo")));
});

test("foco mantém componente opaco novo do último turno em ordem cronológica, sem Spacer nem conteúdo oculto", () => {
	const opaque = (t: string) => ({ render: lines(t) });
	const kids = [
		opaque("opaco antigo"),
		user("p1"),
		opaque("opaco p1"),
		user("p2"),
		opaque("antes"),
		assistant("narra"),
		tool("read"),
		spacer(),
		opaque("meio"),
		custom(),
		assistant("final"),
		spacer(),
		opaque("depois"),
	];
	const before = [...kids];
	const focused = focusLines(kids, 80);
	assert.ok(focused !== null);
	const out = strip(focused);
	assert.deepEqual(out, [
		"p2",
		"",
		"⏺ 1 ferramenta · 1 mensagem de extensão oculta",
		"",
		"antes",
		"",
		"meio",
		"",
		"final",
		"",
		"depois",
	]);
	assert.deepEqual(kids, before);
	assert.ok(kids.every((c, i) => c === before[i]));
	assert.ok(!out.some((l) => /narra|ext cru|read cru|antigo|p1/.test(l)));
});

test("classificação não chama render dos componentes opacos que não vão ao último turno", () => {
	let n = 0;
	const spy = {
		render() {
			n++;
			return ["x"];
		},
	};
	focusLines([spy, user("p1"), assistant("a")], 80);
	assert.equal(n, 0);
	focusLines([user("p"), spacer(), assistant("a")], 80);
});

test("K19: updateEditorBorderColor installs the controls for its host and keeps the native colour", () => {
	const editor: { borderColor?: unknown } = {};
	const host = {
		isBashMode: false,
		editor,
		session: { thinkingLevel: "off" },
		activeStatusIndicator: undefined,
		ui: { requestRender() {} },
	};
	Reflect.set(globalThis, KEY, undefined);
	// The method is a private member of InteractiveMode: reach it by name, without a cast.
	const update: unknown = Reflect.get(InteractiveMode.prototype, "updateEditorBorderColor");
	if (typeof update !== "function") throw new Error("updateEditorBorderColor is missing");
	Reflect.apply(update, host, []);
	const controls: unknown = Reflect.get(globalThis, KEY);
	assert.ok(typeof controls === "object" && controls !== null && "apiVersion" in controls);
	assert.equal(controls.apiVersion, 1);
	assert.equal(typeof editor.borderColor, "function");
	Reflect.set(globalThis, KEY, undefined);
});
