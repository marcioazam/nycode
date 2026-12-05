// todo statuses (failed/blocked/cancelled + reason), confirm, legacy replay, external items and the pure helpers.
import assert from "node:assert/strict";
import fc from "fast-check";
import { test } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import {
	readTodoTurnState,
	TODO_EXTERNAL_CHANNEL,
	TODO_TURN_STATE_CHANNEL,
	type TodoStatus,
	type TodoSyncItem,
} from "../../../src/extensions/_shared/events/plan-mode-state.ts";
import todoExtension, { normalizeTodo, type Todo } from "../../../src/extensions/todo/index.ts";
import { type LinkTodo, reconcilePlan } from "../../../src/extensions/todo/plan-link.ts";
import {
	externalFinishReminder,
	isDeferred,
	isOpen,
	isTerminal,
	listChangedSince,
	modelOwnClosedWithoutStepAdvance,
	todoProgress,
	toStatus,
} from "../../../src/extensions/todo/status.ts";

interface Renderable {
	render(width: number): string[];
}

interface PlainTheme {
	fg(color: string, s: string): string;
	bg(color: string, s: string): string;
	bold(s: string): string;
}

interface TodoToolResult {
	content: Array<{ type: string; text: string }>;
	details: { action: string; todos: Todo[]; nextId: number; error?: string };
}

interface RegisteredTool {
	execute(
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		onUpdate?: unknown,
		ctx?: unknown,
	): Promise<TodoToolResult>;
	renderCall(args: Record<string, unknown>, theme: PlainTheme, ctx: unknown): Renderable;
	renderResult(
		result: { content: Array<{ type: string; text: string }>; details?: unknown },
		opts: { expanded: boolean },
		theme: PlainTheme,
		ctx: unknown,
	): Renderable;
}

interface RegisteredCommand {
	handler(args: string, ctx: Record<string, unknown>): Promise<void> | void;
}

function boot(entries: unknown[] = [], settings: object = {}) {
	const bus = new Map<string, Array<(d: unknown) => void>>();
	const emitted: Array<[string, unknown]> = [];
	let registeredTool: RegisteredTool | undefined;
	const commands = new Map<string, RegisteredCommand>();
	const handlers = new Map<string, (...a: unknown[]) => unknown>();
	const nycode = {
		events: {
			emit: (c: string, d: unknown) => {
				emitted.push([c, d]);
				for (const h of bus.get(c) ?? []) h(d);
			},
			on: (c: string, h: (d: unknown) => void) => bus.set(c, [...(bus.get(c) ?? []), h]),
		},
		getSettings: () => settings,
		on: (n: string, h: (...a: unknown[]) => unknown) => handlers.set(n, h),
		registerShortcut: () => {},
		registerCommand: (name: string, cmd: RegisteredCommand) => {
			commands.set(name, cmd);
		},
		registerTool: (t: RegisteredTool) => {
			registeredTool = t;
		},
		appendEntry: () => {},
	};
	todoExtension(nycode as unknown as ExtensionAPI);
	assert.ok(registeredTool);
	const tool = registeredTool;
	const ctx = { hasUI: true, cwd: process.cwd(), sessionManager: { getBranch: () => entries } };
	handlers.get("session_start")?.({}, ctx);
	return {
		nycode,
		emitted,
		handlers,
		tool,
		commands,
		run: (p: Record<string, unknown>) => tool.execute("id", p, undefined, undefined, ctx),
	};
}

test("status helpers: open, deferred, terminal", () => {
	assert.deepEqual(["pending", "in_progress"].map(isOpen), [true, true]);
	assert.equal(isOpen("blocked"), false);
	assert.equal(isDeferred("blocked"), true);
	assert.deepEqual(["completed", "failed", "cancelled"].map(isTerminal), [true, true, true]);
	assert.equal(isTerminal("blocked"), false);
});

test("fail, block, cancel: status, reason, payload and validation", async () => {
	const b = boot();
	for (const t of ["a", "b", "c", "d"]) await b.run({ action: "add", text: t });
	assert.match(
		(await b.run({ action: "fail", id: 1, reason: "gate red" })).content[0]?.text ?? "",
		/failed.*gate red/,
	);
	await b.run({ action: "block", id: 2, reason: "waits CI" });
	await b.run({ action: "cancel", id: 3 });
	const list = (await b.run({ action: "list" })).details.todos;
	assert.deepEqual(
		list.map((t) => [t.status, t.reason]),
		[
			["failed", "gate red"],
			["blocked", "waits CI"],
			["cancelled", undefined],
			["pending", undefined],
		],
	);
	assert.equal((await b.run({ action: "fail" })).details.error, "id required for fail");
	assert.equal((await b.run({ action: "block", id: 99 })).details.error, "#99 not found");
	assert.match((await b.run({ action: "cancel", id: 1 })).details.error ?? "", /already failed/);
	assert.match((await b.run({ action: "block", id: 2 })).details.error ?? "", /already blocked/);
	b.handlers.get("tool_execution_end")?.({ toolName: "todo", isError: false });
	const lastTodosEvent = b.emitted.filter(([c]) => c === "nycode:todos").at(-1);
	assert.ok(lastTodosEvent);
	const payload = lastTodosEvent[1] as Array<Record<string, unknown>>;
	assert.deepEqual(payload[0], { id: 1, text: "a", status: "failed", reason: "gate red" });
	assert.deepEqual(payload[3], { id: 4, text: "d", status: "pending" });
	// start retries a failed item and clears its reason
	await b.run({ action: "start", id: 1 });
	assert.equal((await b.run({ action: "list" })).details.todos[0]?.reason, undefined);
});

test("confirm changes nothing and the turn state reads the items", async () => {
	const b = boot();
	await b.run({ action: "add", text: "a" });
	const before = (await b.run({ action: "list" })).details.todos;
	const r = await b.run({ action: "confirm" });
	assert.deepEqual(r.details.todos, before);
	assert.equal(readTodoTurnState(b.nycode.events)?.items.length, 1);
	assert.ok(b.emitted.some(([c]) => c === TODO_TURN_STATE_CHANNEL));
});

test("replay: legacy done, missing reason and unknown status", async () => {
	assert.deepEqual(normalizeTodo({ id: 1, text: "a", done: true }), { id: 1, text: "a", status: "completed" });
	assert.equal(normalizeTodo({ id: 1, text: "a", status: "failed", reason: "x" }).reason, "x");
	assert.equal(normalizeTodo({ id: 1, text: "a", status: "weird" }).status, "pending");
	const b = boot([
		{
			type: "custom",
			customType: "nycode:todo",
			data: {
				todos: [
					{ id: 1, text: "a", status: "blocked", reason: "r" },
					{ id: 2, text: "b", done: true },
				],
				nextId: 3,
			},
		},
	]);
	const r = await b.run({ action: "list" });
	assert.deepEqual(
		r.details.todos.map((t) => t.status),
		["blocked", "completed"],
	);
});

test("U02-EXT26-001: replay clamps missing, NaN, or stale nextId above max replayed todo id", async () => {
	for (const badNextId of [undefined, Number.NaN, 0, 2]) {
		const b = boot([
			{
				type: "custom",
				customType: "nycode:todo",
				data: {
					todos: [{ id: 5, text: "existing", status: "pending" }],
					nextId: badNextId,
				},
			},
		]);
		const added = await b.run({ action: "add", text: "next" });
		assert.equal(added.content[0]?.text, "Added todo #6: next");
		assert.deepEqual(
			added.details.todos.map((t) => t.id),
			[5, 6],
		);
	}
});

test("external add/finish only act with todo.sync on; add is idempotent per linkId", async () => {
	const off = boot();
	off.nycode.events.emit(TODO_EXTERNAL_CHANNEL, { op: "add", linkId: "run:1", text: "gate" });
	assert.equal((await off.run({ action: "list" })).details.todos.length, 0);

	process.env.NYCODE_TODO_SYNC_V2 = "1";
	try {
		const b = boot();
		const send = (d: object) => b.nycode.events.emit(TODO_EXTERNAL_CHANNEL, d);
		send({ op: "add", linkId: "run:1", text: "gate" });
		send({ op: "add", linkId: "run:1", text: "gate" });
		const todos = (await b.run({ action: "list" })).details.todos;
		assert.equal(todos.length, 1);
		assert.equal(todos[0]?.text, "aguardando gate");
		assert.equal(todos[0]?.linkId, "run:1");
		send({ op: "finish", linkId: "run:1", ok: false, detail: "exit 1" });
		send({ op: "finish", linkId: "other", ok: true });
		const state = readTodoTurnState(b.nycode.events);
		assert.ok(state);
		assert.deepEqual(state.takeFinished(), [{ linkId: "run:1", ok: false, detail: "exit 1" }]);
		assert.deepEqual(state.takeFinished(), []);
		assert.match(externalFinishReminder(state.items, "run:1", false, "exit 1") ?? "", /todo fail id=1/);
	} finally {
		delete process.env.NYCODE_TODO_SYNC_V2;
	}
});

test("todo.sync comes from nycode.getSettings (the trust-resolved settings), not from files read here", async () => {
	const on = boot([], { todo: { sync: true } });
	on.nycode.events.emit(TODO_EXTERNAL_CHANNEL, { op: "add", linkId: "run:1", text: "gate" });
	assert.equal((await on.run({ action: "list" })).details.todos.length, 1);
	const off = boot([], {});
	off.nycode.events.emit(TODO_EXTERNAL_CHANNEL, { op: "add", linkId: "run:1", text: "gate" });
	assert.equal((await off.run({ action: "list" })).details.todos.length, 0);
});

test("a settings read that throws (stale session) leaves todo.sync off instead of throwing", () => {
	const b = boot();
	b.nycode.getSettings = () => {
		throw new Error("stale after session replacement");
	};
	assert.doesNotThrow(() => b.nycode.events.emit(TODO_EXTERNAL_CHANNEL, { op: "add", linkId: "run:1", text: "x" }));
});

test("stopped finish reminder says cancel, not fail", () => {
	const items: TodoSyncItem[] = [{ id: 4, text: "aguardando run x", status: "pending", linkId: "run:1" }];
	const r = externalFinishReminder(items, "run:1", false, "x, exit ?", true);
	assert.ok(r);
	assert.match(r, /todo cancel id=4/);
	assert.doesNotMatch(r, /todo fail/);
});

const item = (id: number, status: TodoSyncItem["status"], planStep?: number): TodoSyncItem => ({
	id,
	text: `t${id}`,
	status,
	...(planStep !== undefined ? { planStep } : {}),
});

test("externalFinishReminder: unknown or closed item gives nothing; success suggests complete", () => {
	const items = [
		{ ...item(1, "pending"), linkId: "a" },
		{ ...item(2, "completed"), linkId: "b" },
	];
	assert.equal(externalFinishReminder(items, "zz", true), undefined);
	assert.equal(externalFinishReminder(items, "b", true), undefined);
	assert.match(externalFinishReminder(items, "a", true) ?? "", /todo complete id=1/);
});

test("modelOwnClosedWithoutStepAdvance", () => {
	const before = [item(1, "pending", 1), item(2, "in_progress")];
	assert.equal(modelOwnClosedWithoutStepAdvance(before, [item(1, "pending", 1), item(2, "completed")]), true);
	assert.equal(modelOwnClosedWithoutStepAdvance(before, [item(1, "completed", 1), item(2, "completed")]), false);
	assert.equal(modelOwnClosedWithoutStepAdvance(before, before), false);
	assert.equal(modelOwnClosedWithoutStepAdvance([item(2, "pending")], [item(2, "completed")]), false); // no plan
});

test("listChangedSince: only a todo snapshot after the turn start counts", () => {
	const snap = { type: "custom", customType: "nycode:todo", data: {} };
	const msg = { type: "message" };
	assert.equal(listChangedSince([snap, msg, msg], 1), false);
	assert.equal(listChangedSince([msg, snap], 1), true);
});

test("S02R0-003: sanitizes ESC/CSI/OSC/DCS/C1 in todo renderCall, renderResult, and /todos outputs", async () => {
	const HAS_CTRL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
	const plainTheme: PlainTheme = {
		fg: (_c: string, s: string) => s,
		bg: (_c: string, s: string) => s,
		bold: (s: string) => s,
	};
	const osc = "\x1b]52;c;QUFB\x07";
	const csi = "\x1b[2J\x1b[31m";
	const dcs = "\x1bP+q544e\x1b\\";
	const c1 = "\u009b31m\u009d0;pwn\u009c";

	const b = boot();
	const addRes = await b.run({
		action: "add",
		text: `ship ${osc}patch${csi}`,
		activeForm: `shipping ${dcs}now${c1}`,
	});
	await b.run({ action: "start", id: 1 });
	const add2Res = await b.run({ action: "add", text: `verify ${dcs}gate` });
	const failRes = await b.run({ action: "fail", id: 2, reason: `red ${osc}ci${c1}` });
	const listRes = await b.run({ action: "list" });

	const callOut = b.tool
		.renderCall({ action: "add", text: `t${osc}x`, activeForm: `a${csi}y` }, plainTheme, {})
		.render(120)
		.join("\n");
	assert.equal(HAS_CTRL.test(callOut), false, `renderCall leaked control chars: ${JSON.stringify(callOut)}`);
	assert.ok(callOut.includes('"tx"') && callOut.includes("(ay)"));

	for (const [label, res] of [
		["add", addRes],
		["add2", add2Res],
		["fail", failRes],
		["list", listRes],
		["no-details", { content: [{ type: "text", text: `raw ${osc}err${csi}` }] }],
		["error-details", { content: [], details: { action: "add", todos: [], nextId: 1, error: `bad ${dcs}arg${c1}` } }],
	] satisfies [string, Parameters<typeof b.tool.renderResult>[0]][]) {
		const out = b.tool.renderResult(res, { expanded: true }, plainTheme, {}).render(120).join("\n");
		assert.equal(HAS_CTRL.test(out), false, `renderResult(${label}) leaked control chars: ${JSON.stringify(out)}`);
	}
	const listOut = b.tool.renderResult(listRes, { expanded: true }, plainTheme, {}).render(120).join("\n");
	assert.ok(listOut.includes("ship patch") && listOut.includes("verify gate"));

	const todosCmd = b.commands.get("todos");
	assert.ok(todosCmd);
	let modalOut = "";
	await todosCmd.handler("", {
		hasUI: true,
		mode: "tui",
		ui: {
			notify: () => {},
			custom: async (factory: (tui: unknown, theme: PlainTheme, kb: unknown, done: () => void) => Renderable) => {
				const comp = factory({}, plainTheme, {}, () => {});
				modalOut = comp.render(120).join("\n");
			},
		},
	});
	assert.equal(HAS_CTRL.test(modalOut), false, `/todos modal leaked control chars: ${JSON.stringify(modalOut)}`);
	assert.ok(modalOut.includes("ship patch"));
	assert.ok(modalOut.includes("(shipping now)"));
	assert.ok(modalOut.includes("(red ci)"));

	let notifyOut = "";
	await todosCmd.handler("", {
		hasUI: true,
		mode: "rpc",
		ui: {
			notify: (msg: string) => {
				notifyOut = msg;
			},
		},
	});
	assert.equal(HAS_CTRL.test(notifyOut), false, `/todos non-tui leaked control chars: ${JSON.stringify(notifyOut)}`);
	assert.ok(notifyOut.includes("ship patch") && notifyOut.includes("(red ci)"));
});

test("property: toStatus, todoProgress, normalizeTodo, and reconcilePlan preserve invariants", () => {
	const validStatuses: readonly TodoStatus[] = [
		"pending",
		"in_progress",
		"completed",
		"failed",
		"blocked",
		"cancelled",
	];
	const statusArb = fc.constantFrom(...validStatuses);

	fc.assert(
		fc.property(fc.anything(), (raw) => {
			const s = toStatus(raw);
			assert.ok(validStatuses.includes(s));
		}),
	);

	fc.assert(
		fc.property(fc.array(statusArb), (statuses) => {
			const { done, total } = todoProgress(statuses.map((status) => ({ status })));
			assert.ok(done >= 0 && done <= total);
			assert.equal(total, statuses.filter((s) => s !== "cancelled").length);
		}),
	);

	fc.assert(
		fc.property(
			fc.array(
				fc.record({
					id: fc.integer({ min: 1, max: 50 }),
					text: fc.string({ maxLength: 30 }),
					status: statusArb,
				}),
				{ maxLength: 10 },
			),
			fc.array(fc.boolean(), { maxLength: 8 }),
			(ownTodos: LinkTodo[], completedFlags) => {
				const steps = completedFlags.map((completed, i) => ({
					step: i + 1,
					text: `step ${i + 1}`,
					completed,
				}));
				const r1 = reconcilePlan(ownTodos, 100, { executing: true, steps });
				const r2 = reconcilePlan(r1.todos, r1.nextId, { executing: true, steps });
				assert.equal(r2.changed, false);
				assert.deepEqual(r2.todos, r1.todos);
				const ended = reconcilePlan(r1.todos, r1.nextId, { executing: false, steps });
				assert.equal(ended.todos.filter((t) => t.planStep !== undefined).length, 0);
			},
		),
	);
});
