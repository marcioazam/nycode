// W2-U7: /memory edit uses the same cross-spawn path on Windows, so the memory file path with
// spaces reaches the editor as one argv entry instead of being re-split by a shell.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionCommandContext } from "../../../src/core/extensions/types.ts";
import memoryExtension from "../../../src/extensions/memory/index.ts";

const { spawnMock, crossSpawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn(), crossSpawnMock: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
}));
vi.mock("cross-spawn", () => ({ default: crossSpawnMock }));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
const tempDirs: string[] = [];

type CommandHandler = (args: string, ctx: ExtensionCommandContext) => Promise<void> | void;

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

function closingChild(): EventEmitter {
	const child = new EventEmitter();
	setImmediate(() => child.emit("close", 0, null));
	return child;
}

function createHarness() {
	const agentDir = mkdtempSync(join(tmpdir(), "nycode memory agent-"));
	const projectDir = mkdtempSync(join(tmpdir(), "nycode-memory-project-"));
	tempDirs.push(agentDir, projectDir);
	process.env.NYCODE_CODING_AGENT_DIR = agentDir;
	let memoryHandler: CommandHandler | undefined;
	const api = {
		on: (_event: string, _handler: unknown) => () => {},
		registerTool: (_definition: unknown) => {},
		registerCommand: (name: string, options: { handler: CommandHandler }) => {
			if (name === "memory") memoryHandler = options.handler;
			return () => {};
		},
		getSettings: () => ({}),
	} as unknown as ExtensionAPI;
	memoryExtension(api);

	const tui = { stop: () => {}, start: () => {}, requestRender: (_full?: boolean) => {} };
	const custom = (
		factory: (
			tuiArg: typeof tui,
			theme: unknown,
			keybindings: unknown,
			done: (result: number | null) => void,
		) => unknown,
	): Promise<number | null> =>
		new Promise((resolve) => {
			factory(tui, {}, {}, resolve);
		});
	const ctx = {
		cwd: projectDir,
		hasUI: true,
		ui: {
			select: async (_title: string, options: string[]) => options[0],
			custom,
			notify: (_message: string, _level?: string) => {},
		},
	} as unknown as ExtensionCommandContext;
	return { agentDir, ctx, memoryHandler };
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	spawnMock.mockReset();
	crossSpawnMock.mockReset();
	if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("/memory edit on win32", () => {
	it("spawns the editor through cross-spawn without shell and keeps the file path whole", async () => {
		setPlatform("win32");
		vi.stubEnv("VISUAL", "C:\\Tools\\code.cmd --wait");
		spawnMock.mockImplementation(() => closingChild());
		crossSpawnMock.mockImplementation(() => closingChild());
		const { agentDir, ctx, memoryHandler } = createHarness();

		expect(memoryHandler).toBeDefined();
		await memoryHandler?.("edit", ctx);

		expect(crossSpawnMock).toHaveBeenCalledTimes(1);
		const call = crossSpawnMock.mock.calls[0];
		expect(call?.[0]).toBe("C:\\Tools\\code.cmd");
		const args = call?.[1] as string[];
		expect(args).toEqual(["--wait", join(agentDir, "AGENTS.md")]);
		expect(call?.[2]).toMatchObject({ stdio: "inherit" });
		expect(call?.[2]).not.toHaveProperty("shell");
		expect(spawnMock).not.toHaveBeenCalled();
	});
});
