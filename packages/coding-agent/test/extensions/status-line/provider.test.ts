// Ported from zzzzzzzz-statusline-provider/provider.test.ts (docs/hud-provider-usage.md). Drives the extension with a
// fake ExtensionAPI and a settings statusLine command that dumps the stdin payload to a file. HOME and the managed
// settings path are set before the factory runs; neither is read when the module loads.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { setBypassState } from "../../../src/core/permissions/bypass-state.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import statusLine from "../../../src/extensions/status-line/index.ts";
import { FOOTER_BRIDGE_CHANNEL } from "../../../src/extensions/status-line/rows.ts";

interface ModelInfo {
	id: string;
	name: string;
	provider: string;
}
type Handler = (event: unknown, ctx: unknown) => void | Promise<void>;
type EventListener = (data: unknown) => void;
interface Payload {
	model: Record<string, unknown>;
	cost?: { total_cost_usd: number };
	context_window?: { total_output_tokens: number; current_usage: { output_tokens: number } | null };
	permission_mode?: string;
	prompt_cache?: { hit_rate: number | null; miss_count: number; last_miss_cause: string | null };
	rate_limits?: { five_hour: { used_percentage: number } };
	workspace?: { current_dir: string; project_dir: string };
}

const ANTHROPIC: ModelInfo = { id: "claude-sonnet-5-5", name: "Sonnet 5.5", provider: "anthropic" };
const GPT: ModelInfo = { id: "gpt-5.6", name: "GPT 5.6", provider: "openai-codex" };

const tmp = mkdtempSync(join(tmpdir(), "nycode-statusline-provider-"));
const home = join(tmp, "home");
const agentDir = join(home, ".nycode", "agent");
process.env.NYCODE_CODING_AGENT_DIR = agentDir;
const cwd = join(tmp, "cwd");
const out = join(tmp, "payload.json");
const savedHome = process.env.HOME;
const handlers = new Map<string, Handler[]>();
const eventListeners = new Map<string, EventListener[]>();
let model: ModelInfo | undefined = ANTHROPIC;
let sessionEntries: unknown[] = [];

const ctx = {
	cwd,
	get model() {
		return model;
	},
	thinkingLevel: "medium",
	ui: {
		theme: { fg: (_c: string, s: string) => s, bold: (s: string) => s },
		setStatus() {},
		setWidget() {},
		notify() {},
	},
	sessionManager: {
		getSessionId: () => "s1",
		getSessionFile: () => undefined,
		getSessionName: () => undefined,
		getBranch: () => sessionEntries,
		getEntries: () => sessionEntries,
	},
	modelRegistry: {
		find: () => ({ cost: { cacheRead: 0.3 } }),
	},
	getContextUsage: () => undefined,
	isProjectTrusted: () => false,
};

const fire = (name: string, event: unknown = {}): void => {
	for (const handler of handlers.get(name) ?? []) void handler(event, ctx);
};

beforeAll(() => {
	mkdirSync(cwd, { recursive: true });
	mkdirSync(join(tmp, ".git"), { recursive: true }); // cwd is a repository subdirectory
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ statusLine: { type: "command", command: `cat > '${out}'` } }),
	);
	process.env.HOME = home; // not vi.stubEnv: the vitest config unstubs envs before every test
	setManagedSettingsPath(join(tmp, "no-managed-settings.json"));
	const api = {
		on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
		events: {
			on: (channel: string, listener: EventListener) => {
				eventListeners.set(channel, [...(eventListeners.get(channel) ?? []), listener]);
				return () => {};
			},
		},
		getSettings: () => ({}),
	};
	statusLine(api as unknown as ExtensionAPI); // the fake carries only what the extension calls
});

afterAll(() => {
	fire("session_shutdown");
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	setManagedSettingsPath(undefined);
	rmSync(tmp, { recursive: true, force: true });
});

/** Fires the trigger and waits for the command (300 ms debounce) to write the new payload. */
async function payloadAfter(trigger: () => void): Promise<Payload> {
	rmSync(out, { force: true });
	trigger();
	for (let i = 0; i < 100; i++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		if (existsSync(out)) {
			const text = readFileSync(out, "utf8");
			if (text.trim().endsWith("}")) return JSON.parse(text) as Payload;
		}
	}
	throw new Error("o status line não gravou o payload");
}

const headers = {
	"anthropic-ratelimit-unified-5h-utilization": "0.42",
	"anthropic-ratelimit-unified-5h-reset": new Date(Date.now() + 3_600_000).toISOString(),
};
const respond = (): void => {
	fire("after_provider_response", { status: 200, headers });
	fire("thinking_level_select"); // the response only schedules the refresh later (message_end); this event triggers it
};

describe("status-line provider payload", () => {
	it("payload.model leva id, display_name e provider", async () => {
		model = ANTHROPIC;
		const payload = await payloadAfter(() => fire("session_start"));
		expect(payload.model).toEqual({ id: "claude-sonnet-5-5", display_name: "Sonnet 5.5", provider: "anthropic" });
	});

	it("sem modelo ativo o payload não inventa provider", async () => {
		model = undefined;
		const payload = await payloadAfter(() => fire("model_select"));
		expect(payload.model).toEqual({ id: "", display_name: "" });
		model = ANTHROPIC;
	});

	it("model_select limpa o snapshot velho: Anthropic→GPT→Anthropic não ressuscita rate_limits", async () => {
		model = ANTHROPIC;
		const withLimits = await payloadAfter(respond);
		expect(withLimits.rate_limits?.five_hour.used_percentage).toBe(42);
		model = GPT;
		const gpt = await payloadAfter(() => fire("model_select", { model: GPT }));
		expect(gpt.model.provider).toBe("openai-codex");
		expect("rate_limits" in gpt).toBe(false);
		model = ANTHROPIC;
		const back = await payloadAfter(() => fire("model_select", { model: ANTHROPIC }));
		expect(back.model.provider).toBe("anthropic");
		expect("rate_limits" in back).toBe(false); // the first pass's snapshot does not come back
		const fresh = await payloadAfter(respond);
		expect(fresh.rate_limits?.five_hour.used_percentage).toBe(42); // the next response restores it
	});

	it("troca de modelo no mesmo provider mantém rate_limits; troca de provider limpa", async () => {
		model = ANTHROPIC;
		await payloadAfter(respond);
		const opus: ModelInfo = { id: "claude-opus-5-5", name: "Opus 5.5", provider: "anthropic" };
		model = opus;
		const same = await payloadAfter(() => fire("model_select", { model: opus }));
		expect(same.rate_limits?.five_hour.used_percentage).toBe(42);
		model = GPT;
		const other = await payloadAfter(() => fire("model_select", { model: GPT }));
		expect("rate_limits" in other).toBe(false);
	});

	it("workspace.project_dir é o diretório de lançamento, mesmo dentro de um repositório", async () => {
		model = ANTHROPIC;
		const payload = await payloadAfter(() => fire("session_start"));
		expect(payload.workspace?.project_dir).toBe(cwd);
	});

	it("preserva o footer bridge e o evento thinking_level_select", async () => {
		expect(handlers.has("thinking_level_select")).toBe(true);
		expect(handlers.has("model_select")).toBe(true);
		expect(eventListeners.has(FOOTER_BRIDGE_CHANNEL)).toBe(true);

		const bridgeHandlers = new Map<string, Handler[]>();
		const bridgeChannels = new Map<string, EventListener[]>();
		let widgetFactory:
			| ((
					tui: { requestRender(): void },
					theme: { fg: (c: string, s: string) => string; bold: (s: string) => string },
			  ) => { render: (width: number) => string[] })
			| undefined;
		const bridgeApi = {
			on: (name: string, handler: Handler) =>
				bridgeHandlers.set(name, [...(bridgeHandlers.get(name) ?? []), handler]),
			events: {
				on: (channel: string, listener: EventListener) => {
					bridgeChannels.set(channel, [...(bridgeChannels.get(channel) ?? []), listener]);
					return () => {};
				},
			},
			getSettings: () => ({ statusLine: { type: "command", command: "printf 'row1\\nrow2\\n'" } }),
		};
		statusLine(bridgeApi as unknown as ExtensionAPI);

		const absorbed = new Set<string>();
		const bridgePayload = {
			footerData: { getExtensionStatuses: () => new Map([["plan-mode", "plan 2/5"]]) },
			absorbed,
		};
		for (const listener of bridgeChannels.get(FOOTER_BRIDGE_CHANNEL) ?? []) listener(bridgePayload);

		const bridgeCtx = {
			...ctx,
			hasUI: true,
			ui: {
				...ctx.ui,
				setWidget: (_key: string, factory: typeof widgetFactory) => {
					widgetFactory = factory;
				},
			},
		};
		try {
			await Promise.all((bridgeHandlers.get("session_start") ?? []).map((handler) => handler({}, bridgeCtx)));
			for (let i = 0; i < 40 && !widgetFactory; i++) {
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			expect(widgetFactory).toBeDefined();
			expect(absorbed.has("plan-mode")).toBe(true);
			if (!widgetFactory) throw new Error("expected widgetFactory to be defined");
			const rendered = widgetFactory({ requestRender() {} }, bridgeCtx.ui.theme)
				.render(120)
				.join("\n");
			expect(rendered).toContain("plan 2/5");
		} finally {
			for (const handler of bridgeHandlers.get("session_shutdown") ?? []) await handler({}, bridgeCtx);
		}
		expect(absorbed.has("plan-mode")).toBe(false);
	});

	it("acumula total_output_tokens, reflete permission_mode dinâmico e expõe prompt_cache", async () => {
		model = ANTHROPIC;
		sessionEntries = [
			{
				type: "message",
				id: "a1",
				parentId: null,
				timestamp: "",
				message: {
					role: "assistant",
					content: [],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "claude-sonnet-5-5",
					usage: {
						input: 100,
						output: 120,
						cacheRead: 0,
						cacheWrite: 100_000,
						totalTokens: 100_220,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0.375, total: 0.375 },
					},
					stopReason: "stop",
					timestamp: 0,
				},
			},
			{
				type: "message",
				id: "a2",
				parentId: "a1",
				timestamp: "",
				message: {
					role: "assistant",
					content: [],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "claude-sonnet-5-5",
					usage: {
						input: 50,
						output: 80,
						cacheRead: 0,
						cacheWrite: 105_000,
						totalTokens: 105_130,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0.39, total: 0.39 },
					},
					stopReason: "stop",
					timestamp: 600_000,
				},
			},
		];
		setBypassState(true);
		try {
			await payloadAfter(() => fire("session_start"));
			const payload = await payloadAfter(() =>
				fire("message_end", {
					message: {
						usage: {
							input: 10,
							output: 50,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 60,
							cost: { total: 0.05 },
						},
					},
				}),
			);
			expect(payload.context_window?.total_output_tokens).toBe(250);
			expect(payload.context_window?.current_usage?.output_tokens).toBe(50);
			expect(payload.cost?.total_cost_usd).toBeCloseTo(0.815, 4);
			expect(payload.permission_mode).toBe("bypassPermissions");
			expect(payload.prompt_cache).toEqual({
				hit_rate: 0,
				miss_count: 1,
				last_miss_cause: "ttl_expired",
			});
		} finally {
			setBypassState(false);
			sessionEntries = [];
		}
	});
});
