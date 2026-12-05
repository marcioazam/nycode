// NodeExecutionEnv's shell.

import { existsSync, readFileSync } from "node:fs";
import { chmod, realpath } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@nycode/chord/context";
import { describe, expect, it, vi } from "vitest";
import { getOrThrow } from "../../../src/env/index.ts";
import { NodeExecutionEnv } from "../../../src/env/node.ts";
import {
	abortedContext,
	cleanupDetachedChild,
	collectShellOutput,
	createInheritedStdioCommand,
	createTempDir,
	FailingSpillExecutionEnv,
	tempDirs,
	toBashSingleQuotedArg,
	waitFor,
	withTimeout,
} from "./node-test-support.ts";

describe("NodeExecutionEnv shell", () => {
	it("executes commands in cwd with env overrides", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const collected = await collectShellOutput(
			env,
			'printf \'%s\' "$NODE_ENV_TEST" > cwd-marker.txt; printf \'%s:%s\' "$PWD" "$NODE_ENV_TEST"',
			{ env: { NODE_ENV_TEST: "ok" } },
			BACKGROUND_CONTEXT,
		);
		const result = getOrThrow(collected.result);
		expect(result.exitCode).toBe(0);
		expect(readFileSync(join(root, "cwd-marker.txt"), "utf8")).toBe("ok");
		// Git Bash on Windows reports $PWD as an MSYS path (/tmp/...), not the Windows path.
		if (process.platform !== "win32") expect(collected.output).toBe(`${await realpath(root)}:ok`);
	});

	it.each([
		["a missing override preserves the base value", undefined, "x:/stale/parent.jsonl"],
		["an empty override shadows the base value", { NYCODE_SESSION_FILE: "" }, "x:"],
		[
			"a string override replaces the base value",
			{ NYCODE_SESSION_FILE: "/sessions/current.jsonl" },
			"x:/sessions/current.jsonl",
		],
	] as const)("applies string shell environment overrides when %s", async (_description, overrides, expectedSessionFile) => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({
			cwd: root,
			shellEnv: {
				NYCODE_SESSION_FILE: "/stale/parent.jsonl",
				NYCODE_CODING_AGENT: "true",
				NYCODE_NODE_ENV_PRESERVED_TEST: "preserved",
			},
		});
		const collected = await collectShellOutput(
			env,
			`printf '%s:%s|%s|%s' "\${NYCODE_SESSION_FILE+x}" "\${NYCODE_SESSION_FILE-}" "$NYCODE_CODING_AGENT" "$NYCODE_NODE_ENV_PRESERVED_TEST"`,
			{ ...(overrides === undefined ? {} : { env: overrides }) },
			BACKGROUND_CONTEXT,
		);
		getOrThrow(collected.result);
		expect(collected.output).toBe(`${expectedSessionFile}|true|preserved`);
	});

	it("can replace rather than inherit the default shell environment", async () => {
		const root = createTempDir();
		const inheritedKey = "NYCODE_NODE_ENV_INHERITED_TEST";
		const configuredKey = "NYCODE_NODE_ENV_CONFIGURED_TEST";
		const explicitKey = "NYCODE_NODE_ENV_EXPLICIT_TEST";
		const previousInherited = process.env[inheritedKey];
		process.env[inheritedKey] = "host";
		try {
			const env = new NodeExecutionEnv({ cwd: root, shellEnv: { [configuredKey]: "configured" } });
			const collected = await collectShellOutput(
				env,
				`printf '%s:%s:%s' "\${${inheritedKey}-}" "\${${configuredKey}-}" "\${${explicitKey}-}"`,
				{ inheritEnv: false, env: { [explicitKey]: "explicit" } },
				BACKGROUND_CONTEXT,
			);
			getOrThrow(collected.result);
			expect(collected.output).toBe("::explicit");
		} finally {
			if (previousInherited === undefined) delete process.env[inheritedKey];
			else process.env[inheritedKey] = previousInherited;
		}
	});

	// #9490: legacy WSL detection must also handle a custom Windows directory.
	it.each([
		["C:\\Windows\\System32\\bash.exe", undefined, "-s"],
		["D:\\WinNT\\System32\\bash.exe", "D:\\WinNT", "-s"],
		["D:\\WinNT\\Sysnative\\bash.exe", "D:\\WinNT", "-s"],
		["D:\\WinNT\\System32\\bash.exe", "", "-c"],
		["E:\\Windows\\System32\\bash.exe", "D:\\WinNT", "-c"],
	] as const)("selects command transport for %s (SystemRoot=%j)", async (shellPath, systemRoot, expectedArg) => {
		if (process.platform === "win32") return;
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(
			await env.writeFile(
				shellPath,
				'#!/bin/sh\nprintf \'args:%s\\n\' "$*" >&2\nexec /bin/bash "$@"\n',
				BACKGROUND_CONTEXT,
			),
		);
		await chmod(join(root, shellPath), 0o755);

		const originalCwd = process.cwd();
		const originalPath = process.env.PATH;
		const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
		try {
			process.chdir(root);
			process.env.PATH = `${root}${delimiter}${originalPath ?? ""}`;
			vi.stubEnv("SystemRoot", systemRoot);
			Object.defineProperty(process, "platform", {
				configurable: true,
				value: "win32",
			});

			const wslEnv = new NodeExecutionEnv({ cwd: root, shellPath });
			const nameExpansion = "$" + "{name}";
			const collected = await collectShellOutput(
				wslEnv,
				`name='World'; echo "Hello, ${nameExpansion}!"`,
				undefined,
				BACKGROUND_CONTEXT,
			);
			const result = getOrThrow(collected.result);
			expect(collected.output).toContain("Hello, World!");
			expect(collected.output).toContain(`args:${expectedArg}`);
			expect(result.exitCode).toBe(0);
		} finally {
			process.chdir(originalCwd);
			process.env.PATH = originalPath;
			vi.unstubAllEnvs();
			if (platformDescriptor) {
				Object.defineProperty(process, "platform", platformDescriptor);
			}
		}
	});

	// #12340: Git Bash cuts quoted arguments after about 8 KB and splits unquoted ones at newlines.
	it.skipIf(process.platform === "win32" && !existsSync(`${process.env.ProgramFiles}\\Git\\bin\\bash.exe`))(
		"passes Windows bash commands in an environment variable",
		async () => {
			const root = createTempDir();
			let shellPath = `${process.env.ProgramFiles}\\Git\\bin\\bash.exe`;
			const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
			if (process.platform !== "win32") {
				shellPath = join(root, "bash.exe");
				getOrThrow(
					await new NodeExecutionEnv({ cwd: root }).writeFile(
						shellPath,
						'#!/bin/sh\nprintf \'args:%s\\n\' "$1" >&2\nexec /bin/bash "$@"\n',
						BACKGROUND_CONTEXT,
					),
				);
				await chmod(shellPath, 0o755);
				Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
			}
			try {
				const bashEnv = new NodeExecutionEnv({ cwd: root, shellPath });
				const command = `printf 'START\\n'; # ${"a ".repeat(10_000)}\ntrue\nprintf '%s\\n' "\${NYCODE_BASH_COMMAND-unset}" DONE`;
				const collected = await collectShellOutput(bashEnv, command, { inheritEnv: false }, BACKGROUND_CONTEXT);
				const result = getOrThrow(collected.result);
				expect(collected.output.replace(/^args:.*\n/m, "")).toBe("START\nunset\nDONE\n");
				expect(result.exitCode).toBe(0);
			} finally {
				if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
			}
		},
	);

	it.skipIf(process.platform !== "win32")(
		"settles after the shell exits when a detached descendant retains inherited stdio",
		async () => {
			const root = createTempDir();
			const pidFile = join(root, "grandchild.pid");
			const env = new NodeExecutionEnv({ cwd: root });
			const controller = new AbortController();
			try {
				const collected = await withTimeout(
					collectShellOutput(
						env,
						createInheritedStdioCommand(pidFile),
						undefined,
						withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
					),
					3000,
					() => controller.abort(),
				);
				getOrThrow(collected.result);
				expect(collected.output).toContain("child-exiting");
			} finally {
				controller.abort();
				cleanupDetachedChild(pidFile);
			}
		},
	);

	it("cleanup terminates active shell processes", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const execution = env.exec("touch started; sleep 60", undefined, BACKGROUND_CONTEXT);
		try {
			await waitFor(async () => getOrThrow(await env.exists("started", BACKGROUND_CONTEXT)), 10_000);
		} finally {
			await env.cleanup(BACKGROUND_CONTEXT);
		}
		await expect(withTimeout(execution, 3000)).resolves.toMatchObject({ ok: true });
	});

	it("streams combined stdout and stderr", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const collected = await collectShellOutput(env, "printf out; printf err >&2", undefined, BACKGROUND_CONTEXT);
		expect(getOrThrow(collected.result)).toEqual({ exitCode: 0 });
		expect(collected.output).toContain("out");
		expect(collected.output).toContain("err");
	});

	it("decodes UTF-8 split across raw process chunks", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const script =
			"const b=Buffer.from('😀');process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.write(b.subarray(2)),50)";
		const collected = await collectShellOutput(
			env,
			`${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`,
			undefined,
			BACKGROUND_CONTEXT,
		);
		expect(collected.output).toBe("😀");
	});

	it("reports a missing working directory before spawning", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: join(root, "missing") });
		const result = await env.exec("printf ok", undefined, BACKGROUND_CONTEXT);

		expect(result).toMatchObject({
			ok: false,
			error: { code: "spawn_error", message: expect.stringContaining("Working directory does not exist") },
		});
	});

	it("returns non-zero command exit codes as successful execution results", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const result = getOrThrow(await env.exec("exit 7", undefined, BACKGROUND_CONTEXT));
		expect(result).toEqual({ exitCode: 7 });
	});

	// Regression test for https://github.com/earendil-works/pi/issues/8992
	it.skipIf(process.platform === "win32")("maps signal-killed processes to a non-zero exit code", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const result = getOrThrow(await env.exec("kill -9 $$", undefined, BACKGROUND_CONTEXT));
		expect(result.exitCode).toBe(128 + 9);
	});

	it("returns timeout errors for commands exceeding the timeout", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const result = await env.exec("sleep 5", { timeout: 0.01 }, BACKGROUND_CONTEXT);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatchObject({ code: "timeout" });
	});

	it("rejects invalid timeouts before spawning", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		for (const timeout of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2_147_484]) {
			expect(await env.exec("touch spawned", { timeout }, BACKGROUND_CONTEXT)).toMatchObject({
				ok: false,
				error: { code: "timeout", message: expect.stringContaining("Invalid timeout") },
			});
		}
		expect(getOrThrow(await env.exists("spawned", BACKGROUND_CONTEXT))).toBe(false);
	});

	it("returns callback errors from exec stream handlers", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const result = await env.exec(
			"printf out",
			{
				onOutput: () => {
					throw new Error("callback failed");
				},
			},
			BACKGROUND_CONTEXT,
		);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatchObject({ code: "callback_error", message: "callback failed" });
	});

	it("returns shell unavailable and spawn errors", async () => {
		const root = createTempDir();
		const missingShellEnv = new NodeExecutionEnv({ cwd: root, shellPath: join(root, "missing-shell") });
		const missingShell = await missingShellEnv.exec("printf ok", undefined, BACKGROUND_CONTEXT);
		expect(missingShell.ok).toBe(false);
		if (!missingShell.ok) expect(missingShell.error).toMatchObject({ code: "shell_unavailable" });

		const shellPath = join(root, "not-executable-shell");
		const env = new NodeExecutionEnv({ cwd: root });
		getOrThrow(await env.writeFile(shellPath, "not executable", BACKGROUND_CONTEXT));
		const spawnErrorEnv = new NodeExecutionEnv({ cwd: root, shellPath });
		const spawnError = await spawnErrorEnv.exec("printf ok", undefined, BACKGROUND_CONTEXT);
		expect(spawnError.ok).toBe(false);
		if (!spawnError.ok) expect(spawnError.error).toMatchObject({ code: "spawn_error" });
	});

	it("returns an aborted result for pre-aborted and aborted commands", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		expect(await env.exec("touch spawned", undefined, abortedContext())).toMatchObject({
			ok: false,
			error: { code: "aborted" },
		});
		expect(getOrThrow(await env.exists("spawned", BACKGROUND_CONTEXT))).toBe(false);

		const controller = new AbortController();
		const promise = env.exec("sleep 5", undefined, withAbortSignal(controller.signal, BACKGROUND_CONTEXT));
		controller.abort();
		const result = await promise;
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatchObject({ code: "aborted" });
	});

	it.skipIf(process.platform === "win32")("ignores asynchronous taskkill spawn errors during abort", async () => {
		const root = createTempDir();
		const pidFile = join(root, "shell.pid");
		const controller = new AbortController();
		const env = new NodeExecutionEnv({ cwd: root, shellPath: "/bin/bash" });
		const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
		const previousSystemRoot = process.env.SystemRoot;
		process.env.SystemRoot = "/definitely/missing/windows";
		Object.defineProperty(process, "platform", { configurable: true, value: "win32" });

		let pid: number | undefined;
		try {
			const execution = env.exec(
				`echo $$ > ${toBashSingleQuotedArg(pidFile)}; exec sleep 60`,
				undefined,
				withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
			);
			for (let attempt = 0; attempt < 100 && !existsSync(pidFile); attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			expect(existsSync(pidFile)).toBe(true);

			controller.abort();
			await new Promise((resolve) => setTimeout(resolve, 0));
			pid = Number.parseInt(readFileSync(pidFile, "utf8"), 10);
			process.kill(pid, "SIGKILL");

			const result = await execution;
			expect(result).toMatchObject({ ok: false, error: { code: "aborted" } });
		} finally {
			if (pid === undefined && existsSync(pidFile)) {
				pid = Number.parseInt(readFileSync(pidFile, "utf8"), 10);
			}
			if (pid !== undefined && Number.isFinite(pid)) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {}
			}
			if (previousSystemRoot === undefined) delete process.env.SystemRoot;
			else process.env.SystemRoot = previousSystemRoot;
			if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
		}
	});

	it("does not create a spill before output crosses its thresholds", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const result = getOrThrow(
			await env.exec(
				"printf short",
				{
					spill: { afterBytes: 100, afterLines: 10 },
				},
				BACKGROUND_CONTEXT,
			),
		);
		expect(result.spillPath).toBeUndefined();
	});

	it("preserves exact raw bytes in the spill while streaming decoded text", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const expected = [0x66, 0x80, 0x00, 0x6f];
		const result = getOrThrow(
			await env.exec(
				`${JSON.stringify(process.execPath)} -e "process.stdout.write(Buffer.from([${expected.join(",")}]))"`,
				{
					spill: { afterBytes: 1, afterLines: 10 },
				},
				BACKGROUND_CONTEXT,
			),
		);
		expect(result.spillPath).toBeDefined();
		tempDirs.push(join(result.spillPath!, ".."));
		expect([...getOrThrow(await env.readBinaryFile(result.spillPath!, BACKGROUND_CONTEXT))]).toEqual(expected);
	});

	it("reports the spill of a command that times out", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const result = await env.exec(
			"printf 12345678901234567890; sleep 5",
			{ timeout: 0.3, spill: { afterBytes: 10, afterLines: 10 } },
			BACKGROUND_CONTEXT,
		);
		expect(result).toMatchObject({ ok: false, error: { code: "timeout", spillPath: expect.any(String) } });
		const spillPath = (result as { error: { spillPath: string } }).error.spillPath;
		tempDirs.push(join(spillPath, ".."));
		expect(getOrThrow(await env.readTextFile(spillPath, BACKGROUND_CONTEXT))).toBe("12345678901234567890");
	});

	it("fails rather than silently losing a requested spill", async () => {
		const root = createTempDir();
		const env = new FailingSpillExecutionEnv({ cwd: root });
		const result = await env.exec(
			"printf 12345678901234567890",
			{
				spill: { afterBytes: 10, afterLines: 10 },
			},
			BACKGROUND_CONTEXT,
		);
		expect(result).toMatchObject({
			ok: false,
			error: { code: "unknown", message: expect.stringContaining("Failed to preserve complete shell output") },
		});
	});

	it("preserves complete large output in the spill", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const size = 500_000;
		const result = getOrThrow(
			await env.exec(
				`${JSON.stringify(process.execPath)} -e "process.stdout.write('x'.repeat(${size}))"`,
				{
					spill: { afterBytes: 10, afterLines: 10 },
				},
				BACKGROUND_CONTEXT,
			),
		);
		expect(result.spillPath).toBeDefined();
		tempDirs.push(join(result.spillPath!, ".."));
		expect(getOrThrow(await env.readTextFile(result.spillPath!, BACKGROUND_CONTEXT))).toHaveLength(size);
	});

	it("streams every line and spills them all once output crosses its line threshold", async () => {
		const root = createTempDir();
		const env = new NodeExecutionEnv({ cwd: root });
		const collected = await collectShellOutput(
			env,
			"i=1; while [ $i -le 15000 ]; do echo line-$i; i=$((i+1)); done",
			{ spill: { afterBytes: 1024 * 1024, afterLines: 100 } },
			BACKGROUND_CONTEXT,
		);
		const result = getOrThrow(collected.result);
		expect(collected.output).toBe(Array.from({ length: 15000 }, (_, index) => `line-${index + 1}\n`).join(""));
		expect(result.spillPath).toBeDefined();
		tempDirs.push(join(result.spillPath!, ".."));
		const spilled = getOrThrow(await env.readTextLines(result.spillPath!, undefined, BACKGROUND_CONTEXT));
		expect(spilled).toHaveLength(15000);
		expect(spilled.at(-1)).toBe("line-15000");
	});
});
