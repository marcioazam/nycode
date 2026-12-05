import type { JsonObject, Message } from "@nycode/ai";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { SingleResult } from "../../../../src/extensions/subagent/core/types.ts";
import {
	buildCappedRunSummary,
	compactArgsLine,
	formatToolCall,
	formatUsageStats,
	tailCappedActions,
} from "../../../../src/extensions/subagent/render/render.ts";
import {
	renderChainResult,
	renderParallelResult,
	renderSingleResult,
} from "../../../../src/extensions/subagent/render/render-result.ts";
import type { Theme } from "../../../../src/modes/interactive/theme/theme.ts";

const plainFg: Theme["fg"] = (_color, text) => text;
const tagTheme = {
	fg: (role: string, text: string) => `<${role}>${text}</${role}>`,
	bold: (text: string) => `*${text}*`,
} as unknown as Theme;
const mdTheme = new Proxy({} as Parameters<typeof renderSingleResult>[3] & object, {
	get: () => (text: string) => text,
});

// Arguments are wire data: the cases below feed values no JSON parser yields (cycles, odd keys) on purpose.
function makeAssistantToolCall(name: string, args: Record<string, unknown>): Message {
	return {
		role: "assistant",
		content: [{ type: "toolCall", id: "tc-1", name, arguments: args as JsonObject }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "m1",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
		timestamp: 1,
	};
}

function makeResult(over: Partial<SingleResult> = {}): SingleResult {
	return {
		agent: "worker",
		agentSource: "user",
		task: "run task",
		exitCode: 0,
		messages: [],
		stderr: "",
		usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.01, contextTokens: 15, turns: 1 },
		...over,
	};
}

describe("render/render.ts hardening (U02-EXT35-006)", () => {
	it("handles circular and BigInt tool arguments in formatToolCall without throwing", () => {
		const circular: Record<string, unknown> = { a: 1 };
		circular.self = circular;
		expect(formatToolCall("custom_tool", circular, plainFg)).toBe("custom_tool {}");
		expect(formatToolCall("custom_tool", { n: 1n }, plainFg)).toBe("custom_tool {}");
	});

	it("omits non-finite offset and limit values in formatReadCall instead of rendering NaN/Infinity", () => {
		expect(formatToolCall("read", { path: "a.ts", offset: Number.NaN, limit: 5 }, plainFg)).toBe("read a.ts:1-5");
		expect(formatToolCall("read", { path: "a.ts", offset: Number.POSITIVE_INFINITY }, plainFg)).toBe("read a.ts");
		expect(formatToolCall("read", { path: "a.ts", offset: 10, limit: Number.NaN }, plainFg)).toBe("read a.ts:10");
	});

	it("returns no actions when tailCappedActions is called with limit <= 0", () => {
		const messages = [makeAssistantToolCall("bash", { command: "echo hi" })];
		expect(tailCappedActions(messages, 0).actions).toEqual([]);
		expect(tailCappedActions(messages, -3).actions).toEqual([]);
	});

	it("property: formatToolCall, formatUsageStats, compactArgsLine, and buildCappedRunSummary strip control bytes", () => {
		const controlRe = /[\u0000-\u001f\u007f-\u009f]/;
		fc.assert(
			fc.property(
				fc.string({ maxLength: 40 }),
				fc.string({ maxLength: 80 }),
				fc.string({ maxLength: 40 }),
				(name, value, model) => {
					const stats = formatUsageStats(
						{ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.01, turns: 1 },
						model,
					);
					expect(controlRe.test(stats)).toBe(false);

					const tool = formatToolCall(name, { command: value, path: value, pattern: value }, plainFg);
					expect(controlRe.test(tool)).toBe(false);

					const compact = compactArgsLine({ value });
					expect(controlRe.test(compact)).toBe(false);

					const summary = buildCappedRunSummary([{ name, args: compact }], {
						lastTextBeforeActions: true,
						transcriptPath: value,
					});
					expect(summary.length).toBeLessThanOrEqual(2048);
					for (const line of summary.split("\n")) {
						expect(controlRe.test(line)).toBe(false);
					}
				},
			),
			{ numRuns: 40 },
		);
	});
});

describe("render/render-result.ts hardening (U02-EXT35-007)", () => {
	it("handles circular and __proto__ keys in tool arguments without crashing or mutating prototypes", () => {
		const circular: Record<string, unknown> = { ok: "yes" };
		circular.self = circular;
		const withProto: Record<string, unknown> = Object.create(null);
		withProto["\x1b[31m__proto__"] = { polluted: true };

		const result = makeResult({
			messages: [makeAssistantToolCall("custom", circular), makeAssistantToolCall("custom", withProto)],
		});

		const rendered = renderSingleResult(result, false, tagTheme, mdTheme).render(120).join("\n");
		expect(rendered).toContain("custom");
		expect(Object.prototype).not.toHaveProperty("polluted");
	});

	it("marks stopReason error/aborted with exitCode 0 as failed in chain and parallel results and avoids Step undefined", () => {
		const providerError = makeResult({ exitCode: 0, stopReason: "error", errorMessage: "rate limit" });
		const ok = makeResult({ exitCode: 0 });

		const chainCollapsed = renderChainResult([ok, providerError], false, tagTheme, mdTheme).render(120).join("\n");
		expect(chainCollapsed).toContain("1/2 steps");
		expect(chainCollapsed).toContain("Step 1:");
		expect(chainCollapsed).toContain("Step 2:");
		expect(chainCollapsed).not.toContain("Step undefined");
		expect(chainCollapsed).toContain("<error>✗</error>");

		const chainExpanded = renderChainResult([ok, providerError], true, tagTheme, mdTheme).render(120).join("\n");
		expect(chainExpanded).toContain("1/2 steps");
		expect(chainExpanded).not.toContain("Step undefined");

		const parallelCollapsed = renderParallelResult([ok, providerError], false, tagTheme, mdTheme)
			.render(120)
			.join("\n");
		expect(parallelCollapsed).toContain("1/2 tasks");
		expect(parallelCollapsed).toContain("<warning>◐</warning>");
		expect(parallelCollapsed).toContain("<error>✗</error>");

		const parallelExpanded = renderParallelResult([ok, providerError], true, tagTheme, mdTheme)
			.render(120)
			.join("\n");
		expect(parallelExpanded).toContain("1/2 tasks");
		expect(parallelExpanded).toContain("<error>✗</error>");
	});
});
