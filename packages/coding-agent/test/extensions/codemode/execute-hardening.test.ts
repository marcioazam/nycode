import type { AgentTool } from "@nycode/agent-core";
import * as fc from "fast-check";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import type { ExtensionToolContext } from "../../../src/core/extensions/types.ts";
import type { SessionEntry } from "../../../src/core/session/session-manager.ts";
import { CODEMODE_STORE_ENTRY_TYPE, readCodemodeStore } from "../../../src/extensions/codemode/execute/store.ts";
import { executeCodemode } from "../../../src/extensions/codemode/execute.ts";
import { blankLiterals } from "../../../src/extensions/codemode/precheck.ts";

function makeReadTool(): AgentTool {
	return {
		name: "read",
		label: "Read",
		description: "Read a file.",
		parameters: Type.Object({ path: Type.String() }),
		execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
	};
}

function makeFakeContext(overrides: {
	tools?: readonly AgentTool[];
	executeTool?: ExtensionToolContext["executeTool"];
	classify?: (...args: unknown[]) => Promise<unknown>;
}): ExtensionToolContext {
	const classifierModel = { provider: "mock", id: "clf" };
	return {
		cwd: "/",
		tools: overrides.tools ?? [makeReadTool()],
		executeTool:
			overrides.executeTool ??
			(async (name, args) => ({
				toolCall: { type: "toolCall", id: "call/1", name, arguments: (args as Record<string, unknown>) ?? {} },
				result: { content: [{ type: "text", text: "validated" }], details: {} },
				isError: false,
			})),
		sessionManager: {
			getSessionId: () => "session-1",
			getBranch: () => [],
		},
		modelRegistry: {
			getModelsOfType: () => [classifierModel],
			getAvailableOfType: async () => [classifierModel],
			getModelOfType: (type: string, provider: string, id: string) =>
				type === "classifier" && provider === "mock" && id === "clf" ? classifierModel : undefined,
			classify: overrides.classify ?? (async () => ({ stopReason: "stop", results: {} })),
			generateImages: async () => ({ stopReason: "stop", output: [] }),
		},
	} as unknown as ExtensionToolContext;
}

describe("codemode execute hardening (U02-EXT38-002)", () => {
	it("routes non-object arguments on speculative tools to ctx.executeTool instead of throwing in callKey", async () => {
		const executeTool = vi.fn<ExtensionToolContext["executeTool"]>(async (name) => ({
			toolCall: { type: "toolCall", id: "call/1", name, arguments: {} },
			result: { content: [{ type: "text", text: "invalid params" }], details: {} },
			isError: true,
		}));
		const ctx = makeFakeContext({ executeTool });
		const result = await executeCodemode(
			"cm-1",
			{ code: "try { await tools.read(null); } catch (e) { text(e.message); }" },
			undefined,
			undefined,
			ctx,
			{ payloads: true },
		);
		expect(result.isError).toBeUndefined();
		expect(executeTool).toHaveBeenCalledTimes(1);
		expect(executeTool).toHaveBeenCalledWith(
			"read",
			null,
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
		expect(result.details.calls).toHaveLength(1);
		expect(result.details.calls[0]?.status).toBe("error");
		expect(result.details.calls[0]?.durationMs).toBeTypeOf("number");
	});

	it("marks a nested call as error (not cancelled) with durationMs when executeTool rejects", async () => {
		const ctx = makeFakeContext({
			executeTool: async () => {
				throw new Error("transport exploded");
			},
		});
		const result = await executeCodemode(
			"cm-2",
			{ code: 'try { await tools.read({ path: "a.txt" }); } catch (e) { text(e.message); }' },
			undefined,
			undefined,
			ctx,
		);
		expect(result.isError).toBeUndefined();
		expect(result.details.calls).toHaveLength(1);
		expect(result.details.calls[0]?.status).toBe("error");
		expect(result.details.calls[0]?.error).toContain("transport exploded");
		expect(result.details.calls[0]?.durationMs).toBeTypeOf("number");
	});

	it("marks a models.classify call as error (not cancelled) when classify rejects", async () => {
		const ctx = makeFakeContext({
			classify: async () => {
				throw new Error("provider down");
			},
		});
		const code = `
			const m = await models.getModelOfType("classifier", "mock", "clf");
			try {
				await models.classify(m, {
					state: {},
					questions: { q: { type: "bool", instructions: "ok?", criteria: { true: "y", false: "n" } } },
				});
			} catch (e) {
				text(e.message);
			}
		`;
		const result = await executeCodemode("cm-3", { code }, undefined, undefined, ctx, { models: true });
		expect(result.isError).toBeUndefined();
		expect(result.details.calls).toHaveLength(1);
		expect(result.details.calls[0]?.status).toBe("error");
		expect(result.details.calls[0]?.error).toContain("provider down");
		expect(result.details.calls[0]?.durationMs).toBeTypeOf("number");
	});

	it("ignores malformed codemode-store entries where set is an array", () => {
		const branch = [
			{
				type: "custom",
				id: "1",
				parentId: null,
				timestamp: "2026-01-01T00:00:00Z",
				customType: CODEMODE_STORE_ENTRY_TYPE,
				data: { set: ["not-a-record"], delete: [] },
			},
			{
				type: "custom",
				id: "2",
				parentId: "1",
				timestamp: "2026-01-01T00:00:01Z",
				customType: CODEMODE_STORE_ENTRY_TYPE,
				data: { set: { ok: 1 }, delete: [] },
			},
		] as unknown as SessionEntry[];
		expect(readCodemodeStore(branch)).toEqual({ ok: 1 });
	});
});

describe("codemode property tests", () => {
	it("blankLiterals preserves string length and every newline position", () => {
		const tokenArb = fc.oneof(
			fc.constantFrom(
				"tools.read",
				"// comment\n",
				"/* block\ncomment */",
				"'str'",
				'"str"',
				"`tpl $" + "{x}`",
				"\\",
				"\n",
				"{",
				"}",
			),
			fc.string({ maxLength: 16 }),
		);
		fc.assert(
			fc.property(fc.array(tokenArb, { maxLength: 20 }), (tokens) => {
				const source = tokens.join("");
				const blanked = blankLiterals(source);
				expect(blanked.length).toBe(source.length);
				for (let i = 0; i < source.length; i++) {
					expect(blanked[i] === "\n").toBe(source[i] === "\n");
				}
			}),
			{ numRuns: 100 },
		);
	});

	it("readCodemodeStore matches sequential Map set/delete semantics", () => {
		const safeKey = fc.string({ minLength: 1, maxLength: 8 }).filter((k) => k !== "__proto__");
		const entryArb = fc.record({
			set: fc.dictionary(safeKey, fc.oneof(fc.integer(), fc.string(), fc.boolean())),
			delete: fc.array(safeKey, { maxLength: 4 }),
		});
		fc.assert(
			fc.property(fc.array(entryArb, { maxLength: 10 }), (ops) => {
				const branch = ops.map((data, index) => ({
					type: "custom",
					id: String(index),
					parentId: index === 0 ? null : String(index - 1),
					timestamp: "2026-01-01T00:00:00Z",
					customType: CODEMODE_STORE_ENTRY_TYPE,
					data,
				})) as unknown as SessionEntry[];
				const expected = new Map<string, unknown>();
				for (const op of ops) {
					for (const k of op.delete) expected.delete(k);
					for (const [k, v] of Object.entries(op.set)) expected.set(k, v);
				}
				expect(readCodemodeStore(branch)).toEqual(Object.fromEntries(expected));
			}),
			{ numRuns: 100 },
		);
	});
});
