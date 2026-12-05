import assert from "node:assert/strict";
import fc from "fast-check";
import { afterAll, test, vi } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import terminal, { baseTitle, lastFocus, parseFocus, titleFor } from "../../../src/extensions/ui/terminal.ts";

delete process.env.NYCODE_SUBAGENT; // o próprio teste pode rodar dentro de um subagente

test("baseTitle segue o formato nativo, com e sem nome", () => {
	assert.equal(baseTitle("feat", "/a/b/proj"), "feat · proj");
	assert.equal(baseTitle(undefined, "/a/b/proj"), "proj");
});

test("titleFor por estado", () => {
	assert.equal(titleFor("x", "idle", "⠋"), "x");
	assert.equal(titleFor("x", "working", "⠋"), "⠋ x");
	assert.equal(titleFor("x", "done", "⠋"), "✓ x");
});

test("parseFocus: exato; outra entrada ou sequência misturada → undefined", () => {
	assert.equal(parseFocus("\x1b[I"), true);
	assert.equal(parseFocus("\x1b[O"), false);
	assert.equal(parseFocus("a"), undefined);
	assert.equal(parseFocus("\x1b[Ia"), undefined);
});

test("lastFocus: último relato num bloco misturado", () => {
	assert.equal(lastFocus("a\x1b[Ib"), true);
	assert.equal(lastFocus("\x1b[I\x1b[O"), false);
	assert.equal(lastFocus("\x1b[O x \x1b[I"), true);
	assert.equal(lastFocus("abc"), undefined);
});

const focusIn = (s: string | Buffer) => process.stdin.emit("data", s);
afterAll(() => process.stdin.pause()); // o listener de 'data' põe o stdin em modo fluindo

type EventHandler = (event: Record<string, unknown>, ctx: unknown) => unknown;
type InputHandler = (data: string) => { consume?: boolean } | undefined;

function setup(opts: { tuiMode?: string; hasUI?: boolean; name?: string } = {}) {
	const handlers: Record<string, EventHandler> = {};
	const titles: string[] = [];
	const events: unknown[] = [];
	let input: InputHandler | undefined;
	let unsubbed = 0;
	const nycode = {
		on: (n: string, h: EventHandler) => {
			handlers[n] = h;
		},
		getSettings: () => ({ tuiMode: opts.tuiMode }),
		getSessionName: () => opts.name,
		events: { emit: (_c: string, d: unknown) => events.push(d) },
	};
	const ctx = {
		hasUI: opts.hasUI ?? true,
		cwd: "/x/proj",
		ui: {
			setTitle: (t: string) => titles.push(t),
			onTerminalInput: (h: InputHandler) => {
				input = h;
				return () => {
					unsubbed++;
				};
			},
		},
	};
	terminal(nycode as unknown as ExtensionAPI);
	const emit = (name: string) => handlers[name]?.({}, ctx);
	return { emit, titles, events, ctx, input: () => input, unsubbed: () => unsubbed };
}

async function withStdout<T>(fn: () => T | Promise<T>): Promise<{ out: string[]; value: T }> {
	const out: string[] = [];
	const orig = process.stdout.write;
	process.stdout.write = ((s: string) => {
		out.push(String(s));
		return true;
	}) as typeof process.stdout.write;
	try {
		return { out, value: await fn() };
	} finally {
		process.stdout.write = orig;
	}
}

test("anima enquanto trabalha (também sem foco), termina fora de foco com ✓ e volta ao focar (regular)", async () => {
	vi.useFakeTimers();
	const antes = process.env;
	process.env = { ...antes, TERM: "xterm-256color", NYCODE_ASCII_ICONS: "", NYCODE_REDUCED_MOTION: "" };
	afterAll(() => {
		process.env = antes;
	});
	const s = setup({ tuiMode: "regular" });
	const { out } = await withStdout(() => s.emit("session_start"));
	assert.deepEqual(out, ["\x1b[?1004h"]);
	s.emit("agent_start");
	assert.equal(s.titles.at(-1), "⠋ proj");
	vi.advanceTimersByTime(160);
	assert.equal(s.titles.at(-1), "⠙ proj");
	const n = s.titles.length;
	vi.advanceTimersByTime(100);
	assert.equal(s.titles.length, n);
	assert.deepEqual(s.input()?.("\x1b[O"), { consume: true });
	focusIn("\x1b[O");
	focusIn("\x1b[O"); // repetido: sem novo evento
	vi.advanceTimersByTime(60); // aba de fundo: o título continua girando
	assert.equal(s.titles.at(-1), "⠹ proj");
	s.emit("agent_settled");
	assert.equal(s.titles.at(-1), "✓ proj");
	const m = s.titles.length;
	vi.advanceTimersByTime(500); // parado: sem timer
	assert.equal(s.titles.length, m);
	vi.useRealTimers(); // o teste de movimento reduzido abaixo espera em tempo real
	assert.deepEqual(s.input()?.("\x1b[I"), { consume: true });
	focusIn(Buffer.from("x\x1b[I"));
	assert.equal(s.titles.at(-1), "proj");
	assert.deepEqual(s.events, [{ focused: false }, { focused: true }]);
	assert.equal(s.input()?.("x"), undefined);
	const { out: off } = await withStdout(() => s.emit("session_shutdown"));
	assert.deepEqual(off, ["\x1b[?1004l"]);
	assert.equal(s.unsubbed(), 1);
});

test("fullscreen não consome o foco; settle em foco mantém título normal", async () => {
	const s = setup({ name: "n" });
	const { out } = await withStdout(() => s.emit("session_start"));
	assert.deepEqual(out, []);
	assert.equal(s.input()?.("\x1b[O"), undefined);
	focusIn("\x1b[O");
	assert.deepEqual(s.events, [{ focused: false }]); // fullscreen: o foco vem do stdin cru
	focusIn("\x1b[I");
	s.emit("agent_start");
	s.emit("agent_settled");
	assert.equal(s.titles.at(-1), "n · proj");
	s.emit("session_info_changed");
	assert.equal(s.titles.at(-1), "n · proj");
	await withStdout(() => s.emit("session_shutdown"));
	focusIn("\x1b[O"); // listener removido no shutdown
	assert.equal(s.events.length, 2);
});

test("NYCODE_REDUCED_MOTION: prefixo estático, sem timer", async () => {
	process.env.NYCODE_REDUCED_MOTION = "1";
	try {
		const s = setup();
		await withStdout(() => s.emit("session_start"));
		s.emit("agent_start");
		const n = s.titles.length;
		await new Promise((r) => setTimeout(r, 150));
		assert.equal(s.titles.length, n);
		assert.equal(s.titles.at(-1), "● proj");
		s.emit("agent_settled");
		await withStdout(() => s.emit("session_shutdown"));
	} finally {
		delete process.env.NYCODE_REDUCED_MOTION;
	}
});

test("sem UI, subagente ou sessão não iniciada: nada acontece", async () => {
	const a = setup({ hasUI: false });
	a.emit("session_start");
	a.emit("agent_start");
	a.emit("agent_settled");
	assert.deepEqual(a.titles, []);
	process.env.NYCODE_SUBAGENT = "1";
	try {
		const b = setup();
		b.emit("session_start");
		assert.equal(b.input(), undefined);
		b.emit("session_shutdown");
	} finally {
		delete process.env.NYCODE_SUBAGENT;
	}
});

test("lastFocus e parseFocus respeitam a última sequência de foco (property)", () => {
	const safeChunk = fc.string({ maxLength: 20 }).filter((s) => !s.includes("\x1b[I") && !s.includes("\x1b[O"));
	fc.assert(
		fc.property(safeChunk, safeChunk, fc.boolean(), (prefix, suffix, focusInEvent) => {
			const seq = focusInEvent ? "\x1b[I" : "\x1b[O";
			assert.equal(lastFocus(`${prefix}${seq}${suffix}`), focusInEvent);
			if (prefix.length > 0 || suffix.length > 0) {
				assert.equal(parseFocus(`${prefix}${seq}${suffix}`), undefined);
			}
		}),
		{ numRuns: 50 },
	);
});
