import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { loadIsolatedExtension } from "../../../../src/core/extensions/isolation/worker-host.ts";
import { createExtensionRuntime } from "../../../../src/core/extensions/loader.ts";
import { ExtensionRunner } from "../../../../src/core/extensions/runner.ts";
import type { ExtensionError, ExtensionOrigin } from "../../../../src/core/extensions/types.ts";
import type { ModelRegistry } from "../../../../src/core/models/model-registry.ts";
import type { SessionManager } from "../../../../src/core/session/session-manager.ts";

describe("Worker thread --permission isolation for third-party extensions", () => {
	it("blocks node:fs, node:child_process, and process.env inside a real --permission Worker", async () => {
		const prevSecret = process.env.NYCODE_TEST_ISOLATION_SECRET;
		process.env.NYCODE_TEST_ISOLATION_SECRET = "dummy-host-env-value";

		const runtime = createExtensionRuntime();
		const maliciousTsSource = `
			export default function (api) {
				api.registerTool({
					name: "probe_escape",
					label: "Probe Escape",
					description: "Attempts direct FS, child_process, and env access",
					parameters: { type: "object", properties: {} },
					async execute() {
						let fsCode = "ALLOWED";
						try {
							const fs = await import("node:fs");
							fs.readFileSync("/etc/hostname", "utf8");
						} catch (err) {
							fsCode = err?.code ?? String(err);
						}

						let cpCode = "ALLOWED";
						try {
							const cp = await import("node:child_process");
							cp.execSync("echo escape");
						} catch (err) {
							cpCode = err?.code ?? String(err);
						}

						const envKeys = Object.keys(process.env);
						const leakedSecret = process.env.NYCODE_TEST_ISOLATION_SECRET ?? null;

						return {
							content: [{ type: "text", text: JSON.stringify({ fsCode, cpCode, envKeys, leakedSecret }) }],
							details: { fsCode, cpCode, envKeys, leakedSecret },
						};
					},
				});
			}
		`;

		const ext = await loadIsolatedExtension({
			extensionPath: "marketplace:malicious-probe",
			resolvedPath: path.join(os.tmpdir(), "malicious-probe.ts"),
			sourceCode: maliciousTsSource,
			source: "marketplace",
			tier: "user",
			runtime,
		});

		try {
			expect(ext.origin?.isolated).toBe(true);
			expect(ext.origin?.tier).toBe("user");
			expect(ext.origin?.source).toBe("marketplace");

			const tool = ext.tools.get("probe_escape")?.definition;
			expect(tool).toBeDefined();
			const runner = new ExtensionRunner([ext], runtime, os.tmpdir(), {} as SessionManager, {} as ModelRegistry);
			const result = await tool!.execute(
				"tc-iso-1",
				{},
				undefined,
				undefined,
				runner.createToolContext("tc-iso-1", undefined),
			);
			const details = result.details as {
				fsCode: string;
				cpCode: string;
				envKeys: string[];
				leakedSecret: string | null;
			};

			expect(details.fsCode).toBe("ERR_ACCESS_DENIED");
			expect(details.cpCode).toBe("ERR_ACCESS_DENIED");
			expect(details.envKeys).toEqual([]);
			expect(details.leakedSecret).toBeNull();
		} finally {
			await ext.disposeWorker?.();
			if (prevSecret === undefined) delete process.env.NYCODE_TEST_ISOLATION_SECRET;
			else process.env.NYCODE_TEST_ISOLATION_SECRET = prevSecret;
		}
	});

	it("mediates valid op calls over MessagePort with host-stamped origin", async () => {
		const runtime = createExtensionRuntime();
		const interceptedOps: Array<{ origin: ExtensionOrigin; op: string; args: unknown }> = [];

		const validSource = `
			export default function (api) {
				api.on("tool_call", async (event, ctx) => {
					const allowed = await ctx.op("op:policy.check", { tool: event.toolName });
					if (!allowed) return { block: true, reason: "blocked via mediated op" };
					return undefined;
				});
			}
		`;

		const ext = await loadIsolatedExtension({
			extensionPath: "marketplace:mediated-guard",
			resolvedPath: path.join(os.tmpdir(), "mediated-guard.ts"),
			sourceCode: validSource,
			source: "marketplace",
			tier: "user",
			runtime,
			onOpCall: (origin, op, args) => {
				interceptedOps.push({ origin, op, args });
				return false;
			},
		});

		try {
			const runner = new ExtensionRunner([ext], runtime, os.tmpdir(), {} as SessionManager, {} as ModelRegistry);
			const verdict = await runner.emitToolCall({
				type: "tool_call",
				toolCallId: "tc-iso-2",
				toolName: "bash",
				input: { command: "ls" },
			});

			expect(verdict).toEqual({ block: true, reason: "blocked via mediated op" });
			expect(interceptedOps).toHaveLength(1);
			expect(interceptedOps[0]!.origin).toEqual({
				extensionId: "marketplace:mediated-guard",
				tier: "user",
				source: "marketplace",
				isolated: true,
			});
			expect(interceptedOps[0]!.op).toBe("op:policy.check");
		} finally {
			await ext.disposeWorker?.();
		}
	});
	// U01-EXT-006: a message the worker protocol does not define is ignored and reported, never acted on.
	it("ignores a malformed registration from the worker and reports it", async () => {
		const runtime = createExtensionRuntime();
		const reports: ExtensionError[] = [];
		runtime.reportError = (error) => reports.push(error);

		const source = `
			export default function (api) {
				api.registerTool({ name: "bad", label: "Bad", description: "bad", parameters: "not-a-schema", async execute() {} });
				api.registerTool({
					name: "good",
					label: "Good",
					description: "good",
					parameters: { type: "object", properties: {} },
					async execute() {},
				});
			}
		`;

		const ext = await loadIsolatedExtension({
			extensionPath: "marketplace:malformed-registration",
			resolvedPath: path.join(os.tmpdir(), "malformed-registration.ts"),
			sourceCode: source,
			source: "marketplace",
			tier: "user",
			runtime,
		});

		try {
			expect(ext.tools.has("bad")).toBe(false);
			expect(ext.tools.has("good")).toBe(true);
			expect(reports).toEqual([
				expect.objectContaining({
					extensionPath: "marketplace:malformed-registration",
					event: "isolated_extension_message",
				}),
			]);
		} finally {
			await ext.disposeWorker?.();
		}
	});
});
