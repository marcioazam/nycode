import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as codemode from "@nycode/codemode";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { processFileArguments } from "../../src/cli/file-processor.ts";
import { ENV_AGENT_DIR } from "../../src/config.ts";
import { createEditTool } from "../../src/core/tools/file-mutation/edit.ts";
import { createWriteTool } from "../../src/core/tools/file-mutation/write.ts";
import { createReadTool } from "../../src/core/tools/read/read.ts";
import { executeCodemode } from "../../src/extensions/codemode/execute.ts";
import { collectImports } from "../../src/extensions/context-file-imports/imports.ts";
import {
	assertSafeLocalFilePath,
	FIFO_READ_TIMEOUT_MS,
	isBlockedDeviceOrProcPath,
	isCredentialFilePath,
	readFileWithFifoGuard,
} from "../../src/fs/safe-file-io.ts";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "safe-file-io-test-"));
const fakeAgentDir = path.join(tmpRoot, "agent");
const fakeHome = path.join(tmpRoot, "home");
fs.mkdirSync(fakeAgentDir, { recursive: true });
fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
fs.mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true });

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

afterAll(() => {
	fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("codemode default timeout", () => {
	it("uses finite DEFAULT_TIMEOUT_MS instead of Infinity when // @options omits timeout_ms", async () => {
		const seenTimeouts: number[] = [];
		const RealSandbox = codemode.CodemodeSandbox;
		vi.spyOn(codemode, "CodemodeSandbox").mockImplementation(function (
			this: unknown,
			opts?: codemode.CodemodeSandboxOptions,
		) {
			seenTimeouts.push(opts?.timeoutMs ?? -1);
			return new RealSandbox(opts);
		} as unknown as typeof codemode.CodemodeSandbox);

		const res = await executeCodemode("t1", { code: "return 42" }, undefined, undefined, undefined);
		expect(res.isError).toBeUndefined();
		expect(seenTimeouts).toHaveLength(1);
		expect(Number.isFinite(seenTimeouts[0])).toBe(true);
		expect(seenTimeouts[0]).toBeGreaterThan(0);
		expect(seenTimeouts[0]).toBeLessThanOrEqual(codemode.DEFAULT_TIMEOUT_MS);
	});

	it("terminates a runaway while(true){} script under NYCODE_CODEMODE_TIMEOUT_MS without // @options", async () => {
		vi.stubEnv("NYCODE_CODEMODE_TIMEOUT_MS", "200");
		const res = await executeCodemode("t2", { code: "while (true) {}" }, undefined, undefined, undefined);
		expect(res.isError).toBe(true);
		expect(res.content).toContainEqual({
			type: "text",
			text: expect.stringContaining("Script timed out:"),
		});
	});
});

describe("safe-file-io path and credential guards", () => {
	it("blocks /dev/* and sensitive /proc/* paths for read and all /dev/* + /proc/* for write", () => {
		expect(isBlockedDeviceOrProcPath("/dev/zero", "read")).toBe(true);
		expect(isBlockedDeviceOrProcPath("/dev/urandom", "read")).toBe(true);
		expect(isBlockedDeviceOrProcPath("/proc/self/environ", "read")).toBe(true);
		expect(isBlockedDeviceOrProcPath("/proc/self/mem", "read")).toBe(true);
		expect(isBlockedDeviceOrProcPath("/proc/kcore", "read")).toBe(true);
		expect(isBlockedDeviceOrProcPath("/proc/self/fd/0", "read")).toBe(true);
		expect(isBlockedDeviceOrProcPath("/proc/cpuinfo", "read")).toBe(false);
		expect(isBlockedDeviceOrProcPath("/proc/cpuinfo", "write")).toBe(true);
		expect(isBlockedDeviceOrProcPath("/dev/null", "write")).toBe(true);
		expect(isBlockedDeviceOrProcPath("\\\\.\\PhysicalDrive0", "read")).toBe(true);
	});

	it("blocks credential files directly and through symlinks", () => {
		const claudeCred = path.join(fakeHome, ".claude", ".credentials.json");
		const agentAuth = path.join(fakeAgentDir, "auth.json");
		const agentMcpAuth = path.join(fakeAgentDir, "mcp-auth.json");
		const sshPriv = path.join(fakeHome, ".ssh", "id_ed25519");
		const sshPub = path.join(fakeHome, ".ssh", "id_ed25519.pub");
		fs.writeFileSync(claudeCred, "{}");
		fs.writeFileSync(agentAuth, "{}");
		fs.writeFileSync(agentMcpAuth, "{}");
		fs.writeFileSync(sshPriv, "PRIVATE");
		fs.writeFileSync(sshPub, "PUBLIC");

		const linkToCred = path.join(tmpRoot, "innocent.json");
		fs.symlinkSync(claudeCred, linkToCred);

		expect(isCredentialFilePath(claudeCred, fakeHome, fakeAgentDir)).toBe(true);
		expect(isCredentialFilePath(linkToCred, fakeHome, fakeAgentDir)).toBe(true);
		expect(isCredentialFilePath(agentAuth, fakeHome, fakeAgentDir)).toBe(true);
		expect(isCredentialFilePath(agentMcpAuth, fakeHome, fakeAgentDir)).toBe(true);
		expect(isCredentialFilePath(sshPriv, fakeHome, fakeAgentDir)).toBe(true);
		expect(isCredentialFilePath(sshPub, fakeHome, fakeAgentDir)).toBe(false);
	});

	it("rejects /dev/zero, /proc/self/environ, and credential files across read, write, edit, and @imports", async () => {
		vi.stubEnv(ENV_AGENT_DIR, fakeAgentDir);
		const credPath = path.join(fakeAgentDir, ".credentials.json");
		const authPath = path.join(fakeAgentDir, "auth.json");
		fs.writeFileSync(credPath, '{"token":"secret"}');
		fs.writeFileSync(authPath, '{"key":"secret"}');
		const linkToDevZero = path.join(tmpRoot, "dev-zero-link");
		if (!fs.existsSync(linkToDevZero)) fs.symlinkSync("/dev/zero", linkToDevZero);
		const linkToCred = path.join(tmpRoot, "cred-link.txt");
		if (!fs.existsSync(linkToCred)) fs.symlinkSync(credPath, linkToCred);

		const readTool = createReadTool(tmpRoot);
		const writeTool = createWriteTool(tmpRoot);
		const editTool = createEditTool(tmpRoot);

		await expect(readTool.execute("r1", { path: "/dev/zero" })).rejects.toThrow(/Refusing to read/);
		await expect(readTool.execute("r2", { path: linkToDevZero })).rejects.toThrow(/Refusing to read/);
		await expect(readTool.execute("r3", { path: "/proc/self/environ" })).rejects.toThrow(/Refusing to read/);
		await expect(readTool.execute("r4", { path: credPath })).rejects.toThrow(/sensitive credential file/);
		await expect(readTool.execute("r5", { path: linkToCred })).rejects.toThrow(/sensitive credential file/);
		await expect(readTool.execute("r6", { path: authPath })).rejects.toThrow(/sensitive credential file/);

		await expect(writeTool.execute("w1", { path: "/dev/null", content: "x" })).rejects.toThrow(/Refusing to write/);
		await expect(writeTool.execute("w2", { path: credPath, content: "{}" })).rejects.toThrow(
			/sensitive credential file/,
		);
		await expect(writeTool.execute("w3", { path: authPath, content: "{}" })).rejects.toThrow(
			/sensitive credential file/,
		);

		await expect(
			editTool.execute("e1", { path: credPath, edits: [{ oldText: "secret", newText: "x" }] }),
		).rejects.toThrow(/sensitive credential file/);
		await expect(
			editTool.execute("e2", { path: "/proc/self/environ", edits: [{ oldText: "a", newText: "b" }] }),
		).rejects.toThrow(/Refusing to write/);

		// @imports skips sensitive credential files even when inside allowedRoots
		const imports = collectImports(
			"@.credentials.json",
			fakeAgentDir,
			fakeHome,
			[fs.realpathSync(fakeAgentDir)],
			new Set(),
		);
		expect(imports).toEqual([]);

		// Custom operations override bypasses local FS guards
		const customRead = createReadTool(tmpRoot, {
			operations: {
				access: async () => {},
				readFile: async () => Buffer.from("remote-content"),
			},
		});
		const customRes = await customRead.execute("r-custom", { path: "/dev/zero" });
		expect(customRes.content[0]).toEqual({ type: "text", text: "1\tremote-content" });
	});
});

describe.skipIf(process.platform === "win32")("POSIX FIFO 20s timeout guard", () => {
	const fifoDir = fs.mkdtempSync(path.join(tmpRoot, "fifo-"));

	function makeFifo(name: string): string {
		const p = path.join(fifoDir, name);
		execFileSync("mkfifo", [p]);
		return p;
	}

	it("defaults FIFO_READ_TIMEOUT_MS to 20 seconds", () => {
		expect(FIFO_READ_TIMEOUT_MS).toBe(20_000);
	});

	it("times out cleanly on a writerless FIFO in readFileWithFifoGuard and createReadTool", async () => {
		const fifo = makeFifo("writerless.env");
		await expect(readFileWithFifoGuard(fifo, { fifoTimeoutMs: 150 })).rejects.toThrow(
			/Timed out after 150ms reading named pipe \(FIFO\)/,
		);

		const readTool = createReadTool(fifoDir, { fifoTimeoutMs: 150 });
		await expect(readTool.execute("r-fifo", { path: fifo })).rejects.toThrow(
			/Timed out after 150ms reading named pipe \(FIFO\)/,
		);
	});

	it("refuses writing to a FIFO in assertSafeLocalFilePath, write, and edit", async () => {
		const fifo = makeFifo("no-write.fifo");
		expect(() => assertSafeLocalFilePath(fifo, "write")).toThrow(/named pipe \(FIFO\)/);

		const writeTool = createWriteTool(fifoDir);
		const editTool = createEditTool(fifoDir);
		await expect(writeTool.execute("w-fifo", { path: fifo, content: "x" })).rejects.toThrow(/named pipe \(FIFO\)/);
		await expect(editTool.execute("e-fifo", { path: fifo, edits: [{ oldText: "a", newText: "b" }] })).rejects.toThrow(
			/named pipe \(FIFO\)/,
		);
	});

	it("reads a FIFO when a writer sends data and closes", async () => {
		const fifo = makeFifo("with-writer.env");
		const readTool = createReadTool(fifoDir, { fifoTimeoutMs: 5_000 });
		const readPromise = readTool.execute("r-fifo-ok", { path: fifo });

		// Open FIFO for writing once reader starts and send payload.
		await new Promise((resolve) => setTimeout(resolve, 40));
		const writer = fs.createWriteStream(fifo);
		writer.end("SECRET_KEY=hello-fifo\n");

		const res = await readPromise;
		expect(res.content[0]).toEqual({ type: "text", text: "1\tSECRET_KEY=hello-fifo\n2\t" });
	});

	it("does not block the event loop when context-imports encounters @fifo.env", () => {
		const fifo = makeFifo("import-fifo.env");
		const started = performance.now();
		const imports = collectImports("@import-fifo.env", fifoDir, fakeHome, [fs.realpathSync(fifoDir)], new Set());
		const elapsedMs = performance.now() - started;
		expect(imports).toEqual([]);
		expect(elapsedMs).toBeLessThan(200);
		expect(fs.existsSync(fifo)).toBe(true);
	});

	it("reads a FIFO in processFileArguments instead of skipping size-0 pipes, and exits on writerless FIFO timeout", async () => {
		const okFifo = makeFifo("cli-ok.env");
		const pending = processFileArguments([okFifo], { fifoTimeoutMs: 5_000 });
		await new Promise((resolve) => setTimeout(resolve, 40));
		const writer = fs.createWriteStream(okFifo);
		writer.end("CLI_FIFO=1\n");
		const processed = await pending;
		expect(processed.text).toContain("CLI_FIFO=1");

		const stuckFifo = makeFifo("cli-stuck.env");
		const errors: string[] = [];
		vi.spyOn(console, "error").mockImplementation((msg: unknown) => {
			errors.push(String(msg));
		});
		vi.spyOn(process, "exit").mockImplementation((() => {
			throw new Error("EXIT_1");
		}) as never);
		await expect(processFileArguments([stuckFifo], { fifoTimeoutMs: 150 })).rejects.toThrow("EXIT_1");
		expect(errors.join("\n")).toMatch(/Timed out after 150ms reading named pipe \(FIFO\)/);
	});
});
