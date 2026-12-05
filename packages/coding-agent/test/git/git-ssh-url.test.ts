import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parseGitUrl } from "../../src/git/git-url.ts";

const execFileAsync = promisify(execFile);

describe("Git URL Parsing", () => {
	describe("protocol URLs (accepted without git: prefix)", () => {
		it("should parse HTTPS URL", () => {
			const result = parseGitUrl("https://github.com/user/repo");
			expect(result).toMatchObject({
				host: "github.com",
				path: "user/repo",
				repo: "https://github.com/user/repo",
			});
		});

		it("should parse ssh:// URL", () => {
			const result = parseGitUrl("ssh://git@github.com/user/repo");
			expect(result).toMatchObject({
				host: "github.com",
				path: "user/repo",
				repo: "ssh://git@github.com/user/repo",
			});
		});

		it("should parse protocol URL with ref", () => {
			const result = parseGitUrl("https://github.com/user/repo@v1.0.0");
			expect(result).toMatchObject({
				host: "github.com",
				path: "user/repo",
				ref: "v1.0.0",
				repo: "https://github.com/user/repo",
			});
		});
	});

	describe("shorthand URLs (accepted only with git: prefix)", () => {
		it("should parse git@host:path with git: prefix", () => {
			const result = parseGitUrl("git:git@github.com:user/repo");
			expect(result).toMatchObject({
				host: "github.com",
				path: "user/repo",
				repo: "git@github.com:user/repo",
			});
		});

		it("should parse host/path shorthand with git: prefix", () => {
			const result = parseGitUrl("git:github.com/user/repo");
			expect(result).toMatchObject({
				host: "github.com",
				path: "user/repo",
				repo: "https://github.com/user/repo",
			});
		});

		it("should parse shorthand with ref and git: prefix", () => {
			const result = parseGitUrl("git:git@github.com:user/repo@v1.0.0");
			expect(result).toMatchObject({
				host: "github.com",
				path: "user/repo",
				ref: "v1.0.0",
				repo: "git@github.com:user/repo",
			});
		});
	});

	describe("URL fragments and browser path suffixes", () => {
		it("strips #fragment from hosted SSH and HTTPS URLs and extracts ref", () => {
			expect(parseGitUrl("git:git@github.com:user/repo#branch")).toEqual({
				type: "git",
				repo: "git@github.com:user/repo",
				host: "github.com",
				path: "user/repo",
				ref: "branch",
				pinned: true,
			});

			expect(parseGitUrl("https://github.com/user/repo#branch")).toEqual({
				type: "git",
				repo: "https://github.com/user/repo",
				host: "github.com",
				path: "user/repo",
				ref: "branch",
				pinned: true,
			});

			expect(parseGitUrl("git:github.com/user/repo#branch")).toEqual({
				type: "git",
				repo: "https://github.com/user/repo",
				host: "github.com",
				path: "user/repo",
				ref: "branch",
				pinned: true,
			});
		});

		it("strips browser /tree/<ref> path suffixes from hosted clone URLs", () => {
			expect(parseGitUrl("https://github.com/user/repo/tree/main")).toEqual({
				type: "git",
				repo: "https://github.com/user/repo",
				host: "github.com",
				path: "user/repo",
				ref: "main",
				pinned: true,
			});
		});

		it("produces a clean HTTP smart-git request line without fragment corruption", async () => {
			const seenUrls: string[] = [];
			const server = createServer((req, res) => {
				seenUrls.push(req.url ?? "");
				res.statusCode = 404;
				res.setHeader("Connection", "close");
				res.end("not found");
			});
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			try {
				const { port } = server.address() as AddressInfo;
				const parsed = parseGitUrl(`http://127.0.0.1:${port}/user/repo#branch`);
				expect(parsed).toEqual({
					type: "git",
					repo: `http://127.0.0.1:${port}/user/repo`,
					host: "127.0.0.1",
					path: "user/repo",
					ref: "branch",
					pinned: true,
				});
				try {
					await execFileAsync("git", ["ls-remote", "--", parsed!.repo], {
						env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
					});
				} catch {
					// 404 expected; we only inspect the HTTP request line git sends.
				}
				expect(seenUrls[0]).toBe("/user/repo/info/refs?service=git-upload-pack");
			} finally {
				await new Promise<void>((resolve) => server.close(() => resolve()));
			}
		});
	});

	it("should reject unsafe git install path inputs", () => {
		for (const source of [
			"git:git@evil.example:../../victim/repo",
			"https://evil.example/..%2F..%2Fvictim/repo",
			"https://evil.example/..%2F..%2Fvictim/repo%",
			"git:git@evil.example:/absolute/repo",
			"git:git@evil.example:user\\repo/name",
			"git:git@evil.example:user/repo\0name",
		]) {
			expect(parseGitUrl(source)).toBeNull();
		}
	});

	describe("unsupported without git: prefix", () => {
		it("should reject git@host:path without git: prefix", () => {
			expect(parseGitUrl("git@github.com:user/repo")).toBeNull();
		});

		it("should reject host/path shorthand without git: prefix", () => {
			expect(parseGitUrl("github.com/user/repo")).toBeNull();
		});

		it("should reject user/repo shorthand", () => {
			expect(parseGitUrl("user/repo")).toBeNull();
		});
	});
});
