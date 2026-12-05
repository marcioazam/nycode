import assert from "node:assert/strict";
import fc from "fast-check";
import { test } from "vitest";
import { sanitizarExibicao, sanitizarTextoPlano } from "../../../../src/extensions/_shared/ui/a11y.ts";

test("tira OSC 52 e C0, e conserva SGR de realce", () => {
	const osc = "nome\u001b]52;c;c2VjcmV0bw==\u0007fim";
	assert.equal(sanitizarExibicao(osc), "nomefim");
	assert.equal(sanitizarExibicao("a\u001b[2Jb"), "ab");
	assert.equal(sanitizarExibicao("\u001b[38;5;81mok\u001b[0m"), "\u001b[38;5;81mok\u001b[0m");
	assert.equal(sanitizarExibicao("x\u0000y\u0007"), "xy");
});

test("sequências sem terminador repetidas não travam e não deixam ESC", () => {
	const ruim = "\u001b]".repeat(20000) + "\u001bP".repeat(20000);
	const t0 = performance.now();
	const out = sanitizarExibicao(ruim);
	assert.ok(performance.now() - t0 < 500);
	assert.ok(!out.includes("\u001b"));
	assert.equal(sanitizarExibicao("a\u001b]0;título\u0007b\u001bPq#0\u001b\\c"), "abc");
});

test("sanitizarTextoPlano remove SGR, OSC, DCS, CSI, C1, CR e DEL mantendo tab/newline e Unicode", () => {
	assert.equal(
		sanitizarTextoPlano(
			"olá\u001b[31mvermelho\u001b[0m\u001b]52;c;QQ==\u0007\u001b[2J\u001bPq#0\u001b\\\u009b2J\u009d0;x\u009c\r\n\t🌍\u007f",
		),
		"olávermelho\n\t🌍",
	);
	const ruim = "\u001b]".repeat(20000) + "\u001bP".repeat(20000);
	const t0 = performance.now();
	const out = sanitizarTextoPlano(ruim);
	assert.ok(performance.now() - t0 < 500);
	assert.ok(!out.includes("\u001b"));
});

test("sanitizarTextoPlano escapa controles bidi (RLO/LRI/PDI)", () => {
	const raw = "safe\u202Egpj.exe\u202C\u2066hidden\u2069";
	const out = sanitizarTextoPlano(raw);
	assert.ok(!/[\u202A-\u202E\u2066-\u2069]/.test(out), `raw bidi leaked: ${JSON.stringify(out)}`);
	assert.ok(out.includes("safe") && out.includes("hidden"));
});

test("property: sanitizarTextoPlano nunca deixa ESC, controles C0/C1 (exceto tab/LF) ou bidi brutos", () => {
	const pieceArb = fc.oneof(
		fc.constant("\u001b[31m"),
		fc.constant("\u001b]52;c;QQ==\u0007"),
		fc.constant("\u001bPq#0\u001b\\"),
		fc.constant("\u009b2J"),
		fc.constant("\u202E"),
		fc.constant("\u2066"),
		fc.constant("\u0000"),
		fc.constant("\r\n\t"),
		fc.string({ maxLength: 16 }),
	);

	fc.assert(
		fc.property(fc.array(pieceArb, { maxLength: 12 }), (pieces) => {
			const out = sanitizarTextoPlano(pieces.join(""));
			assert.ok(!out.includes("\u001b"));
			assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(out));
			assert.ok(!/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/.test(out));
		}),
		{ numRuns: 80 },
	);
});
