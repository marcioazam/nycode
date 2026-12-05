import type * as ChildProcess from "node:child_process";
import type * as Crypto from "node:crypto";
import type * as Fs from "node:fs";
import type * as Os from "node:os";
import { spawnSync } from "child_process";
import { createHash, type Hash } from "crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "fs";
import { arch, platform, tmpdir } from "os";
import { basename, join } from "path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Config from "../../src/config.ts";
import {
	ensureTool,
	getLatestVersion,
	getToolPath,
	gitCommand,
	MAX_TOOL_DOWNLOAD_BYTES,
	PINNED_TOOL_SHA256,
	resetResolvedBinaryCache,
	type ToolStatus,
} from "../../src/management-http/tools-manager.ts";

const originalOffline = process.env.NYCODE_OFFLINE;
const binDirState = vi.hoisted(() => ({ path: "" }));

vi.mock("../../src/config.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof Config>();
	binDirState.path = mkdtempSync(join(tmpdir(), "nycode-tools-manager-test-"));
	return {
		...actual,
		getBinDir: () => binDirState.path,
	};
});

vi.mock("fs", async (importOriginal) => {
	const actual = await importOriginal<typeof Fs>();
	return {
		...actual,
		existsSync: vi.fn(() => false),
	};
});

vi.mock("crypto", async (importOriginal) => {
	const actual = await importOriginal<typeof Crypto>();
	return { ...actual, createHash: vi.fn(actual.createHash) };
});

vi.mock("os", async (importOriginal) => {
	const actual = await importOriginal<typeof Os>();
	return {
		...actual,
		arch: vi.fn(() => "x64"),
		platform: vi.fn(() => "linux"),
	};
});

vi.mock("child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof ChildProcess>();
	return {
		...actual,
		spawnSync: vi.fn(() => ({ error: new Error("not found") })),
	};
});

afterEach(() => {
	if (originalOffline === undefined) delete process.env.NYCODE_OFFLINE;
	else process.env.NYCODE_OFFLINE = originalOffline;
	resetResolvedBinaryCache();
	vi.unstubAllGlobals();
	vi.mocked(arch).mockReturnValue("x64");
	vi.mocked(platform).mockReturnValue("linux");
	vi.mocked(existsSync).mockReset().mockReturnValue(false);
	vi.mocked(createHash).mockRestore();
	vi.mocked(spawnSync)
		.mockReset()
		.mockReturnValue({ error: new Error("not found") } as never);
});

afterAll(() => {
	if (binDirState.path) rmSync(binDirState.path, { recursive: true, force: true });
});

// The machine's real rg/fd/git must not leak into resolution: download tests expect them missing.
// Tests that exercise PATH resolution set their own PATH with withPath().
let savedPath: string | undefined;
let emptyPathDir: string;
beforeAll(() => {
	savedPath = process.env.PATH;
	emptyPathDir = mkdtempSync(join(tmpdir(), "nycode-no-tools-path-"));
	process.env.PATH = emptyPathDir;
});
afterAll(() => {
	if (savedPath === undefined) delete process.env.PATH;
	else process.env.PATH = savedPath;
	if (emptyPathDir) rmSync(emptyPathDir, { recursive: true, force: true });
});

function redirectResponse(location: string): Response {
	return new Response(null, { status: 302, headers: { location } });
}

describe("getLatestVersion", () => {
	it("resolves the version from the release page redirect", async () => {
		const fetchMock = vi.fn(async () => redirectResponse("https://github.com/sharkdp/fd/releases/tag/v10.4.2"));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestVersion("sharkdp/fd")).resolves.toBe("10.4.2");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://github.com/sharkdp/fd/releases/latest",
			expect.objectContaining({ redirect: "manual" }),
		);
	});

	it("keeps tags without a v prefix intact", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => redirectResponse("https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0")),
		);

		await expect(getLatestVersion("BurntSushi/ripgrep")).resolves.toBe("15.2.0");
	});

	it("resolves relative redirect targets", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => redirectResponse("/sharkdp/fd/releases/tag/v10.4.2")),
		);

		await expect(getLatestVersion("sharkdp/fd")).resolves.toBe("10.4.2");
	});

	it("discards the redirect response body", async () => {
		const response = new Response("<html></html>", {
			status: 302,
			headers: { location: "https://github.com/sharkdp/fd/releases/tag/v10.4.2" },
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => response),
		);

		await expect(getLatestVersion("sharkdp/fd")).resolves.toBe("10.4.2");
		expect(response.bodyUsed).toBe(true);
	});

	it("fails clearly when the endpoint does not redirect", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("not found", { status: 404 })),
		);

		await expect(getLatestVersion("sharkdp/fd")).rejects.toThrow(
			"Failed to resolve latest sharkdp/fd release: HTTP 404 without redirect",
		);
	});

	it("fails clearly when the redirect does not point at a release tag", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => redirectResponse("https://github.com/login")),
		);

		await expect(getLatestVersion("sharkdp/fd")).rejects.toThrow(
			"Failed to resolve latest sharkdp/fd release: unexpected redirect to https://github.com/login",
		);
	});
});

// U2/G4 (W2 OS command tuning): getToolPath resolves absolute PATH executables in Node, skipping entries
// inside the cwd so a repository cannot plant rg/fd, memoized per process, without any spawnSync probe.
function makeExecutable(dir: string, name: string): string {
	mkdirSync(dir, { recursive: true });
	const binary = join(dir, name);
	writeFileSync(binary, "#!/bin/sh\n");
	chmodSync(binary, 0o755);
	return binary;
}

function withPath<T>(pathValue: string, fn: () => T): T {
	const savedPath = process.env.PATH;
	process.env.PATH = pathValue;
	try {
		return fn();
	} finally {
		if (savedPath === undefined) delete process.env.PATH;
		else process.env.PATH = savedPath;
	}
}

describe("getToolPath", () => {
	it("returns null when the tool is not on PATH, without probing with spawnSync", () => {
		const empty = mkdtempSync(join(tmpdir(), "nycode-empty-path-"));
		withPath(empty, () => {
			expect(getToolPath("rg")).toBeNull();
		});
		expect(spawnSync).not.toHaveBeenCalled();
	});

	it("resolves a system binary to its absolute path and never spawns a probe, not even on repeat calls", () => {
		const bin = mkdtempSync(join(tmpdir(), "nycode-toolbin-"));
		const binary = makeExecutable(bin, "rg");
		withPath(bin, () => {
			expect(getToolPath("rg")).toBe(binary);
			expect(getToolPath("rg")).toBe(binary);
		});
		expect(spawnSync).not.toHaveBeenCalled();
	});

	it("ignores a binary planted in a PATH entry inside the process cwd", () => {
		const work = mkdtempSync(join(tmpdir(), "nycode-cwdplant-"));
		const innerBin = join(work, "bin");
		makeExecutable(innerBin, "rg");
		const outerBin = mkdtempSync(join(tmpdir(), "nycode-outerbin-"));
		const outerBinary = makeExecutable(outerBin, "rg");
		const savedCwd = process.cwd();
		process.chdir(work);
		try {
			// Only the inside-cwd entry: nothing may resolve.
			withPath(innerBin, () => {
				expect(getToolPath("rg")).toBeNull();
			});
			resetResolvedBinaryCache();
			// A trustworthy entry outside the cwd still resolves.
			withPath(`${innerBin}:${outerBin}`, () => {
				expect(getToolPath("rg")).toBe(outerBinary);
			});
		} finally {
			process.chdir(savedCwd);
		}
	});

	it("re-resolves when the memoized binary disappears (ENOENT invalidates the cache)", () => {
		const binA = mkdtempSync(join(tmpdir(), "nycode-bina-"));
		const binaryA = makeExecutable(binA, "rg");
		const binB = mkdtempSync(join(tmpdir(), "nycode-binb-"));
		const binaryB = makeExecutable(binB, "rg");
		withPath(binA, () => {
			expect(getToolPath("rg")).toBe(binaryA);
		});
		rmSync(binaryA);
		withPath(binB, () => {
			expect(getToolPath("rg")).toBe(binaryB);
		});
	});
});

describe("gitCommand", () => {
	it("resolves git to an absolute path outside the cwd", () => {
		const bin = mkdtempSync(join(tmpdir(), "nycode-gitbin-"));
		const binary = makeExecutable(bin, "git");
		withPath(bin, () => {
			expect(gitCommand()).toBe(binary);
		});
	});

	it("falls back to the bare name when git is not on PATH (callers fail open)", () => {
		const empty = mkdtempSync(join(tmpdir(), "nycode-empty-path-"));
		withPath(empty, () => {
			expect(gitCommand()).toBe("git");
		});
	});
});

describe("ensureTool", () => {
	it("reports status through a callback without writing to the console", async () => {
		process.env.NYCODE_OFFLINE = "1";
		const statuses: ToolStatus[] = [];
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});

		const result = await ensureTool("fd", (status) => statuses.push(status));

		expect(result).toBeUndefined();
		expect(statuses).toEqual([
			{
				type: "warning",
				message: "fd not found. Offline mode enabled, skipping download.",
			},
		]);
		expect(consoleLog).not.toHaveBeenCalled();
		consoleLog.mockRestore();
	});

	it("surfaces the error cause chain when a download fails", async () => {
		delete process.env.NYCODE_OFFLINE;
		const cause = new Error("connect ETIMEDOUT 140.82.113.3:443");
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("fetch failed", { cause });
			}),
		);
		const statuses: ToolStatus[] = [];

		const result = await ensureTool("fd", (status) => statuses.push(status));

		expect(result).toBeUndefined();
		expect(statuses).toEqual([
			{ type: "info", message: "fd not found. Downloading..." },
			{
				type: "warning",
				message: "Failed to download fd: fetch failed: connect ETIMEDOUT 140.82.113.3:443",
			},
		]);
	});

	// #11209: ARM32 previously fell back to x86-64 release archives.
	it.each(["arm", "ia32"])("does not download x86-64 binaries on %s", async (architecture) => {
		delete process.env.NYCODE_OFFLINE;
		vi.mocked(arch).mockReturnValue(architecture as NodeJS.Architecture);
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const statuses: ToolStatus[] = [];

		const result = await ensureTool("rg", (status) => statuses.push(status));

		expect(result).toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(statuses).toEqual([
			{
				type: "warning",
				message: `ripgrep not found. Automatic download is not supported on linux/${architecture}. Install ripgrep with your system package manager.`,
			},
		]);
	});

	it("serializes concurrent installs of the same tool and uses a unique temp archive path", async () => {
		delete process.env.NYCODE_OFFLINE;

		let archiveDownloadCount = 0;
		const archivePathsSeen: string[] = [];
		let releaseFirstDownload: (() => void) | undefined;
		const firstDownloadStarted = new Promise<void>((resolve) => {
			releaseFirstDownload = resolve;
		});
		let allowFinishDownload: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			allowFinishDownload = resolve;
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL) => {
				const url = String(input);
				if (url.endsWith("/releases/latest")) {
					return redirectResponse("https://github.com/sharkdp/fd/releases/tag/v10.4.2");
				}
				archiveDownloadCount++;
				releaseFirstDownload?.();
				await gate;
				return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
			}),
		);

		let installedPath: string | undefined;
		vi.mocked(existsSync).mockImplementation((target) => {
			const p = String(target);
			if (installedPath && p === installedPath) return true;
			if (!p.includes("extract_tmp_")) return false;
			try {
				statSync(p);
				return true;
			} catch {
				return false;
			}
		});

		let tarTimeout: number | undefined;
		vi.mocked(spawnSync).mockImplementation(((
			command: string,
			args?: readonly string[],
			options?: { timeout?: number },
		) => {
			if (command === "tar" && args) {
				tarTimeout = options?.timeout;
				const [, archivePath, , extractDir] = args;
				if (archivePath === undefined || extractDir === undefined) throw new Error("unexpected tar arguments");
				archivePathsSeen.push(archivePath);
				// Archive must still exist on disk when tar runs.
				statSync(archivePath);
				writeFileSync(join(extractDir, "fd"), "#!/bin/sh\n");
				return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
			}
			return { error: new Error("not found") };
		}) as never);

		// The fake archive bytes cannot match the pinned digest, so the hash reports it: this test is about the race.
		const pinned = PINNED_TOOL_SHA256.fd.targets["x86_64-unknown-linux-musl.tar.gz"];
		vi.mocked(createHash).mockImplementation(() => ({ update: () => ({ digest: () => pinned }) }) as unknown as Hash);

		const firstCall = ensureTool("fd");
		await firstDownloadStarted;
		const secondCall = ensureTool("fd");
		allowFinishDownload?.();

		const [firstResult, secondResult] = await Promise.all([firstCall, secondCall]);
		installedPath = firstResult;

		expect(firstResult).toBeDefined();
		expect(secondResult).toBe(firstResult);
		expect(archiveDownloadCount).toBe(1);
		expect(archivePathsSeen).toHaveLength(1);
		// A hung extractor must not block startup forever.
		expect(tarTimeout).toBeGreaterThan(0);
		expect(archivePathsSeen.map((archivePath) => basename(archivePath))).not.toContain(
			`fd-v${PINNED_TOOL_SHA256.fd.version}-x86_64-unknown-linux-musl.tar.gz`,
		);
	});

	it("stops a download that exceeds the size limit and leaves no partial archive", async () => {
		delete process.env.NYCODE_OFFLINE;
		const chunk = new Uint8Array(8 * 1024 * 1024);
		// Enough chunks to pass the cap by a margin; a limit-less download would pull every one of them.
		const totalChunks = Math.ceil(MAX_TOOL_DOWNLOAD_BYTES / chunk.length) + 4;
		let pulls = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				const body = new ReadableStream<Uint8Array>({
					pull(controller) {
						pulls++;
						if (pulls > totalChunks) controller.close();
						else controller.enqueue(chunk);
					},
				});
				return new Response(body, { status: 200 });
			}),
		);
		const statuses: ToolStatus[] = [];

		const result = await ensureTool("fd", (status) => statuses.push(status));

		expect(result).toBeUndefined();
		expect(statuses.at(-1)?.message).toMatch(/^Failed to download fd: Download exceeds the \d+-byte limit/);
		expect(pulls).toBeLessThan(totalChunks);
		expect(readdirSync(binDirState.path).filter((name) => name.startsWith("download_tmp_"))).toEqual([]);
	});
});
