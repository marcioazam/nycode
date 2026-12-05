import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sshExtension from "../../../../examples/extensions/tools/ssh.ts";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "../../../../src/core/extensions/types.ts";
import type { BashOperations } from "../../../../src/core/tools/shell/bash.ts";

describe("examples/extensions/ssh remote shell quoting (S02R3-2)", () => {
	let baseDir: string;
	let fakeBinDir: string;
	let markerDir: string;
	let remoteRoot: string;
	let originalPath: string | undefined;

	let mCwd: string;
	let mCwdBt: string;
	let mMkdir: string;
	let mMkdirBt: string;
	let mFile: string;
	let mFileBt: string;

	const tools = new Map<string, ToolDefinition>();
	const handlers = new Map<string, (...args: unknown[]) => unknown>();

	beforeAll(async () => {
		baseDir = mkdtempSync(join(tmpdir(), "nycode-ssh-quote-"));
		fakeBinDir = join(baseDir, "bin");
		markerDir = join(baseDir, "markers");
		mkdirSync(fakeBinDir, { recursive: true });
		mkdirSync(markerDir, { recursive: true });

		mCwd = join(markerDir, "cwd-subst");
		mCwdBt = join(markerDir, "cwd-bt");
		mMkdir = join(markerDir, "mkdir-subst");
		mMkdirBt = join(markerDir, "mkdir-bt");
		mFile = join(markerDir, "file-subst");
		mFileBt = join(markerDir, "file-bt");

		// Remote working directory itself contains $(...), backticks, quotes, and spaces.
		remoteRoot = join(baseDir, `remote $(touch ${mCwd}) \`touch ${mCwdBt}\` 'dir' "x"`);
		mkdirSync(remoteRoot, { recursive: true });

		// Fake ssh executable that evaluates the remote command in /bin/sh -c just like sshd does.
		const fakeSshPath = join(fakeBinDir, "ssh");
		writeFileSync(fakeSshPath, '#!/bin/sh\nshift\nexec /bin/sh -c "$1"\n', "utf8");
		chmodSync(fakeSshPath, 0o755);

		originalPath = process.env.PATH;
		process.env.PATH = `${fakeBinDir}:${originalPath ?? ""}`;

		const api = {
			registerFlag() {},
			getFlag(name: string) {
				return name === "ssh" ? `user@host:${remoteRoot}` : undefined;
			},
			registerTool(def: ToolDefinition) {
				tools.set(def.name, def);
			},
			on(event: string, handler: (...args: unknown[]) => unknown) {
				handlers.set(event, handler);
			},
		} as unknown as ExtensionAPI;

		sshExtension(api);

		const sessionStart = handlers.get("session_start");
		if (!sessionStart) throw new Error("session_start handler not registered");
		await sessionStart(
			{},
			{
				ui: {
					setStatus() {},
					notify() {},
					theme: { fg: (_c: string, text: string) => text },
				},
			},
		);
	});

	afterAll(() => {
		if (originalPath === undefined) {
			delete process.env.PATH;
		} else {
			process.env.PATH = originalPath;
		}
		rmSync(baseDir, { recursive: true, force: true });
	});

	const dummyCtx = {} as unknown as ExtensionToolContext;

	it("safely quotes remote paths across write/mkdir, read, and edit without executing substitutions", async () => {
		const relDir = `sub $(touch ${mMkdir}) \`touch ${mMkdirBt}\` 'q'`;
		const relFile = join(relDir, `note $(touch ${mFile}) \`touch ${mFileBt}\` 'a' "b".txt`);
		const expectedDiskPath = join(remoteRoot, relFile);

		const writeTool = tools.get("write")!;
		const readTool = tools.get("read")!;
		const editTool = tools.get("edit")!;

		// Remote write (mkdir -p + base64 decode redirect)
		await writeTool.execute("w1", { path: relFile, content: "hello remote\nline 2" }, undefined, undefined, dummyCtx);
		expect(existsSync(mCwd)).toBe(false);
		expect(existsSync(mCwdBt)).toBe(false);
		expect(existsSync(mMkdir)).toBe(false);
		expect(existsSync(mMkdirBt)).toBe(false);
		expect(existsSync(mFile)).toBe(false);
		expect(existsSync(mFileBt)).toBe(false);
		expect(existsSync(expectedDiskPath)).toBe(true);
		expect(readFileSync(expectedDiskPath, "utf8")).toBe("hello remote\nline 2");

		// Remote read (test -r, file --mime-type -b, cat)
		const readRes = await readTool.execute("r1", { path: relFile }, undefined, undefined, dummyCtx);
		expect(existsSync(mFile)).toBe(false);
		expect(existsSync(mFileBt)).toBe(false);
		expect(readRes.content[0]).toEqual({ type: "text", text: "1\thello remote\n2\tline 2" });

		// Remote edit (access + readFile + writeFile)
		await editTool.execute(
			"e1",
			{ path: relFile, edits: [{ oldText: "hello remote", newText: "edited remote" }] },
			undefined,
			undefined,
			dummyCtx,
		);
		expect(existsSync(mFile)).toBe(false);
		expect(existsSync(mFileBt)).toBe(false);
		expect(readFileSync(expectedDiskPath, "utf8")).toBe("edited remote\nline 2");
	});

	it("safely quotes remote cwd in bash tool and user_bash while still evaluating the user command", async () => {
		const bashTool = tools.get("bash")!;
		const res = await bashTool.execute(
			"b1",
			{ command: 'pwd && printf "%s" "cmd-ran"' },
			undefined,
			undefined,
			dummyCtx,
		);
		expect(existsSync(mCwd)).toBe(false);
		expect(existsSync(mCwdBt)).toBe(false);
		const first = res.content[0];
		expect(first?.type).toBe("text");
		if (first?.type === "text") {
			expect(first.text).toContain(remoteRoot);
			expect(first.text).toContain("cmd-ran");
		}

		// Also verify user_bash hook returns safely quoted remote BashOperations
		const userBashHandler = handlers.get("user_bash")!;
		const hookResult = userBashHandler({}) as { operations: BashOperations };
		const chunks: Buffer[] = [];
		const execRes = await hookResult.operations.exec("pwd", process.cwd(), {
			onData: (d) => chunks.push(d),
		});
		expect(execRes.exitCode).toBe(0);
		expect(existsSync(mCwd)).toBe(false);
		expect(existsSync(mCwdBt)).toBe(false);
		expect(Buffer.concat(chunks).toString("utf8").trim()).toBe(remoteRoot);
	});
});
