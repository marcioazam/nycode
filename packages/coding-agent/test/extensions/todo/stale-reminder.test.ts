import assert from "node:assert/strict";
import { test } from "vitest";
import todoExtension from "../../../src/extensions/todo/index.ts";
import {
	EVERY,
	FOLLOW,
	registerStaleReminder,
	reminder,
	SYNC_EVERY,
	SYNC_MAX,
} from "../../../src/extensions/todo/stale-reminder.ts";

type Result = { content: Array<{ type: string; text: string }> } | undefined;

function load(hasUI?: boolean, enabled = true, sync = false) {
	let onResult: (e: unknown) => Result = () => undefined;
	const onTodos = registerStaleReminder(
		{
			on: (name: string, h: never) => {
				if (name === "tool_result") onResult = h;
			},
		} as never,
		() => enabled,
		() => sync,
	);
	const ctx = hasUI === undefined ? undefined : { hasUI };
	const call = (toolName = "bash", input?: unknown) =>
		(onResult as (e: unknown, c: unknown) => Result)(
			{ toolName, input, content: [{ type: "text", text: "out" }] },
			ctx,
		);
	return { call, onTodos };
}

const openDone = { id: 1, text: "feito", status: "completed" };
const openActive = { id: 2, text: "Rodando o gate", status: "in_progress" };
const openPending = { id: 3, text: "depois", status: "pending" };
const open = [openDone, openActive, openPending];

test("sem item aberto não há lembrete", () => {
	assert.equal(reminder([], EVERY), undefined);
	assert.equal(reminder([openDone], EVERY), undefined);
});

test("lembrete cita o item em andamento e a contagem de abertos", () => {
	const text = reminder(open, EVERY);
	assert.ok(text);
	assert.match(text, /2 open item\(s\)/);
	assert.match(text, /#2 "Rodando o gate"/);
	const pendingText = reminder([openPending], EVERY);
	assert.ok(pendingText);
	assert.match(pendingText, /none in progress/);
});

test("lembra na chamada EVERY, preserva a saída e rearma", () => {
	const { call, onTodos } = load();
	onTodos(open);
	for (let i = 1; i < EVERY; i++) assert.equal(call(), undefined);
	const out = call();
	assert.ok(out);
	assert.equal(out.content[0]?.text, "out");
	assert.match(out.content[1]?.text ?? "", /^<system-reminder>/);
	for (let i = 1; i < EVERY; i++) assert.equal(call(), undefined);
	assert.ok(call());
});

test("chamar a ferramenta todo zera a contagem", () => {
	const { call, onTodos } = load();
	onTodos(open);
	for (let i = 1; i < EVERY; i++) call();
	assert.equal(call("todo"), undefined);
	for (let i = 1; i < EVERY; i++) assert.equal(call(), undefined);
	assert.ok(call());
});

test("lista vazia ou toda concluída: silêncio", () => {
	const { call, onTodos } = load();
	for (let i = 0; i < EVERY * 2; i++) assert.equal(call(), undefined);
	onTodos([openDone]);
	for (let i = 0; i < EVERY * 2; i++) assert.equal(call(), undefined);
});

const OLD =
	'<system-reminder>The todo list has 2 open item(s) (in progress: #2 "Rodando o gate") and the last 10 tool calls did not update it. If an item is finished, complete it now; if the work moved to another item, start that one; add what is missing. If the list is accurate, carry on and do not mention this reminder.</system-reminder>';

test("sem UI: texto e ritmo idênticos ao antigo", () => {
	for (const hasUI of [undefined, false]) {
		const { call, onTodos } = load(hasUI);
		onTodos(open);
		for (let i = 1; i < EVERY; i++) assert.equal(call(), undefined);
		assert.equal(call()?.content[1]?.text, OLD);
		assert.equal(call("todo", { action: "list" }), undefined);
		for (let i = 1; i < EVERY; i++) assert.equal(call(), undefined);
		assert.ok(call());
	}
});

test("com UI: 10ª, 13ª e 16ª sem mudança; list não zera", () => {
	const { call, onTodos } = load(true);
	onTodos(open);
	const hits: number[] = [];
	for (let i = 1; i <= 16; i++)
		if (call(i === 5 ? "todo" : "bash", i === 5 ? { action: "list" } : undefined)) hits.push(i);
	assert.deepEqual(hits, [EVERY, EVERY + FOLLOW, EVERY + 2 * FOLLOW]);
});

test("com UI: add/start/complete/delete/sem input zeram", () => {
	for (const input of [
		{ action: "add" },
		{ action: "start" },
		{ action: "complete" },
		{ action: "delete" },
		undefined,
	]) {
		const { call, onTodos } = load(true);
		onTodos(open);
		for (let i = 1; i < EVERY; i++) call();
		assert.equal(call("todo", input), undefined);
		for (let i = 1; i < EVERY; i++) assert.equal(call(), undefined);
		assert.ok(call());
	}
});

test("com UI: texto estrito lista itens, sem frase de saída", () => {
	const { call, onTodos } = load(true);
	onTodos([...open, { id: 4, text: "x".repeat(80), status: "pending" }]);
	for (let i = 1; i < EVERY; i++) call();
	const t = call()?.content[1]?.text ?? "";
	assert.match(t, /#2 \[in_progress\] Rodando o gate/);
	assert.match(t, new RegExp(`#4 \\[pending\\] ${"x".repeat(60)}(?!x)`));
	assert.match(t, /one todo call that changes it/);
	assert.doesNotMatch(t, /carry on|do not mention/);
});

test("com UI: corta em 12 itens com +N more", () => {
	const { call, onTodos } = load(true);
	onTodos(Array.from({ length: 15 }, (_, i) => ({ id: i + 1, text: `t${i + 1}`, status: "pending" })));
	for (let i = 1; i < EVERY; i++) call();
	const t = call()?.content[1]?.text ?? "";
	assert.match(t, /#12 /);
	assert.doesNotMatch(t, /#13 /);
	assert.match(t, /\+3 more/);
});

test("sem item aberto nada é escrito em nenhum modo", () => {
	for (const hasUI of [false, true]) {
		const { call, onTodos } = load(hasUI);
		onTodos([openDone]);
		for (let i = 0; i < EVERY * 3; i++) assert.equal(call(), undefined);
	}
});

test("desligado: nada é escrito", () => {
	const { call, onTodos } = load(false, false);
	onTodos(open);
	for (let i = 0; i < EVERY * 2; i++) assert.equal(call(), undefined);
});

test("NYCODE_TODO_SYNC=0 desliga pelo resolvedor padrão", () => {
	process.env.NYCODE_TODO_SYNC = "0";
	try {
		let onResult: (e: unknown, c: unknown) => Result = () => undefined;
		const setItems = registerStaleReminder({
			on: (_n: string, h: never) => {
				onResult = h;
			},
		} as never);
		setItems(open);
		for (let i = 0; i < EVERY * 2; i++)
			assert.equal(onResult({ toolName: "bash", content: [] }, { cwd: process.cwd() }), undefined);
	} finally {
		delete process.env.NYCODE_TODO_SYNC;
	}
});

test("a extensão todo liga o lembrete: NYCODE_TODO_SYNC=1 e lista aberta lembram na chamada EVERY", () => {
	process.env.NYCODE_TODO_SYNC = "1";
	try {
		const handlers = new Map<string, (...a: unknown[]) => unknown>();
		const nycode = new Proxy(
			{ on: (n: string, h: never) => handlers.set(n, h), events: { emit: () => {}, on: () => {} } },
			{ get: (t: Record<string, unknown>, k: string) => t[k] ?? (() => {}) },
		);
		todoExtension(nycode as never);
		const entries = [
			{
				type: "custom",
				customType: "nycode:todo",
				data: { todos: [{ id: 1, text: "a", status: "pending" }], nextId: 2 },
			},
		];
		const ui = { setWidget: () => {} };
		handlers.get("session_start")?.({}, { hasUI: false, ui, sessionManager: { getBranch: () => entries } });
		const ctx = { hasUI: false, cwd: process.cwd() };
		let out: unknown;
		for (let i = 0; i < EVERY; i++) out = handlers.get("tool_result")?.({ toolName: "bash", content: [] }, ctx);
		assert.match(JSON.stringify(out), /system-reminder/);
	} finally {
		delete process.env.NYCODE_TODO_SYNC;
	}
});

// Decisão do dono (2026-11-25): com todo.sync a cadência vira 30 chamadas, sem repetição estrita e no máximo 2 por
// sessão; os testes de 10/3 acima valem para todo.sync desligado (braço A do bench).
test("todo.sync: lembra na 30ª, sem repetição estrita, no máximo 2 por sessão", () => {
	for (const hasUI of [false, true]) {
		const { call, onTodos } = load(hasUI, true, true);
		onTodos(open);
		const hits: number[] = [];
		for (let i = 1; i <= SYNC_EVERY * 4; i++) if (call()) hits.push(i);
		assert.equal(SYNC_MAX, 2);
		assert.deepEqual(hits, [SYNC_EVERY, SYNC_EVERY * 2]);
	}
});

test("todo.sync desligado: session_start não zera a contagem (igual ao origin/main); ligado, zera", () => {
	for (const [sync, expected] of [
		[false, EVERY],
		[true, SYNC_EVERY],
	] as const) {
		const handlers: Record<string, (e: unknown, c?: unknown) => Result> = {};
		const onTodos = registerStaleReminder(
			{ on: (n: string, h: never) => (handlers[n] = h) } as never,
			() => true,
			() => sync,
		);
		onTodos(open);
		const run = (n: number) => {
			let out: Result;
			for (let i = 0; i < n; i++) out = handlers.tool_result?.({ toolName: "bash", content: [] }, { hasUI: false });
			return out;
		};
		assert.equal(run(4), undefined);
		handlers.session_start?.({ reason: "startup" }, { cwd: "/" });
		// off: 4 + 6 = EVERY reminds; on: the reset means 6 more calls are far from SYNC_EVERY.
		assert.equal(run(EVERY - 4) !== undefined, !sync, `sync=${sync} expected=${expected}`);
	}
});

test("todo.sync: item bloqueado ou falho não conta como aberto", () => {
	const { call, onTodos } = load(false, true, true);
	onTodos([
		{ id: 1, text: "x", status: "blocked" },
		{ id: 2, text: "y", status: "failed" },
	]);
	for (let i = 0; i < SYNC_EVERY * 2; i++) assert.equal(call(), undefined);
});
