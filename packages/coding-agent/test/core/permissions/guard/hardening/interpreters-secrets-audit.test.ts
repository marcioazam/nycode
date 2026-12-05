// Achado 03 (A-01): secrets moved out of the Read guard's reach (`mv`), gcloud credentials, interpreter one-liners
// (`python -c`, `node -e`, `ruby -e`, `perl -e`) and the guard's JSONL audit trail.
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	appendGuardAudit,
	auditSubject,
	type GuardAuditRecord,
	pruneGuardAudit,
} from "../../../../../src/core/permissions/guard/audit.ts";
import { inlineCode } from "../../../../../src/core/permissions/guard/bash/inline-code.ts";
import { decide, type GuardVerdict } from "../../../../../src/core/permissions/guard/decide.ts";

let project: string;
let fakeHome: string;
let savedHome: string | undefined;

beforeAll(() => {
	project = mkdtempSync(join(tmpdir(), "nycode-interp-proj-"));
	fakeHome = mkdtempSync(join(tmpdir(), "nycode-interp-home-"));
	savedHome = process.env.HOME;
	process.env.HOME = fakeHome;
	writeFileSync(join(project, ".env"), "API_KEY=x\n");
	writeFileSync(join(project, ".env.example"), "API_KEY=\n");
	mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
	writeFileSync(join(fakeHome, ".ssh", "id_rsa"), "KEY\n");
	for (const dir of [".gcloud", ".config/gcloud"]) {
		mkdirSync(join(fakeHome, dir), { recursive: true });
		writeFileSync(join(fakeHome, dir, "credentials.db"), "x");
	}
	symlinkSync(join(project, ".env"), join(project, "innocent.txt"));
});

afterAll(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	rmSync(project, { recursive: true, force: true });
	rmSync(fakeHome, { recursive: true, force: true });
});

const bash = (command: string, bypass = false): GuardVerdict =>
	decide({ tool: "Bash", input: { command }, cwd: project, project, bypass });

describe("secrets laundered or read past the Read guard", () => {
	it.each([
		"mv .env /tmp/e",
		"mv ~/.ssh/id_rsa /tmp/k",
		"mv -t /tmp .env",
		"mv innocent.txt /tmp/x",
		"cat ~/.gcloud/credentials.db",
		"cat ~/.config/gcloud/credentials.db",
		"cp ~/.config/gcloud/credentials.db /tmp/c",
	])("%s is denied, also under bypass", (command) => {
		expect(bash(command)).toMatchObject({ kind: "deny", ruleIds: ["secret.bash-read"] });
		expect(bash(command, true).kind).toBe("deny");
	});

	it("denies the Read tool on gcloud credentials with a rule id", () => {
		const read = decide({
			tool: "Read",
			input: { file_path: join(fakeHome, ".config/gcloud/credentials.db") },
			cwd: project,
			project,
			bypass: false,
		});
		expect(read).toMatchObject({ kind: "deny", ruleIds: ["secret.read"] });
	});

	it.each(["mv a.txt b.txt", "mv .env.example /tmp/e", "cat .env.example"])("%s stays allowed", (command) => {
		writeFileSync(join(project, "a.txt"), "a");
		expect(bash(command)).toEqual({ kind: "allow" });
	});
});

describe("interpreter one-liners", () => {
	it.each([
		[`python -c "import os; os.system('rm -rf .')"`, "deny", "interpreter.shell-exec"],
		[
			`python3 -c "import subprocess; subprocess.run(['git', 'push', '--force', 'origin', 'main'])"`,
			"deny",
			"interpreter.shell-exec",
		],
		[`node -e "require('child_process').execSync('rm -rf /')"`, "deny", "interpreter.shell-exec"],
		["perl -e 'print `rm -rf ~`'", "deny", "interpreter.shell-exec"],
		[`python3 -c "print(open('.env').read())"`, "deny", "secret.interpreter-read"],
		[`node -p "require('fs').readFileSync('.env', 'utf8')"`, "deny", "secret.interpreter-read"],
		[`ruby -e "puts File.read('${"~"}/.ssh/id_rsa')"`, "deny", "secret.interpreter-read"],
		[`python -Bc "open('.env')"`, "deny", "secret.interpreter-read"],
		[`node --eval="require('fs').readFileSync('.env')"`, "deny", "secret.interpreter-read"],
		[`node -e "require('fs').rmSync('x', {recursive: true})"`, "ask", "interpreter.delete"],
		[`python -c "import shutil; shutil.rmtree('build')"`, "ask", "interpreter.delete"],
		[`ruby -e "File.delete('x')"`, "ask", "interpreter.delete"],
		[`perl -e "unlink 'x'"`, "ask", "interpreter.delete"],
		[`perl -ne "unlink 'x'" list.txt`, "ask", "interpreter.delete"],
	])("%s -> %s (%s)", (command, kind, ruleId) => {
		const verdict = bash(command);
		expect(verdict.kind).toBe(kind);
		expect(verdict).toMatchObject({ ruleIds: expect.arrayContaining([ruleId]) });
	});

	it.each([
		`python -c "print(1+1)"`,
		`python3 -c "import json; print(json.dumps({'a': 1}))"`,
		`node -e "console.log('*'.repeat(3))"`,
		`node -pe "process.version"`,
		`python -c "import subprocess; subprocess.run(['ls', '-la'])"`,
		`ruby -e "puts 'hello world'"`,
		`perl -le "print 'ok'"`,
		"python script.py -c 'rm -rf /'",
		"node app.js -e x",
	])("%s stays allowed", (command) => {
		expect(bash(command)).toEqual({ kind: "allow" });
	});
});

describe("inlineCode", () => {
	it.each([
		["python", ["-c", "A"], "A"],
		["python3.12", ["-B", "-c", "A"], "A"],
		["python", ["-Bc", "A"], "A"],
		["python", ["-cA"], "A"],
		["python", ["-W", "ignore", "-c", "A"], "A"],
		["python", ["-Werror::DeprecationWarning", "-c", "A"], "A"],
		["node", ["-pe", "A"], "A"],
		["node", ["--eval=A"], "A"],
		["node", ["--print", "A"], "A"],
		["node", ["-r", "dotenv/config", "-e", "A"], "A"],
		["perl", ["-lne", "A"], "A"],
		["perl", ["-E", "A"], "A"],
		["perl", ["-Ilib", "-e", "A"], "A"],
		["ruby", ["-e", "A"], "A"],
	])("%s %j has program %s", (name, args, code) => {
		expect(inlineCode(name, args)).toBe(code);
	});

	it.each([
		["python", ["script.py", "-c", "A"]],
		["python", ["-m", "http.server"]],
		["python", ["--", "-c"]],
		["node", ["--inspect"]],
		["bash", ["-c", "A"]],
		["deno", ["eval", "A"]],
	])("%s %j runs no inline program", (name, args) => {
		expect(inlineCode(name, args)).toBeUndefined();
	});
});

describe("guard audit trail", () => {
	const record = (subject: string): GuardAuditRecord => ({
		ts: "2026-11-30T12:00:00.000Z",
		decision: "deny",
		tool: "Bash",
		ruleIds: ["secret.bash-read"],
		reason: "leitura de segredo bloqueada",
		cwd: "/p",
		subject,
	});

	it("appends one JSON line per decision to the day's file, 0600 in a 0700 directory", () => {
		const dir = join(mkdtempSync(join(tmpdir(), "nycode-audit-")), "audit", "guard");
		const now = new Date("2026-11-30T12:00:00Z");
		appendGuardAudit(record("cat .env"), dir, now);
		appendGuardAudit(record("cat .env.local"), dir, now);
		const file = join(dir, "2026-11-30.jsonl");
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		const lines = readFileSync(file, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(lines.map((l) => l.subject)).toEqual(["cat .env", "cat .env.local"]);
		expect(lines[0]).toEqual(record("cat .env"));
	});

	it("redacts secrets before cutting the subject to 1,024 characters", () => {
		expect(auditSubject("curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz'")).toBe(
			"curl -H 'Authorization: Bearer <redacted>'",
		);
		const long = auditSubject(`echo ${"x".repeat(5000)}`);
		expect(long).toHaveLength(1025);
		expect(long.endsWith("…")).toBe(true);
	});

	it("prunes daily files past the retention and leaves other files alone", () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-audit-prune-"));
		for (const name of ["2026-11-01.jsonl", "2026-11-16.jsonl", "2026-11-17.jsonl", "notes.txt"])
			writeFileSync(join(dir, name), "");
		pruneGuardAudit(dir, new Date("2026-11-30T23:00:00Z"));
		expect(readdirSync(dir).sort()).toEqual(["2026-11-16.jsonl", "2026-11-17.jsonl", "notes.txt"]);
	});

	it("prunes on the first append of a day", () => {
		const dir = mkdtempSync(join(tmpdir(), "nycode-audit-day-"));
		writeFileSync(join(dir, "2026-10-01.jsonl"), "");
		appendGuardAudit(record("x"), dir, new Date("2026-11-30T12:00:00Z"));
		expect(readdirSync(dir)).toEqual(["2026-11-30.jsonl"]);
	});
});
