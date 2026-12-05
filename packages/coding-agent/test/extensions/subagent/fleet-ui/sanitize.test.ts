import assert from "node:assert/strict";
import { visibleWidth } from "@nycode/tui";
import fc from "fast-check";
import { test } from "vitest";
import type { ExtensionAPI } from "../../../../src/core/extensions/types.ts";
import * as store from "../../../../src/extensions/subagent/fleet/store.ts";
import * as trackerMod from "../../../../src/extensions/subagent/fleet/tracker.ts";
import type { FleetSource, RunRecord, TranscriptItem } from "../../../../src/extensions/subagent/fleet/types.ts";
import { registerFleetUi } from "../../../../src/extensions/subagent/fleet-ui/index.ts";
import * as panel from "../../../../src/extensions/subagent/fleet-ui/panel.ts";
import { editorOwnsFocus } from "../../../../src/extensions/subagent/fleet-ui/section.ts";
import * as palette from "../../../../src/extensions/subagent/fleet-ui/style/palette.ts";
import * as vm from "../../../../src/extensions/subagent/fleet-ui/view-model.ts";
import * as viewer from "../../../../src/extensions/subagent/fleet-ui/viewer.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";
import { must } from "../fleet-fixtures/fleet-records.ts";
import { fakeSource, NOW, rec } from "../fleet-fixtures/fleet-ui-fixtures.ts";

fleetTestEnv("fleet-sanitize-");

const plainTheme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
const tagTheme = { fg: (c: string, s: string) => `<${c}>${s}</${c}>`, bold: (s: string) => `*${s}*` };
const HAS_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

function assertClean(lines: readonly string[], label: string): void {
	for (const line of lines) {
		assert.equal(HAS_CONTROL.test(line), false, `${label}: control byte in ${JSON.stringify(line)}`);
	}
}

// S02G2R3-001: Fleet viewer transcript items, team messages, headers, hints, and tracker recording
test("S02G2R3-001: viewer formatItem strips CSI, OSC 52, DCS, C1 and C0 while preserving text and line breaks", () => {
	const items: TranscriptItem[] = [
		{ t: 1, kind: "user", text: "ask \x1b[2J\x1b]52;c;QQ==\x07\x9b31mclean" },
		{ t: 2, kind: "assistant", text: "line1\x1bP1$r\x1b\\\nline2\x07\x7f\x9d0;pwn\x9cok" },
		{ t: 3, kind: "tool_call", text: "bash \x1b]0;title\x07echo hi" },
		{ t: 4, kind: "tool_result", text: "safe\x1b[2J\nrow2\x1b]52;c;QQ==\x07" },
		{ t: 5, kind: "note", tool: "team", text: "peer \x1b[31m\x1b]52;c;AA==\x07hello" },
	];
	for (const item of items) {
		const rendered = viewer.formatItem(item, tagTheme, 120);
		assertClean(rendered, `formatItem(${item.kind})`);
		assert.ok(
			rendered.some((l) => l.includes("<")),
			`formatItem(${item.kind}) preserves theme tags`,
		);
	}
	const trLines = viewer.formatItem(items[3], plainTheme, 120);
	assert.equal(trLines.length, 2);
	assert.equal(trLines[0], "  ⎿ safe");
	assert.equal(trLines[1], "    row2");
	const teamLines = viewer.formatItem(items[4], plainTheme, 120);
	assert.equal(teamLines.join(" "), "peer hello");
});

test("S02G2R3-001: tracker sanitizes recorded transcript and ViewerComponent renders clean output", () => {
	delete process.env.NYCODE_SUBAGENT_DEPTH;
	delete process.env.NYCODE_SUBAGENT;
	const dir = must(store.ensureFleetDir());
	const id = "fg-0000cafe";
	const tr = must(
		trackerMod.startTracking({
			id,
			agent: "worker\x1b]0;pwn\x07",
			task: "run \x1b[2Jcheck",
			background: false,
		}),
	);
	tr.onLine(
		JSON.stringify({
			type: "tool_execution_end",
			toolName: "bash",
			isError: false,
			result: { content: [{ type: "text", text: "safe\x1b[2J\x1b]52;c;QQ==\x07\nnext" }] },
		}),
	);
	tr.onLine(
		JSON.stringify({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "answer \x1bPbad\x1b\\\x9b2Jready" }],
			},
		}),
	);
	tr.finish({ exitCode: 0 });

	const transcript = store.readTranscript(dir, id, 0).items;
	assert.ok(transcript.length >= 2);
	assertClean(
		transcript.map((i) => i.text),
		"stored transcript",
	);

	const records = store.readRecords(dir);
	const source: FleetSource = {
		list: () => records,
		readTranscript: (rid, offset) => store.readTranscript(dir, rid, offset),
		onChange: () => () => {},
		send: () => "queued",
		stop: () => "stopping",
		hasForeground: () => false,
		detachForeground: () => 0,
	};
	const comp = new viewer.ViewerComponent({
		source,
		theme: tagTheme,
		id,
		done: () => {},
		requestRender: () => {},
		rows: () => 24,
		now: () => NOW,
		poll: false,
	});
	const rendered = comp.render(100);
	assertClean(rendered, "ViewerComponent.render");
	const joined = rendered.join("\n");
	assert.ok(joined.includes("safe") && joined.includes("answer ready"), joined);
	assert.ok(joined.includes("worker"), joined);
	assert.ok(!joined.includes("pwn") && !joined.includes("QQ=="), joined);
	store.removeFleetDir();
});

// S02R2-12: Fleet panel and /tasks view-model sanitize task, agent, activity, error, meta
test("S02R2-12: buildRows and renderPanel strip terminal control sequences from task, agent, activity and error", () => {
	const poisoned: RunRecord[] = [
		rec("r1", null, 1, {
			agent: "coder\x1b]52;c;AA==\x07",
			task: "fix \x1b[2Jbug\x9b31m now",
			activity: "reading \x1bP1$r\x1b\\src/a.ts\x07",
			model: "claude\x1b[31m-sonnet",
			provider: "anthropic\x1b]0;bad\x07",
		}),
		rec("r2", null, 1, {
			agent: "tester\x1b[2J",
			task: "verify \x1b]0;title\x07suite",
			state: "failed",
			endedAt: NOW - 1000,
			error: "boom \x1b]52;c;QQ==\x07\x1b[31mfail",
		}),
	];
	const rows = vm.buildRows(poisoned, { now: NOW, panel: false });
	for (const row of rows) {
		assertClean([row.agent, row.task, row.activity, row.error ?? "", ...(row.meta ?? [])], `FleetRow(${row.id})`);
	}
	assert.equal(rows[0].agent, "coder");
	assert.equal(rows[0].task, "fix bug now");
	assert.equal(rows[0].activity, "reading src/a.ts");
	assert.equal(rows[1].error, "boom fail");

	const panelLines = panel.renderPanel(
		{
			rows,
			focused: true,
			selectedId: "r1",
			hint: "press x again to stop coder\x1b]52;c;AA==\x07",
			hintColor: "warning",
			running: 1,
			finished: 0,
			counts: { running: 1, quiet: 0, failed: 1, done: 0 },
		},
		plainTheme,
		160,
	);
	assertClean(panelLines, "renderPanel(plain)");
	const joined = panelLines.join("\n");
	assert.ok(joined.includes("fix bug now") && joined.includes("boom fail"), joined);
	assert.ok(!joined.includes("AA==") && !joined.includes("QQ=="), joined);

	const sgrTheme = {
		fg: (_c: string, s: string) => `\x1b[36m${s}\x1b[39m`,
		bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
	};
	const styledPanelLines = panel.renderPanel(
		{
			rows,
			focused: true,
			selectedId: "r1",
			hint: "press x again to stop coder\x1b]52;c;AA==\x07",
			hintColor: "warning",
			running: 1,
			finished: 0,
			counts: { running: 1, quiet: 0, failed: 1, done: 0 },
		},
		sgrTheme,
		160,
	);
	assert.ok(
		styledPanelLines.some((l) => l.includes("\x1b[36m")),
		"theme SGR preserved",
	);
	assertClean(
		styledPanelLines.map((l) => l.replace(/\x1b\[(?:36|39|1|22|0)m/g, "")),
		"renderPanel(sgr)",
	);

	const tasksComp = new viewer.TasksComponent({
		source: fakeSource(poisoned),
		theme: plainTheme,
		done: () => {},
		requestRender: () => {},
		rows: () => 20,
		now: () => NOW,
		poll: false,
	});
	assertClean(tasksComp.render(120), "TasksComponent.render");
});

// U02-EXT34-003: descendantCount must terminate without stack overflow on self-parent or cyclic parent chains.
test("U02-EXT34-003: panel.descendantCount handles self-parent and mutual parent cycles safely", () => {
	const selfLoop = [rec("a", "a", 1)];
	assert.equal(panel.descendantCount(selfLoop, "a"), 0);

	const twoCycle = [rec("a", "b", 1), rec("b", "a", 1)];
	assert.equal(panel.descendantCount(twoCycle, "a"), 1);
	assert.equal(panel.descendantCount(twoCycle, "b"), 1);

	const threeCycle = [rec("a", "c", 1), rec("b", "a", 2), rec("c", "b", 3)];
	assert.equal(panel.descendantCount(threeCycle, "a"), 2);
});

// U02-EXT34-008: editorOwnsFocus (shared from section.ts) and session_shutdown clearing stale main.ctx.
test("U02-EXT34-008: editorOwnsFocus identifies editor vs non-editor focus and session_shutdown drops stale main context", () => {
	assert.equal(editorOwnsFocus(undefined), true);
	assert.equal(editorOwnsFocus({ focusedComponent: null }), true);
	assert.equal(editorOwnsFocus({ focusedComponent: { getText: () => "", setText: () => {} } }), true);
	assert.equal(editorOwnsFocus({ focusedComponent: { render: () => [] } }), false);

	const handlers = new Map<string, Array<(e: unknown, c: unknown) => void>>();
	const api = {
		on: (name: string, fn: (e: unknown, c: unknown) => void) => {
			handlers.set(name, [...(handlers.get(name) ?? []), fn]);
		},
		events: { on: () => () => {} },
		registerCommand: () => {},
		registerShortcut: () => {},
	};
	const savedSubagent = process.env.NYCODE_SUBAGENT;
	delete process.env.NYCODE_SUBAGENT;
	let usageCalls = 0;
	let widgetRender: ((w: number) => string[]) | undefined;
	const ctx = {
		hasUI: true,
		ui: {
			theme: plainTheme,
			setWidget: (
				_key: string,
				factory:
					| ((tui: { requestRender(): void }, th: typeof plainTheme) => { render(w: number): string[] })
					| undefined,
			) => {
				if (factory) widgetRender = factory({ requestRender() {} }, plainTheme).render;
			},
			notify: () => {},
			onTerminalInput: () => () => {},
			getEditorText: () => "",
		},
		sessionManager: { getBranch: () => [] },
		getContextUsage: () => {
			usageCalls++;
			return { tokens: 1234 };
		},
	};
	try {
		registerFleetUi(api as unknown as ExtensionAPI, () => fakeSource([rec("r1", null, 1)]));
		for (const fn of handlers.get("session_start") ?? []) fn({}, ctx);
		assert.ok(widgetRender, "session_start should register the fleet widget");
		widgetRender(100);
		const beforeShutdown = usageCalls;
		assert.ok(beforeShutdown >= 1);
		for (const fn of handlers.get("session_shutdown") ?? []) fn({}, ctx);
		for (const fn of handlers.get("message_end") ?? []) fn({}, ctx);
		widgetRender(100);
		assert.equal(usageCalls, beforeShutdown, "after session_shutdown, stale ctx.getContextUsage must not be called");
	} finally {
		if (savedSubagent === undefined) delete process.env.NYCODE_SUBAGENT;
		else process.env.NYCODE_SUBAGENT = savedSubagent;
	}
});

// Property test: palette.parseColors never throws and only returns valid [0..255] RGB triples.
test("property: palette.parseColors handles arbitrary input and yields valid RGB triples", () => {
	fc.assert(
		fc.property(fc.string({ maxLength: 120 }), (raw) => {
			const colors = palette.parseColors(raw);
			for (const triple of Object.values(colors)) {
				assert.equal(triple.length, 3);
				for (const channel of triple) {
					assert.ok(Number.isInteger(channel) && channel >= 0 && channel <= 255);
				}
			}
		}),
		{ numRuns: 80 },
	);
	const hexByte = fc.integer({ min: 0, max: 255 }).map((n) => n.toString(16).padStart(2, "0"));
	const hexColor = fc.tuple(hexByte, hexByte, hexByte).map(([r, g, b]) => `#${r}${g}${b}`);
	fc.assert(
		fc.property(fc.dictionary(fc.string({ minLength: 1, maxLength: 12 }), hexColor, { maxKeys: 6 }), (map) => {
			const parsed = palette.parseColors(JSON.stringify({ colors: map }));
			assert.equal(Object.keys(parsed).length, Object.keys(map).length);
		}),
		{ numRuns: 50 },
	);
});

// Property test: panel.descendantCount always terminates in [0, records.length - 1] on arbitrary graphs including cycles.
test("property: panel.descendantCount terminates within [0, n - 1] for any parent graph", () => {
	fc.assert(
		fc.property(
			fc.integer({ min: 1, max: 8 }).chain((n) => {
				const ids = Array.from({ length: n }, (_, i) => `r${i}`);
				const parentArb = fc.constantFrom<string | null>(null, ...ids);
				return fc.tuple(fc.constant(ids), fc.array(parentArb, { minLength: n, maxLength: n }));
			}),
			([ids, parents]) => {
				const records = ids.map((id, i) => rec(id, parents[i] ?? null, 1));
				for (const id of ids) {
					const count = panel.descendantCount(records, id);
					assert.ok(count >= 0 && count <= records.length - 1, `unexpected count ${count} for ${id}`);
				}
			},
		),
		{ numRuns: 80 },
	);
});

// Property test: view-model + renderRow never emit raw control bytes and never exceed width.
test("property: vm.buildRows + panel.renderRow stay within width and emit no raw control bytes", () => {
	fc.assert(
		fc.property(
			fc.string({ maxLength: 40 }),
			fc.string({ maxLength: 80 }),
			fc.integer({ min: 30, max: 140 }),
			(agent, activity, width) => {
				const records = [
					rec("r1", null, 1, {
						agent: `${agent}\x1b[31m`,
						activity: `${activity}\x1b]52;c;AA==\x07`,
					}),
				];
				const rows = vm.buildRows(records, { now: NOW, panel: true, mainRoot: true });
				assert.equal(rows.length, 1);
				const first = rows[0];
				assert.ok(first);
				const rendered = panel.renderRow(first, false, plainTheme, width);
				assert.equal(HAS_CONTROL.test(rendered), false);
				assert.ok(visibleWidth(rendered) <= width, `visibleWidth=${visibleWidth(rendered)} > ${width}`);
			},
		),
		{ numRuns: 60 },
	);
});
