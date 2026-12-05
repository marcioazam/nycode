// Helpers of the tool tests: a temporary working directory per test, a minimal execution API, and runners that
// collect what a tool streamed and reported. The directories are removed when the importing suite ends.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@nycode/chord/context";
import { BACKGROUND_CONTEXT } from "@nycode/chord/context";
import type { JsonValue } from "@nycode/chord/json";
import type { ToolDiagnostic, ToolExecutionApi, ToolExecutionResult, ToolRegistration } from "@nycode/durable";
import { afterAll } from "vitest";
import type { ExecutionEnv } from "../../src/env/index.ts";
import { NodeExecutionEnv } from "../../src/env/node.ts";

const tempDirs: string[] = [];

afterAll(() => {
	for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

export function createTempDir(): string {
	const dir = join(tmpdir(), `nycode-durable-tools-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	tempDirs.push(dir);
	return dir;
}

export function createEnv(): NodeExecutionEnv {
	return new NodeExecutionEnv({ cwd: createTempDir() });
}

/** A minimal execution API: the environment, collected output and diagnostics, and nothing durable. */
export function fakeApi(env: ExecutionEnv | undefined): {
	api: ToolExecutionApi;
	output: string[];
	diagnostics: ToolDiagnostic[];
} {
	const output: string[] = [];
	const diagnostics: ToolDiagnostic[] = [];
	const api = {
		taskId: 1,
		conversationId: 1,
		callId: "call",
		env,
		output: (chunk: string | Uint8Array) =>
			output.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)),
		retainedOutput: () => ({ text: output.join(""), truncated: false }),
		diagnostic: (diagnostic: ToolDiagnostic) => diagnostics.push(diagnostic),
		details: async () => {},
		// No model: `read` treats it as one that sees images.
		agent: async () => ({}),
	} as unknown as ToolExecutionApi;
	return { api, output, diagnostics };
}

export async function run(
	tool: ToolRegistration,
	args: JsonValue,
	env: ExecutionEnv | undefined,
	context: Context = BACKGROUND_CONTEXT,
): Promise<ToolExecutionResult & { streamed: string[]; reported: ToolDiagnostic[] }> {
	const { api, output, diagnostics } = fakeApi(env);
	// The coding tools never park.
	const result = (await tool.execute(args, api, context)) as ToolExecutionResult;
	return { ...result, streamed: output, reported: diagnostics };
}

/** Run a tool expected to throw; returns the error with what it streamed and reported first. */
export async function runFailing(
	tool: ToolRegistration,
	args: JsonValue,
	env: ExecutionEnv,
): Promise<{ error: Error; streamed: string[]; reported: ToolDiagnostic[] }> {
	const { api, output, diagnostics } = fakeApi(env);
	try {
		await tool.execute(args, api, BACKGROUND_CONTEXT);
	} catch (error) {
		return { error: error as Error, streamed: output, reported: diagnostics };
	}
	throw new Error("Expected the tool to throw");
}

export function textOutput(result: ToolExecutionResult): string {
	return (result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

export function diagnosticText(result: ToolExecutionResult): string {
	return (result.diagnostics ?? []).map((diagnostic) => diagnostic.message).join("\n");
}

export function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve = () => {};
	const promise = new Promise<void>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

export function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
