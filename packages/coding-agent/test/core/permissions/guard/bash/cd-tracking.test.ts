import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkBash } from "../../../../../src/core/permissions/guard/bash/rules.ts";

let tempDir: string;
let fakeHome: string;
let proj: string;
const savedHome = process.env.HOME;
const savedCdpath = process.env.CDPATH;

beforeEach(() => {
	tempDir = mkdtempSync(path.join(tmpdir(), "nycode-guard-cd-"));
	fakeHome = path.join(tempDir, "home");
	proj = path.join(tempDir, "proj");
	mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true });
	mkdirSync(path.join(proj, "src"), { recursive: true });
	process.env.HOME = fakeHome;
	delete process.env.CDPATH;
});

afterEach(() => {
	rmSync(tempDir, { recursive: true, force: true });
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	if (savedCdpath === undefined) delete process.env.CDPATH;
	else process.env.CDPATH = savedCdpath;
});

const denied = (cmd: string, cwd = proj): boolean => checkBash(cmd, cwd).some((f) => f[0] === "deny");

describe("guard cd tracking (F1)", () => {
	it("expands the HOME variable, ~+ and ~- in cd targets", () => {
		for (const cmd of [
			"cd $HOME/.ssh && cat id_rsa",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: shell text under test
			"cd ${HOME}/.ssh; cat id_rsa",
			'cd "$HOME/.ssh" && cat id_rsa',
			"cd ~/.ssh && cd ~- && cd ~- && cat id_rsa",
			"cd ~/.ssh && cd /tmp && cd - && cat id_rsa",
		])
			expect(denied(cmd, tempDir), cmd).toBe(true);
	});

	it("resolves ~+ against the tracked directory", () => {
		expect(denied("cd ~+/../home/.ssh && cat id_rsa", proj)).toBe(true);
	});

	it("treats unresolvable cd targets as an unknown directory", () => {
		for (const cmd of [
			"cd $(echo ~/.ssh) && cat id_rsa",
			"cd `echo ~/.ssh` && cat id_rsa",
			"cd $SOMEWHERE && cat id_rsa",
			"cd $SOMEWHERE && cat .env",
			"CDPATH=~ cd .ssh && cat id_rsa",
			"cd $SOMEWHERE && cat credentials.json",
			"cd $SOMEWHERE && fd -H -x cat",
			"cd $SOMEWHERE && fd -H -x cat '' .ssh",
		])
			expect(denied(cmd), cmd).toBe(true);
	});

	it("keeps ordinary relative operands allowed, and an absolute cd resets the unknown directory", () => {
		expect(denied("cd $SOMEWHERE && cat src/x.ts")).toBe(false);
		expect(denied("cd $SOMEWHERE && cat .env.example")).toBe(false);
		expect(denied("cd $SOMEWHERE && cd /tmp && cat id_rsa")).toBe(false);
		expect(denied("cd $HOME/proj && cat src/x.ts")).toBe(false);
	});
});

describe("guard fd exec over secret areas denies instead of asking (F2)", () => {
	it("denies", () => {
		for (const cmd of [
			"fd -H id_rsa ~ -x cat",
			"fd -H '' ~ -X cat",
			"fd -H id_rsa / -x cat",
			"cd ~/.ssh && fd -H -x cat",
			"cd ~ && fd -H id_rsa -x cat",
		]) {
			const f = checkBash(cmd, proj);
			expect(
				f.some((x) => x[0] === "deny"),
				cmd,
			).toBe(true);
			expect(
				f.some((x) => x[0] === "ask"),
				cmd,
			).toBe(false);
		}
	});

	it("still allows project dirs, and denies a top-level .env only with an exec flag", () => {
		expect(checkBash("fd -t f -x wc -l {}", proj)).toEqual([]);
		writeEnv();
		expect(denied("fd -x wc -l {}")).toBe(true);
		expect(denied("fd -t f")).toBe(false);
	});
});

function writeEnv(): void {
	mkdirSync(proj, { recursive: true });
	writeFileSync(path.join(proj, ".env"), "A=1\n");
}

describe("guard fd as path producer (F3)", () => {
	it("denies fd over secret roots like find", () => {
		for (const cmd of ["fd -H id_rsa ~/.ssh | xargs cat", "fd '' ~/.ssh | sh", "find ~/.ssh | xargs cat"])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied("fd -e ts src | xargs wc -l")).toBe(false);
	});
});

describe("guard cd scope (F4)", () => {
	it("does not leak cd out of subshells, detached groups, pipelines and background jobs", () => {
		for (const cmd of [
			"(cd ~/.ssh) ; cat id_rsa",
			"(cd ~/.ssh); cat id_rsa",
			"{ cd ~/.ssh; } & cat id_rsa",
			"echo a | cd ~/.ssh; cat id_rsa",
			"cd ~/.ssh & cat id_rsa",
			"cd ~/.ssh | cat; cat id_rsa",
		])
			expect(denied(cmd), cmd).toBe(false);
	});

	it("still denies reads inside the scope", () => {
		for (const cmd of [
			"(cd ~/.ssh; cat id_rsa)",
			"{ cd ~/.ssh; cat id_rsa; }",
			"cd ~/.ssh && (echo x) && cat id_rsa",
		])
			expect(denied(cmd), cmd).toBe(true);
	});

	it("models popd and pushd", () => {
		expect(denied("pushd ~/.ssh; cat id_rsa")).toBe(true);
		expect(denied("pushd ~/.ssh; popd; cat id_rsa")).toBe(false);
		expect(denied("pushd ~/.ssh; pushd /tmp; popd; cat id_rsa")).toBe(true);
		expect(denied("cd $X; popd; cat id_rsa")).toBe(true);
	});
});
