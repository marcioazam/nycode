// S01-006: Write/Edit permission guard must check both lexical and resolved paths against project/cwd roots
// so a symlink inside the project cannot silently modify files outside the project.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide } from "../../../../../src/core/permissions/guard/decide.ts";
import { checkFile } from "../../../../../src/core/permissions/guard/rules/edit.ts";

// Outside every temp root (/tmp, $TMPDIR, /var/tmp) so tmpRoots does not short-circuit containment checks.
const OUTSIDE_BASE = join("/", "home", "guard-test-edit-user");
const OUTSIDE_DIR = `${OUTSIDE_BASE}/outside`;
const OUTSIDE_FILE = `${OUTSIDE_DIR}/target.txt`;

let sandbox: string;
let project: string;
let symlinkedProject: string;
let homeLink: string;
let savedHome: string | undefined;

beforeAll(() => {
	savedHome = process.env.HOME;
	sandbox = realpathSync(mkdtempSync(join(tmpdir(), "guard-edit-symlink-")));
	project = join(sandbox, "project");
	mkdirSync(join(project, "sub"), { recursive: true });
	writeFileSync(join(project, "local.txt"), "ok");

	// Symlink inside project -> existing file outside project and outside /tmp.
	symlinkSync("/etc/passwd", join(project, "existing-outside-file"));
	// Symlink inside project -> non-existent (dangling) file outside project.
	symlinkSync(OUTSIDE_FILE, join(project, "dangling-outside-file"));
	// Symlinked directory inside project -> existing outside directory (for missing final component).
	symlinkSync("/etc", join(project, "existing-outside-dir"));
	// Symlinked directory inside project -> non-existent outside directory.
	symlinkSync(OUTSIDE_DIR, join(project, "missing-outside-dir"));
	// Chained symlink inside project ending outside project.
	symlinkSync("dangling-outside-file", join(project, "chain-escape"));
	// Symlink inside project -> another file inside the same project.
	symlinkSync("local.txt", join(project, "internal-link.txt"));
	// Symlink inside project -> sensitive files under HOME.
	symlinkSync(`${OUTSIDE_BASE}/.bashrc`, join(project, "bashrc-link"));
	symlinkSync(`${OUTSIDE_BASE}/.ssh/authorized_keys`, join(project, "ssh-link"));
	symlinkSync(`${OUTSIDE_DIR}/.env`, join(project, "dotenv-link"));

	// Project whose path itself is a symlink to a non-/tmp target, plus a symlinked project with an escape.
	symlinkedProject = join(sandbox, "project-link");
	symlinkSync(`${OUTSIDE_BASE}/real-project`, symlinkedProject);

	// Symlinked HOME pointing to a real home directory outside /tmp.
	homeLink = join(sandbox, "home-link");
	symlinkSync(OUTSIDE_BASE, homeLink);
	process.env.HOME = OUTSIDE_BASE;
});

afterAll(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	rmSync(sandbox, { recursive: true, force: true });
});

const editCall = (tool: "Write" | "Edit" | "MultiEdit", filePath: string, bypass = false, root = project) =>
	decide({ tool, input: { file_path: filePath }, cwd: root, project: root, bypass });

describe("checkFile symlink containment (S01-006)", () => {
	it.each([
		"Write",
		"Edit",
		"MultiEdit",
	] as const)("asks for %s through a symlink to an existing file outside the project, and bypass matches outside-project policy", (tool) => {
		const linkPath = join(project, "existing-outside-file");
		const verdict = editCall(tool, linkPath, false);
		expect(verdict.kind).toBe("ask");
		if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");

		// Relative path from cwd must be caught identically.
		const relVerdict = editCall(tool, "existing-outside-file", false);
		expect(relVerdict.kind).toBe("ask");

		// Under bypass, asks become allow (same policy as a direct outside-project write).
		expect(editCall(tool, linkPath, true).kind).toBe("allow");
	});

	it.each([
		"Write",
		"Edit",
	] as const)("asks for %s through a dangling symlink pointing outside the project, and bypass allows it", (tool) => {
		const linkPath = join(project, "dangling-outside-file");
		const verdict = editCall(tool, linkPath, false);
		expect(verdict.kind).toBe("ask");
		if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");
		expect(editCall(tool, linkPath, true).kind).toBe("allow");
	});

	it.each([
		"Write",
		"Edit",
	] as const)("asks for %s on a missing final component below a symlinked directory pointing outside the project", (tool) => {
		for (const target of [
			join(project, "existing-outside-dir", "newfile.txt"),
			join(project, "existing-outside-dir", "nested", "newfile.txt"),
			join(project, "missing-outside-dir", "newfile.txt"),
			"existing-outside-dir/newfile.txt",
		]) {
			const verdict = editCall(tool, target, false);
			expect(verdict.kind).toBe("ask");
			if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");
			expect(editCall(tool, target, true).kind).toBe("allow");
		}
	});

	it("asks for chained symlinks escaping the project", () => {
		const verdict = editCall("Write", join(project, "chain-escape"), false);
		expect(verdict.kind).toBe("ask");
		if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");
	});

	it("asks when a symlink targets a sibling directory sharing the project prefix", () => {
		const siblingLink = join(project, "prefix-sibling");
		symlinkSync(`${OUTSIDE_BASE}/real-project-outside/file.txt`, siblingLink);
		const verdict = decide({
			tool: "Write",
			input: { file_path: siblingLink },
			cwd: project,
			project: `${OUTSIDE_BASE}/real-project`,
			bypass: false,
		});
		expect(verdict.kind).toBe("ask");
		if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");
	});

	it("asks when a symlink outside the project points inside the project", () => {
		const outsideLink = join(sandbox, "outside-link-to-inside");
		symlinkSync(`${OUTSIDE_BASE}/real-project/inside.txt`, outsideLink);
		const verdict = editCall("Write", outsideLink, false, symlinkedProject);
		expect(verdict.kind).toBe("ask");
		if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");
	});

	it.each([
		"plan",
		"acceptEdits",
		"default",
	] as const)("asks in mode %s when Write/Edit targets a symlink escaping outside the project", (mode) => {
		const linkPath = join(project, "existing-outside-file");
		const verdict = decide({
			tool: "Write",
			input: { file_path: linkPath },
			cwd: project,
			project,
			bypass: false,
			mode,
		});
		expect(verdict.kind).toBe("ask");
		if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");
	});

	it("allows ordinary files inside a project reached through a symlinked root (non-/tmp realpath)", () => {
		// Realpath is under OUTSIDE_BASE/real-project (outside /tmp), so tmpRoots does not short-circuit.
		expect(editCall("Write", join(symlinkedProject, "src", "app.ts"), false, symlinkedProject).kind).toBe("allow");
		expect(editCall("Edit", "src/app.ts", false, symlinkedProject).kind).toBe("allow");
	});

	it("still asks when a symlink inside a symlinked project escapes outside", () => {
		const realProj = join(sandbox, "real-proj");
		const linkProj = join(sandbox, "link-proj");
		mkdirSync(realProj, { recursive: true });
		symlinkSync(realProj, linkProj);
		symlinkSync(OUTSIDE_FILE, join(realProj, "escape.txt"));

		const verdict = editCall("Write", join(linkProj, "escape.txt"), false, linkProj);
		expect(verdict.kind).toBe("ask");
		if (verdict.kind === "ask") expect(verdict.reason).toContain("fora do projeto");
	});

	it("allows a symlink inside the project that stays inside the project", () => {
		expect(editCall("Edit", join(project, "internal-link.txt"), false).kind).toBe("allow");
	});

	it("preserves sensitive-file checks on both lexical and resolved targets, including under a symlinked HOME", () => {
		const bashrc = editCall("Write", join(project, "bashrc-link"), false);
		expect(bashrc.kind).toBe("ask");
		if (bashrc.kind === "ask") expect(bashrc.reason).toContain("arquivo sensível");

		const ssh = editCall("Edit", join(project, "ssh-link"), false);
		expect(ssh.kind).toBe("deny");

		const dotenv = editCall("Write", join(project, "dotenv-link"), false);
		expect(dotenv.kind).toBe("ask");
		if (dotenv.kind === "ask") expect(dotenv.reason).toContain("arquivo de segredos");

		// HOME is a symlink to OUTSIDE_BASE, and project IS OUTSIDE_BASE: sensitiveFile must still match realpath(HOME).
		const prevHome = process.env.HOME;
		process.env.HOME = homeLink;
		try {
			const realBashrc = editCall("Edit", `${OUTSIDE_BASE}/.bashrc`, false, OUTSIDE_BASE);
			expect(realBashrc.kind).toBe("ask");
			if (realBashrc.kind === "ask") expect(realBashrc.reason).toContain("arquivo sensível");

			const realSsh = editCall("Write", `${OUTSIDE_BASE}/.ssh/config`, false, OUTSIDE_BASE);
			expect(realSsh.kind).toBe("deny");
		} finally {
			process.env.HOME = prevHome;
		}
	});

	it("does not treat an empty cwd or project as process.cwd() in checkFile", () => {
		const findings = checkFile(join(project, "dangling-outside-file"), "", project);
		expect(findings).toHaveLength(1);
		expect(findings[0][0]).toBe("ask");
	});
});
