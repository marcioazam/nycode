// Regression tests for S02B0-007: plan-mode bash allowlist must block tree write flags (-R, -o, --output).
import { describe, expect, it } from "vitest";
import { isSafeCommand } from "../../../../src/extensions/plan-mode/policy/bash-allowlist.ts";

describe("S02B0-007: plan-mode tree write flag blocking", () => {
	it.each([
		"tree -R",
		"tree -L 2 -R",
		"tree -aR",
		"tree -Ra",
		"tree -a -L 2 -R -H .",
		"tree '-R'",
		"tree -o out.html",
		"tree -ro out.html",
		"tree -oout.html",
		"tree --output out.html",
		"tree --output=out.html",
	])("blocks unsafe write-capable tree command: %s", (cmd) => {
		expect(isSafeCommand(cmd)).toBe(false);
	});

	it.each([
		"tree",
		"tree -L 2",
		"tree -a",
		"tree -d -L 3 src",
		'tree "dir -R"',
		"tree -I 'foo -R'",
		"tree -I '-R'",
		"tree -PREADME",
		"tree -Inode_modules",
		"tree --noreport -L 2",
		"tree -- -R",
	])("allows read-only tree command: %s", (cmd) => {
		expect(isSafeCommand(cmd)).toBe(true);
	});
});
