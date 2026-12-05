// U01-PERM-011: a deny or ask path rule must also see where a symlink leads.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compilePermissionRules, evaluateDeclarativeRules } from "../../../../src/core/permissions/rules/evaluate.ts";

let root: string;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "perm-path-symlink-"));
	mkdirSync(join(root, "secrets"));
	writeFileSync(join(root, "secrets", "key.txt"), "x");
	symlinkSync(join(root, "secrets"), join(root, "innocent-link"));
});

afterAll(() => {
	rmSync(root, { recursive: true, force: true });
});

const read = (path: string) => ({
	nycodeName: "read",
	claudeName: "Read",
	input: { path },
	anchors: { cwd: root, projectRoot: root, home: join(root, "home") },
});

describe("declarative path rules and symlinks", () => {
	it("denies a read through a link to a denied folder", () => {
		const rules = compilePermissionRules({ deny: ["Read(./secrets/**)"] });
		expect(evaluateDeclarativeRules(rules, read(join(root, "secrets", "key.txt"))).kind).toBe("deny");
		expect(evaluateDeclarativeRules(rules, read(join(root, "innocent-link", "key.txt"))).kind).toBe("deny");
		expect(evaluateDeclarativeRules(rules, read("innocent-link/key.txt")).kind).toBe("deny");
	});

	it("asks for a read through a link to an ask folder", () => {
		const rules = compilePermissionRules({ ask: ["Read(./secrets/**)"] });
		expect(evaluateDeclarativeRules(rules, read(join(root, "innocent-link", "key.txt"))).kind).toBe("ask");
	});

	it("keeps allow rules lexical: a link does not borrow the allow of its target", () => {
		const rules = compilePermissionRules({ allow: ["Read(./secrets/**)"] });
		expect(evaluateDeclarativeRules(rules, read(join(root, "secrets", "key.txt"))).kind).toBe("allow");
		expect(evaluateDeclarativeRules(rules, read(join(root, "innocent-link", "key.txt"))).kind).toBe("none");
	});

	it("leaves unrelated paths alone", () => {
		const rules = compilePermissionRules({ deny: ["Read(./secrets/**)"] });
		expect(evaluateDeclarativeRules(rules, read(join(root, "other.txt"))).kind).toBe("none");
	});
});
