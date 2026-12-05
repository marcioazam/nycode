// Achado 04: `/permissions rules` lists the local allow rules saved by "always allow"; `rules remove <n>` deletes one.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPermissions } from "../../../../src/extensions/claude-compat/commands/settings/permissions.ts";

let project: string;
const notify = vi.fn();

beforeEach(() => {
	project = mkdtempSync(join(tmpdir(), "perm-rules-"));
	notify.mockClear();
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

function run(args: string): void {
	const tools = { getActiveTools: () => ["read"], getAllTools: () => [], setActiveTools: () => {} };
	createPermissions(tools, () => false, {})(args, { cwd: project, ui: { notify } });
}

const lastMessage = () => notify.mock.calls.at(-1)?.[0] as string;
const lastKind = () => notify.mock.calls.at(-1)?.[1];
const file = () => join(project, ".nycode", "settings.local.json");

function seed(allow: string[]): void {
	mkdirSync(join(project, ".nycode"), { recursive: true });
	writeFileSync(file(), JSON.stringify({ permissions: { allow, deny: ["Bash(rm *)"] } }));
}

describe("/permissions rules", () => {
	it("says so when there are no local rules", () => {
		run("rules");
		expect(lastMessage()).toContain("Nenhuma regra local");
	});

	it("lists the rules with their numbers", () => {
		seed(["Bash(npm test)", "WebFetch(domain:a.com)"]);
		run("rules");
		expect(lastMessage()).toContain("1. Bash(npm test)");
		expect(lastMessage()).toContain("2. WebFetch(domain:a.com)");
	});

	it("removes the numbered rule and keeps the other keys", () => {
		seed(["Bash(a)", "Bash(b)"]);
		run("rules remove 1");
		expect(lastMessage()).toContain("Regra removida: Bash(a)");
		expect(JSON.parse(readFileSync(file(), "utf-8"))).toEqual({
			permissions: { allow: ["Bash(b)"], deny: ["Bash(rm *)"] },
		});
	});

	it("rejects a missing number, a bad number and an unknown verb without touching the file", () => {
		seed(["Bash(a)"]);
		const before = readFileSync(file(), "utf-8");
		for (const args of ["rules remove 5", "rules remove x", "rules remove", "rules remove 0", "rules purge"]) {
			run(args);
			expect(lastKind()).toBe("error");
		}
		expect(readFileSync(file(), "utf-8")).toBe(before);
	});

	it("reports a file it cannot rewrite", () => {
		mkdirSync(join(project, ".nycode"), { recursive: true });
		writeFileSync(file(), "{broken");
		run("rules remove 1");
		expect(lastMessage()).toContain("Não foi possível remover");
		expect(readFileSync(file(), "utf-8")).toBe("{broken");
	});
});
