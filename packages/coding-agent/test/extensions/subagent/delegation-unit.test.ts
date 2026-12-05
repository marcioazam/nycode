// Unit regression and property tests for subagent/delegation.ts (U02-EXT34-007).
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI, ToolDefinition } from "../../../src/core/extensions/types.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import {
	completedTurnPrefix,
	MAX_OUTPUT_SCHEMA_CHARS,
	OUTPUT_FILE_ENV,
	OUTPUT_SCHEMA_ENV,
	outputSchemaError,
	registerStructuredOutput,
	STRUCTURED_OUTPUT_TOOL,
	toolSchemaFor,
	withForkModel,
} from "../../../src/extensions/subagent/delegation.ts";
import { assistantMsg, userMsg } from "../../session-builders/session-builders.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("subagent/delegation unit & property tests", () => {
	// U02-EXT34-007: JSON.stringify(undefined) returns undefined; writing it to fs.writeFileSync threw ERR_INVALID_ARG_TYPE.
	it("rejects wrapped structured_output calls with missing result instead of passing undefined to writeFileSync (U02-EXT34-007)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-deleg-unit-"));
		dirs.push(dir);
		const outFile = join(dir, "structured.json");
		let registered: ToolDefinition | undefined;
		const api = {
			registerTool: (tool: ToolDefinition) => {
				registered = tool;
			},
			on: () => {},
		};
		registerStructuredOutput(api as unknown as ExtensionAPI, {
			[OUTPUT_SCHEMA_ENV]: JSON.stringify({ type: "string" }),
			[OUTPUT_FILE_ENV]: outFile,
		});
		expect(registered?.name).toBe(STRUCTURED_OUTPUT_TOOL);
		if (!registered) return;
		await expect(registered.execute("call-1", {}, undefined, undefined, {} as never)).rejects.toThrow(
			/undefined result/,
		);
		expect(existsSync(outFile)).toBe(false);
	});

	it("completedTurnPrefix never ends on a user message and leaves no pending toolCall in the returned prefix", () => {
		type Step =
			| { kind: "user"; text: string }
			| { kind: "assistant"; text: string; calls: string[] }
			| { kind: "toolResult"; id: string };

		const idArb = fc.constantFrom("t1", "t2", "t3", "t4");
		const stepArb: fc.Arbitrary<Step> = fc.oneof(
			fc.record({ kind: fc.constant("user" as const), text: fc.string({ maxLength: 20 }) }),
			fc.record({
				kind: fc.constant("assistant" as const),
				text: fc.string({ maxLength: 20 }),
				calls: fc.array(idArb, { maxLength: 2 }),
			}),
			fc.record({ kind: fc.constant("toolResult" as const), id: idArb }),
		);

		fc.assert(
			fc.property(fc.array(stepArb, { maxLength: 20 }), (steps) => {
				const sm = SessionManager.inMemory("/tmp");
				for (const step of steps) {
					if (step.kind === "user") {
						sm.appendMessage(userMsg(step.text));
					} else if (step.kind === "assistant") {
						const base = assistantMsg(step.text);
						const content = [
							...base.content,
							...step.calls.map((id) => ({
								type: "toolCall" as const,
								id,
								name: "read",
								arguments: {},
							})),
						];
						sm.appendMessage({ ...base, content });
					} else {
						sm.appendMessage({
							role: "toolResult",
							toolCallId: step.id,
							toolName: "read",
							content: [{ type: "text", text: "ok" }],
							isError: false,
							timestamp: Date.now(),
						});
					}
				}
				const entries = sm.getBranch();
				const prefix = completedTurnPrefix(entries);
				expect(prefix.length).toBeLessThanOrEqual(entries.length);
				for (let i = 0; i < prefix.length; i++) expect(prefix[i]).toBe(entries[i]);
				const last = prefix.at(-1);
				if (last?.type === "message") expect(last.message.role).not.toBe("user");
				const pending = new Set<string>();
				for (const entry of prefix) {
					if (entry.type !== "message") continue;
					if (entry.message.role === "assistant") {
						for (const block of entry.message.content) {
							if (block.type === "toolCall") pending.add(block.id);
						}
					} else if (entry.message.role === "toolResult") {
						pending.delete(entry.message.toolCallId);
					}
				}
				expect(pending.size).toBe(0);
			}),
			{ numRuns: 80 },
		);
	});

	it("withForkModel strips --model/--thinking flag pairs and appends the parent model at the tail", () => {
		const tokenArb = fc.oneof(
			fc.constant("--model"),
			fc.constant("--thinking"),
			fc.constant("--mode"),
			fc.constant("json"),
			fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s !== "--model" && s !== "--thinking"),
		);
		fc.assert(
			fc.property(
				fc.array(tokenArb, { maxLength: 20 }),
				fc.string({ minLength: 1, maxLength: 24 }),
				(args, model) => {
					const out = withForkModel(args, model);
					expect(out.slice(-2)).toEqual(["--model", model]);
					const head = out.slice(0, -2);
					expect(head.includes("--model")).toBe(false);
					expect(head.includes("--thinking")).toBe(false);
				},
			),
			{ numRuns: 80 },
		);
	});

	it("outputSchemaError rejects non-objects and oversized schemas, and accepts small plain objects", () => {
		const nonObject = fc.oneof(
			fc.constant(null),
			fc.constant(undefined),
			fc.boolean(),
			fc.integer(),
			fc.string({ maxLength: 20 }),
			fc.array(fc.integer(), { maxLength: 5 }),
		);
		fc.assert(
			fc.property(nonObject, (value) => {
				expect(outputSchemaError(value)).toMatch(/JSON Schema object/);
			}),
			{ numRuns: 50 },
		);
		fc.assert(
			fc.property(
				fc.dictionary(fc.string({ maxLength: 8 }), fc.string({ maxLength: 16 }), { maxKeys: 6 }),
				(obj) => {
					expect(outputSchemaError(obj)).toBeUndefined();
				},
			),
			{ numRuns: 50 },
		);
		expect(outputSchemaError({ pad: "x".repeat(MAX_OUTPUT_SCHEMA_CHARS) })).toMatch(/over/);
	});

	it("toolSchemaFor unwraps object schemas and wraps non-object schemas under result", () => {
		fc.assert(
			fc.property(fc.constantFrom("string", "number", "boolean", "array", "integer"), (kind) => {
				const raw = { type: kind };
				const res = toolSchemaFor(raw);
				expect(res.wrapped).toBe(true);
				expect(res.schema).toEqual({ type: "object", properties: { result: raw }, required: ["result"] });
			}),
			{ numRuns: 20 },
		);
		const objSchema = { type: "object", properties: { ok: { type: "boolean" } } };
		expect(toolSchemaFor(objSchema)).toEqual({ schema: objSchema, wrapped: false });
	});
});
