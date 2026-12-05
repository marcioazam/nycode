import { afterEach, describe } from "vitest";
import {
	CodemodeSandbox,
	type CodemodeSandboxBase,
	type CodemodeSandboxBaseOptions,
	type CodemodeTool,
	InlineCodemodeSandbox,
	loadQuickJSWasm,
	RemoteCodemodeSandbox,
	serveCodemodeRemote,
} from "../../src/index.ts";

/**
 * Every behavior test runs against each place a VM can run. The remote backend serves executions in
 * process and structured-clones every message, as Workers RPC would. The in-thread backends get a
 * small interrupt budget so runaway scripts end quickly.
 */
const INTERRUPT_BUDGET = 20_000;
const BACKENDS: Record<string, (options: CodemodeSandboxBaseOptions) => CodemodeSandboxBase> = {
	worker: (options) => new CodemodeSandbox(options),
	inline: (options) =>
		new InlineCodemodeSandbox({ ...options, wasm: loadQuickJSWasm(), interruptBudget: INTERRUPT_BUDGET }),
	remote: (options) =>
		new RemoteCodemodeSandbox({
			...options,
			remote: () => ({
				execute: (request, exchange) =>
					serveCodemodeRemote(
						structuredClone(request),
						async (messages) => structuredClone(await exchange(structuredClone(messages))),
						{ wasm: loadQuickJSWasm(), maxInterruptBudget: INTERRUPT_BUDGET },
					),
			}),
		}),
};

export const echo: CodemodeTool = { name: "echo", execute: (args) => args };

/** Creates sandboxes of the backend under test; each is closed after the test that created it. */
export interface BackendSandboxes {
	newSandbox(options?: CodemodeSandboxBaseOptions): CodemodeSandboxBase;
	/** A sandbox with `tools` and a 10 s default deadline. */
	createSandbox(tools?: CodemodeTool[], timeoutMs?: number): CodemodeSandboxBase;
}

/** Registers `suite` once per backend, under a `"<name> backend"` describe block. */
export function describeEachBackend(suite: (sandboxes: BackendSandboxes) => void): void {
	describe.each(Object.entries(BACKENDS))("%s backend", (_name, create) => {
		const open: CodemodeSandboxBase[] = [];
		afterEach(async () => {
			await Promise.all(open.splice(0).map((sandbox) => sandbox.close()));
		});
		const newSandbox = (options: CodemodeSandboxBaseOptions = {}): CodemodeSandboxBase => {
			const sandbox = create(options);
			open.push(sandbox);
			return sandbox;
		};
		suite({ newSandbox, createSandbox: (tools = [], timeoutMs = 10_000) => newSandbox({ tools, timeoutMs }) });
	});
}
