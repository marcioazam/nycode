// Port of the plan-state patch tests (Nycode 1.7.0, docs/sync-observabilidade.md D1 to D7 and the nycode:plan-state channel) to vitest.
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { buildSessionProjection, type SessionEntry } from "../../../../src/core/session/session-manager.ts";
import { decidePlanGate } from "../../../../src/extensions/plan-gate/index.ts";
import {
	buildPlanNextActionChoices,
	buildPlanResetHandoff,
	PLAN_RESET_CHOICE,
} from "../../../../src/extensions/plan-mode/messages.ts";
import { renderDoneTags } from "../../../../src/extensions/plan-mode/render/done-view.ts";
import { fakeNycode, type Loose } from "../fake-nycode-api.ts";

vi.hoisted(() => {
	process.env.NO_COLOR = "1";
});

const PLAN3 =
	"Tier: T0 (teste)\n1. contar a.txt\n- wc -l a.txt\n2. contar b.txt\n- wc -l b.txt\n3. contar c.txt\n- wc -l c.txt";
const STATE = "nycode:plan-state";
const say = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ");

/** Uma instância da extensão com Nycode falso; `branch` é o que o gerenciador de sessão devolve (muda entre eventos). */
function boot(branch: Loose[] = []) {
	const fake = fakeNycode();
	const { nycode, handlers: on, bus, cmds, tools, shortcuts, entries, emitted } = fake;
	let renders = 0;
	let component: Loose;
	const tui = { requestRender: () => void renders++, terminal: { rows: 40 } };
	const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
	const ctx: Loose = {
		hasUI: true,
		abort() {},
		isIdle: () => true,
		ui: {
			notify() {},
			setStatus() {},
			setWidget: (_k: string, f?: (t: unknown, th: unknown) => unknown) => {
				component = f?.(tui, theme);
			},
			select: async () => "Execute the plan (track progress)",
			editor: async () => "",
			input: async () => "",
			theme,
		},
		sessionManager: { getEntries: () => branch, getBranch: () => branch },
	};
	const fire = async (event: string, payload: unknown = {}) => {
		for (const h of on[event] ?? []) await h(payload, ctx);
	};
	const execute = async () => {
		await cmds.plan.handler("", ctx);
		await tools.plan_mode_complete.execute("id", { plan: PLAN3 });
		await fire("agent_end", { messages: [] });
	};
	const turn = (text: string) => fire("turn_end", { message: say(text) });
	const rows = (): string => strip((component?.render(200) ?? []).join("\n"));
	const plan = () => entries.filter((e) => e.customType === "plan-mode");
	const context = async () => JSON.stringify(await on.before_agent_start.at(-1)({}, ctx)) ?? "";
	return {
		nycode,
		on,
		bus,
		cmds,
		tools,
		shortcuts,
		entries,
		emitted,
		ctx,
		fire,
		execute,
		turn,
		rows,
		plan,
		context,
		component: () => component,
		renders: () => renders,
	};
}

test("D1: turnos sem mudança não regravam o plano; marcar etapa grava uma vez; alternar o plan mode grava uma por mudança", async () => {
	const t = boot();
	await t.execute();
	const base = t.plan().length;
	await t.turn("trabalhando");
	await t.turn("ainda trabalhando");
	await t.turn("mais um turno");
	assert.equal(t.plan().length, base, "três turnos idênticos: nenhuma entrada nova");
	await t.turn("[DONE:1]");
	assert.equal(t.plan().length, base + 1);
	await t.turn("[DONE:1] de novo");
	assert.equal(t.plan().length, base + 1, "a mesma marca não regrava");
	const before = t.plan().length;
	await t.shortcuts[0].handler(t.ctx);
	await t.shortcuts[0].handler(t.ctx);
	assert.equal(t.plan().length, before + 2);
});

test("D1: depois de restaurar, o payload igual ao da entrada do ramo não é regravado", async () => {
	const first = boot();
	await first.execute();
	await first.turn("[DONE:1]");
	const saved = first.plan().at(-1)!;
	const t = boot([{ type: "custom", customType: "plan-mode", data: saved.data }]);
	await t.fire("session_start");
	await t.turn("sem tag");
	assert.equal(t.plan().length, 0);
});

test("D3: PLAN WAITING / PLAN BLOCKED aparecem na seção como em espera / bloqueado; novo prompt limpa", async () => {
	const t = boot();
	await t.execute();
	assert.match(t.rows(), /fazendo/);
	assert.doesNotMatch(t.rows(), /em espera/);
	await t.turn("lanes no ar\nPLAN WAITING: bg-1a2b3c rodando a revisão");
	assert.match(t.rows(), /em espera/);
	assert.doesNotMatch(t.rows(), /fazendo/);
	await t.fire("before_agent_start");
	assert.match(t.rows(), /fazendo/);
	assert.doesNotMatch(t.rows(), /em espera/);
	await t.turn("PLAN BLOCKED: preciso da sua decisão");
	assert.match(t.rows(), /bloqueado/);
	assert.doesNotMatch(t.rows(), /fazendo/);
	await t.turn("texto citando PLAN WAITING: no meio da frase");
	assert.doesNotMatch(t.rows(), /em espera/, "citação no meio da frase não conta");
});

test("D3: o bloco de chat reconhece fg-<id> além de bg-<id>", () => {
	const steps = [{ step: 1, text: "revisar" }];
	assert.match(renderDoneTags("PLAN WAITING: fg-ab12cd34 duas faixas", steps), /segundo plano · fg-ab12cd34/);
	assert.match(renderDoneTags("PLAN WAITING: bg-0f1e2d duas faixas", steps), /segundo plano · bg-0f1e2d/);
});

test("D4: durante a execução o rodapé mostra todo d/t e o item em andamento", async () => {
	const t = boot();
	await t.execute();
	assert.doesNotMatch(t.rows(), /todo \d+\/\d+/);
	t.nycode.events.emit("nycode:todos", [
		{ id: 1, text: "a", status: "completed" },
		{ id: 2, text: "Rodando o gate", status: "in_progress" },
		{ id: 3, text: "c", status: "pending" },
	]);
	assert.match(t.rows(), /todo 1\/3 · Rodando o gate/);
	t.nycode.events.emit("nycode:todos", []);
	assert.doesNotMatch(t.rows(), /todo \d+\/\d+/);
});

test("D6: session_tree para um ramo sem o plano desliga a execução (nenhum [EXECUTING PLAN])", async () => {
	const todos = [
		{ step: 1, text: "a", completed: false },
		{ step: 2, text: "b", completed: false },
	];
	const branch: Loose[] = [
		{ type: "custom", customType: "plan-mode", data: { enabled: false, executing: true, todos, savedTools: [] } },
	];
	const t = boot(branch);
	await t.fire("session_start");
	assert.match(await t.context(), /EXECUTING PLAN/);
	branch.length = 0;
	await t.fire("session_tree");
	assert.doesNotMatch(await t.context(), /EXECUTING PLAN/);
	assert.deepEqual(t.emitted.filter(([c]) => c === STATE).at(-1)?.[1], { executing: false, done: 0, total: 0 });
});

test('D7: marca skipped e pausa sobrevivem a uma nova instância + session_start; o tempo vira "desde a retomada"', async () => {
	const first = boot();
	await first.execute();
	const comp = first.component();
	comp.handleInput("s"); // pula a etapa 1 (cursor inicial)
	await new Promise((r) => setTimeout(r, 5));
	comp.handleInput("p"); // pausa
	const saved = first.plan().at(-1)!.data;
	assert.deepEqual(
		saved.marks?.map((m: Loose) => [m[0], m[1].status]),
		[[1, "skipped"]],
	);
	assert.equal(saved.paused, true);

	const t = boot([{ type: "custom", customType: "plan-mode", data: JSON.parse(JSON.stringify(saved)) }]);
	await t.fire("session_start");
	assert.match(t.rows(), /pulado/);
	assert.match(t.rows(), /pausado/);
	assert.match(t.rows(), /desde a retomada/);
	assert.equal(t.plan().length, 0, "restaurar não regrava o que já está no ramo");
});

test("canal nycode:plan-state: {executing, step, done, total}, só quando o estado muda", async () => {
	const t = boot();
	await t.execute();
	const states = () => t.emitted.filter(([c]) => c === STATE).map(([, d]) => d);
	assert.deepEqual(states().at(-1), { executing: true, step: 1, done: 0, total: 3 });
	const n = states().length;
	await t.turn("sem tag");
	assert.equal(states().length, n, "sem mudança, sem evento");
	await t.turn("[DONE:1]");
	assert.deepEqual(states().at(-1), { executing: true, step: 2, done: 1, total: 3 });
	await t.turn("[DONE:2] [DONE:3]");
	await t.fire("agent_end", { messages: [{ ...say("fim"), stopReason: "stop" }] });
	assert.deepEqual(states().at(-1), { executing: false, done: 0, total: 0 });
});

/** Fonte falsa do fleet no slot de globalThis que `fleetSourceForUi()` lê. */
function fakeFleet(initial: Loose[]) {
	let list = initial;
	const subs = new Set<() => void>();
	const slot = Symbol.for("nycode.fleet.source");
	(globalThis as Record<symbol, unknown>)[slot] = {
		source: {
			list: () => list,
			onChange: (cb: () => void) => {
				subs.add(cb);
				return () => subs.delete(cb);
			},
		},
	};
	return {
		set: (l: Loose[]) => {
			list = l;
			for (const cb of [...subs]) cb();
		},
		off: () => delete (globalThis as Record<symbol, unknown>)[slot],
	};
}
const lane = (over: Loose) => ({ id: "fg-1", agent: "swarm-worker", state: "running", depth: 1, ...over });

test("D13: a linha da etapa em andamento mostra `· agente estado` das faixas com planStep === step e running; onChange redesenha", async () => {
	const fleet = fakeFleet([lane({ planStep: 2 }), lane({ id: "fg-2", agent: "outro", planStep: 1, state: "done" })]);
	try {
		const t = boot();
		await t.execute();
		assert.doesNotMatch(t.rows(), /swarm-worker/, "planStep 2 não é a etapa em andamento (1)");
		assert.doesNotMatch(t.rows(), /outro/, "faixa concluída não aparece");
		await t.turn("[DONE:1]");
		assert.match(t.rows(), /contar b\.txt · swarm-worker running/i);
		const n = t.renders();
		fleet.set([lane({ planStep: 2, state: "done" })]);
		assert.ok(t.renders() > n, "a mudança do fleet pede redesenho");
		assert.doesNotMatch(t.rows(), /swarm-worker/);
	} finally {
		fleet.off();
	}
});

test("D13: sem planStep ou sem fonte do fleet o resultado é o de hoje", async () => {
	const fleet = fakeFleet([lane({})]);
	try {
		const t = boot();
		await t.execute();
		assert.doesNotMatch(t.rows(), /swarm-worker/);
	} finally {
		fleet.off();
	}
	const t = boot();
	await t.execute();
	assert.match(t.rows(), /contar a\.txt/i);
});

test("savedTools is consumed on leave so session_tree preserves later user loadout changes", async () => {
	const fake = fakeNycode({
		active: ["read", "bash", "edit", "write", "plan_mode_complete"],
		allTools: ["read", "bash", "edit", "write", "extra", "plan_mode_complete"],
	});
	const branch: Loose[] = [];
	const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
	const ctx: Loose = {
		hasUI: true,
		abort() {},
		isIdle: () => true,
		ui: { notify() {}, setStatus() {}, setWidget() {}, select: async () => undefined, editor: async () => "", theme },
		sessionManager: { getEntries: () => branch, getBranch: () => branch },
	};
	const fire = async (event: string) => {
		for (const h of fake.handlers[event] ?? []) await h({}, ctx);
	};

	// Enter then leave plan mode.
	await fake.shortcuts[0].handler(ctx);
	await fake.shortcuts[0].handler(ctx);
	assert.deepEqual(fake.active(), ["read", "bash", "edit", "write", "plan_mode_complete"]);

	// User disables `write` (e.g. /permissions tools off write); session_tree must not re-enable it.
	fake.nycode.setActiveTools(["read", "bash", "edit", "plan_mode_complete"]);
	await fire("session_tree");
	assert.deepEqual(fake.active(), ["read", "bash", "edit", "plan_mode_complete"]);

	// User enables a previously registered inactive tool (`extra`); session_tree must not drop it.
	fake.nycode.setActiveTools(["read", "bash", "edit", "extra", "plan_mode_complete"]);
	await fire("session_tree");
	assert.deepEqual(fake.active(), ["read", "bash", "edit", "extra", "plan_mode_complete"]);

	// Rewinding via session_tree while still IN plan mode still restores the snapshot once, then consumes it.
	await fake.shortcuts[0].handler(ctx);
	await fire("session_tree");
	assert.deepEqual(fake.active(), ["read", "bash", "edit", "extra", "plan_mode_complete"]);
	fake.nycode.setActiveTools(["read", "bash", "plan_mode_complete"]);
	await fire("session_tree");
	assert.deepEqual(fake.active(), ["read", "bash", "plan_mode_complete"]);
});

test("WP-15 (#93): buildPlanResetHandoff e menu com opção opt-in de contexto limpo", () => {
	const choices = buildPlanNextActionChoices(2, true);
	assert.equal(choices[0], "Execute the plan (track progress)");
	assert.equal(choices[1], PLAN_RESET_CHOICE);
	assert.equal(buildPlanNextActionChoices(0, false).includes(PLAN_RESET_CHOICE), false);

	const handoff = buildPlanResetHandoff("/tmp/plan.md", PLAN3, [
		{ step: 1, text: "Contar a.txt", completed: false, description: "wc -l a.txt" },
	]);
	assert.match(handoff, /Plan file: \/tmp\/plan\.md/);
	assert.match(handoff, /Tier: T0 \(teste\)/);
	assert.match(handoff, /1\. Contar a\.txt/);
	assert.match(handoff, /\[DONE:n\]/);

	const noFile = buildPlanResetHandoff(undefined, "", []);
	assert.doesNotMatch(noFile, /Plan file:/);
	assert.match(noFile, /Execution Constraints/);
});

test("WP-15 (#93): escolher 'Clear context and execute the plan' compacta sem LLM, limpa exploração e mantém plan-gate", async () => {
	const fake = fakeNycode({
		active: ["read", "bash", "edit", "write", "plan_mode_complete"],
		allTools: ["read", "bash", "edit", "write", "plan_mode_complete"],
	});
	const branch: SessionEntry[] = [
		{
			type: "message",
			id: "e1",
			parentId: null,
			timestamp: "2026-12-03T10:00:00.000Z",
			message: { role: "user", content: "Explore the whole repo first", timestamp: 1 },
		},
		{
			type: "message",
			id: "e2",
			parentId: "e1",
			timestamp: "2026-12-03T10:00:01.000Z",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "Giant exploration dump from planning phase" }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "test",
				usage: {
					input: 100,
					output: 100,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 200,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: 2,
			},
		},
	];
	let nextId = 3;
	const origAppendEntry = fake.nycode.appendEntry;
	fake.nycode.appendEntry = (customType: string, data?: unknown) => {
		origAppendEntry(customType, data);
		const parentId = branch.at(-1)?.id ?? null;
		branch.push({
			type: "custom",
			id: `e${nextId++}`,
			parentId,
			timestamp: "2026-12-03T10:00:02.000Z",
			customType,
			data,
		});
	};
	const origSendMessage = fake.nycode.sendMessage;
	fake.nycode.sendMessage = (msg: Loose, opts?: Loose) => {
		origSendMessage(msg, opts);
		const parentId = branch.at(-1)?.id ?? null;
		branch.push({
			type: "custom_message",
			id: `e${nextId++}`,
			parentId,
			timestamp: "2026-12-03T10:00:03.000Z",
			customType: msg.customType,
			content: msg.content,
			display: Boolean(msg.display),
		});
	};

	let compactInvocations = 0;
	let llmSummarizerCalls = 0;
	const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
	const ctx: Loose = {
		hasUI: true,
		abort() {},
		isIdle: () => true,
		ui: {
			notify() {},
			setStatus() {},
			setWidget() {},
			select: async () => PLAN_RESET_CHOICE,
			editor: async () => "",
			theme,
		},
		sessionManager: {
			getSessionId: () => "wp15test",
			getEntries: () => branch,
			getBranch: () => branch,
		},
		compact(options?: { onComplete?: () => void; onError?: () => void }) {
			compactInvocations += 1;
			let handled: Loose;
			for (const h of fake.handlers.session_before_compact ?? []) {
				handled = h(
					{
						type: "session_before_compact",
						preparation: { firstKeptEntryId: "e1", tokensBefore: 5000 },
						branchEntries: branch,
					},
					ctx,
				);
			}
			if (handled?.compaction) {
				const parentId = branch.at(-1)?.id ?? null;
				branch.push({
					type: "compaction",
					id: `e${nextId++}`,
					parentId,
					timestamp: "2026-12-03T10:00:02.500Z",
					summary: handled.compaction.summary,
					firstKeptEntryId: handled.compaction.firstKeptEntryId,
					tokensBefore: handled.compaction.tokensBefore,
					fromHook: true,
				});
			} else {
				llmSummarizerCalls += 1;
			}
			options?.onComplete?.();
		},
	};

	await fake.cmds.plan.handler("", ctx);
	await fake.tools.plan_mode_complete.execute("t1", { plan: PLAN3 }, undefined, undefined, ctx);
	for (const h of fake.handlers.agent_end ?? []) {
		await h({ messages: [say("Plan submitted.")] }, ctx);
	}

	assert.equal(compactInvocations, 1);
	assert.equal(llmSummarizerCalls, 0);
	assert.deepEqual(fake.active(), ["read", "bash", "edit", "write", "plan_mode_complete"]);

	// Projected context contains compaction handoff + plan-mode-execute, NOT prior exploration dump.
	const projection = buildSessionProjection(branch);
	const serialized = JSON.stringify(projection.messages);
	assert.doesNotMatch(serialized, /Giant exploration dump/);
	assert.match(serialized, /Approved Plan Handoff/);
	assert.match(serialized, /Execute the plan/);

	// plan-gate remains active on the same branch!
	const gate = decidePlanGate(branch as unknown as Record<string, unknown>[]);
	assert.equal(gate.action, "block");
	assert.equal(gate.why, "no_review");
});
