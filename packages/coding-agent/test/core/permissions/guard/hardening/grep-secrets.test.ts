// Regression tests for S01-003: recursive Grep must never emit secrets from nested .env* or credential files.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide } from "../../../../../src/core/permissions/guard/decide.ts";
import { createGrepTool } from "../../../../../src/core/tools/search/grep.ts";

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text)
		.join("\n");
}

describe("S01-003: recursive grep secret exclusion", () => {
	let root: string;
	let fakeHome: string;
	let savedHome: string | undefined;

	beforeAll(() => {
		root = mkdtempSync(join(tmpdir(), "nycode-grep-secrets-"));
		fakeHome = mkdtempSync(join(tmpdir(), "nycode-grep-home-"));
		savedHome = process.env.HOME;
		process.env.HOME = fakeHome;

		mkdirSync(join(root, "nested", "deep"), { recursive: true });
		writeFileSync(join(root, "normal.txt"), "before\nSECRET_TOKEN=public-normal\nafter\n");
		writeFileSync(join(root, "nested", ".env"), "before\nSECRET_TOKEN=leaked-nested-env\nafter\n");
		writeFileSync(join(root, "nested", "deep", ".env"), "SECRET_TOKEN=leaked-deep-env\n");
		writeFileSync(join(root, "nested", ".env.local"), "before\nSECRET_TOKEN=leaked-env-local\nafter\n");
		writeFileSync(join(root, "nested", ".env.example"), "SECRET_TOKEN=safe-example\n");
		symlinkSync(join(root, "nested", ".env"), join(root, "nested", "env-link.txt"));

		mkdirSync(join(fakeHome, ".aws"), { recursive: true });
		writeFileSync(join(fakeHome, ".aws", "credentials"), "SECRET_TOKEN=leaked-aws-cred\n");
		writeFileSync(join(fakeHome, ".aws", "config"), "SECRET_TOKEN=safe-aws-config\n");
	});

	afterAll(() => {
		if (savedHome === undefined) delete process.env.HOME;
		else process.env.HOME = savedHome;
		rmSync(root, { recursive: true, force: true });
		rmSync(fakeHome, { recursive: true, force: true });
	});

	it("omits nested .env and .env.local while keeping normal files and safe .env suffixes", async () => {
		const tool = createGrepTool(root);
		const result = await tool.execute("s01-003-default", {
			pattern: "SECRET_TOKEN",
			path: root,
		});
		const output = textOf(result);
		expect(output).toContain("normal.txt:2: SECRET_TOKEN=public-normal");
		expect(output).toContain("nested/.env.example:1: SECRET_TOKEN=safe-example");
		expect(output).not.toContain("leaked-nested-env");
		expect(output).not.toContain("leaked-deep-env");
		expect(output).not.toContain("leaked-env-local");
	});

	it.each([
		"*",
		"**/*",
		"nested/.env",
		"./nested/.env",
		"**/.env",
		"**/.env*",
		"{*.txt,nested/.env}",
		"!normal.txt",
	])("cannot emit nested .env or .env.local when caller supplies glob %j", async (glob) => {
		const tool = createGrepTool(root);
		const result = await tool.execute("s01-003-glob", {
			pattern: "SECRET_TOKEN",
			path: root,
			glob,
		});
		const output = textOf(result);
		expect(output).not.toContain("leaked-nested-env");
		expect(output).not.toContain("leaked-deep-env");
		expect(output).not.toContain("leaked-env-local");
	});

	it("still allows explicitly globbing a safe .env.example file", async () => {
		const tool = createGrepTool(root);
		const result = await tool.execute("s01-003-safe-glob", {
			pattern: "SECRET_TOKEN",
			path: root,
			glob: "nested/.env.example",
		});
		expect(textOf(result)).toContain("nested/.env.example:1: SECRET_TOKEN=safe-example");
	});

	it("does not leak denied file content via context lines or consume match limit slots", async () => {
		const tool = createGrepTool(root);
		const result = await tool.execute("s01-003-context-limit", {
			pattern: "SECRET_TOKEN",
			path: root,
			glob: "{normal.txt,nested/.env.local}",
			context: 1,
			limit: 1,
		});
		const output = textOf(result);
		expect(output).toContain("normal.txt-1- before");
		expect(output).toContain("normal.txt:2: SECRET_TOKEN=public-normal");
		expect(output).toContain("normal.txt-3- after");
		expect(output).not.toContain("leaked-env-local");
		expect(output).not.toContain("limit reached");
	});

	it("does not emit content when directly targeting a denied file or symlink to one", async () => {
		const tool = createGrepTool(root);
		for (const target of [
			join(root, "nested", ".env"),
			join(root, "nested", ".env.local"),
			join(root, "nested", "env-link.txt"),
		]) {
			const result = await tool.execute("s01-003-direct", {
				pattern: "SECRET_TOKEN",
				path: target,
			});
			const output = textOf(result);
			expect(output).toBe("No matches found");
			expect(output).not.toContain("leaked-");
		}
	});

	it("omits HOME credential files when searching a subdirectory containing them", async () => {
		const awsDir = join(fakeHome, ".aws");
		const tool = createGrepTool(awsDir);
		const result = await tool.execute("s01-003-home-cred", {
			pattern: "SECRET_TOKEN",
			path: awsDir,
		});
		const output = textOf(result);
		expect(output).toContain("config:1: SECRET_TOKEN=safe-aws-config");
		expect(output).not.toContain("leaked-aws-cred");
	});

	it("keeps existing guard denials for direct secret targets and top-level secret directories", () => {
		const check = (path: string) => decide({ tool: "Grep", input: { path }, cwd: root, project: root, bypass: true });
		expect(check(join(root, "nested", ".env")).kind).toBe("deny");
		expect(check(join(root, "nested")).kind).toBe("deny");
	});
});
