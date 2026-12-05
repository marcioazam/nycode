import assert from "node:assert/strict";
import fc from "fast-check";
import { describe, it } from "vitest";
import { setBypassDisabledByCli } from "../../../src/core/permissions/bypass-state.ts";
import { CartaoConfirmar, labelsFor } from "../../../src/extensions/sheet-dialogs/confirm.ts";
import { parseInfo } from "../../../src/extensions/sheet-dialogs/info.ts";
import { compact, painelModel, registerPainel } from "../../../src/extensions/sheet-dialogs/overview-panel.ts";
import { Sheet, type ThemeLike } from "../../../src/extensions/sheet-dialogs/sheet.ts";

const plainTheme: ThemeLike = {
	fg: (_c, s) => s,
	bg: (_c, s) => s,
	bold: (s) => s,
};

describe("sheet-dialogs hardening", () => {
	it("labelsFor ignores Object.prototype keys", () => {
		for (const key of ["toString", "constructor", "__proto__", "valueOf"]) {
			const result = labelsFor(key);
			assert.deepEqual(result, { title: key, safe: "Não", action: "Sim" });
		}
	});

	it("CartaoConfirmar strips OSC and CSI escape sequences from title and message", () => {
		const card = new CartaoConfirmar(
			plainTheme,
			{ title: "Executar \x1b]52;c;ZGF0YQ==\x07comando", safe: "Não", action: "Sim" },
			"linha 1\x1b[31m vermelha\x1b[0m\n\x1b]0;titulo-falso\x07linha 2",
			() => {},
			() => {},
		);
		const out = card.render(80).join("\n");
		assert.equal(out.includes("\x1b]52"), false);
		assert.equal(out.includes("ZGF0YQ=="), false);
		assert.equal(out.includes("titulo-falso"), false);
		assert.equal(out.includes("\x1b[31m"), false);
		assert.equal(out.includes("Executar comando"), true);
		assert.equal(out.includes("linha 2"), true);
	});

	it("painelModel sanitizes terminal escapes in model, thinking, and project", () => {
		const model = painelModel({
			bypass: false,
			model: "claude\x1b]0;evil\x07",
			thinking: "high\x1b[31m",
			project: "repo\x1b[2J",
		});
		assert.equal(model.right, "repo");
		const first = model.lines[0];
		assert.ok(first && first.kind === "row");
		assert.equal(first.left.includes("\x1b"), false);
		assert.equal(first.left.includes("evil"), false);
	});

	it("registerPainel respects CLI bypass disable policy", async () => {
		const prev = process.env.NYCODE_BYPASS_PERMISSIONS;
		process.env.NYCODE_BYPASS_PERMISSIONS = "1";
		setBypassDisabledByCli(true);
		try {
			let capturedHandler:
				| ((
						args: string,
						ctx: Parameters<Parameters<typeof registerPainel>[0]["registerCommand"]>[1]["handler"] extends (
							a: string,
							c: infer C,
						) => Promise<void>
							? C
							: never,
				  ) => Promise<void>)
				| undefined;
			registerPainel({
				registerCommand: (_name, opts) => {
					capturedHandler = opts.handler;
				},
			});
			assert.ok(capturedHandler);
			let rendered = "";
			await capturedHandler("", {
				hasUI: true,
				cwd: "/tmp/demo",
				ui: {
					custom: async <T>(
						factory: (
							tui: { requestRender(): void },
							theme: ThemeLike,
							kb: unknown,
							done: (v: T) => void,
						) => Sheet,
					): Promise<T> => {
						const sheet = factory({ requestRender() {} }, plainTheme, undefined, () => {});
						rendered = sheet.render(80).join("\n");
						return undefined as T;
					},
				},
			});
			assert.equal(rendered.includes("pergunta antes de agir"), true);
			assert.equal(rendered.includes("bypass ligado"), false);
		} finally {
			setBypassDisabledByCli(false);
			if (prev === undefined) delete process.env.NYCODE_BYPASS_PERMISSIONS;
			else process.env.NYCODE_BYPASS_PERMISSIONS = prev;
		}
	});

	it("Sheet uses keybindings for navigation and handles empty lines safely", () => {
		let chosen: string | undefined = "sentinel";
		const sheet = new Sheet(
			plainTheme,
			{ title: "Vazio", lines: [], footer: "esc" },
			(v) => {
				chosen = v;
			},
			() => {},
		);
		assert.ok(sheet.render(40).length >= 2);
		sheet.handleInput("\r");
		assert.equal(chosen, "sentinel");
		sheet.handleInput("\x1b");
		assert.equal(chosen, undefined);
	});

	it("property: parseInfo, labelsFor, and compact never throw on arbitrary input", () => {
		fc.assert(
			fc.property(fc.string(), fc.string(), (msg, home) => {
				const parsed = parseInfo(msg, home, plainTheme);
				if (parsed !== undefined) {
					assert.equal(typeof parsed.title, "string");
					assert.ok(Array.isArray(parsed.lines));
					assert.equal(typeof parsed.footer, "string");
				}
				const lbl = labelsFor(msg);
				assert.equal(typeof lbl.title, "string");
				assert.equal(typeof lbl.safe, "string");
				assert.equal(typeof lbl.action, "string");
			}),
			{ numRuns: 100 },
		);

		fc.assert(
			fc.property(fc.integer({ min: 0, max: 10_000_000 }), (n) => {
				const out = compact(n);
				assert.ok(out.length > 0);
			}),
			{ numRuns: 50 },
		);
	});
});
