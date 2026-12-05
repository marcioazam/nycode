import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AssistantMessage, Model } from "@nycode/ai";
import fc from "fast-check";
import { test } from "vitest";
import type { SessionEntry } from "../../../../src/core/session/session-manager.ts";
import {
	type AdvisorCommandContext,
	type AdvisorRegisterAPI,
	type AdvisorRegistry,
	type AdvisorSessionContext,
	type AdvisorToolDefinition,
	defaultConsult,
	MAX_CHARS,
	parseSpec,
	registerAdvisor,
	runAdvisor,
	TOOL,
} from "../../../../src/extensions/claude-compat/commands/agents/advisor.ts";
import {
	type ListingCommandContext,
	type ListingRegisterAPI,
	listAgentsText,
	readAgentDefs,
	registerListing,
} from "../../../../src/extensions/claude-compat/commands/agents/listing.ts";
import {
	type Clock,
	effectiveLoopDelayMs,
	type LoopCommandContext,
	type LoopRegisterAPI,
	parseInterval,
	registerLoop,
} from "../../../../src/extensions/claude-compat/commands/agents/loop.ts";
import { mkCtx, tmp } from "./command-fixtures.ts";

function advisorReg() {
	const commands: Record<
		string,
		{ description?: string; handler: (args: string, ctx: AdvisorCommandContext) => Promise<void> | void }
	> = {};
	let onSessionStart: ((event: unknown, ctx: AdvisorSessionContext) => Promise<void> | void) | undefined;
	const tools: AdvisorToolDefinition[] = [];
	let active = ["read"];
	const nycode: AdvisorRegisterAPI = {
		registerCommand: (n, o) => {
			commands[n] = o;
		},
		on: (_e, h) => {
			onSessionStart = h;
		},
		registerTool: (t) => {
			tools.push(t);
		},
		appendEntry: () => {},
		getActiveTools: () => active,
		setActiveTools: (n) => {
			active = n;
		},
	};
	return {
		nycode,
		commands,
		tools,
		active: () => active,
		sessionStart: async (ctx: AdvisorSessionContext) => {
			assert.ok(onSessionStart);
			await onSessionStart({}, ctx);
		},
	};
}

function loopReg() {
	const commands: Record<
		string,
		{ description?: string; handler: (args: string, ctx: LoopCommandContext) => Promise<void> | void }
	> = {};
	const sent: [string, unknown][] = [];
	let onAgentStart: (() => Promise<void> | void) | undefined;
	let onAgentSettled: ((event: unknown, ctx: LoopCommandContext) => Promise<void> | void) | undefined;
	let onSessionStart: (() => Promise<void> | void) | undefined;
	let onSessionShutdown: (() => Promise<void> | void) | undefined;
	function on(event: "agent_start", handler: () => Promise<void> | void): void;
	function on(
		event: "agent_settled",
		handler: (event: unknown, ctx: LoopCommandContext) => Promise<void> | void,
	): void;
	function on(event: "session_start", handler: () => Promise<void> | void): void;
	function on(event: "session_shutdown", handler: () => Promise<void> | void): void;
	function on(
		event: "agent_start" | "agent_settled" | "session_start" | "session_shutdown",
		handler: (() => Promise<void> | void) | ((event: unknown, ctx: LoopCommandContext) => Promise<void> | void),
	): void {
		if (event === "agent_start") onAgentStart = handler as () => Promise<void> | void;
		else if (event === "agent_settled") onAgentSettled = handler;
		else if (event === "session_start") onSessionStart = handler as () => Promise<void> | void;
		else onSessionShutdown = handler as () => Promise<void> | void;
	}
	const nycode: LoopRegisterAPI = {
		registerCommand: (n, o) => {
			commands[n] = o;
		},
		on,
		sendUserMessage: (t) => {
			sent.push([t, undefined]);
		},
	};
	return {
		nycode,
		commands,
		sent,
		agentStart: async () => {
			assert.ok(onAgentStart);
			await onAgentStart();
		},
		agentSettled: async (ctx: LoopCommandContext) => {
			assert.ok(onAgentSettled);
			await onAgentSettled({}, ctx);
		},
		sessionStart: async () => {
			assert.ok(onSessionStart);
			await onSessionStart();
		},
		sessionShutdown: async () => {
			assert.ok(onSessionShutdown);
			await onSessionShutdown();
		},
	};
}

function listingReg() {
	const commands: Record<
		string,
		{ description?: string; handler: (args: string, ctx: ListingCommandContext) => Promise<void> | void }
	> = {};
	const nycode: ListingRegisterAPI = {
		registerCommand: (n, o) => {
			commands[n] = o;
		},
	};
	return { nycode, commands };
}

const USAGE = {
	input: 11,
	output: 7,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 18,
	cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
};

const TEST_MODEL: Model<"anthropic-messages"> = {
	id: "m",
	name: "m",
	api: "anthropic-messages",
	provider: "p",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};

const reply = (o: Partial<AssistantMessage> = {}): AssistantMessage => ({
	role: "assistant",
	content: [{ type: "text", text: "resposta" }],
	api: "anthropic-messages",
	provider: "p",
	model: "m",
	usage: USAGE,
	stopReason: "stop",
	timestamp: 0,
	...o,
});

const REG: AdvisorRegistry = {
	find: (p, id) => (p === "p" && id === "m" ? TEST_MODEL : undefined),
	complete: async () => reply(),
};
const SPEC = { provider: "p", id: "m" };

function firstText(res: { content: { type: "text"; text: string }[] }): string {
	const item = res.content[0];
	assert.ok(item);
	return item.text;
}

function makeCustomEntry(customType: string, data: unknown): SessionEntry {
	return {
		id: "e1",
		parentId: null,
		timestamp: "1970-01-01T00:00:00.000Z",
		type: "custom",
		customType,
		data,
	};
}

test("advisor: uso/custo da resposta vai no ToolResult (sucesso)", async () => {
	const seen: [typeof SPEC, string, boolean][] = [];
	const out = await runAdvisor(SPEC, "devo?", undefined, REG, async (s, q, sig) => {
		seen.push([s, q, sig instanceof AbortSignal]);
		return reply();
	});
	assert.equal(firstText(out), "resposta");
	assert.deepEqual(out.usage, USAGE);
	assert.equal(out.isError, undefined);
	assert.deepEqual(seen, [[SPEC, "devo?", true]]);
});

test("advisor: stopReason error/aborted do provedor vira erro e PRESERVA o uso consumido", async () => {
	const err = await runAdvisor(SPEC, "q", undefined, REG, async () =>
		reply({ stopReason: "error", errorMessage: "529 overloaded", content: [] }),
	);
	assert.equal(err.isError, true);
	assert.match(firstText(err), /529 overloaded/);
	assert.deepEqual(err.usage, USAGE);
	const ab = await runAdvisor(SPEC, "q", undefined, REG, async () => reply({ stopReason: "aborted" }));
	assert.equal(ab.isError, true);
	assert.match(firstText(ab), /aborted/);
	assert.deepEqual(ab.usage, USAGE);
	const empty = await runAdvisor(SPEC, "q", undefined, REG, async () =>
		reply({ content: [{ type: "thinking", thinking: "x" }] }),
	);
	assert.match(firstText(empty), /vazia/);
	assert.deepEqual(empty.usage, USAGE);
});

test("advisor: pergunta longa é recusada sem enviar; vazia e sem modelo também", async () => {
	let called = 0;
	const consult = async () => {
		called++;
		return reply();
	};
	const long = await runAdvisor(SPEC, "x".repeat(MAX_CHARS + 1), undefined, REG, consult);
	assert.match(firstText(long), /excede o limite de 20000.*nada foi enviado/);
	assert.equal(firstText(await runAdvisor(SPEC, "x".repeat(MAX_CHARS), undefined, REG, consult)), "resposta");
	assert.equal(called, 1);
	assert.match(firstText(await runAdvisor(SPEC, "  ", undefined, REG, consult)), /vazia/);
	assert.match(firstText(await runAdvisor(undefined, "q", undefined, REG, consult)), /Nenhum advisor/);
	assert.equal(called, 1);
});

test("advisor: prazo e cancelamento do chamador chegam ao transporte como AbortSignal", async () => {
	const waits = (sig: AbortSignal) =>
		new Promise<never>((_, rej) => sig.addEventListener("abort", () => rej(new Error("abortado"))));
	const slow = await runAdvisor(SPEC, "q", undefined, REG, async (_s, _q, sig) => waits(sig), 20);
	assert.match(firstText(slow), /excedeu o prazo/);
	const ctrl = new AbortController();
	const p = runAdvisor(SPEC, "q", ctrl.signal, REG, async (_s, _q, sig) => waits(sig), 5000);
	ctrl.abort();
	assert.match(firstText(await p), /cancelado pelo usuário/);
	// provedor devolve 'aborted' por causa do prazo: usa o texto do prazo e mantém o uso
	const dl = await runAdvisor(
		SPEC,
		"q",
		undefined,
		REG,
		async (_s, _q, sig) => {
			await new Promise((r) => sig.addEventListener("abort", r));
			return reply({ stopReason: "aborted" });
		},
		20,
	);
	assert.match(firstText(dl), /prazo/);
	assert.deepEqual(dl.usage, USAGE);
	const generic = await runAdvisor(SPEC, "q", undefined, REG, async () => {
		throw new Error("rede");
	});
	assert.match(firstText(generic), /advisor falhou: rede/);
	assert.equal(generic.usage, undefined);
	const str = await runAdvisor(SPEC, "q", undefined, REG, async () => {
		throw "texto";
	});
	assert.match(firstText(str), /texto/);
});

test("advisor: transporte padrão usa modelRegistry.find/complete; modelo ausente é erro", async () => {
	const calls: [string, string, string, boolean][] = [];
	const regStub: AdvisorRegistry = {
		find: REG.find,
		complete: async (m, ctx, o) => {
			const msg0 = ctx.messages[0];
			const part0 = msg0 && Array.isArray(msg0.content) ? msg0.content[0] : undefined;
			const text = part0 && part0.type === "text" ? part0.text : "";
			calls.push([m.provider, m.id, text, o?.signal instanceof AbortSignal]);
			return reply();
		},
	};
	const ok = await defaultConsult(SPEC, "oi", new AbortController().signal, regStub);
	assert.equal(ok.usage, USAGE);
	assert.deepEqual(calls, [["p", "m", "oi", true]]);
	await assert.rejects(
		defaultConsult({ provider: "x", id: "y" }, "oi", new AbortController().signal, regStub),
		/indisponível/,
	);
});

test("advisor: registro — ferramenta inativa sem modelo, /advisor valida, ativa, persiste, restaura e desliga", async () => {
	const r = advisorReg();
	let seenReg: unknown;
	registerAdvisor(r.nycode, async (_s, _q, _sig, registry) => {
		seenReg = registry;
		return reply();
	});
	const tool = r.tools[0];
	const advisorCmd = r.commands.advisor;
	assert.ok(tool && advisorCmd);
	assert.equal(tool.defaultActive, false);
	assert.deepEqual(tool.parameters.required, ["question"]);
	const c = mkCtx();
	await advisorCmd.handler("", c.ctx);
	assert.match(c.last(), /desligado/);
	await advisorCmd.handler("semBarra", c.ctx);
	await advisorCmd.handler("x/y", c.ctx);
	assert.equal(c.lastNote().t, "error");
	assert.deepEqual(r.active(), ["read"]);
	const tctx = { modelRegistry: REG };
	assert.match(firstText(await tool.execute("1", { question: "q" }, undefined, undefined, tctx)), /Nenhum advisor/);
	await advisorCmd.handler("p/m", c.ctx);
	assert.deepEqual(r.active(), ["read", TOOL]);
	await advisorCmd.handler("", c.ctx);
	assert.match(c.last(), /p\/m/);
	const out = await tool.execute("1", { question: "devo?" }, undefined, undefined, tctx);
	assert.equal(firstText(out), "resposta");
	assert.deepEqual(out.usage, USAGE);
	assert.equal(seenReg, REG);
	assert.match(firstText(await tool.execute("1", { question: "" }, undefined, undefined, tctx)), /vazia/);
	const r2 = advisorReg();
	registerAdvisor(r2.nycode, async () => reply());
	await r2.sessionStart({
		sessionManager: {
			getEntries: () => [makeCustomEntry("claude-advisor", { model: "p/m" })],
		},
	});
	assert.deepEqual(r2.active(), ["read", TOOL]);
	await advisorCmd.handler("off", c.ctx);
	assert.deepEqual(r.active(), ["read"]);
	await r.sessionStart({
		sessionManager: {
			getEntries: () => [makeCustomEntry("claude-advisor", { model: null })],
		},
	});
	assert.deepEqual(r.active(), ["read"]);
	assert.deepEqual(parseSpec("a/b:c"), { provider: "a", id: "b:c" });
});

interface FakeTimer {
	fn: () => void;
	ms: number;
	id: number;
	live: boolean;
}

function fakeClock(): Clock & { timers: FakeTimer[] } {
	const timers: FakeTimer[] = [];
	return {
		timers,
		setTimeout: (fn: () => void, ms: number) => {
			timers.push({ fn, ms, id: timers.length, live: true });
			return timers.length - 1;
		},
		clearTimeout: (id: unknown) => {
			if (typeof id === "number") {
				const timer = timers[id];
				if (timer) timer.live = false;
			}
		},
	};
}

function timerAt(timers: FakeTimer[], index: number): FakeTimer {
	const t = timers.at(index);
	assert.ok(t, `expected timer at ${index}`);
	return t;
}

test("loop: intervalo mínimo, limites, só dispara ocioso, para em plan mode/stop/shutdown", async () => {
	assert.equal(parseInterval("5m"), 300_000);
	assert.equal(parseInterval("abc"), undefined);
	const clock = fakeClock();
	let plan = false;
	const r = loopReg();
	registerLoop(r.nycode, () => plan, clock);
	let idle = true;
	const c = mkCtx();
	c.ctx.isIdle = () => idle;
	const loopCmd = r.commands.loop;
	assert.ok(loopCmd);
	const h = loopCmd.handler;
	await h("30s oi", c.ctx);
	await h("5m --max 99 oi", c.ctx);
	await h("xx oi", c.ctx);
	assert.equal(r.sent.length, 0);
	await h("2m --max 2 verifique", c.ctx);
	assert.deepEqual(r.sent, [["verifique", undefined]]); // 1ª execução imediata, sem expandir comandos
	assert.equal(timerAt(clock.timers, 0).ms, 120_000);
	idle = false;
	timerAt(clock.timers, 0).fn(); // vence ocupado: espera settle
	assert.equal(r.sent.length, 1);
	idle = true;
	await r.agentSettled(c.ctx);
	assert.equal(r.sent.length, 2);
	assert.match(c.last(), /limite/);
	await h("", c.ctx);
	assert.match(c.last(), /Uso/);
	// plan mode
	plan = true;
	await h("2m x", c.ctx);
	assert.match(c.last(), /Plan mode/);
	plan = false;
	await h("2m x", c.ctx);
	const n = r.sent.length;
	plan = true;
	timerAt(clock.timers, -1).fn();
	assert.equal(r.sent.length, n);
	assert.match(c.last(), /plan mode/);
	plan = false;
	await h("2m y", c.ctx);
	await h("stop", c.ctx);
	assert.equal(timerAt(clock.timers, -1).live, false);
	await h("2m z", c.ctx);
	await r.sessionShutdown();
	assert.equal(timerAt(clock.timers, -1).live, false);
});

test("loop: limpa timer e estado em session_start para não disparar prompt após troca de sessão", async () => {
	const clock = fakeClock();
	const r = loopReg();
	registerLoop(r.nycode, () => false, clock);
	const c = mkCtx();
	const loopCmd = r.commands.loop;
	assert.ok(loopCmd);
	await loopCmd.handler("2m --max 3 monitorar", c.ctx);
	assert.equal(r.sent.length, 1);
	const armed = timerAt(clock.timers, 0);
	assert.equal(armed.live, true);

	await r.sessionStart();
	assert.equal(armed.live, false);
	armed.fn();
	assert.equal(r.sent.length, 1);
	await loopCmd.handler("", c.ctx);
	assert.match(c.last(), /Uso/);
});

test("loop: 5m aplica jitter cache-safe (4m45s menos duração do turno, piso 60s) sem alterar outros intervalos", async () => {
	assert.equal(parseInterval("5m"), 300_000);
	assert.equal(effectiveLoopDelayMs(300_000), 285_000);
	assert.equal(effectiveLoopDelayMs(300_000, 15_000), 270_000);
	assert.equal(effectiveLoopDelayMs(300_000, 250_000), 60_000);
	assert.equal(effectiveLoopDelayMs(120_000, 20_000), 120_000);
	assert.equal(effectiveLoopDelayMs(3_600_000, 20_000), 3_600_000);

	let now = 1_000_000;
	const clock: Clock & { timers: FakeTimer[] } = { ...fakeClock(), now: () => now };
	const r = loopReg();
	registerLoop(r.nycode, () => false, clock);
	const c = mkCtx();
	c.ctx.isIdle = () => true;
	const loopCmd = r.commands.loop;
	assert.ok(loopCmd);

	await loopCmd.handler("5m --max 3 checar", c.ctx);
	assert.equal(timerAt(clock.timers, 0).ms, 285_000);

	// Simula turno de 10s entre agent_start e agent_settled; próximo disparo ajusta para 275_000ms.
	timerAt(clock.timers, 0).fn();
	await r.agentStart();
	now += 10_000;
	await r.agentSettled(c.ctx);
	assert.equal(timerAt(clock.timers, 1).ms, 275_000);
});

test("parseInterval (property): valid 1-4 digit intervals match exact multiplier and arbitrary inputs never throw", () => {
	const unitMult = { s: 1000, m: 60_000, h: 3_600_000 } as const;
	fc.assert(
		fc.property(
			fc.integer({ min: 0, max: 9999 }),
			fc.constantFrom("s" as const, "m" as const, "h" as const),
			(n, unit) => {
				assert.equal(parseInterval(`${n}${unit}`), n * unitMult[unit]);
			},
		),
	);
	fc.assert(
		fc.property(fc.string(), (raw) => {
			const res = parseInterval(raw);
			assert.ok(res === undefined || (typeof res === "number" && Number.isFinite(res) && res >= 0));
		}),
	);
});

test("list-agents sem diretório fixo lista os agentes que o subagent resolve (embutidos e do projeto)", async () => {
	const cwd = tmp();
	mkdirSync(join(cwd, ".nycode", "agents"), { recursive: true });
	writeFileSync(join(cwd, ".nycode", "agents", "local.md"), "---\nname: local-x\ndescription: do projeto\n---\ncorpo");
	const r = listingReg();
	registerListing(r.nycode);
	const c = mkCtx({ cwd });
	const listCmd = r.commands["list-agents"];
	assert.ok(listCmd);
	await listCmd.handler("", c.ctx);
	assert.match(c.last(), /^\s+Explore\b/m);
	assert.match(c.last(), /local-x — do projeto/);
});

test("list-agents lê definições sem executar nada; ignora .md ilegível; /stop só aborta se ocupado; fleet ausente informado", async () => {
	const dir = join(tmp(), "agents");
	mkdirSync(dir);
	writeFileSync(join(dir, "a.md"), '---\nname: alfa\ndescription: "faz x"\nmodel: m1\n---\ncorpo');
	writeFileSync(join(dir, "b.md"), "sem frontmatter");
	mkdirSync(join(dir, "unreadable.md"));
	const defs = readAgentDefs(dir);
	assert.deepEqual(
		defs.map((d) => d.name),
		["alfa", "b"],
	);
	assert.match(listAgentsText(defs, undefined), /alfa \[m1\] — faz x[\s\S]*controle indisponível/);
	assert.match(listAgentsText(defs, { list: () => [{ id: "1", status: "running", secret: "x" }] }), /"id":"1"/);
	assert.doesNotMatch(listAgentsText(defs, { list: () => [{ id: "1", secret: "x" }] }), /secret/);
	const r = listingReg();
	registerListing(r.nycode, dir);
	const stopCmd = r.commands.stop;
	assert.ok(stopCmd);
	const idle = mkCtx();
	await stopCmd.handler("", idle.ctx);
	assert.match(idle.last(), /Nada em execução/);
	const busy = mkCtx({ idle: false });
	await stopCmd.handler("", busy.ctx);
	assert.deepEqual(busy.calls, ["abort"]);
	await stopCmd.handler("agents", busy.ctx);
	assert.match(busy.last(), /indisponível/);
	await stopCmd.handler("tudo", busy.ctx);
	assert.equal(busy.lastNote().t, "error");
});
