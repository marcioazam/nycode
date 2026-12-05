// W2-U7: on Windows the external editor goes through cross-spawn without a shell, so a prompt path
// with spaces is one argv entry and a quoted editor command keeps its grouping.
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { editInExternalEditor, editorCommandWords } from "../../../src/modes/interactive/external-editor.ts";

const { spawnMock, crossSpawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn(), crossSpawnMock: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawn: spawnMock,
}));
vi.mock("cross-spawn", () => ({ default: crossSpawnMock }));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
const tempDirs: string[] = [];

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

function closingChild(): EventEmitter {
	const child = new EventEmitter();
	setImmediate(() => child.emit("close", 0, null));
	return child;
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	spawnMock.mockReset();
	crossSpawnMock.mockReset();
	if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("external editor on win32", () => {
	it("passes a temp path with spaces as one raw argument without shell", async () => {
		setPlatform("win32");
		const base = mkdtempSync(join(tmpdir(), "nycode editor base-"));
		tempDirs.push(base);
		vi.stubEnv("TMPDIR", base);
		crossSpawnMock.mockImplementation(() => closingChild());

		const result = await editInExternalEditor({ command: "code --wait", content: "original" });

		expect(result).toEqual({ status: "complete", content: "original" });
		expect(crossSpawnMock).toHaveBeenCalledTimes(1);
		const call = crossSpawnMock.mock.calls[0];
		expect(call?.[0]).toBe("code");
		const args = call?.[1] as string[];
		expect(args[0]).toBe("--wait");
		const fileArgument = args[1];
		expect(fileArgument).toContain(base);
		expect(fileArgument?.startsWith('"')).toBe(false);
		expect(call?.[2]).toMatchObject({ stdio: "inherit" });
		expect(call?.[2]).not.toHaveProperty("shell");
		expect(spawnMock).not.toHaveBeenCalled();
	});

	it("keeps a quoted editor executable one word", () => {
		setPlatform("win32");
		expect(editorCommandWords('"C:\\Apps\\Visual Studio Code\\code.cmd" --wait')).toEqual([
			"C:\\Apps\\Visual Studio Code\\code.cmd",
			"--wait",
		]);
		expect(editorCommandWords("C:\\Tools\\code.cmd --wait")).toEqual(["C:\\Tools\\code.cmd", "--wait"]);
	});
});
