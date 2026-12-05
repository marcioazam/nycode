import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SpareRpcPool, startupRpcClient, WarmRpcClient } from "../../../src/modes/rpc/client/warm-client.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(__dirname, "..", "..", "..", "src");

function writeWarmHarness(dir: string): string {
	const scriptPath = join(dir, "warm-rpc-harness.ts");
	const rpcModePath = join(srcRoot, "modes", "rpc", "rpc-mode.ts");
	writeFileSync(
		scriptPath,
		`
import { runRpcMode } from ${JSON.stringify(rpcModePath)};

let currentModel = { provider: "anthropic", id: "claude-sonnet-4-5", contextWindow: 200000, reasoning: true };
let currentSessionPath: string | undefined;

const fakeRuntime = {
	session: {
		sessionId: "warm-session-" + process.pid,
		get model() { return currentModel; },
		get sessionFile() { return currentSessionPath; },
		thinkingLevel: "off",
		isStreaming: false,
		isCompacting: false,
		isIdle: true,
		steeringMode: "all",
		followUpMode: "all",
		autoCompactionEnabled: true,
		messages: [],
		pendingMessageCount: 0,
		agent: { subscribe: () => () => {} },
		subscribe: () => () => {},
		bindExtensions: async () => {},
		sessionManager: { getCwd: () => process.cwd() },
		modelRuntime: {
			getAvailableSnapshot: () => [
				currentModel,
				{ provider: "openai", id: "gpt-5", contextWindow: 200000, reasoning: true },
			],
		},
		setModel: async (m: typeof currentModel) => {
			currentModel = m;
		},
		prompt: async (_message: string, opts?: { preflightResult?: (d: string) => void }) => {
			opts?.preflightResult?.("handled");
		},
	},
	switchSession: async (sessionPath: string) => {
		currentSessionPath = sessionPath;
		return { cancelled: false };
	},
	newSession: async () => ({ cancelled: false }),
	fork: async () => ({ cancelled: false, selectedText: "" }),
	setRebindSession: () => {},
	takeUnreportedDiagnostics: () => [],
	diagnostics: [],
	services: {},
	subscribe: () => () => {},
	dispose: async () => {},
};

void runRpcMode(fakeRuntime as never);
`,
	);
	return scriptPath;
}

describe("WarmRpcClient & SpareRpcPool", () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = mkdtempSync(join(tmpdir(), "nycode-rpc-warm-"));
	});

	afterEach(() => {
		if (tmpDir && existsSync(tmpDir)) {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("startupRpcClient completes initialize before the first prompt and disposes cleanly", async () => {
		const cliPath = writeWarmHarness(tmpDir);
		const warm = await startupRpcClient({ cliPath, cwd: tmpDir });

		try {
			expect(warm).toBeInstanceOf(WarmRpcClient);
			expect(warm.isDisposed).toBe(false);
			expect(warm.initializeResult.protocolVersion).toBe(2);
			expect(warm.initializeResult.sessionId).toMatch(/^warm-session-/);

			const disposition = await warm.prompt("hello immediately");
			expect(disposition).toBe("handled");
		} finally {
			await warm.dispose();
		}

		expect(warm.isDisposed).toBe(true);
		expect(() => warm.prompt("after dispose")).toThrow(/disposed/);
	}, 20_000);

	it("SpareRpcPool prewarms, claims with sessionPath & model, handles cwd mismatch, and disposes spares", async () => {
		const cliPath = writeWarmHarness(tmpDir);
		const otherCwd = mkdtempSync(join(tmpdir(), "nycode-rpc-warm-other-"));
		const pool = new SpareRpcPool({ baseOptions: { cliPath, cwd: tmpDir }, maxSpares: 2 });
		const claimedClients: WarmRpcClient[] = [];

		try {
			await pool.prewarm(2);
			expect(pool.size).toBe(2);

			// Claim matching spare and switch session + model.
			const first = await pool.claim({
				cwd: tmpDir,
				sessionPath: "/tmp/restored.jsonl",
				model: { provider: "openai", modelId: "gpt-5" },
			});
			claimedClients.push(first);
			expect(pool.size).toBe(1);

			const state = await first.client.getState();
			expect(state.sessionFile).toBe("/tmp/restored.jsonl");
			expect(state.model?.provider).toBe("openai");
			expect(state.model?.id).toBe("gpt-5");

			// Claiming a different cwd spawns a fresh process in that cwd without consuming an incompatible spare.
			const second = await pool.claim({ cwd: otherCwd });
			claimedClients.push(second);
			expect(second.spawnCwd).toBe(otherCwd);
			expect(pool.size).toBe(1);

			// Dispose shuts down remaining idle spare(s).
			await pool.dispose();
			expect(pool.size).toBe(0);
		} finally {
			await Promise.all(claimedClients.map((c) => c.dispose()));
			await pool.dispose();
			rmSync(otherCwd, { recursive: true, force: true });
		}
	}, 25_000);

	// One of two spawns fails (the marker file can be created once); the spare that did start must stay in the pool
	// instead of running on, unreachable and never stopped.
	it("SpareRpcPool keeps the spares that started when another spawn fails", async () => {
		const harness = writeWarmHarness(tmpDir);
		const marker = join(tmpDir, "first-spawn");
		const cliPath = join(tmpDir, "flaky.mjs");
		writeFileSync(
			cliPath,
			`import { openSync } from "node:fs";
try { openSync(${JSON.stringify(marker)}, "wx"); } catch { process.exit(7); }
await import(${JSON.stringify(pathToFileURL(harness).href)});
`,
		);
		const pool = new SpareRpcPool({ baseOptions: { cliPath, cwd: tmpDir }, maxSpares: 2 });
		try {
			await expect(pool.prewarm(2)).rejects.toThrow(/Agent process exited \(code=7/);

			expect(pool.size).toBe(1);
		} finally {
			await pool.dispose();
		}
	}, 25_000);
});
