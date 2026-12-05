import { describe, expect, it } from "vitest";
import { isSafeCommand } from "../../../../../examples/extensions/agent-workflows/plan-mode/utils.ts";

describe("examples plan-mode isSafeCommand hardening (S02R3-16)", () => {
	describe("blocks destructive find actions", () => {
		it.each([
			"find . -delete",
			"find . '-delete'",
			"find . -exec true {} +",
			"find . -execdir true {} +",
			"find . -ok true {} \\;",
			"find . -okdir true {} \\;",
			"find . -fls out.txt",
			"find . -fprint out.txt",
			"find . -fprint0 out.txt",
			"find . -fprintf out.txt '%p\\n'",
		])("blocks %s", (cmd) => {
			expect(isSafeCommand(cmd)).toBe(false);
		});
	});

	describe("blocks curl output-writing and mutating options", () => {
		it.each([
			"curl -o x https://example.com",
			"curl -ox https://example.com",
			"curl -sLo x https://example.com",
			"curl --output x https://example.com",
			"curl --output=x https://example.com",
			"curl -O https://example.com/file",
			"curl --remote-name https://example.com/file",
			"curl --remote-name-all https://example.com/file",
			"curl -T file.txt https://example.com",
			"curl --upload-file file.txt https://example.com",
			"curl -d 'a=1' https://example.com",
			"curl --data 'a=1' https://example.com",
			"curl --data-raw 'a=1' https://example.com",
			"curl --data-binary @file https://example.com",
			"curl --json '{}' https://example.com",
			"curl -F 'file=@a.txt' https://example.com",
			"curl --form 'file=@a.txt' https://example.com",
			"curl -X POST https://example.com",
			"curl -XPUT https://example.com",
			"curl --request DELETE https://example.com",
			"curl --request=PATCH https://example.com",
		])("blocks %s", (cmd) => {
			expect(isSafeCommand(cmd)).toBe(false);
		});
	});

	describe("blocks awk command execution and file writing", () => {
		it.each([
			`awk 'BEGIN{system("id")}'`,
			`awk '{print "x" > "out.txt"}' file.txt`,
			`awk '{print "x" >> "out.txt"}' file.txt`,
			`awk 'BEGIN{"id" | getline x; print x}'`,
			`awk '{print | "sh"}' file.txt`,
			`awk -i inplace '{print}' file.txt`,
		])("blocks %s", (cmd) => {
			expect(isSafeCommand(cmd)).toBe(false);
		});
	});

	describe("blocks sed in-place edits, writes, and command execution", () => {
		it.each([
			["sed", "-i", "'s/a/b/'", "file.txt"].join(" "),
			"sed -ni 's/a/b/p' file.txt",
			"sed -n --in-place 's/a/b/p' file.txt",
			"sed -n 's/.*/id/e' file.txt",
			"sed -n '1e id' file.txt",
			"sed -n 'w out.txt' file.txt",
			"sed -n 's/a/b/w out.txt' file.txt",
		])("blocks %s", (cmd) => {
			expect(isSafeCommand(cmd)).toBe(false);
		});
	});

	describe("blocks interpreter, shell, eval, and substitution wrappers", () => {
		it.each([
			`python -c "import os; os.remove('x')"`,
			`python --version -c "print(1)"`,
			`node -e "require('fs').unlinkSync('x')"`,
			`node --version -e "console.log(1)"`,
			`perl -e 'unlink "x"'`,
			`ruby -e 'File.delete("x")'`,
			`sh -c "touch x"`,
			`bash -c "touch x"`,
			`eval "touch x"`,
			`env sh -c "touch x"`,
			`ls $(touch x)`,
			"echo `id`",
			"ls && unknown-mutator",
		])("blocks %s", (cmd) => {
			expect(isSafeCommand(cmd)).toBe(false);
		});
	});

	describe("keeps read-only commands allowed", () => {
		it.each([
			"find . -maxdepth 1 -type f",
			"find . -name '*.ts'",
			"curl https://example.com",
			"curl -sSL https://example.com",
			"curl -X GET https://example.com",
			"curl -I https://example.com",
			"awk '{print $1}' file.txt",
			"awk 'NR > 1 {print $1}' file.txt",
			"sed -n '1,10p' file.txt",
			"sed -n 's/foo/bar/gp' file.txt",
			"ls -la | grep foo",
			"git status && git diff",
			"node --version",
			"python --version",
		])("allows %s", (cmd) => {
			expect(isSafeCommand(cmd)).toBe(true);
		});
	});
});
