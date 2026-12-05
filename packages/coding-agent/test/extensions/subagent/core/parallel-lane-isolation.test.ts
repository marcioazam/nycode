// Regression test for S02G2R1-001: a single rejected parallel lane (e.g. writePromptToTempFile
// failing with ENOSPC/EMFILE) must degrade to a failed SingleResult rather than rejecting
// runParallelMode early and orphaning sibling subagent processes.
import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareTaskArg } from "../../../../src/extensions/subagent/core/child.ts";
import { mapWithConcurrencyLimit } from "../../../../src/extensions/subagent/core/concurrency.ts";
import { runParallelMode } from "../../../../src/extensions/subagent/core/modes.ts";
import type { MakeDetails } from "../../../../src/extensions/subagent/core/params.ts";
import { parseEventLine, writePromptToTempFile } from "../../../../src/extensions/subagent/core/runner/process.ts";
import type { SingleResult } from "../../../../src/extensions/subagent/core/types.ts";
import type { AgentConfig } from "../../../../src/extensions/subagent/registry/agents.ts";
import { fleetTestEnv } from "../fleet-fixtures/fleet-env.ts";

// ESM namespaces are not configurable: a plain copy lets vi.spyOn replace the sync fs calls child.ts makes.
vi.mock("node:fs", async (importOriginal) => ({ ...(await importOriginal<typeof fs>()) }));

const { tmp } = fleetTestEnv("parallel-lane-isolation-");

const fakeChild = join(tmp, "fake-child.mjs");
fs.writeFileSync(
	fakeChild,
	`const delayMs = Number(process.env.FAKE_CHILD_DELAY_MS ?? "80");
setTimeout(() => {
	const msg = {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: "lane ok" }] },
	};
	process.stdout.write(JSON.stringify(msg) + "\\n");
	process.exit(0);
}, delayMs);
`,
);

function makeAgent(name: string): AgentConfig {
	return {
		name,
		description: `test agent ${name}`,
		systemPrompt: `You are ${name}.`,
		source: "user",
		filePath: join(tmp, `${name}.md`),
	};
}

const makeDetails: MakeDetails = (mode) => (results: SingleResult[]) => ({
	mode,
	agentScope: "user",
	projectAgentsDir: null,
	results,
});

describe("runParallelMode lane failure isolation (S02G2R1-001)", () => {
	const savedArgv = process.argv[1];

	afterEach(() => {
		process.argv[1] = savedArgv;
		vi.restoreAllMocks();
	});

	it("isolates a lane throw into a failed SingleResult so sibling lanes finish and report 2/3 succeeded", async () => {
		delete process.env.NYCODE_SUBAGENT_DEPTH;
		delete process.env.NYCODE_SUBAGENT;
		process.argv[1] = fakeChild;

		const realWriteFile = fs.promises.writeFile.bind(fs.promises);
		vi.spyOn(fs.promises, "writeFile").mockImplementation(((
			file: Parameters<typeof fs.promises.writeFile>[0],
			data: Parameters<typeof fs.promises.writeFile>[1],
			options?: Parameters<typeof fs.promises.writeFile>[2],
		) => {
			if (typeof file === "string" && file.includes("prompt-boom.md")) {
				return Promise.reject(Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }));
			}
			return realWriteFile(file, data, options);
		}) as typeof fs.promises.writeFile);

		const agents = [makeAgent("ok-a"), makeAgent("boom"), makeAgent("ok-b")];
		const result = await runParallelMode(
			[
				{ agent: "ok-a", task: "task a" },
				{ agent: "boom", task: "task boom" },
				{ agent: "ok-b", task: "task b" },
			],
			{
				agents,
				defaultCwd: tmp,
				signal: undefined,
				onUpdate: undefined,
				makeDetails,
				skillRoots: [],
				availableModels: [],
				projectApproved: false,
			},
		);

		const text = result.content[0]?.type === "text" ? result.content[0].text : "";
		expect(text).toContain("Parallel: 2/3 succeeded");
		expect(text).toContain("[ok-a] completed: lane ok");
		expect(text).toContain("[ok-b] completed: lane ok");
		expect(text).toContain("[boom] failed:");
		expect(text).toContain("ENOSPC");

		expect(result.details.results).toHaveLength(3);
		expect(result.details.results[0]?.exitCode).toBe(0);
		expect(result.details.results[1]?.exitCode).toBe(1);
		expect(result.details.results[1]?.stderr).toContain("ENOSPC");
		expect(result.details.results[2]?.exitCode).toBe(0);
	});

	it("still propagates user abort rejections", async () => {
		delete process.env.NYCODE_SUBAGENT_DEPTH;
		delete process.env.NYCODE_SUBAGENT;
		process.argv[1] = fakeChild;

		const controller = new AbortController();
		controller.abort();

		await expect(
			runParallelMode([{ agent: "ok-a", task: "aborted task" }], {
				agents: [makeAgent("ok-a")],
				defaultCwd: tmp,
				signal: controller.signal,
				onUpdate: undefined,
				makeDetails,
				skillRoots: [],
				availableModels: [],
				projectApproved: false,
			}),
		).rejects.toThrow("Subagent was aborted");
	});

	it("cleans up temp directories when writePromptToTempFile or prepareTaskArg fails to write", async () => {
		const createdDirs: string[] = [];
		const realMkdtemp = fs.promises.mkdtemp.bind(fs.promises);
		vi.spyOn(fs.promises, "mkdtemp").mockImplementation(async (prefix) => {
			const dir = await realMkdtemp(prefix);
			createdDirs.push(dir);
			return dir;
		});
		vi.spyOn(fs.promises, "writeFile").mockRejectedValueOnce(new Error("ENOSPC"));
		await expect(writePromptToTempFile("worker", "hello")).rejects.toThrow("ENOSPC");
		expect(createdDirs).toHaveLength(1);
		expect(fs.existsSync(createdDirs[0] ?? "")).toBe(false);

		const syncDirs: string[] = [];
		const realMkdtempSync = fs.mkdtempSync.bind(fs);
		vi.spyOn(fs, "mkdtempSync").mockImplementation((prefix) => {
			const dir = realMkdtempSync(prefix);
			syncDirs.push(dir);
			return dir;
		});
		vi.spyOn(fs, "writeFileSync").mockImplementationOnce(() => {
			throw new Error("ENOSPC");
		});
		expect(() => prepareTaskArg("x".repeat(40 * 1024), [])).toThrow("ENOSPC");
		expect(syncDirs).toHaveLength(1);
		expect(fs.existsSync(syncDirs[0] ?? "")).toBe(false);
	});

	it("parseEventLine ignores JSON null/primitives and mapWithConcurrencyLimit preserves undefined items", async () => {
		expect(parseEventLine("null")).toBeUndefined();
		expect(parseEventLine("42")).toBeUndefined();
		expect(parseEventLine('"str"')).toBeUndefined();
		const out = await mapWithConcurrencyLimit(
			[undefined, "a", undefined],
			2,
			async (item, i) => `${i}:${String(item)}`,
		);
		expect(out).toEqual(["0:undefined", "1:a", "2:undefined"]);
	});
});
