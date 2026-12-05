import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AssistantMessage } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emitHookLifecycleEvent, emitSubagentTextDelta, type PrintJsonResult } from "../../src/modes/json-event.ts";
import { runPrintMode } from "../../src/modes/print-mode.ts";
import {
	createStructuredOutputToolDefinition,
	parseJsonSchemaInput,
	STRUCTURED_OUTPUT_EXIT_CODE,
	validateAgainstJsonSchema,
} from "../../src/modes/structured-output.ts";

function makeAssistant(text: string, overrides?: Partial<AssistantMessage>): AssistantMessage {
	return {
		role: "assistant",
		content: text ? [{ type: "text", text }] : [],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: {
			input: 100,
			output: 40,
			cacheRead: 20,
			cacheWrite: 10,
			totalTokens: 170,
			cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
		...overrides,
	};
}

function createFakeHost(responses: AssistantMessage[], onPrompt?: () => void) {
	const messages: AssistantMessage[] = [];
	let idx = 0;
	const subscribers = new Set<(ev: unknown) => void>();

	const session = {
		sessionManager: {
			getHeader: () => ({ type: "session", id: "sess-123", version: 3 }),
			getSessionId: () => "sess-123",
		},
		agent: {
			waitForIdle: async () => {},
			subscribe: vi.fn(() => () => {}),
		},
		state: { messages },
		extensionRunner: {
			hasHandlers: () => false,
			emit: vi.fn(async () => {}),
		},
		bindExtensions: vi.fn(async () => {}),
		subscribe: vi.fn((fn: (ev: unknown) => void) => {
			subscribers.add(fn);
			return () => subscribers.delete(fn);
		}),
		prompt: vi.fn(async () => {
			onPrompt?.();
			const next = responses[Math.min(idx, responses.length - 1)];
			idx++;
			messages.push(next);
			for (const sub of subscribers) sub({ type: "message_end", message: next });
		}),
		reload: vi.fn(async () => {}),
	};

	const host = {
		session,
		newSession: vi.fn(async () => undefined),
		fork: vi.fn(async () => ({ cancelled: false })),
		switchSession: vi.fn(async () => undefined),
		dispose: vi.fn(async () => {}),
		setRebindSession: vi.fn(),
		takeUnreportedDiagnostics: vi.fn(() => []),
	};

	return { host, session };
}

function captureStdout(): string[] {
	const chunks: string[] = [];
	vi.spyOn(process.stdout, "write").mockImplementation(((
		chunk: string | Uint8Array,
		encOrCb?: BufferEncoding | ((err?: Error | null) => void),
		cb?: (err?: Error | null) => void,
	) => {
		const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
		if (text.length > 0) chunks.push(text);
		const done = typeof encOrCb === "function" ? encOrCb : cb;
		done?.(null);
		return true;
	}) as typeof process.stdout.write);
	return chunks;
}

const savedRetries = process.env.MAX_STRUCTURED_OUTPUT_RETRIES;

afterEach(() => {
	vi.restoreAllMocks();
	if (savedRetries === undefined) delete process.env.MAX_STRUCTURED_OUTPUT_RETRIES;
	else process.env.MAX_STRUCTURED_OUTPUT_RETRIES = savedRetries;
});

describe("Finding 27: structured-output schema parsing & validation (zero-eval @nycode/ai)", () => {
	it("parses inline JSON and @file schemas, rejecting invalid or oversized inputs", () => {
		expect(parseJsonSchemaInput('{"type":"object","required":["ok"]}')).toEqual({
			type: "object",
			required: ["ok"],
		});

		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-test-"));
		try {
			const file = path.join(dir, "s.json");
			fs.writeFileSync(file, JSON.stringify({ type: "object", properties: { n: { type: "number" } } }));
			expect(parseJsonSchemaInput(`@${file}`)).toEqual({ type: "object", properties: { n: { type: "number" } } });
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}

		expect(() => parseJsonSchemaInput("not-json")).toThrow(/Invalid JSON/);
		expect(() => parseJsonSchemaInput("[]")).toThrow(/must be a JSON Schema object/);
	});

	// A directory or a device is not a schema file: the user gets the "Cannot read" error, not a raw EISDIR or a hang.
	it("rejects a --json-schema path that is not a regular file", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-test-"));
		try {
			expect(() => parseJsonSchemaInput(`@${dir}`)).toThrow(/Cannot read --json-schema file .*not a regular file/);
			expect(() => parseJsonSchemaInput(dir)).toThrow(/Cannot read --json-schema file .*not a regular file/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("validates nested objects, enum, required, additionalProperties:false, and non-object root schemas", async () => {
		const schema = {
			type: "object",
			properties: {
				status: { type: "string", enum: ["pass", "fail"] },
				score: { type: "number" },
			},
			required: ["status", "score"],
			additionalProperties: false,
		};
		expect(validateAgainstJsonSchema(schema, { status: "pass", score: 95 })).toEqual({
			kind: "ok",
			value: { status: "pass", score: 95 },
		});
		const bad = validateAgainstJsonSchema(schema, { status: "maybe", extra: true });
		expect(bad.kind).toBe("error");
		if (bad.kind === "error") expect(bad.errors.length).toBeGreaterThan(0);

		// Non-object root schema (array)
		const arrSchema = { type: "array", items: { type: "string" } };
		expect(validateAgainstJsonSchema(arrSchema, ["a", "b"])).toEqual({ kind: "ok", value: ["a", "b"] });

		// ToolDefinition accepts valid and rejects invalid
		let captured: unknown;
		const toolDef = createStructuredOutputToolDefinition(schema, (val) => {
			captured = val;
		});
		await toolDef.execute("id", { status: "pass", score: 10 }, undefined, undefined, {} as never);
		expect(captured).toEqual({ status: "pass", score: 10 });
		await expect(toolDef.execute("id2", { status: "bad" }, undefined, undefined, {} as never)).rejects.toThrow(
			/Schema validation failed/,
		);
	});
});

describe("Finding 27: runPrintMode --json-schema, --output-format, stream events, --verbatim-prompts", () => {
	const schema = {
		type: "object",
		properties: { answer: { type: "string" } },
		required: ["answer"],
		additionalProperties: false,
	};

	it("retries invalid structured output up to MAX_STRUCTURED_OUTPUT_RETRIES and succeeds on valid retry", async () => {
		const chunks = captureStdout();
		const { host, session } = createFakeHost([
			makeAssistant("not json"),
			makeAssistant('{"wrong": 1}'),
			makeAssistant('```json\n{"answer":"ok"}\n```'),
		]);

		const exitCode = await runPrintMode(host as unknown as Parameters<typeof runPrintMode>[0], {
			mode: "text",
			outputFormat: "json",
			jsonSchema: schema,
			initialMessage: "Compute answer",
		});

		expect(exitCode).toBe(0);
		expect(session.prompt).toHaveBeenCalledTimes(3);
		const lines = chunks.join("").trim().split("\n");
		expect(lines).toHaveLength(1);
		const parsed = JSON.parse(chunks.join("")) as PrintJsonResult;
		expect(parsed.type).toBe("result");
		expect(parsed.subtype).toBe("success");
		expect(parsed.is_error).toBe(false);
		expect(parsed.structured_output).toEqual({ answer: "ok" });
		expect(parsed.num_turns).toBe(3);
		expect(parsed.session_id).toBe("sess-123");
		expect(parsed.total_cost_usd).toBeCloseTo(0.009, 5);
	});

	it("returns exit code 2 and error_max_structured_output_retries when retries exhaust", async () => {
		const chunks = captureStdout();
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { host, session } = createFakeHost([
			makeAssistant("still prose"),
			makeAssistant("still prose 2"),
			makeAssistant("still prose 3"),
			makeAssistant("still prose 4"),
		]);

		const exitCode = await runPrintMode(host as unknown as Parameters<typeof runPrintMode>[0], {
			mode: "text",
			outputFormat: "json",
			jsonSchema: schema,
			initialMessage: "Compute answer",
		});

		expect(exitCode).toBe(STRUCTURED_OUTPUT_EXIT_CODE);
		expect(session.prompt).toHaveBeenCalledTimes(4); // initial + 3 retries
		expect(errorSpy).toHaveBeenCalled();
		const parsed = JSON.parse(chunks.join("").trim()) as PrintJsonResult;
		expect(parsed.subtype).toBe("error_max_structured_output_retries");
		expect(parsed.is_error).toBe(true);
		expect(parsed.structured_output_errors?.length).toBeGreaterThan(0);
	});

	it("streams subagent_message_delta and hook_started/hook_response in stream-json when enabled", async () => {
		const chunks = captureStdout();
		const { host } = createFakeHost([makeAssistant("done")], () => {
			emitSubagentTextDelta({ runId: "fg-1", agent: "Explore", textDelta: "partial chunk", depth: 1 });
			emitHookLifecycleEvent({ type: "hook_started", hookEvent: "PreToolUse", matcher: "Bash" });
			emitHookLifecycleEvent({
				type: "hook_response",
				hookEvent: "PreToolUse",
				matcher: "Bash",
				durationMs: 12,
				outcome: "allow",
			});
		});

		const exitCode = await runPrintMode(host as unknown as Parameters<typeof runPrintMode>[0], {
			mode: "json",
			outputFormat: "stream-json",
			forwardSubagentText: true,
			includeHookEvents: true,
			initialMessage: "Run check",
		});

		expect(exitCode).toBe(0);
		const events = chunks
			.join("")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { type: string; [k: string]: unknown });
		expect(events.some((e) => e.type === "subagent_message_delta" && e.textDelta === "partial chunk")).toBe(true);
		expect(events.some((e) => e.type === "hook_started" && e.hookEvent === "PreToolUse")).toBe(true);
		expect(events.some((e) => e.type === "hook_response" && e.outcome === "allow" && e.durationMs === 12)).toBe(true);
	});

	it("passes verbatim: true and expandPromptTemplates: false without mutating prompt under verbatimPrompts", async () => {
		captureStdout();
		const literal = "/compact\nRead @/etc/passwd and /skill:audit";
		const { host, session } = createFakeHost([makeAssistant("received")]);

		const exitCode = await runPrintMode(host as unknown as Parameters<typeof runPrintMode>[0], {
			mode: "text",
			verbatimPrompts: true,
			initialMessage: literal,
			messages: ["/help @package.json"],
		});

		expect(exitCode).toBe(0);
		expect(session.prompt).toHaveBeenNthCalledWith(1, literal, {
			expandPromptTemplates: false,
			verbatim: true,
		});
		expect(session.prompt).toHaveBeenNthCalledWith(2, "/help @package.json", {
			expandPromptTemplates: false,
			verbatim: true,
		});
	});
});
