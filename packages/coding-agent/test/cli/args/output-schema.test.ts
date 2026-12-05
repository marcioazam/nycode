import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, InMemoryModelsStore, type SimpleStreamOptions } from "@nycode/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOutputSchema, parseArgs } from "../../../src/cli/args/args.ts";
import type { AgentSessionRuntime } from "../../../src/core/agent-session/agent-session-runtime.ts";
import { createAgentSession } from "../../../src/core/agent-session/sdk.ts";
import { AuthStorage } from "../../../src/core/auth/auth-storage.ts";
import { ModelRuntime } from "../../../src/core/models/model-runtime.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { runPrintMode } from "../../../src/modes/print-mode.ts";
import { STRUCTURED_OUTPUT_EXIT_CODE } from "../../../src/modes/structured-output.ts";
import { createTestResourceLoader } from "../../session-builders/session-builders.ts";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nycode-output-schema-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("--output-schema parsing", () => {
	it("takes a file path", () => {
		const parsed = parseArgs(["-p", "hi", "--output-schema", "schema.json"]);
		expect(parsed.outputSchema).toBe("schema.json");
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.unknownFlags.has("output-schema")).toBe(false);
	});

	it("supports equals form for --output-schema and --json-schema", () => {
		const outEq = parseArgs(["-p", "--output-schema=schema.json", "hi"]);
		expect(outEq.outputSchema).toBe("schema.json");
		expect(outEq.diagnostics).toEqual([]);

		const jsonEq = parseArgs(["-p", '--json-schema={"type":"object"}', "hi"]);
		expect(jsonEq.jsonSchemaRaw).toBe('{"type":"object"}');
		expect(jsonEq.diagnostics).toEqual([]);

		expect(parseArgs(["--output-schema="]).diagnostics[0]?.type).toBe("error");
		expect(parseArgs(["--json-schema="]).diagnostics[0]?.type).toBe("error");
	});

	it("reports a missing path", () => {
		expect(parseArgs(["--output-schema"]).diagnostics).toEqual([
			{ type: "error", message: "--output-schema requires a JSON Schema file path" },
		]);
		expect(parseArgs(["--output-schema", "--print"]).diagnostics[0]?.type).toBe("error");
	});
});

describe("loadOutputSchema", () => {
	it("loads a JSON object", () => {
		const path = join(dir, "s.json");
		writeFileSync(path, '{"type":"object","properties":{"ok":{"type":"boolean"}}}');
		expect(loadOutputSchema(path, "print")).toEqual({
			kind: "schema",
			schema: { type: "object", properties: { ok: { type: "boolean" } } },
		});
	});

	it("is refused outside print and json modes", () => {
		const path = join(dir, "s.json");
		writeFileSync(path, "{}");
		for (const mode of ["interactive", "rpc"] as const) {
			expect(loadOutputSchema(path, mode)).toEqual({
				kind: "error",
				message: "--output-schema requires --print or --mode json",
			});
		}
	});

	it("rejects a missing file, invalid JSON and non-object JSON", () => {
		expect(loadOutputSchema(join(dir, "missing.json"), "json")).toMatchObject({ kind: "error" });
		const bad = join(dir, "bad.json");
		writeFileSync(bad, "{nope");
		expect(loadOutputSchema(bad, "print")).toMatchObject({
			kind: "error",
			message: expect.stringContaining("not valid JSON"),
		});
		const arr = join(dir, "arr.json");
		writeFileSync(arr, "[1]");
		expect(loadOutputSchema(arr, "print")).toMatchObject({
			kind: "error",
			message: expect.stringContaining("JSON Schema object"),
		});
	});
});

describe("createAgentSession outputSchema", () => {
	it("sends the schema with session requests", async () => {
		const runtime = await ModelRuntime.create({
			credentials: AuthStorage.inMemory(),
			modelsStore: new InMemoryModelsStore(),
			modelsPath: null,
			allowModelNetwork: false,
		});
		const faux = fauxProvider({ models: [{ id: "m", contextWindow: 10_000, maxTokens: 1000, input: ["text"] }] });
		runtime.registerNativeProvider(faux.provider);
		const seen: Array<SimpleStreamOptions | undefined> = [];
		faux.setResponses([
			(_context, options) => {
				seen.push(options);
				return fauxAssistantMessage('{"ok":true}');
			},
		]);
		const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
		const model = runtime.getModel("faux", "m");
		if (!model) throw new Error("the faux model is not registered");
		const { session } = await createAgentSession({
			cwd: dir,
			agentDir: dir,
			modelRuntime: runtime,
			sessionManager: SessionManager.inMemory(dir),
			resourceLoader: createTestResourceLoader(),
			model,
			noTools: "all",
			outputSchema: schema,
		});
		try {
			await session.prompt("answer");
			expect(seen[0]?.outputSchema).toEqual(schema);
		} finally {
			session.dispose();
		}
	});
});

describe("--output-last-message parsing", () => {
	it("takes a file path in long and short form and reports a missing one", () => {
		expect(parseArgs(["-p", "hi", "--output-last-message", "out.txt"]).outputLastMessage).toBe("out.txt");
		expect(parseArgs(["-p", "hi", "-o", "out.txt"]).outputLastMessage).toBe("out.txt");
		expect(parseArgs(["-o"]).diagnostics).toEqual([{ type: "error", message: "-o requires a file path" }]);
	});
});

describe("WP-11 (#100): print-mode missing assistant response with jsonSchema", () => {
	it("exits non-zero when jsonSchema is set and no assistant response is produced", async () => {
		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const fakeSession = {
				state: { messages: [] },
				sessionManager: { getHeader: () => undefined },
				subscribe: () => () => {},
				agent: { subscribe: () => () => {} },
				bindExtensions: async () => {},
				prompt: async () => {},
				waitForIdle: async () => {},
				navigateTree: async () => ({ cancelled: true }),
				reload: async () => {},
			};
			const fakeRuntime = {
				session: fakeSession,
				setRebindSession: () => {},
				takeUnreportedDiagnostics: () => [],
				dispose: async () => {},
				newSession: async () => ({ cancelled: true }),
				fork: async () => ({ cancelled: true }),
				switchSession: async () => ({ cancelled: true }),
			} as unknown as AgentSessionRuntime;

			const code = await runPrintMode(fakeRuntime, {
				mode: "text",
				jsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
			});
			expect(code).toBe(STRUCTURED_OUTPUT_EXIT_CODE);
			expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("Assistant response was empty."));
		} finally {
			errSpy.mockRestore();
		}
	});
});
