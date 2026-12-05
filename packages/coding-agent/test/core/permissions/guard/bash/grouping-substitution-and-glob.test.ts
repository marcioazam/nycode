import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkBash } from "../../../../../src/core/permissions/guard/bash/rules.ts";

let tempDir: string;
let proj: string;
const savedHome = process.env.HOME;
const savedCdpath = process.env.CDPATH;

beforeEach(() => {
	tempDir = mkdtempSync(path.join(tmpdir(), "nycode-guard-r3-"));
	proj = path.join(tempDir, "proj");
	mkdirSync(path.join(tempDir, "home", ".ssh"), { recursive: true });
	mkdirSync(proj, { recursive: true });
	process.env.HOME = path.join(tempDir, "home");
	delete process.env.CDPATH;
});

afterEach(() => {
	rmSync(tempDir, { recursive: true, force: true });
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	if (savedCdpath === undefined) delete process.env.CDPATH;
	else process.env.CDPATH = savedCdpath;
});

const denied = (cmd: string): boolean => checkBash(cmd, proj).some((f) => f[0] === "deny");
const free = (cmd: string): boolean => checkBash(cmd, proj).length === 0;

describe("guard round 3", () => {
	it("N1: judges commands after a parenthesized group glued to an operator", () => {
		for (const cmd of [
			"(true); rm -rf /",
			"(true);rm -rf /",
			"(x);mkfs.ext4 /dev/sda",
			"$(x);rm -rf /",
			"x=(a b); cd ~/.ssh; cat id_rsa",
			"x=(a);rm -rf /",
			"(x)&&rm -rf /",
			"(x)||rm -rf /",
			"(x)|rm -rf /",
			"(x)&rm -rf /",
			"(true); sudo cat /etc/shadow",
			"(x);;rm -rf /",
			"((x));rm -rf /",
		])
			expect(checkBash(cmd, proj).length, cmd).toBeGreaterThan(0);
		expect(free("(echo a); echo b")).toBe(true);
	});

	it("N2: a brace group keeps its cd; a subshell does not", () => {
		for (const cmd of [
			"{ cd ~/.ssh; }; cat id_rsa",
			"{ { cd ~/.ssh; }; }; cat id_rsa",
			"{ cd ~/.ssh; } && cat id_rsa",
		])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied("( cd ~/.ssh; ); cat id_rsa")).toBe(false);
		expect(denied("{ cd ~/.ssh; } & cat id_rsa")).toBe(false);
		expect(denied("{ cd ~/.ssh; } | cat id_rsa")).toBe(false);
	});

	it("N3: substitution bodies run in the tracked directory", () => {
		for (const cmd of [
			"cd ~/.ssh && x=$(cat id_rsa)",
			"cd ~/.ssh; echo $(cat id_rsa)",
			"cd ~/.ssh; echo `cat id_rsa`",
			"cd $SOMEWHERE; echo $(cat id_rsa)",
		])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied("echo $(cat README.md)")).toBe(false);
		expect(denied("cd src; echo $(cat README.md)")).toBe(false);
	});

	it("N4: assigning HOME/OLDPWD/PWD makes cd unknown", () => {
		for (const cmd of [
			"HOME=~/.ssh; cd; cat id_rsa",
			"export HOME=~/.ssh; cd; cat id_rsa",
			"HOME=~/.ssh cd; cat id_rsa",
			"declare -x HOME=~/.ssh; cd ~; cat id_rsa",
			"OLDPWD=~/.ssh; cd -; cat id_rsa",
			"env HOME=~/.ssh cd; cat id_rsa",
		])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied("cd; cat README.md")).toBe(false);
	});

	it("N5: fd/find results fed to a stdin consumer are judged by their root", () => {
		for (const cmd of [
			"fd -H id_rsa ~ | xargs cat",
			"fdfind -H id_rsa ~ | xargs cat",
			"fd -0 id_rsa ~ | xargs -0 cat",
			"fd id_rsa ~ | while read f; do cat $f; done",
			"find ~ -name id_rsa | xargs cat",
			"find ~/.ssh | xargs cat",
		])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied("fd foo src | xargs cat")).toBe(false);
		expect(denied("find src -name '*.ts' | xargs cat")).toBe(false);
		expect(denied("find ~ -name '*.ts' | wc -l")).toBe(false);
	});

	it("G1: a glob that can match a secret name is denied under an unknown cwd", () => {
		for (const cmd of ["cd $d; cat id_*", "cd $d; cat id_r*", "cd $d; cat id_?sa"])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied("cd $d; cat src/*.ts")).toBe(false);
	});

	it("F1: literal marker text in the command cannot desync substitution bodies", () => {
		for (const cmd of [
			"echo __SUBST__; cd ~/.ssh; echo $(cat id_rsa)",
			"echo \\__SUBST__; cd ~/.ssh; echo $(cat id_rsa)",
			"echo __FETCHSUBST__; cd ~/.ssh; echo $(cat id_rsa)",
		])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied("cd ~/.ssh; echo $(cat id_rsa)")).toBe(true);
		expect(free("echo __SUBST__ $(echo hi)")).toBe(true);
	});

	it("F2: an outer HOME/PWD assignment makes ~ and bare cd unknown in nested shells", () => {
		const home = process.env.HOME;
		for (const cmd of [
			`env HOME=${home}/.ssh sh -c "cat ~/id_rsa"`,
			'HOME=~/.ssh bash -c "cd; cat id_rsa"',
			"HOME=/x; echo $(cat ~/id_rsa)",
		])
			expect(denied(cmd), cmd).toBe(true);
		expect(denied('env HOME=/tmp sh -c "cat ~/notes.txt"')).toBe(false);
	});

	it("FD3: find/fd name patterns are matched as globs against secret names", () => {
		expect(denied("find . -name 'id*.ts' | xargs wc -l")).toBe(false);
		expect(denied("fd 'id*.ts' | xargs wc -l")).toBe(false);
		expect(denied("find . -name 'id_*' | xargs cat")).toBe(true);
		expect(denied("find . -iname 'ID_R*' | xargs cat")).toBe(true);
		expect(denied("cd $d; cat id*.ts")).toBe(false);
		expect(denied("cd $d; cat id_*")).toBe(true);
	});

	it("keeps the documented fail-closed deny of fd -x without a root under an unknown cwd", () => {
		// Deliberate: `cd $d && fd -x echo` cannot be proven safe, so it is denied rather than asked.
		expect(denied("cd $d && fd -x echo")).toBe(true);
	});
});
