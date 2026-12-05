// Regression tests for S01-007: credential files in a custom NYCODE_CODING_AGENT_DIR must be denied for Read/Grep.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decide } from "../../../../../src/core/permissions/guard/decide.ts";
import { isReadDenied } from "../../../../../src/core/permissions/guard/rules/read.ts";

describe("S01-007: custom NYCODE_CODING_AGENT_DIR credential protection", () => {
	let root: string;
	let fakeHome: string;
	let customAgentDir: string;
	let symlinkAgentDir: string;
	let savedHome: string | undefined;
	let savedAgentDir: string | undefined;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "nycode-s01-007-"));
		fakeHome = join(root, "home");
		customAgentDir = join(root, "custom-agent");
		symlinkAgentDir = join(root, "agent-link");
		mkdirSync(join(fakeHome, ".nycode", "agent"), { recursive: true });
		mkdirSync(customAgentDir, { recursive: true });
		symlinkSync(customAgentDir, symlinkAgentDir);

		for (const name of ["auth.json", "mcp-auth.json", ".credentials.json", "local.env", "settings.json"]) {
			writeFileSync(join(customAgentDir, name), "{}\n");
			writeFileSync(join(fakeHome, ".nycode", "agent", name), "{}\n");
		}

		savedHome = process.env.HOME;
		savedAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
		process.env.HOME = fakeHome;
		process.env.NYCODE_CODING_AGENT_DIR = customAgentDir;
	});

	afterEach(() => {
		if (savedHome === undefined) delete process.env.HOME;
		else process.env.HOME = savedHome;
		if (savedAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
		else process.env.NYCODE_CODING_AGENT_DIR = savedAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	it.each([
		"auth.json",
		"mcp-auth.json",
		".credentials.json",
		"local.env",
	])("denies Read of %s in custom NYCODE_CODING_AGENT_DIR under bypass", (fileName) => {
		const target = join(customAgentDir, fileName);
		expect(decide({ tool: "Read", input: { file_path: target }, cwd: root, project: root, bypass: true }).kind).toBe(
			"deny",
		);
		expect(isReadDenied(target)).toBe(true);
	});

	it("still denies Read of credential files in the default ~/.nycode/agent directory", () => {
		const defaultAuth = join(fakeHome, ".nycode", "agent", "auth.json");
		expect(
			decide({ tool: "Read", input: { file_path: defaultAuth }, cwd: root, project: root, bypass: true }).kind,
		).toBe("deny");
	});

	it("denies Read via both lexical and realpath when NYCODE_CODING_AGENT_DIR is a symlink", () => {
		process.env.NYCODE_CODING_AGENT_DIR = symlinkAgentDir;
		const lexicalPath = join(symlinkAgentDir, "auth.json");
		const realTargetPath = join(customAgentDir, "auth.json");
		expect(
			decide({ tool: "Read", input: { file_path: lexicalPath }, cwd: root, project: root, bypass: true }).kind,
		).toBe("deny");
		expect(
			decide({ tool: "Read", input: { file_path: realTargetPath }, cwd: root, project: root, bypass: true }).kind,
		).toBe("deny");
	});

	it("denies Grep on the custom NYCODE_CODING_AGENT_DIR and its credential files", () => {
		expect(
			decide({ tool: "Grep", input: { path: customAgentDir }, cwd: root, project: root, bypass: true }).kind,
		).toBe("deny");
		expect(
			decide({
				tool: "Grep",
				input: { path: join(customAgentDir, "local.env") },
				cwd: root,
				project: root,
				bypass: true,
			}).kind,
		).toBe("deny");
	});

	it("allows Read of non-secret files like settings.json in custom NYCODE_CODING_AGENT_DIR", () => {
		const settingsPath = join(customAgentDir, "settings.json");
		expect(
			decide({ tool: "Read", input: { file_path: settingsPath }, cwd: root, project: root, bypass: true }).kind,
		).toBe("allow");
		expect(isReadDenied(settingsPath)).toBe(false);
	});
});
