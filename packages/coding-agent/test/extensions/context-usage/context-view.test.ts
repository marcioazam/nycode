// Achado 01 (A-05): /context by category with a proportional map (window and fit), and /context injections, which
// lists prompt sections and payload changes other extensions make, keeping only names and sizes.
import type { AgentMessage } from "@nycode/agent-core";
import { describe, expect, it } from "vitest";
import { type CategoryUsage, contextCategories, usedTokens } from "../../../src/core/context-usage/breakdown.ts";
import {
	diffShapes,
	formatInjections,
	payloadShape,
	promptSections,
	SnapshotStore,
} from "../../../src/core/context-usage/capture.ts";
import { mapLegend, mapScale, usageMap } from "../../../src/core/context-usage/usage-map.ts";
import type { ExtensionAPI, ToolInfo } from "../../../src/core/extensions/types.ts";
import contextUsageExtension, { formatContextUsage } from "../../../src/extensions/context-usage/index.ts";
import { parseInfo } from "../../../src/extensions/sheet-dialogs/info.ts";

const tool = (name: string, source: string): Pick<ToolInfo, "name" | "description" | "parameters" | "sourceInfo"> => ({
	name,
	description: "d".repeat(36),
	parameters: { type: "object" } as never,
	sourceInfo: { path: name, source, scope: "temporary", origin: "top-level" },
});

const messages = [
	{ role: "system", content: "x", sections: { memory: "m".repeat(40) }, timestamp: 1 },
	{ role: "user", content: [{ type: "text", text: "u".repeat(40) }], timestamp: 1 },
	{
		role: "assistant",
		content: [
			{ type: "text", text: "a".repeat(40) },
			{ type: "thinking", thinking: "t".repeat(80) },
			{ type: "toolCall", id: "1", name: "read", arguments: { path: "p" } },
		],
		timestamp: 1,
	},
	{
		role: "toolResult",
		toolCallId: "1",
		toolName: "read",
		content: [{ type: "text", text: "r".repeat(40) }],
		timestamp: 1,
	},
] as unknown as AgentMessage[];

describe("contextCategories", () => {
	it("splits the prompt, the tools by origin and the messages by kind", () => {
		const prompt = `base ${"b".repeat(35)}<project_instructions path="a">${"p".repeat(60)}</project_instructions><available_skills>${"s".repeat(40)}</available_skills>`;
		const categories = contextCategories(
			prompt,
			[
				tool("read", "builtin"),
				tool("mcp__docs__search", "extension"),
				tool("todo", "extension"),
				tool("off", "builtin"),
			],
			["read", "mcp__docs__search", "todo"],
			messages,
			16_384,
		);
		const t = Object.fromEntries(categories.map((c) => [c.id, c.tokens]));
		expect(t["project-docs"]).toBeGreaterThan(15);
		expect(t.capabilities).toBeGreaterThan(10);
		expect(t["system-base"]).toBe(10);
		expect(t["tools-builtin"]).toBe(t["tools-extension"]);
		expect(t["tools-mcp"]).toBeGreaterThan(0);
		expect(t["messages-user"]).toBe(10);
		expect(t["messages-assistant"]).toBe(10);
		expect(t.thinking).toBe(20);
		expect(t["tool-io"]).toBeGreaterThan(10);
		expect(t["compaction-reserve"]).toBe(16_384);
		expect(usedTokens(categories)).toBe(categories.reduce((n, c) => n + c.tokens, 0) - 16_384);
	});
});

describe("usage map", () => {
	const cats: CategoryUsage[] = [
		{ id: "system-base", label: "System", tokens: 10_000 },
		{ id: "messages-user", label: "User messages", tokens: 10 },
		{ id: "compaction-reserve", label: "Compaction reserve", tokens: 20_000 },
	];

	it("scales to the window, or to 115% of the used tokens with a 10,000-token floor", () => {
		expect(mapScale("window", 5_000, 200_000)).toBe(200_000);
		expect(mapScale("window", 5_000, 0)).toBe(10_000);
		expect(mapScale("fit", 5_000, 200_000)).toBe(10_000);
		expect(mapScale("fit", 100_000, 200_000)).toBe(115_000);
	});

	it("keeps the width, gives every category a cell and puts the reserve at the end", () => {
		const map = usageMap(cats, 100_000, 40);
		expect([...map]).toHaveLength(40);
		expect(map.startsWith("SSSSU")).toBe(true);
		expect(map.endsWith("RRRRRRRR")).toBe(true);
		expect(map).toContain("·");
		const crowded = usageMap(cats, 10_010, 10);
		expect([...crowded]).toHaveLength(10);
		expect(crowded).toContain("U");
		expect(usageMap(cats.slice(0, 2), 100_000, 10)).toMatch(/^S+U·+$/);
		expect(mapLegend(cats)).toBe("S System, U User messages, R Compaction reserve, · free");
	});
});

describe("formatContextUsage", () => {
	const cats: CategoryUsage[] = [
		{ id: "system-base", label: "System", tokens: 4_000 },
		{ id: "tools-builtin", label: "Tools (built-in)", tokens: 800 },
		{ id: "thinking", label: "Thinking", tokens: 0 },
	];

	it("prints the categories with tokens, the map and its legend, readable as a sheet", () => {
		const text = formatContextUsage({ tokens: 4_800, contextWindow: 32_000, percent: 15 }, undefined, cats, "fit");
		expect(text.split("\n")).toEqual([
			"Context usage",
			"  Used:   4,800 tokens (15.0%)",
			"  Window: 32,000 tokens",
			"  Free:   27,200 tokens",
			"  System: 4,000 tokens",
			"  Tools (built-in): 800 tokens",
			expect.stringMatching(/^ {2}Map \(fit\): S+T+·+$/),
			"  Legend: S System, T Tools (built-in), · free",
		]);
		const sheet = parseInfo(text, "/home/u");
		expect(
			sheet?.lines.map((l) => (l.kind === "row" ? l.left : l.kind === "text" ? l.text.slice(0, 11) : "")),
		).toEqual([
			expect.any(String),
			"Usado",
			"Janela",
			"Livre",
			"Sistema",
			"Ferramentas (embutidas)",
			"Mapa (ajust",
			"S System, T",
		]);
	});

	it("estimates before the first response and reports a recount right after a compaction", () => {
		expect(formatContextUsage(undefined, 128_000, cats)).toContain("Used:   4,800 tokens (3.8%)");
		expect(formatContextUsage(undefined)).toContain("not available yet");
		expect(formatContextUsage({ tokens: null, contextWindow: 1000, percent: null }, undefined, cats)).toContain(
			"recalculating",
		);
	});
});

describe("injections capture", () => {
	const anthropic = () => ({
		tools: [{ name: "read", input_schema: {} }, { name: "bash" }],
		messages: [{ role: "user", content: "hello" }],
	});

	it("reads tools and messages of the three known APIs and refuses others", () => {
		expect(payloadShape("anthropic-messages", anthropic())?.tools.size).toBe(2);
		expect(
			payloadShape("openai-completions", { tools: [{ function: { name: "f" } }], messages: [] })?.tools.has("f"),
		).toBe(true);
		expect(payloadShape("openai-responses", { tools: [{ name: "g" }], input: [1, 2] })?.messages).toHaveLength(2);
		expect(payloadShape("google-generative-ai", { contents: [] })).toBeUndefined();
		expect(payloadShape("anthropic-messages", null)).toBeUndefined();
	});

	it("reports tool and message changes made after the capture", () => {
		const before = payloadShape("anthropic-messages", anthropic());
		const changed = anthropic();
		changed.tools[1] = { name: "bash", input_schema: { long: "x".repeat(400) } } as never;
		changed.tools.push({ name: "late" });
		changed.messages.push({ role: "user", content: "injected" });
		const after = payloadShape("anthropic-messages", changed);
		expect(before && after && diffShapes(before, after)).toEqual([
			{ kind: "payload-tool-change", toolName: "bash", deltaTokens: expect.any(Number) },
			{ kind: "payload-tool-change", toolName: "late", deltaTokens: 4 },
			{ kind: "payload-message-change", index: 1, deltaTokens: expect.any(Number) },
		]);
	});

	it("measures only once armed, sees later mutations, keeps no content and clears at session end", () => {
		const store = new SnapshotStore();
		let run: () => void = () => {};
		const defer = (fn: () => void) => {
			run = fn;
		};
		const payload = anthropic();
		store.capture("anthropic-messages", "m", payload, defer);
		expect(store.latest).toBeUndefined();
		store.arm();
		store.capture("anthropic-messages", "m", payload, defer);
		expect(store.latest).toMatchObject({ tools: 2, messages: 1, payloadDiffs: [] });
		payload.messages.push({ role: "user", content: `data:image/png;base64,${"A".repeat(200)}` });
		run();
		expect(store.latest?.payloadDiffs).toEqual([
			{ kind: "payload-message-change", index: 1, deltaTokens: expect.any(Number) },
		]);
		expect(JSON.stringify(store.latest)).not.toContain("base64");
		expect(JSON.stringify(store.latest)).not.toContain("hello");
		store.capture("google", "m", {}, defer);
		expect(store.latest?.payloadDiffs).toEqual([{ kind: "payload-unsupported-api", api: "google" }]);
		store.clear();
		expect(store.latest).toBeUndefined();
		expect(store.isArmed).toBe(false);
	});

	it("ignores a deferred check overtaken by a newer request", () => {
		const store = new SnapshotStore();
		store.arm();
		const pending: Array<() => void> = [];
		const first = anthropic();
		store.capture("anthropic-messages", "m", first, (fn) => pending.push(fn));
		store.capture("anthropic-messages", "m", anthropic(), (fn) => pending.push(fn));
		first.tools.push({ name: "x" });
		pending[0]?.();
		expect(store.latest).toMatchObject({ id: 2, payloadDiffs: [] });
	});

	it("lists the sections the session declares now", () => {
		const declared = promptSections([
			...messages,
			{
				role: "system",
				content: "",
				sections: { memory: null, mcp: "abcd" },
				timestamp: 2,
			} as unknown as AgentMessage,
		]);
		expect(declared).toEqual([{ name: "mcp", tokens: 1 }]);
		const store = new SnapshotStore();
		expect(formatInjections([], store)).toContain("(none)");
		expect(formatInjections(declared, store)).toContain("none captured yet");
		store.arm();
		store.capture("anthropic-messages", "claude", anthropic(), () => {});
		expect(formatInjections(declared, store)).toContain("Changed after capture: nothing");
	});
});

describe("/context command", () => {
	function setup() {
		const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
		let command: {
			handler: (args: string, ctx: unknown) => Promise<void>;
			getArgumentCompletions?: (p: string) => unknown;
		};
		const api = {
			on: (event: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, fn),
			registerCommand: (_name: string, def: typeof command) => {
				command = def;
			},
			registerTool: () => {},
			getAllTools: () => [tool("read", "builtin")],
			getActiveTools: () => ["read"],
			getSettings: () => ({}),
		} as unknown as ExtensionAPI;
		contextUsageExtension(api);
		const notes: Array<[string, string]> = [];
		const ctx = {
			hasUI: false,
			model: { api: "anthropic-messages", id: "claude", contextWindow: 200_000 },
			getSystemPrompt: () => "You are Nycode.",
			getContextUsage: () => undefined,
			sessionManager: { buildSessionProjection: () => ({ messages }) },
			ui: { notify: (m: string, l: string) => notes.push([m, l]) },
		};
		return { handlers, command: command!, ctx, notes };
	}

	it("shows the breakdown before the first turn, in fit mode on request, and the injections without UI", async () => {
		const { handlers, command, ctx, notes } = setup();
		await command.handler("", ctx);
		expect(notes.at(-1)?.[0]).toContain("Map (window)");
		await command.handler("fit", ctx);
		expect(notes.at(-1)?.[0]).toContain("Map (fit)");
		await command.handler("bogus", ctx);
		expect(notes.at(-1)).toEqual(["Usage: /context [window|fit|injections]", "error"]);
		await command.handler("injections", ctx);
		expect(notes.at(-1)?.[0]).toContain("memory: 10 tokens");
		expect(handlers.get("before_provider_request")?.({ payload: { tools: [], messages: [] } }, ctx)).toBeUndefined();
		await command.handler("injections", ctx);
		expect(notes.at(-1)?.[0]).toContain("Last request (#1, anthropic-messages, claude)");
		handlers.get("session_shutdown")?.({}, ctx);
		expect(command.getArgumentCompletions?.("f")).toEqual([{ value: "fit", label: "fit" }]);
	});
});
