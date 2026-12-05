// Regression tests for S02R2-1: Read/Edit path rules must treat cwd, home, and projectRoot anchors literally, not as globs.
import { describe, expect, it } from "vitest";
import { matchesPathRules, type PathAnchors } from "../../../../src/extensions/_shared/rules/path-rules.ts";

describe("S02R2-1: literal anchor escaping in matchesPathRules", () => {
	it("treats bracket character classes in cwd literally for bare and relative rules", () => {
		const anchors: PathAnchors = {
			cwd: "/tmp/proj[0-9]",
			projectRoot: "/tmp/proj[0-9]",
			home: "/tmp/user-home",
		};

		expect(matchesPathRules("/tmp/proj[0-9]/secret.txt", ["secret.txt"], anchors)).toBe(true);
		expect(matchesPathRules("/tmp/proj[0-9]/nested/secret.txt", ["secret.txt"], anchors)).toBe(true);
		expect(matchesPathRules("/tmp/proj0/secret.txt", ["secret.txt"], anchors)).toBe(false);
		expect(matchesPathRules("/tmp/proj0/nested/secret.txt", ["secret.txt"], anchors)).toBe(false);

		expect(matchesPathRules("/tmp/proj[0-9]/src/app.ts", ["./src/*.ts"], anchors)).toBe(true);
		expect(matchesPathRules("/tmp/proj0/src/app.ts", ["./src/*.ts"], anchors)).toBe(false);
	});

	it("treats *, ?, braces, and unclosed brackets in cwd, projectRoot, and home literally", () => {
		const starAnchors: PathAnchors = {
			cwd: "/tmp/proj*",
			projectRoot: "/tmp/root?",
			home: "/tmp/home{a,b}",
		};

		expect(matchesPathRules("/tmp/proj*/secret.txt", ["secret.txt"], starAnchors)).toBe(true);
		expect(matchesPathRules("/tmp/projX/secret.txt", ["secret.txt"], starAnchors)).toBe(false);

		expect(matchesPathRules("/tmp/root?/src/a.ts", ["/src/*.ts"], starAnchors)).toBe(true);
		expect(matchesPathRules("/tmp/root1/src/a.ts", ["/src/*.ts"], starAnchors)).toBe(false);

		expect(matchesPathRules("/tmp/home{a,b}/.config/app.json", ["~/.config/*.json"], starAnchors)).toBe(true);
		expect(matchesPathRules("/tmp/homea/.config/app.json", ["~/.config/*.json"], starAnchors)).toBe(false);

		const unclosedAnchors: PathAnchors = {
			cwd: "/tmp/proj[unclosed",
			projectRoot: "/tmp/proj[unclosed",
			home: "/tmp/user-home",
		};
		expect(matchesPathRules("/tmp/proj[unclosed/secret.txt", ["secret.txt"], unclosedAnchors)).toBe(true);
		// Invalid bracket expression in the user rule itself still matches nothing.
		expect(matchesPathRules("/tmp/proj[unclosed/[bad", ["[bad"], unclosedAnchors)).toBe(false);
	});

	it("preserves user glob syntax (braces, wildcards, brackets, ..) alongside metacharacter anchors", () => {
		const anchors: PathAnchors = {
			cwd: "/tmp/proj{a,b}/sub[1]",
			projectRoot: "/tmp/proj{a,b}",
			home: "/tmp/user-home",
		};

		expect(matchesPathRules("/tmp/proj{a,b}/sub[1]/src/a.ts", ["src/{a,b}.ts"], anchors)).toBe(true);
		expect(matchesPathRules("/tmp/proj{a,b}/sub[1]/src/b.ts", ["src/{a,b}.ts"], anchors)).toBe(true);
		expect(matchesPathRules("/tmp/proja/sub1/src/a.ts", ["src/{a,b}.ts"], anchors)).toBe(false);

		expect(matchesPathRules("/tmp/proj{a,b}/sibling.txt", ["../sibling.txt"], anchors)).toBe(true);
		expect(matchesPathRules("/tmp/proja/sibling.txt", ["../sibling.txt"], anchors)).toBe(false);
	});
});
