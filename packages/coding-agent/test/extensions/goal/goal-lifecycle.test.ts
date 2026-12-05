// Port of the goal-lifecycle patch tests (Nycode 1.7.0) to vitest against the embedded source: /goal with a fake
// extension API (evaluator retries, failed-turn retry/pause). The original also applied the onda5-goal patch to a
// copy of the package; the embedded source already contains it, so that step has no counterpart.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, test, vi } from "vitest";
import { ENV_AGENT_DIR } from "../../../src/config.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { SUBAGENT_CHANNEL } from "../../../src/extensions/_shared/events/subagent-events.ts";
import { setCompleteBackend } from "../../../src/extensions/_shared/model/model-complete.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import goalExtension from "../../../src/extensions/goal/index.ts";

// Helper record alias for partial test stubs (no explicit `any`).
type Stub = Record<string, unknown>;
type EventHandler = (payload: unknown, ctx: unknown) => unknown;

const tmp = mkdtempSync(join(tmpdir(), "goal-life-"));
const saved = { home: process.env.HOME, agentDir: process.env[ENV_AGENT_DIR] };
beforeAll(() => {
	// /goal reads user and managed settings (hooks restrictions): never the real ones.
	process.env.HOME = tmp;
	process.env[ENV_AGENT_DIR] = join(tmp, "agent");
	setManagedSettingsPath(join(tmp, "managed-settings.json"));
});
afterAll(() => {
	setManagedSettingsPath(undefined);
	for (const [key, value] of [
		["HOME", saved.home],
		[ENV_AGENT_DIR, saved.agentDir],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(tmp, { recursive: true, force: true });
});
type StubBackend = (model: Stub, context: Stub, options: Stub) => Promise<unknown>;
// The fake backend returns partial assistant messages, so its typed signature is adapted here.
const mc = {
	setCompleteBackend: (fn: StubBackend | null) =>
		setCompleteBackend(fn as unknown as Parameters<typeof setCompleteBackend>[0]),
};

// node:test restored mocked timers after each test; vitest does not.
afterEach(() => {
	vi.useRealTimers();
});

const session: Stub = {
	provider: "anthropic",
	api: "anthropic-messages",
	id: "claude-opus-5-5",
	reasoning: true,
	thinkingLevelMap: { off: null, minimal: null, low: "low" },
	contextWindow: 1_000_000,
};
const haiku: Stub = {
	provider: "anthropic",
	api: "anthropic-messages",
	id: "claude-haiku-5-5",
	reasoning: true,
	thinkingLevelMap: { minimal: null },
	contextWindow: 1_000_000,
};
const oldHaiku: Stub = {
	provider: "anthropic",
	id: "claude-haiku-4-5-20251001",
	reasoning: true,
	contextWindow: 200_000,
};

/** The persisted session transcript the session-prefix judge replays: system prompt with tools, then two turns. */
const sessionMessages = [
	{
		role: "system",
		content: "SESSION SYSTEM",
		toolsAdded: [{ name: "read", description: "read a file", parameters: { type: "object" } }],
		timestamp: 1,
	},
	{ role: "user", content: [{ type: "text", text: "faça X" }], timestamp: 2 },
	{ role: "assistant", content: [{ type: "text", text: "feito" }], stopReason: "stop", timestamp: 3 },
];

interface SentEntry {
	content: string;
	options: Stub;
	details: Stub;
}

interface BranchEntry {
	type: string;
	customType: string;
	content?: string;
	data?: Stub;
}

interface CommandDef {
	handler: (args: string, ctx: unknown) => Promise<void> | void;
}

function harness(hasUI = true, experimental: Record<string, boolean> = {}, thinkingLevel = "off") {
	const handlers: Record<string, EventHandler[]> = {};
	const busHandlers: Record<string, Array<(data: unknown) => void>> = {};
	const sent: SentEntry[] = [];
	const notes: { text: string; level: string }[] = [];
	const branch: BranchEntry[] = [];
	const usage: unknown[][] = [];
	// The extension registers /goal and /guided-goal (ohmypi audit finding 16).
	const commands: Record<string, CommandDef> = {};
	const nycode = {
		registerCommand: (name: string, def: CommandDef) => {
			commands[name] = def;
		},
		registerMessageRenderer: () => {},
		on: (event: string, fn: EventHandler) => {
			handlers[event] = [...(handlers[event] ?? []), fn];
		},
		events: {
			on: (channel: string, fn: (data: unknown) => void) => {
				busHandlers[channel] = [...(busHandlers[channel] ?? []), fn];
			},
			emit: (channel: string, data: unknown) => {
				for (const fn of busHandlers[channel] ?? []) fn(data);
			},
		},
		sendMessage: (msg: { customType: string; content: string; details: Stub }, options: Stub) => {
			sent.push({ content: msg.content, options, details: msg.details });
			branch.push({ type: "custom_message", customType: msg.customType, content: msg.content });
		},
		appendEntry: (customType: string, data: Stub) => branch.push({ type: "custom", customType, data }),
		getSettings: () => ({ experimental }),
		getThinkingLevel: () => thinkingLevel,
		appendUsage: (...args: unknown[]) => usage.push(args),
	};
	goalExtension(nycode as unknown as ExtensionAPI);
	const ctx: {
		cwd: string;
		hasUI: boolean;
		mode?: string;
		signal?: AbortSignal;
		model: Stub;
		modelRegistry: { getAvailable: () => Stub[] };
		sessionManager: {
			getBranch: () => BranchEntry[];
			buildSessionProjection: () => { messages: typeof sessionMessages };
			getSessionId: () => string;
		};
		ui: {
			notify: (text: string, level: string) => void;
			setStatus: () => void;
			theme: { fg: (_c: string, t: string) => string };
			input?: () => Promise<string | undefined>;
			confirm?: (title: string, body: string) => Promise<boolean>;
		};
		isIdle: () => boolean;
		isProjectTrusted: () => boolean;
		waitForIdle: () => Promise<void>;
	} = {
		cwd: tmp,
		hasUI,
		model: session,
		modelRegistry: { getAvailable: () => [session, oldHaiku, haiku] },
		sessionManager: {
			getBranch: () => branch,
			buildSessionProjection: () => ({ messages: sessionMessages }),
			getSessionId: () => "sess-1",
		},
		ui: {
			notify: (text: string, level: string) => notes.push({ text, level }),
			setStatus: () => {},
			theme: { fg: (_c: string, t: string) => t },
		},
		isIdle: () => true,
		isProjectTrusted: () => true,
		waitForIdle: async () => {},
	};
	const fire = async (event: string, payload: unknown = {}) => {
		for (const fn of handlers[event] ?? []) await fn(payload, ctx);
	};
	const emit = (channel: string, data: unknown) => nycode.events.emit(channel, data);
	const command = (name = "goal"): CommandDef => {
		const def = commands[name];
		assert.ok(def, `missing command ${name}`);
		return def;
	};
	return { ctx, sent, notes, branch, usage, fire, emit, command };
}

const assistant = (stopReason = "stop", errorMessage?: string) => ({
	role: "assistant",
	stopReason,
	errorMessage,
	content: [{ type: "text", text: "feito" }],
});
const reply = (text: string, stopReason = "stop") => ({
	role: "assistant",
	content: text ? [{ type: "text", text }] : [],
	stopReason,
	usage: { totalTokens: 10 },
});

test("avaliador: Haiku mais novo por padrão, retry com orçamento maior após corte, veredito final", async () => {
	const calls: Stub[] = [];
	const replies = [reply("", "length"), reply('{"ok": true, "reason": "ok"}')];
	mc.setCompleteBackend(async (model, _c, options) => {
		calls.push({ id: model.id, ...options });
		return replies.shift();
	});
	const h = harness();
	await h.fire("session_start");
	await h.command().handler("X pronto", h.ctx);
	await h.fire("agent_end", { messages: [assistant()] });
	assert.deepEqual(
		calls.map((c) => [c.id, c.maxTokens]),
		[
			["claude-haiku-5-5", 1024],
			["claude-haiku-5-5", 4096],
		],
	);
	assert.equal(calls[0]?.reasoning, undefined, "Haiku 5.5 aceita thinking off");
	assert.match(h.sent.at(-1)?.content ?? "", /Goal achieved .*\nEvaluator \(anthropic\/claude-haiku-5-5\): ok/);
	mc.setCompleteBackend(null);
});

test("avaliador: modelo com limite declarado recebe o próprio limite de saída, sem retry de orçamento", async () => {
	const calls: Array<[unknown, unknown]> = [];
	const saved = haiku.maxTokens;
	haiku.maxTokens = 64_000;
	mc.setCompleteBackend(async (model, _c, options) => {
		calls.push([model.id, options.maxTokens]);
		return reply(`{"ok": true, "reason": "${"r".repeat(5_000)}"}`);
	});
	const h = harness();
	await h.fire("session_start");
	await h.command().handler("X pronto", h.ctx);
	await h.fire("agent_end", { messages: [assistant()] });
	haiku.maxTokens = saved;
	assert.deepEqual(calls, [["claude-haiku-5-5", 64_000]]);
	assert.match(h.sent.at(-1)?.content ?? "", /Goal achieved/);
	mc.setCompleteBackend(null);
});

test("avaliador: falha irrecuperável no Haiku cai para o modelo da sessão (com reasoning mínimo)", async () => {
	const calls: Stub[] = [];
	mc.setCompleteBackend(async (model, _c, options) => {
		calls.push({ id: model.id, reasoning: options.reasoning });
		if (model.id === "claude-haiku-5-5")
			return { ...reply(""), stopReason: "error", errorMessage: "404 not_found_error model" };
		return reply('{"ok": false, "reason": "falta Y"}');
	});
	const h = harness();
	await h.fire("session_start");
	await h.command().handler("X pronto", h.ctx);
	await h.fire("agent_start");
	await h.fire("tool_execution_start");
	await h.fire("agent_end", { messages: [assistant()] });
	assert.deepEqual(calls, [
		{ id: "claude-haiku-5-5", reasoning: undefined },
		{ id: "claude-opus-5-5", reasoning: "low" },
	]);
	assert.match(h.sent.at(-1)?.content ?? "", /Goal not yet met \(turn 1/);
	assert.equal(h.sent.at(-1)?.options.triggerTurn, true);
	mc.setCompleteBackend(null);
});

test("avaliador: 3 respostas ilegíveis pausam com aviso, goal continua ativo", async () => {
	let n = 0;
	mc.setCompleteBackend(async () => {
		n += 1;
		return reply("não sei");
	});
	const h = harness();
	await h.fire("session_start");
	await h.command().handler("X pronto", h.ctx);
	const before = h.sent.length;
	await h.fire("agent_end", { messages: [assistant()] });
	assert.equal(n, 3);
	assert.equal(h.sent.length, before, "nenhum turno novo");
	assert.match(
		h.notes.at(-1)?.text ?? "",
		/^Objetivo pausado: o avaliador falhou 3 vezes \(unreadable verdict: não sei\)/,
	);
	await h.command().handler("", h.ctx);
	assert.match(h.notes.at(-1)?.text ?? "", /^Goal active: X pronto/);
	mc.setCompleteBackend(null);
});

test("turno falho transitório: 3 retries agendados e depois pausa; rate limit pausa direto", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const h = harness();
	await h.fire("session_start");
	await h.command().handler("X pronto", h.ctx);
	for (let attempt = 1; attempt <= 3; attempt++) {
		await h.fire("agent_end", { messages: [assistant("error", "529 overloaded_error")] });
		await h.fire("agent_settled");
		assert.match(
			h.notes.at(-1)?.text ?? "",
			new RegExp(`nova tentativa em ${15 * 2 ** (attempt - 1)}s \\(${attempt}/3\\)`),
		);
		const before = h.sent.length;
		vi.advanceTimersByTime(15_000 * 2 ** (attempt - 1));
		assert.equal(h.sent.length, before + 1);
		assert.match(
			h.sent.at(-1)?.content ?? "",
			new RegExp(`^Goal retry ${attempt}/3 after a failed turn \\(overloaded`),
		);
	}
	await h.fire("agent_end", { messages: [assistant("error", "529 overloaded_error")] });
	await h.fire("agent_settled");
	assert.match(h.notes.at(-1)?.text ?? "", /^Objetivo pausado \(overloaded, após 3 tentativas automáticas\)/);

	await h.fire("input", { source: "interactive" });
	await h.fire("agent_end", { messages: [assistant("error", "429 rate_limit_error")] });
	await h.fire("agent_settled");
	assert.match(h.notes.at(-1)?.text ?? "", /^Objetivo pausado \(rate limit\)/);
});

test("turno falho: prompt do usuário cancela o retry pendente; headless só pausa; erro irrecuperável limpa", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const h = harness();
	await h.fire("session_start");
	await h.command().handler("X pronto", h.ctx);
	await h.fire("agent_end", { messages: [assistant("error", "fetch failed")] });
	await h.fire("agent_settled");
	const before = h.sent.length;
	await h.fire("input", { source: "interactive" });
	vi.advanceTimersByTime(60_000);
	assert.equal(h.sent.length, before);

	const headless = harness(false);
	await headless.fire("session_start");
	await headless.command().handler("X pronto", headless.ctx);
	await headless.fire("agent_end", { messages: [assistant("error", "fetch failed")] });
	await headless.fire("agent_settled");
	assert.match(headless.notes.at(-1)?.text ?? "", /^Objetivo pausado \(connection\)/);

	await h.fire("agent_end", { messages: [assistant("error", "401 authentication_error")] });
	await h.fire("agent_settled");
	assert.match(h.notes.at(-1)?.text ?? "", /^Objetivo encerrado após um erro sem recuperação \(authentication\)/);
});

test("NYCODE_GOAL_MODEL escolhe o avaliador", async () => {
	const ids: string[] = [];
	mc.setCompleteBackend(async (model) => {
		ids.push(String(model.id));
		return reply('{"ok": true, "reason": "r"}');
	});
	process.env.NYCODE_GOAL_MODEL = "claude-opus-5-5";
	try {
		const h = harness();
		await h.fire("session_start");
		await h.command().handler("X pronto", h.ctx);
		await h.fire("agent_end", { messages: [assistant()] });
		assert.deepEqual(ids, ["claude-opus-5-5"]);
	} finally {
		delete process.env.NYCODE_GOAL_MODEL;
		mc.setCompleteBackend(null);
	}
});

test("veredito forçado por ferramenta no Haiku (schema), texto no Opus; ferramenta rejeitada cai para texto", async () => {
	const calls: Stub[] = [];
	let rejectTool = false;
	mc.setCompleteBackend(async (model, context, options) => {
		calls.push({
			id: model.id,
			toolChoice: options.toolChoice,
			tools: (context.tools as Array<{ name: string }> | undefined)?.map((x) => x.name),
			system: context.systemPrompt,
		});
		if (options.toolChoice && rejectTool)
			return { ...reply(""), stopReason: "error", errorMessage: "400 invalid_request_error: tool_choice" };
		if (options.toolChoice)
			return {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "t1", name: "goal_verdict", arguments: { ok: false, reason: "falta Z" } },
				],
				stopReason: "toolUse",
				usage: {},
			};
		return reply('{"ok": true, "reason": "texto"}');
	});
	const h = harness();
	await h.fire("session_start");
	await h.command().handler("X pronto", h.ctx);
	await h.fire("agent_start");
	await h.fire("tool_execution_start");
	await h.fire("agent_end", { messages: [assistant()] });
	assert.deepEqual(calls[0]?.toolChoice, { type: "tool", name: "goal_verdict" });
	assert.deepEqual(calls[0]?.tools, ["goal_verdict"]);
	assert.match(String(calls[0]?.system ?? ""), /calling the goal_verdict tool/);
	assert.match(h.sent.at(-1)?.content ?? "", /Goal not yet met \(turn 1.*: falta Z/);

	calls.length = 0;
	rejectTool = true;
	await h.fire("agent_end", { messages: [assistant()] });
	assert.deepEqual(
		calls.map((c) => [c.id, !!c.toolChoice]),
		[
			["claude-haiku-5-5", true],
			["claude-haiku-5-5", false],
		],
	);
	assert.match(h.sent.at(-1)?.content ?? "", /Goal achieved/);

	calls.length = 0;
	process.env.NYCODE_GOAL_MODEL = "claude-opus-5-5";
	try {
		const o = harness();
		await o.fire("session_start");
		await o.command().handler("X pronto", o.ctx);
		await o.fire("agent_end", { messages: [assistant()] });
		assert.equal(calls[0]?.toolChoice, undefined, "Opus 5.5 não desliga thinking: sem tool_choice forçado");
	} finally {
		delete process.env.NYCODE_GOAL_MODEL;
		mc.setCompleteBackend(null);
	}
});

// ohmypi audit finding 16: /guided-goal builds a /goal (budget through main's --budget-tokens flag).
test("guided-goal: the interview becomes a /goal with check, constraints and budget", async () => {
	const h = harness();
	await h.fire("session_start");
	const answers = ["migrar o parser", "npm test verde", "sem tocar na API", "200k"];
	h.ctx.mode = "tui";
	h.ctx.ui.input = async () => answers.shift();
	await h.command("guided-goal").handler("", h.ctx);
	assert.deepEqual(h.branch.find((e) => e.type === "custom")?.data, {
		state: "active",
		condition: "migrar o parser. Done when: npm test verde. Constraints: sem tocar na API",
		budget: { tokens: 200_000 },
	});
});

test("guided-goal: refused outside the interactive mode, cancelled by an empty goal", async () => {
	const headless = harness(false);
	await headless.command("guided-goal").handler("", headless.ctx);
	assert.match(headless.notes.at(-1)?.text ?? "", /só roda no modo interativo/);
	const h = harness();
	h.ctx.mode = "tui";
	h.ctx.ui.input = async () => "";
	await h.command("guided-goal").handler("", h.ctx);
	assert.equal(h.branch.length, 0);
	assert.match(h.notes.at(-1)?.text ?? "", /cancelado/);
});

// OpenCode audit finding 07: experimental.goalSessionJudge asks the session model on the session's own messages.
describe("goalSessionJudge", () => {
	const flag = { goalSessionJudge: true };
	const verdictText = '{"ok": false, "reason": "falta Y"}';

	test("one request: session messages first, judge question last, no toolChoice, session id and thinking level", async () => {
		const calls: Stub[] = [];
		mc.setCompleteBackend(async (model, context, options) => {
			calls.push({ id: model.id, context, options });
			return reply(verdictText);
		});
		const h = harness(true, flag, "high");
		await h.fire("session_start");
		await h.command().handler("X pronto", h.ctx);
		await h.fire("agent_end", { messages: [assistant()] });
		assert.equal(calls.length, 1);
		const firstCall = calls[0];
		assert.ok(firstCall);
		const { id, context, options } = firstCall as {
			id: string;
			context: { messages: Stub[]; systemPrompt?: string };
			options: Stub;
		};
		assert.equal(id, "claude-opus-5-5");
		assert.deepEqual(context.messages.slice(0, 3), sessionMessages);
		assert.equal(
			context.systemPrompt,
			undefined,
			"system prompt and tools travel in the session's own system message",
		);
		const last = context.messages.at(-1);
		assert.ok(last);
		assert.equal(last.role, "user");
		assert.match(
			(last.content as Array<{ text: string }>)[0]?.text ?? "",
			/<goal_condition>\nX pronto\n<\/goal_condition>/,
		);
		assert.match((last.content as Array<{ text: string }>)[0]?.text ?? "", /do not call any tool/);
		assert.equal(options.toolChoice, undefined);
		assert.equal(options.sessionId, "sess-1");
		assert.equal(options.reasoning, "high");
		assert.equal(options.disableContinuation, true);
		assert.match(h.sent.at(-1)?.content ?? "", /Goal not yet met \(turn 1.*: falta Y/);
		assert.deepEqual(h.usage[0]?.slice(0, 3), ["goal", "anthropic", "claude-opus-5-5"]);
		mc.setCompleteBackend(null);
	});

	test("the verdict is attributed to the session model; flag off keeps the small judge only", async () => {
		const ids: string[] = [];
		mc.setCompleteBackend(async (model) => {
			ids.push(String(model.id));
			return reply('{"ok": true, "reason": "ok"}');
		});
		const on = harness(true, flag);
		await on.fire("session_start");
		await on.command().handler("X pronto", on.ctx);
		await on.fire("agent_end", { messages: [assistant()] });
		assert.match(on.sent.at(-1)?.content ?? "", /Evaluator \(anthropic\/claude-opus-5-5\): ok/);
		const off = harness(true);
		await off.fire("session_start");
		await off.command().handler("X pronto", off.ctx);
		await off.fire("agent_end", { messages: [assistant()] });
		assert.deepEqual(ids, ["claude-opus-5-5", "claude-haiku-5-5"]);
		mc.setCompleteBackend(null);
	});

	for (const [name, sessionReply] of [
		[
			"a tool call",
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "t", name: "read", arguments: {} }],
				stopReason: "toolUse",
				usage: {},
			},
		],
		["an unreadable reply", reply("não sei")],
		[
			"a context overflow",
			{ ...reply(""), stopReason: "error", errorMessage: "prompt is too long: context length exceeded" },
		],
		["a cut-off reply", reply("", "length")],
	] as const) {
		test(`${name} falls back to the small judge`, async () => {
			const ids: string[] = [];
			mc.setCompleteBackend(async (model) => {
				ids.push(String(model.id));
				return model.id === "claude-opus-5-5" ? sessionReply : reply('{"ok": true, "reason": "small"}');
			});
			const h = harness(true, flag);
			await h.fire("session_start");
			await h.command().handler("X pronto", h.ctx);
			await h.fire("agent_end", { messages: [assistant()] });
			assert.deepEqual(ids, ["claude-opus-5-5", "claude-haiku-5-5"]);
			assert.match(h.sent.at(-1)?.content ?? "", /Evaluator \(anthropic\/claude-haiku-5-5\): small/);
			mc.setCompleteBackend(null);
		});
	}

	test("an Esc during the session judge cancels the evaluation without falling back", async () => {
		const ids: string[] = [];
		const controller = new AbortController();
		mc.setCompleteBackend(async (model) => {
			ids.push(String(model.id));
			controller.abort();
			return { ...reply(""), stopReason: "aborted" };
		});
		const h = harness(true, flag);
		h.ctx.signal = controller.signal;
		await h.fire("session_start");
		await h.command().handler("X pronto", h.ctx);
		const before = h.sent.length;
		await h.fire("agent_end", { messages: [assistant()] });
		assert.deepEqual(ids, ["claude-opus-5-5"]);
		assert.equal(h.sent.length, before);
		mc.setCompleteBackend(null);
	});
});

// OpenCode audit finding 08: experimental.goalStallOnRepeat pauses after 3 not-met verdicts with the same reason.
describe("goalStallOnRepeat", () => {
	/** Three turns that each ran a tool, judged with `reasons` in order. */
	async function run(experimental: Record<string, boolean>, reasons: string[]) {
		const queue = [...reasons];
		mc.setCompleteBackend(async () => reply(JSON.stringify({ ok: false, reason: queue.shift() })));
		const h = harness(true, experimental);
		await h.fire("session_start");
		await h.command().handler("X pronto", h.ctx);
		const kickoffs = h.sent.length;
		for (let i = 0; i < reasons.length; i++) {
			await h.fire("agent_start");
			await h.fire("tool_execution_start");
			await h.fire("agent_end", { messages: [assistant()] });
		}
		mc.setCompleteBackend(null);
		return { h, continuations: h.sent.length - kickoffs };
	}

	test("the same reason three times in a row pauses, even though tools ran", async () => {
		const { h, continuations } = await run({ goalStallOnRepeat: true }, ["Falta Y.", "falta y", "FALTA   Y!"]);
		assert.equal(continuations, 2);
		assert.match(h.notes.at(-1)?.text ?? "", /^Objetivo pausado após 3 vereditos seguidos com o mesmo motivo/);
	});

	test("a different reason in between restarts the count", async () => {
		const { h, continuations } = await run({ goalStallOnRepeat: true }, ["falta Y", "falta Y", "falta Z", "falta Z"]);
		assert.equal(continuations, 4);
		assert.equal(h.notes.length, 0);
	});

	test("flag off: the same reasons keep the loop going", async () => {
		const { h, continuations } = await run({}, ["falta Y", "falta Y", "falta Y", "falta Y"]);
		assert.equal(continuations, 4);
		assert.equal(h.notes.length, 0);
	});

	test("the user's next prompt starts the count over after a pause", async () => {
		const queue = ["falta Y", "falta Y", "falta Y", "falta Y"];
		mc.setCompleteBackend(async () => reply(JSON.stringify({ ok: false, reason: queue.shift() })));
		const h = harness(true, { goalStallOnRepeat: true });
		await h.fire("session_start");
		await h.command().handler("X pronto", h.ctx);
		for (let i = 0; i < 3; i++) await h.fire("agent_end", { messages: [assistant()] });
		assert.match(h.notes.at(-1)?.text ?? "", /^Objetivo pausado após 3 vereditos/);
		const pauses = h.notes.length;
		await h.fire("input", { source: "interactive" });
		await h.fire("agent_end", { messages: [assistant()] });
		assert.equal(h.notes.length, pauses, "one verdict after the prompt is not a stall");
		mc.setCompleteBackend(null);
	});
});

test("WP-11 (#100): estagnação de delta pausa /goal mesmo com tool calls e registra goal-iteration", async () => {
	process.env.NYCODE_GOAL_STAGNATION_CAP = "3";
	let turn = 0;
	mc.setCompleteBackend(async () => {
		turn += 1;
		return reply(
			JSON.stringify({ ok: false, reason: `Tests still failing at src/app.ts:${10 + turn} (commit deadbeef)` }),
		);
	});
	try {
		const h = harness();
		await h.fire("session_start");
		await h.command().handler("Pass all tests", h.ctx);

		for (let i = 1; i <= 3; i++) {
			await h.fire("agent_start");
			await h.fire("tool_execution_start");
			await h.fire("agent_end", { messages: [assistant()] });
		}
		const iterEntries = h.branch.filter((e) => e.type === "custom" && e.customType === "goal-iteration");
		assert.equal(iterEntries.length, 3);
		assert.equal(iterEntries[0]?.data?.usedTools, true);
		assert.equal(iterEntries[2]?.data?.stagnantDeltaStreak, 3);
		// First 2 turns continued, 3rd paused without queueing a new continuation.
		const notMetSent = h.sent.filter((s) => s.content.startsWith("Goal not yet met"));
		assert.equal(notMetSent.length, 2);
		assert.match(h.notes.at(-1)?.text ?? "", /Objetivo pausado após 3 turnos seguidos com o mesmo bloqueio/);
	} finally {
		delete process.env.NYCODE_GOAL_STAGNATION_CAP;
		mc.setCompleteBackend(null);
	}
});

test("WP-11 (#100): NYCODE_GOAL_MAX_TURNS pausa no teto de turnos e razões distintas resetam estagnação", async () => {
	process.env.NYCODE_GOAL_MAX_TURNS = "2";
	process.env.NYCODE_GOAL_STAGNATION_CAP = "4";
	const reasons = ["Missing migration script for users table", "Typecheck failing in auth middleware"];
	mc.setCompleteBackend(async () => reply(JSON.stringify({ ok: false, reason: reasons.shift() ?? "done" })));
	try {
		const h = harness();
		await h.fire("session_start");
		await h.command().handler("Ship feature", h.ctx);

		await h.fire("agent_start");
		await h.fire("tool_execution_start");
		await h.fire("agent_end", { messages: [assistant()] });
		assert.equal(h.sent.filter((s) => s.content.startsWith("Goal not yet met")).length, 1);

		await h.fire("agent_start");
		await h.fire("tool_execution_start");
		await h.fire("agent_end", { messages: [assistant()] });
		// Turn 2 hits NYCODE_GOAL_MAX_TURNS=2 -> pauses instead of sending turn 3.
		assert.equal(h.sent.filter((s) => s.content.startsWith("Goal not yet met")).length, 1);
		assert.match(h.notes.at(-1)?.text ?? "", /NYCODE_GOAL_MAX_TURNS/);
		const iters = h.branch.filter((e) => e.type === "custom" && e.customType === "goal-iteration");
		assert.equal(iters.length, 2);
		assert.equal(iters[1]?.data?.stagnantDeltaStreak, 1);
	} finally {
		delete process.env.NYCODE_GOAL_MAX_TURNS;
		delete process.env.NYCODE_GOAL_STAGNATION_CAP;
		mc.setCompleteBackend(null);
	}
});

describe("how a failed goal says why it ended", () => {
	test("an evaluator verdict of impossible ends the goal as failed with cause impossible", async () => {
		mc.setCompleteBackend(async () => reply('{"ok": false, "impossible": true, "reason": "needs a missing key"}'));
		const h = harness();
		await h.fire("session_start");
		await h.command().handler("X pronto", h.ctx);
		await h.fire("agent_end", { messages: [assistant()] });
		const last = h.sent.at(-1);
		assert.ok(last);
		assert.match(last.content, /^Goal could not be achieved/);
		assert.equal(last.details.kind, "failed");
		assert.equal(last.details.cause, "impossible");
		assert.equal(last.options.triggerTurn, false);
		mc.setCompleteBackend(null);
	});

	test("an exhausted token budget ends the goal as failed with cause budget", async () => {
		mc.setCompleteBackend(async () => reply('{"ok": false, "reason": "falta Y"}'));
		const h = harness();
		await h.fire("session_start");
		await h.command().handler("--budget-tokens 5 X pronto", h.ctx);
		await h.fire("agent_end", { messages: [assistant()] });
		const last = h.sent.at(-1);
		assert.ok(last);
		assert.match(last.content, /^Goal could not be achieved/);
		assert.equal(last.details.kind, "failed");
		assert.equal(last.details.cause, "budget");
		mc.setCompleteBackend(null);
	});

	test("a plain not-met verdict and a met verdict carry no cause", async () => {
		const replies = [reply('{"ok": false, "reason": "falta Y"}'), reply('{"ok": true, "reason": "ok"}')];
		mc.setCompleteBackend(async () => replies.shift());
		const h = harness();
		await h.fire("session_start");
		await h.command().handler("X pronto", h.ctx);
		await h.fire("agent_end", { messages: [assistant()] });
		assert.equal(h.sent.at(-1)?.details.cause, undefined);
		await h.fire("agent_end", { messages: [assistant()] });
		assert.equal(h.sent.at(-1)?.details.kind, "achieved");
		assert.equal("cause" in (h.sent.at(-1)?.details ?? {}), false);
		mc.setCompleteBackend(null);
	});
});

describe("U02-EXT26 goal persistence, verify trust and session reset", () => {
	test("U02-EXT26-003: session_start restores persisted budget on resume and enforces it", async () => {
		mc.setCompleteBackend(async () => reply('{"ok": false, "reason": "still working"}'));
		const h = harness();
		h.branch.push({
			type: "custom",
			customType: "goal",
			data: { state: "active", condition: "finish migration", budget: { tokens: 5 } },
		});
		await h.fire("session_start");
		await h.fire("agent_end", { messages: [assistant()] });
		const last = h.sent.at(-1);
		assert.ok(last);
		assert.equal(last.details.kind, "failed");
		assert.equal(last.details.cause, "budget");
		mc.setCompleteBackend(null);
	});

	test("U02-EXT26-004: declining --verify strips it from active goal and persisted entry", async () => {
		const h = harness();
		h.ctx.ui.confirm = async () => false;
		await h.fire("session_start");
		await h.command().handler('--verify "echo untrusted" --budget-tokens 5000 ship it', h.ctx);
		const savedEntry = h.branch.find((e) => e.type === "custom" && e.customType === "goal");
		assert.deepEqual(savedEntry?.data, {
			state: "active",
			condition: "ship it",
			budget: { tokens: 5000 },
		});
	});

	test("U02-EXT26-006: session_start resets turnRetries and running subagents across sessions", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		mc.setCompleteBackend(async () => reply('{"ok": true, "reason": "done"}'));
		const h = harness();
		await h.fire("session_start");
		await h.command().handler("first goal", h.ctx);
		// Exhaust retries and leave a subagent running in the first session.
		for (let i = 0; i < 3; i++) {
			await h.fire("agent_end", { messages: [assistant("error", "529 overloaded_error")] });
			await h.fire("agent_settled");
		}
		h.emit(SUBAGENT_CHANNEL, { phase: "start", agentId: "bg-1", agentType: "worker" });

		// Starting a fresh session resets retry allowance and clears stale running subagents.
		h.branch.length = 0;
		await h.fire("session_start");
		await h.command().handler("second goal", h.ctx);
		await h.fire("agent_end", { messages: [assistant("error", "529 overloaded_error")] });
		await h.fire("agent_settled");
		assert.match(h.notes.at(-1)?.text ?? "", /nova tentativa em 15s \(1\/3\)/);
		await h.fire("agent_end", { messages: [assistant()] });
		assert.match(h.sent.at(-1)?.content ?? "", /^Goal achieved/);
		mc.setCompleteBackend(null);
	});
});
