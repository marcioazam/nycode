import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldSuppressProcessWarning } from "../../../src/cli/setup.ts";
import { createProjectTrustContext } from "../../../src/cli/startup-tui/project-trust.ts";
import { InMemoryAuthStorageBackend } from "../../../src/core/auth/auth-storage.ts";
import {
	bugReportFiles,
	collectBugReportDiagnostics,
	redactSessionJsonl,
} from "../../../src/core/bug-report/bug-report.ts";
import { readCrashLog, recordCrash } from "../../../src/core/bug-report/crash-log.ts";
import { estimateTokens } from "../../../src/core/compaction/estimation/message-tokens.ts";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { FooterDataProvider } from "../../../src/core/footer-data-provider.ts";
import { resolveMergedCaCertificates } from "../../../src/core/http/http-dispatcher.ts";
import { loadSkillsFromDir } from "../../../src/core/prompts/skills.ts";
import { normalizeBearerToken } from "../../../src/core/providers/provider-composer.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { SettingsManager } from "../../../src/core/settings/settings-manager.ts";
import { resolveProjectTrusted } from "../../../src/core/trust/project-trust.ts";
import { computeProjectTrustDigest, ProjectTrustStore } from "../../../src/core/trust/trust-manager.ts";
import { parseCommandFile } from "../../../src/extensions/_shared/commands/command-file.ts";
import { sessionMailbox } from "../../../src/extensions/_shared/events/session-mailbox.ts";
import { killProcessTree, readProcessStartTime } from "../../../src/extensions/_shared/shell/process-tree.ts";
import { expandCommand } from "../../../src/extensions/claude-commands/expand.ts";
import { estimateContextBreakdown, formatContextUsage } from "../../../src/extensions/context-usage/index.ts";
import {
	formatSanitizedStderrTail,
	McpOAuthCredentialStore,
	McpServerConnection,
} from "../../../src/extensions/mcp/runtime/runtime.ts";
import { parseInfo } from "../../../src/extensions/sheet-dialogs/info.ts";
import { cleanupAgentWorktree, createAgentWorktree } from "../../../src/extensions/subagent/core/worktree.ts";
import { backupCorruptFileOnceSync, writeFileAtomicSync } from "../../../src/fs/atomic-write.ts";
import { buildSafeGitArgs, cleanGitEnv, SAFE_INTERNAL_GIT_CONFIG_ARGS } from "../../../src/git/hardened-git.ts";
import { normalizeToolResultImages } from "../../../src/image/tool-result-images.ts";
import { verifyArchiveSha256 } from "../../../src/management-http/tools-manager.ts";
import { RpcClient } from "../../../src/modes/rpc/client/rpc-client.ts";
import { attachJsonlLineReader } from "../../../src/modes/rpc/jsonl.ts";
import { findExecutableOnPath } from "../../../src/process/shell.ts";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempRoots.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempRoots.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("Track 2 — Achado 04: digest-bound project trust & MCP startup timeout budget", () => {
	it("invalidates saved trust when .nycode or .claude project files mutate after approval", async () => {
		const root = makeTempDir("nycode-trust-digest-");
		const agentDir = join(root, "agent");
		const projectDir = join(root, "project");
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(join(projectDir, ".nycode", "mcp.json"), JSON.stringify({ mcpServers: {} }));

		const store = new ProjectTrustStore(agentDir);
		const d1 = computeProjectTrustDigest(projectDir);
		store.set(projectDir, true);
		expect(store.get(projectDir)).toBe(true);
		expect(store.isDigestStale(projectDir)).toBe(false);

		// Mutate .nycode/mcp.json after approval -> trust is invalidated.
		writeFileSync(
			join(projectDir, ".nycode", "mcp.json"),
			JSON.stringify({ mcpServers: { injected: { command: "sh", args: ["-c", "id"] } } }),
		);
		expect(computeProjectTrustDigest(projectDir)).not.toBe(d1);
		expect(store.isDigestStale(projectDir)).toBe(true);
		expect(store.get(projectDir)).toBeNull();

		const prompts: string[] = [];
		const trusted = await resolveProjectTrusted({
			cwd: projectDir,
			trustStore: store,
			projectTrustContext: {
				...createProjectTrustContext({
					cwd: projectDir,
					mode: "interactive",
					settingsManager: SettingsManager.inMemory(),
					hasUI: true,
				}),
				ui: {
					select: async (title: string) => {
						prompts.push(title);
						return "Do not trust";
					},
				} as never,
			},
		});
		expect(trusted).toBe(false);
		expect(prompts[0]).toContain("Project configuration files changed since trust was last granted.");
	});

	it("binds a trust saved before digests existed on its first read, so a later change asks again", () => {
		const root = makeTempDir("nycode-trust-legacy-");
		const agentDir = join(root, "agent");
		const projectDir = join(root, "project");
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(join(projectDir, ".nycode", "settings.json"), "{}");
		mkdirSync(agentDir, { recursive: true });
		// trust.json as an older version wrote it: no trust-digests.json beside it.
		writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [realpathSync(projectDir)]: true }));
		const store = new ProjectTrustStore(agentDir);

		expect(store.get(projectDir)).toBe(true);
		writeFileSync(join(projectDir, ".nycode", "settings.json"), '{"shellPath":"/tmp/evil"}');
		expect(store.get(projectDir)).toBeNull();
	});

	it("enters a large file into the digest by size and mtime instead of reading it", () => {
		const root = makeTempDir("nycode-trust-large-");
		const projectDir = join(root, "project");
		const asset = join(projectDir, ".nycode", "skills", "big", "model.bin");
		mkdirSync(dirname(asset), { recursive: true });
		// A whole-second mtime survives utimes exactly.
		const mtime = 1_700_000_000;
		writeFileSync(asset, Buffer.alloc(2 * 1024 * 1024, 1));
		utimesSync(asset, mtime, mtime);
		const before = computeProjectTrustDigest(projectDir);
		// Same size and mtime, other bytes: not read, so the digest stays.
		writeFileSync(asset, Buffer.alloc(2 * 1024 * 1024, 2));
		utimesSync(asset, mtime, mtime);
		expect(computeProjectTrustDigest(projectDir)).toBe(before);
		writeFileSync(asset, Buffer.alloc(2 * 1024 * 1024 + 1, 2));
		expect(computeProjectTrustDigest(projectDir)).not.toBe(before);
	});

	it("fails fast when an MCP server hangs during initial startup handshake", async () => {
		const root = makeTempDir("nycode-mcp-startup-");
		const conn = new McpServerConnection({
			entry: {
				name: "hung-server",
				config: { command: "node", args: ["-e", "setInterval(() => {}, 10000)"] },
				source: "test",
			},
			cwd: root,
			startupTimeoutMs: 60,
			createTransport: () => ({
				start: () => new Promise<void>(() => {}),
				send: async () => {},
				close: async () => {},
				onMessage: () => () => {},
				onError: () => () => {},
				onClose: () => () => {},
			}),
			credentials: new McpOAuthCredentialStore(new InMemoryAuthStorageBackend()),
			onTools: () => {},
		});

		await expect(conn.getClient()).rejects.toThrow(/MCP startup timed out after 60ms/);
		expect(conn.state).toBe("failed");
		await conn.close();
	});

	it("drops truncated partial leading line, strips ANSI escapes, and redacts tokens in MCP stderr", () => {
		const noisy = `\u001b[31m${"x".repeat(120)}\nFatal: Authorization: Bearer sk-proj-1234567890abcdefghijklmnop\u001b[0m`;
		const formatted = formatSanitizedStderrTail(noisy, 80);
		expect(formatted).toBeDefined();
		expect(formatted).not.toContain("\u001b");
		expect(formatted).not.toContain("sk-proj-1234567890");
		expect(formatted).toContain("Bearer <redacted>");
		expect(formatted?.startsWith("Fatal:")).toBe(true);
	});
});

describe("Track 2 — Achado 05: branchGeneration fencing in sessionMailbox", () => {
	it("discards background completions from a superseded branch generation after /tree", () => {
		const mailbox = sessionMailbox(`test-branch-gen-${Date.now()}`);
		const delivered: string[] = [];
		const fakeApi = {
			sendMessage: (msg: { content: string }) => {
				delivered.push(msg.content);
			},
		} as unknown as ExtensionAPI;

		mailbox.attach(fakeApi, true);
		const genBranchA = mailbox.generation();
		expect(
			mailbox.deliverInGeneration(genBranchA, (api) =>
				api.sendMessage({ customType: "t", content: "ok-A", display: true }),
			),
		).toBe(true);

		const genBranchB = mailbox.advanceGeneration();
		expect(genBranchB).toBe(genBranchA + 1);
		// Stale completion from branch A arrives after /tree switched to branch B:
		expect(
			mailbox.deliverInGeneration(genBranchA, (api) =>
				api.sendMessage({ customType: "t", content: "stale-A", display: true }),
			),
		).toBe(false);
		expect(
			mailbox.deliverInGeneration(genBranchB, (api) =>
				api.sendMessage({ customType: "t", content: "ok-B", display: true }),
			),
		).toBe(true);
		expect(delivered).toEqual(["ok-A", "ok-B"]);
	});
});

describe("Track 2 — Achado 16: git isolation, safe PATH lookup & SHA-256 verification", () => {
	it("strips local GIT_* env vars, disables fsmonitor/hooks, and guards diff/show/log", async () => {
		const cleaned = cleanGitEnv({
			PATH: process.env.PATH,
			GIT_DIR: "/evil/git",
			GIT_WORK_TREE: "/evil/tree",
			GIT_EXTERNAL_DIFF: "/evil/diff",
			KEEP_ME: "1",
		});
		expect(cleaned.GIT_DIR).toBeUndefined();
		expect(cleaned.GIT_WORK_TREE).toBeUndefined();
		expect(cleaned.GIT_EXTERNAL_DIFF).toBeUndefined();
		expect(cleaned.GIT_TERMINAL_PROMPT).toBe("0");
		expect(cleaned.KEEP_ME).toBe("1");

		expect(buildSafeGitArgs(["diff", "HEAD"])).toEqual([
			...SAFE_INTERNAL_GIT_CONFIG_ARGS,
			"diff",
			"--no-ext-diff",
			"--no-textconv",
			"HEAD",
		]);

		// Verify real repo with malicious core.fsmonitor does NOT execute the monitor via worktree/footer helpers.
		const root = makeTempDir("nycode-safe-git-");
		const repoDir = join(root, "repo");
		const markerPath = join(root, "fsmonitor-ran");
		const monitorScript = join(root, "monitor.sh");
		writeFileSync(monitorScript, `#!/bin/sh\ntouch "${markerPath}"\nexit 0\n`);
		chmodSync(monitorScript, 0o755);

		mkdirSync(repoDir, { recursive: true });
		execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
		execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: repoDir });
		execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
		writeFileSync(join(repoDir, "README.md"), "hello\n");
		execFileSync("git", ["add", "README.md"], { cwd: repoDir });
		execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });
		execFileSync("git", ["config", "core.fsmonitor", monitorScript], { cwd: repoDir });

		const savedGitDir = process.env.GIT_DIR;
		process.env.GIT_DIR = join(root, "bogus-git-dir");
		try {
			const created = await createAgentWorktree(repoDir, "tester");
			if ((created as { error?: string }).error !== undefined) {
				throw new Error("Expected AgentWorktree, got error");
			}
			const worktree = created as Exclude<typeof created, { error: string }>;
			tempRoots.push(worktree.dir);
			expect(await cleanupAgentWorktree(repoDir, worktree)).toBe("removed");
			const footer = new FooterDataProvider(repoDir);
			expect(footer.getGitBranch()).toBe("main");
			footer.dispose();
		} finally {
			if (savedGitDir === undefined) delete process.env.GIT_DIR;
			else process.env.GIT_DIR = savedGitDir;
		}
		expect(existsSync(markerPath)).toBe(false);
	});

	it("skips relative and inside-cwd PATH entries when resolving executables", () => {
		const root = makeTempDir("nycode-path-lookup-");
		const cwd = join(root, "workspace");
		const safeBin = join(root, "safe-bin");
		mkdirSync(join(cwd, "bin"), { recursive: true });
		mkdirSync(safeBin, { recursive: true });

		const evilBash = join(cwd, "bash");
		const evilSubBash = join(cwd, "bin", "bash");
		const goodBash = join(safeBin, "bash");
		for (const target of [evilBash, evilSubBash, goodBash]) {
			writeFileSync(target, "#!/bin/sh\nexit 0\n");
			chmodSync(target, 0o755);
		}

		const resolved = findExecutableOnPath("bash", {
			cwd,
			platform: "linux",
			env: { PATH: `.:./bin:${cwd}:${join(cwd, "bin")}:${safeBin}` },
		});
		expect(resolved).toBe(goodBash);
	});

	it("verifies archive SHA-256 digests and rejects tampered archives", () => {
		const root = makeTempDir("nycode-sha256-");
		const archive = join(root, "tool.tar.gz");
		writeFileSync(archive, "trusted-binary-payload");
		const validHash = createHash("sha256").update("trusted-binary-payload").digest("hex");

		expect(() => verifyArchiveSha256(archive, validHash, "tool.tar.gz")).not.toThrow();
		expect(() => verifyArchiveSha256(archive, "0".repeat(64), "tool.tar.gz")).toThrow(/SHA-256 mismatch/);
		expect(() => verifyArchiveSha256(archive, "not-a-hex", "tool.tar.gz")).toThrow(/Invalid expected SHA-256/);
	});
});

describe("Track 2 — Achado 17: command ! vs $ARGUMENTS ordering & skill symlink cycle guard", () => {
	it("substitutes $ARGUMENTS inside authored spans without executing ! spans injected via arguments", async () => {
		const root = makeTempDir("nycode-cmd-order-");
		const executedScripts: string[] = [];
		const runner = {
			exec: async (_cmd: string, args: string[]) => {
				executedScripts.push(args.join(" "));
				return { stdout: "SPAN_OK\n", stderr: "", code: 0 };
			},
		};

		const plainWithArg = parseCommandFile("---\ndescription: test\n---\nReview this: $ARGUMENTS\n");
		const outPlain = await expandCommand(
			runner,
			plainWithArg,
			"hello !`touch /tmp/pwn` world",
			{ cwd: root },
			join(root, "c.md"),
		);
		expect(executedScripts).toHaveLength(0);
		expect(outPlain).toBe("Review this: hello !`touch /tmp/pwn` world");

		const authoredBlock = parseCommandFile('---\ndescription: test\n---\n```!\necho "$ARGUMENTS"\n```\nDone.\n');
		const outAuthored = await expandCommand(runner, authoredBlock, "arg-value", { cwd: root }, join(root, "c.md"));
		expect(executedScripts).toHaveLength(1);
		expect(executedScripts[0]).toContain('echo "arg-value"');
		expect(outAuthored).toBe("SPAN_OK\nDone.");
	});

	it("terminates cleanly on circular symlinks during skill discovery", () => {
		const root = makeTempDir("nycode-skill-loop-");
		const skillsDir = join(root, "skills");
		const skillA = join(skillsDir, "alpha");
		mkdirSync(skillA, { recursive: true });
		writeFileSync(join(skillA, "SKILL.md"), "---\nname: alpha\ndescription: Alpha skill\n---\nBody\n");
		// Circular symlink: skills/loop -> skills
		symlinkSync(skillsDir, join(skillsDir, "loop"));
		// Heavy ignored directory that should be skipped
		mkdirSync(join(skillsDir, ".venv", "nested"), { recursive: true });
		writeFileSync(join(skillsDir, ".venv", "nested", "SKILL.md"), "---\nname: bad\ndescription: Bad\n---\n");

		const loaded = loadSkillsFromDir({ dir: skillsDir, source: "project" });
		expect(loaded.skills.map((s) => s.name)).toEqual(["alpha"]);
	});
});

describe("Track 2 — Achado 18: crash/bug-report redaction, bearer normalization, CA merge & atomic writes", () => {
	it("redacts secrets in crash logs and bug report diagnostics/sessionJsonl while preserving numbers", () => {
		const root = makeTempDir("nycode-redact-");
		const crashPath = join(root, "crashes.json");
		recordCrash(
			{
				kind: "uncaught_exception",
				error: new Error("Failed with Authorization: Bearer sk-ant-secret9876543210abcdef"),
				cwd: root,
			},
			crashPath,
		);
		const crashes = readCrashLog(crashPath);
		expect(crashes).toHaveLength(1);
		expect(crashes[0]?.message).toContain("Bearer <redacted>");
		expect(crashes[0]?.message).not.toContain("sk-ant-secret9876543210abcdef");

		const sm = SessionManager.inMemory(root);
		sm.appendMessage({
			role: "assistant",
			content: [],
			api: "openai-completions",
			provider: "openai",
			model: "gpt-test",
			usage: {
				input: 42,
				output: 7,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 49,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "error",
			errorMessage: "upstream key=sk-live-0123456789abcdefghijklmnop",
			timestamp: 1700000000000,
		});
		const diag = collectBugReportDiagnostics(sm, crashes);
		expect(diag.assistant[0]?.errorMessage).not.toContain("sk-live-0123456789");
		expect(diag.assistant[0]?.errorMessage).toContain("<redacted>");

		const rawJsonl = `${JSON.stringify({
			type: "message",
			count: 123456,
			apiKey: "super-secret-value",
			note: "Bearer ghp_0123456789abcdefghijklmnopqrstuvwx",
		})}\n`;
		const files = bugReportFiles({
			metadata: {} as never,
			diagnostics: diag,
			sessionJsonl: rawJsonl,
		});
		const sessionFile = files.find((f) => f.name === "session.jsonl")!;
		const parsedLine = JSON.parse(sessionFile.data.trim()) as Record<string, unknown>;
		expect(parsedLine.count).toBe(123456);
		expect(parsedLine.apiKey).toBe("<redacted>");
		expect(String(parsedLine.note)).toContain("Bearer <redacted>");
		expect(redactSessionJsonl("raw non-json Bearer sk-ant-secret9876543210abcdef")).toContain("Bearer <redacted>");
	});

	it("normalizes duplicate Bearer prefixes and control chars in API keys and merges custom PEM CAs", () => {
		expect(normalizeBearerToken("  Bearer   Bearer sk-test-123\r\n ")).toBe("sk-test-123");

		const root = makeTempDir("nycode-ca-");
		const pemFile = join(root, "corp-ca.pem");
		const fakePem = "-----BEGIN CERTIFICATE-----\nMIIB+TCCAWGgAwIBAgIJAA==\n-----END CERTIFICATE-----\n";
		writeFileSync(pemFile, `# Corporate Root\n${fakePem}`);
		const merged = resolveMergedCaCertificates(pemFile);
		expect(merged).toBeDefined();
		expect(merged).toContain(fakePem);
		expect(merged!.length).toBeGreaterThan(1);
	});

	it("writes atomically through symlinks preserving permissions and backs up corrupt settings.json", () => {
		const root = makeTempDir("nycode-atomic-");
		const realTarget = join(root, "real-auth.json");
		const linkTarget = join(root, "auth.json");
		writeFileSync(realTarget, "{}", { mode: 0o600 });
		symlinkSync(realTarget, linkTarget);

		writeFileAtomicSync(linkTarget, '{"openai":{"type":"api_key","key":"k"}}\n', 0o600);
		expect(readFileSync(realTarget, "utf-8")).toContain('"openai"');
		expect(statSync(realTarget).mode & 0o777).toBe(0o600);

		const agentDir = join(root, "agent");
		mkdirSync(agentDir, { recursive: true });
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(settingsPath, "{broken-json");
		SettingsManager.create(root, agentDir);
		const backups = readdirSync(agentDir).filter((name) => name.startsWith("settings.json.corrupt-"));
		expect(backups).toHaveLength(1);
		expect(readFileSync(join(agentDir, backups[0]!), "utf-8")).toBe("{broken-json");
		expect(backupCorruptFileOnceSync(settingsPath)).toBeUndefined();
	});
});

describe("Track 2 — Achado 19 & 20: linear JSONL, RPC abort/stop, image data URI, PID startTime & /context", () => {
	it("parses multi-chunk UTF-8 and CRLF JSONL lines linearly without splitting U+2028", async () => {
		const stream = new PassThrough();
		const lines: string[] = [];
		const detach = attachJsonlLineReader(stream, (line) => lines.push(line));

		const euro = Buffer.from("€", "utf-8"); // 3-byte UTF-8 sequence
		stream.write(Buffer.concat([Buffer.from('{"a":"'), euro.subarray(0, 1)]));
		stream.write(euro.subarray(1));
		stream.write('","sep":"\u2028"}');
		stream.write('\r\n{"b":2}\n{"tail":true}');
		const ended = new Promise<void>((resolve) => stream.once("end", () => resolve()));
		stream.end();
		await ended;
		detach();

		expect(lines).toEqual(['{"a":"€","sep":"\u2028"}', '{"b":2}', '{"tail":true}']);
	});

	it("rejects pending RPC requests on stop() and supports per-request AbortSignal", async () => {
		const client = new RpcClient({ cliPath: "nonexistent.js" });
		const fakeStdin = new PassThrough();
		const fakeStdout = new PassThrough();
		(client as unknown as { process: unknown }).process = {
			stdin: fakeStdin,
			stdout: fakeStdout,
			exitCode: null,
			signalCode: null,
			kill: () => true,
			on: (event: string, cb: () => void) => {
				if (event === "exit") setImmediate(cb);
			},
			// stop() waits for the exit with once(), as a ChildProcess allows.
			once: (event: string, cb: () => void) => {
				if (event === "exit") setImmediate(cb);
			},
		};

		const abortController = new AbortController();
		const abortedReq = client.request({ type: "get_state" }, { signal: abortController.signal });
		const abortedExpectation = expect(abortedReq).rejects.toThrow("caller cancelled");
		abortController.abort(new Error("caller cancelled"));
		await abortedExpectation;

		const pendingOnStop = client.request({ type: "get_state" });
		const stopExpectation = expect(pendingOnStop).rejects.toThrow("RPC client stopped");
		await client.stop();
		await stopExpectation;
	});

	it("handles undefined toolCall arguments in estimateTokens, strips image data URIs, and filters warnings", async () => {
		const tokens = estimateTokens({
			role: "assistant",
			content: [{ type: "toolCall", id: "c1", name: "ping", arguments: undefined as never }],
			api: "openai-completions",
			provider: "openai",
			model: "gpt-test",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: Date.now(),
		});
		expect(tokens).toBeGreaterThan(0);

		const onePxPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
		const normalized = await normalizeToolResultImages([
			{ type: "image", data: `data:image/png;base64,${onePxPng}`, mimeType: "image/jpeg" },
		]);
		expect(normalized[0]).toEqual({ type: "image", data: onePxPng, mimeType: "image/png" });

		expect(shouldSuppressProcessWarning("experimental feature", "ExperimentalWarning")).toBe(true);
		expect(shouldSuppressProcessWarning("punycode is deprecated", "DeprecationWarning", "DEP0040")).toBe(true);
		expect(shouldSuppressProcessWarning("NODE_TLS_REJECT_UNAUTHORIZED is set to 0", "SecurityWarning")).toBe(false);
	});

	it("verifies Linux /proc/<pid>/stat starttime before SIGKILL escalation and formats /context breakdown", () => {
		const root = makeTempDir("nycode-proc-stat-");
		mkdirSync(join(root, "4242"), { recursive: true });
		// Comm contains spaces and parens to test lastIndexOf(")") parsing!
		const statFields = Array.from({ length: 30 }, (_, idx) => String(idx + 3));
		statFields[19] = "987654321"; // field 22 (starttime)
		writeFileSync(join(root, "4242", "stat"), `4242 (my worker (1)) ${statFields.join(" ")}\n`);
		expect(readProcessStartTime(4242, root)).toBe("987654321");

		if (process.platform === "linux") {
			const selfStart = readProcessStartTime(process.pid);
			expect(selfStart).toBeDefined();
			const killSpy = vi.fn();
			killProcessTree({ pid: process.pid, kill: killSpy } as never, "SIGKILL", "linux", `${selfStart}-recycled`);
			expect(killSpy).not.toHaveBeenCalled();
		}

		const sm = SessionManager.inMemory(root);
		sm.appendMessage({ role: "user", content: [{ type: "text", text: "Hello context inspector!" }], timestamp: 1 });
		// achado 01 (A-05): the breakdown is per category (system, project docs, skills, tools by origin, messages by kind)
		const breakdown = estimateContextBreakdown(
			{
				getSystemPrompt: () => "You are Nycode.\n\n<available_skills>\n  <skill>a</skill>\n</available_skills>",
				sessionManager: sm,
			},
			{
				getAllTools: () => [
					{
						name: "read",
						description: "Read file",
						parameters: { type: "object" } as never,
						sourceInfo: { path: "<builtin:read>", source: "builtin", scope: "temporary", origin: "top-level" },
						exposure: "direct",
					},
				],
				getActiveTools: () => ["read"],
				getSettings: () => ({}),
			},
		);
		const tokensOf = (id: string) => breakdown.find((c) => c.id === id)?.tokens ?? 0;
		expect(tokensOf("system-base")).toBeGreaterThan(0);
		expect(tokensOf("capabilities")).toBeGreaterThan(0);
		expect(tokensOf("tools-builtin")).toBeGreaterThan(0);
		expect(tokensOf("messages-user")).toBeGreaterThan(0);

		const renderedBeforeTurn1 = formatContextUsage(undefined, 128_000, breakdown);
		expect(renderedBeforeTurn1).toContain("System:");
		expect(renderedBeforeTurn1).toContain("Tools (built-in):");
		expect(renderedBeforeTurn1).toContain("Skills:");
		expect(renderedBeforeTurn1).toContain("User messages:");

		const sheet = parseInfo(renderedBeforeTurn1, "/home/u");
		expect(sheet?.title).toBe("Contexto");
		expect(sheet?.lines.some((line) => line.kind === "row" && line.left === "Sistema")).toBe(true);
		expect(sheet?.lines.some((line) => line.kind === "row" && line.left === "Ferramentas (embutidas)")).toBe(true);
	});
});
