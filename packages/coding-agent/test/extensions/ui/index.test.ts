import assert from "node:assert/strict";
import { test } from "vitest";
import ui from "../../../src/extensions/ui/index.ts";

function register() {
	const commands: string[] = [];
	const events: Record<string, Array<(e: unknown, ctx: unknown) => unknown>> = {};
	const nycode = {
		registerCommand: (name: string) => commands.push(name),
		registerShortcut: () => {},
		on: (name: string, h: (e: unknown, ctx: unknown) => unknown) => {
			events[name] ??= [];
			events[name].push(h);
			return () => {};
		},
		getSessionName: () => undefined,
		setSessionName() {},
		getCommands: () => [],
		getSettings: () => ({}),
	};
	ui(nycode as never);
	return { commands, events };
}

test("ui/index.ts monta todas as partes: comandos, editor, a11y e terminal", () => {
	const { commands, events } = register();
	// movimento: Onda 10, P01; btw:* (achado 02, A-06): tangent, clear, inject, summarize; handoff: R2 achado 05
	assert.deepEqual([...commands].sort(), [
		"btw",
		"btw:clear",
		"btw:inject",
		"btw:summarize",
		"btw:tangent",
		"diff",
		"handoff",
		"movimento",
		"rename",
	]);
	assert.ok((events.session_start?.length ?? 0) >= 3); // editor, a11y, terminal
	for (const ev of ["session_info_changed", "agent_start", "agent_settled", "session_shutdown"])
		assert.ok(events[ev]?.length, ev);
});

test("ciclo de vida sem UI: session_start e session_shutdown não falham nem instalam editor", async () => {
	const { events } = register();
	let installed = 0;
	const ctx = {
		hasUI: false,
		ui: { setEditorComponent: () => installed++ },
		sessionManager: { getBranch: () => [] },
	};
	for (const h of events.session_start ?? []) await h({}, ctx);
	for (const h of events.session_shutdown ?? []) await h({}, ctx);
	assert.equal(installed, 0);
});
