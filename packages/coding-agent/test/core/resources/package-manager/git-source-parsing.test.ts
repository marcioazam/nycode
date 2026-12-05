import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getPackageIdentity, parseSource } from "../../../../src/core/resources/package-manager/source-parsing.ts";
import {
	createPackageManagerState,
	type PackageManagerState,
} from "../../../../src/core/resources/package-manager/types.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";

describe("Package Manager git source parsing", () => {
	let tempDir: string;
	let agentDir: string;
	let settingsManager: SettingsManager;
	let state: PackageManagerState;

	beforeEach(() => {
		tempDir = join(tmpdir(), `pm-ssh-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(tempDir, { recursive: true });
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });

		settingsManager = SettingsManager.inMemory();
		state = createPackageManagerState({
			cwd: tempDir,
			agentDir,
			settingsManager,
		});
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	describe("protocol URLs without git: prefix", () => {
		it("should parse https:// URL", () => {
			const parsed = parseSource("https://github.com/user/repo");
			expect(parsed).toMatchObject({
				type: "git",
				host: "github.com",
				path: "user/repo",
			});
		});

		it("should parse ssh:// URL", () => {
			const parsed = parseSource("ssh://git@github.com/user/repo");
			expect(parsed).toMatchObject({
				type: "git",
				host: "github.com",
				path: "user/repo",
				repo: "ssh://git@github.com/user/repo",
			});
		});
	});

	describe("shorthand URLs with git: prefix", () => {
		it("should parse git@host:path format", () => {
			const parsed = parseSource("git:git@github.com:user/repo");
			expect(parsed).toMatchObject({
				type: "git",
				host: "github.com",
				path: "user/repo",
				repo: "git@github.com:user/repo",
				pinned: false,
			});
		});

		it("should parse host/path shorthand", () => {
			const parsed = parseSource("git:github.com/user/repo");
			expect(parsed).toMatchObject({
				type: "git",
				host: "github.com",
				path: "user/repo",
			});
		});

		it("should parse shorthand with ref", () => {
			const parsed = parseSource("git:git@github.com:user/repo@v1.0.0");
			expect(parsed).toMatchObject({
				type: "git",
				ref: "v1.0.0",
				pinned: true,
			});
		});
	});

	describe("unsupported without git: prefix", () => {
		it("should treat git@host:path as local without git: prefix", () => {
			const parsed = parseSource("git@github.com:user/repo");
			expect(parsed.type).toBe("local");
		});

		it("should treat host/path shorthand as local without git: prefix", () => {
			const parsed = parseSource("github.com/user/repo");
			expect(parsed.type).toBe("local");
		});
	});

	describe("identity normalization", () => {
		it("should normalize protocol and shorthand-prefixed URLs to same identity", () => {
			const prefixed = getPackageIdentity(state, "git:git@github.com:user/repo");
			const https = getPackageIdentity(state, "https://github.com/user/repo");
			const ssh = getPackageIdentity(state, "ssh://git@github.com/user/repo");

			expect(prefixed).toBe("git:github.com/user/repo");
			expect(prefixed).toBe(https);
			expect(prefixed).toBe(ssh);
		});
	});
});
