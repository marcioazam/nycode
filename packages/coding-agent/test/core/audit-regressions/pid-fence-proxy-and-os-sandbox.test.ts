import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { execCommand } from "../../../src/core/exec/exec.ts";
import { createPolicyHttpDispatcher } from "../../../src/core/http/http-dispatcher.ts";
import { isLoopbackHost, resolveProxyPolicy, selectProxyUrl } from "../../../src/core/http/http-proxy-policy.ts";
import {
	buildDarwinSeatbeltProfile,
	canonicalizeSandboxWritableRoots,
	classifySandboxRunnerFailure,
	probeOsSandbox,
	wrapShellConfigWithOsSandbox,
} from "../../../src/core/permissions/os-sandbox.ts";
import { createBashTool } from "../../../src/core/tools/shell/bash.ts";
import { UTF8_OUTPUT_PREFIX } from "../../../src/core/tools/shell/powershell.ts";
import {
	getShellEnv,
	killTrackedDetachedChildren,
	parseLinuxProcStatStartTime,
	setProcessStartReaderForTests,
	trackDetachedChildPid,
} from "../../../src/process/shell.ts";

let tempRoot: string | undefined;

afterEach(() => {
	setProcessStartReaderForTests(undefined);
	if (tempRoot) {
		rmSync(tempRoot, { recursive: true, force: true });
		tempRoot = undefined;
	}
});

describe("PID start-time fence, execCommand group cleanup, shell env defaults, HTTP proxy policy, and OS sandbox", () => {
	it("parses /proc/<pid>/stat starttime with parens/spaces and skips recycled PIDs on cleanup", () => {
		const fakeStat = [
			"4242 (node (worker 1)) S",
			// fields 4..21 (18 fields)
			"1 4242 4242 0 -1 4194304 100 0 0 0 10 5 0 0 20 0 1 0",
			// field 22 (starttime)
			"987654321",
			"123456 100",
		].join(" ");
		expect(parseLinuxProcStatStartTime(fakeStat)).toBe("987654321");

		// Track current process PID under marker "t1", then simulate kernel recycling to "t2":
		// if killTrackedDetachedChildren failed the fence, it would SIGKILL our own test worker!
		let marker = "t1";
		setProcessStartReaderForTests(() => marker);
		trackDetachedChildPid(process.pid);
		marker = "t2";
		killTrackedDetachedChildren();
		expect(true).toBe(true);
	});

	it.skipIf(process.platform === "win32")(
		"kills grandchild processes spawned inside execCommand when aborted",
		async () => {
			tempRoot = mkdtempSync(join(tmpdir(), "nycode-exec-pgid-"));
			const pidFile = join(tempRoot, "grandchild.pid");
			const controller = new AbortController();
			setTimeout(() => controller.abort(), 120);

			const res = await execCommand("sh", ["-c", `sleep 30 & echo $! > "${pidFile}"; wait`], tempRoot, {
				signal: controller.signal,
			});
			expect(res.killed).toBe(true);

			const grandchildPid = Number(readFileSync(pidFile, "utf-8").trim());
			expect(grandchildPid).toBeGreaterThan(0);

			await new Promise((resolve) => setTimeout(resolve, 80));
			expect(isRunning(grandchildPid)).toBe(false);
		},
	);

	it("applies low-precedence PAGER/GIT_PAGER defaults and single-line PowerShell UTF-8 preamble", () => {
		const defaults = getShellEnv({ PATH: "/usr/bin" });
		expect(defaults.PAGER).toBe("cat");
		expect(defaults.GIT_PAGER).toBe("cat");

		const overridden = getShellEnv({ PATH: "/usr/bin", PAGER: "less", GIT_PAGER: "delta" });
		expect(overridden.PAGER).toBe("less");
		expect(overridden.GIT_PAGER).toBe("delta");

		expect(UTF8_OUTPUT_PREFIX.includes("\n")).toBe(false);
		expect(UTF8_OUTPUT_PREFIX).toContain("[Console]::OutputEncoding");
		expect(UTF8_OUTPUT_PREFIX).toContain("$OutputEncoding");
	});

	it("enforces universal loopback bypass, ALL_PROXY fallback, blank-lowercase fallthrough, and unsupported-scheme credential redaction", async () => {
		expect(isLoopbackHost("localhost")).toBe(true);
		expect(isLoopbackHost("api.localhost")).toBe(true);
		expect(isLoopbackHost("127.0.0.1")).toBe(true);
		expect(isLoopbackHost("127.0.0.53")).toBe(true);
		expect(isLoopbackHost("[::1]")).toBe(true);
		expect(isLoopbackHost("[::ffff:127.0.0.1]")).toBe(true);
		expect(isLoopbackHost("8.8.8.8")).toBe(false);

		const policy = resolveProxyPolicy({
			http_proxy: "   ",
			HTTP_PROXY: "http://corp-proxy.internal:8080",
			HTTPS_PROXY: "socks4://alice:top_secret_pw@127.0.0.1:1080",
			ALL_PROXY: "http://fallback-proxy.internal:3128",
			NO_PROXY: ".internal.corp,10.0.0.0/8",
		});

		// Blank lowercase http_proxy fell through to HTTP_PROXY.
		expect(selectProxyUrl("http://example.com/v1", policy)).toBe("http://corp-proxy.internal:8080/");
		// Loopback always bypasses proxy even though NO_PROXY omitted 127.0.0.0/8.
		expect(selectProxyUrl("http://127.0.0.53:8080/health", policy)).toBeUndefined();
		expect(selectProxyUrl("http://[::1]:3000/mcp", policy)).toBeUndefined();
		// CIDR and domain suffix NO_PROXY rules match.
		expect(selectProxyUrl("http://api.internal.corp/v1", policy)).toBeUndefined();
		expect(selectProxyUrl("http://10.42.1.9/v1", policy)).toBeUndefined();
		// Unsupported socks4 scheme warned with redacted credentials and fell back to direct.
		expect(selectProxyUrl("https://example.com/v1", policy)).toBeUndefined();
		expect(policy.warnings).toHaveLength(1);
		expect(policy.warnings[0]).toContain("[redacted]@");
		expect(policy.warnings[0]).not.toContain("top_secret_pw");

		// SOCKS5 (and socks5h, normalized to socks5) is accepted without a warning; credentials stay in the URL for the agent.
		const socksPolicy = resolveProxyPolicy({
			HTTPS_PROXY: "socks5h://u:p@proxy.local:1080",
			HTTP_PROXY: "socks://h:1080",
		});
		expect(socksPolicy.warnings).toEqual([]);
		expect(selectProxyUrl("https://example.com/v1", socksPolicy)).toBe("socks5://u:p@proxy.local:1080");
		expect(selectProxyUrl("http://example.com/v1", socksPolicy)).toBe("socks://h:1080");

		const allProxyPolicy = resolveProxyPolicy({ ALL_PROXY: "http://all-proxy.internal:8888" });
		expect(selectProxyUrl("https://api.openai.com/v1", allProxyPolicy)).toBe("http://all-proxy.internal:8888/");

		const capturedWarnings: string[] = [];
		const dispatcher = createPolicyHttpDispatcher(
			30_000,
			{ HTTPS_PROXY: "socks4://u:secret999@proxy.local:1080" },
			(w) => capturedWarnings.push(w),
		);
		expect(capturedWarnings[0]).not.toContain("secret999");
		await dispatcher.close();

		// A password with "/" makes the URL malformed, and that warning must not echo it either.
		const malformedWarnings: string[] = [];
		const malformed = createPolicyHttpDispatcher(
			30_000,
			{ HTTPS_PROXY: "http://u:sec/ret42@proxy.local:8080" },
			(w) => malformedWarnings.push(w),
		);
		expect(malformedWarnings[0]).toContain("malformed");
		expect(malformedWarnings[0]).not.toContain("ret42");
		await malformed.close();
	});

	it("validates canonical OS sandbox roots rejecting symlinks, builds profiles, and enforces Linux bwrap when supported", async () => {
		tempRoot = mkdtempSync(join(tmpdir(), "nycode-os-sandbox-"));
		const workspace = join(tempRoot, "workspace");
		const outside = join(tempRoot, "outside");
		mkdirSync(join(workspace, ".git/hooks"), { recursive: true });
		writeFileSync(join(workspace, ".git/config"), "[core]\n");
		mkdirSync(outside, { recursive: true });

		const symRoot = join(tempRoot, "sym-root");
		symlinkSync(outside, symRoot);

		expect(() => canonicalizeSandboxWritableRoots(workspace, [symRoot])).toThrow(/symbolic link/i);

		const seatbelt = buildDarwinSeatbeltProfile([workspace], [join(workspace, ".git/hooks")], false);
		expect(seatbelt).toContain("(deny file-write*)");
		expect(seatbelt).toContain("(deny network*)");
		expect(seatbelt).toContain(".git/hooks");

		expect(
			classifySandboxRunnerFailure("bwrap: Creating new namespace failed: Operation not permitted", 1),
		).toContain("bubblewrap");

		const offWrapped = wrapShellConfigWithOsSandbox({ shell: "/bin/sh", args: ["-c"] }, workspace, {
			mode: "off",
			writableRoots: [],
			allowNetwork: true,
		});
		expect(offWrapped.shell).toBe("/bin/sh");

		if (process.platform === "linux" && probeOsSandbox("linux", true).supported) {
			const bashTool = createBashTool(workspace, {
				sandbox: { mode: "workspace-write", writableRoots: [], allowNetwork: true },
			});
			const okWrite = await bashTool.execute("sb1", { command: "echo allowed > inside.txt && cat inside.txt" });
			expect(okWrite.isError).toBeFalsy();
			expect(readFileSync(join(workspace, "inside.txt"), "utf-8").trim()).toBe("allowed");

			const blockedOutside = await bashTool.execute("sb2", {
				command: `echo denied > "${join(outside, "escape.txt")}"`,
			});
			expect(blockedOutside.isError).toBe(true);

			const blockedGitHook = await bashTool.execute("sb3", {
				command: `echo pwn > "${join(workspace, ".git/hooks/pre-commit")}"`,
			});
			expect(blockedGitHook.isError).toBe(true);

			// Renaming .git and recreating it must not let the command plant hooks the host git would run.
			const swappedGitDir = await bashTool.execute("sb4", {
				command: "mv .git .git-old && mkdir -p .git && printf '[core]\\n\\thooksPath = /tmp/evil\\n' > .git/config",
			});
			expect(swappedGitDir.isError).toBe(true);
			expect(readFileSync(join(workspace, ".git/config"), "utf-8")).not.toContain("hooksPath");
		}
	});
});

/** Whether `pid` still runs. A killed orphan stays a zombie until PID 1 reaps it, and some sandbox inits never do. */
function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch {
		return false;
	}
	try {
		return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf-8"));
	} catch {
		return true; // no procfs (macOS): kill(0) succeeding is the answer
	}
}
