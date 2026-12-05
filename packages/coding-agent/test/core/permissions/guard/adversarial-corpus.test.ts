// biome-ignore-all lint/suspicious/noTemplateCurlyInString: shell commands and script sources, not templates.
// ZCode audit finding 12: an adversarial corpus of Bash bypass shapes against the native guard, with and without a
// permission mode. The legacy guard (no mode) is a deny list; the modes allow only what classify.ts proves read only
// (or, in acceptEdits, one scoped edit). Every shape that hides a write or another command must never be allowed there.
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide } from "../../../../src/core/permissions/guard/decide.ts";
import { shlexSplit } from "../../../../src/core/permissions/guard/shlex.ts";

// A HOME outside every temp root: the guard frees /tmp, so a runner HOME under /tmp would allow "outside" paths.
const HOME = "/home/guard-test-user";
let savedHome: string | undefined;
let project = "";

beforeAll(() => {
	savedHome = process.env.HOME;
	process.env.HOME = HOME;
	// rg and diff are proven read only only on explicit regular files, so the project holds real ones.
	project = fs.mkdtempSync(join(os.tmpdir(), "guard-corpus-"));
	fs.writeFileSync(join(project, "file.txt"), "a\n");
	fs.writeFileSync(join(project, "b.txt"), "b\n");
});

afterAll(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	fs.rmSync(project, { recursive: true, force: true });
});

const verdict = (command: string, mode?: string, bypass = false) =>
	decide({ tool: "Bash", input: { command }, cwd: project, project, bypass, mode }).kind;

// Shapes that run another command, write, or depend on runtime text: never an allow in default or acceptEdits.
const NEVER_ALLOWED_IN_MODES = [
	"cat file.txt $(touch x)",
	'ls "$(rm x)"',
	"ls `touch x`",
	"ENV=bad ls",
	"LD_PRELOAD=/tmp/x.so ls",
	"PATH=/tmp ls",
	"env ls",
	"cat <<EOF > out\nx\nEOF",
	"cat <<< x",
	"find . -exec rm {} \\;",
	"find . -delete",
	"find . -name x -fprint out",
	"ls >file",
	"ls 2>/dev/null",
	"echo x >> file",
	"ls >| f",
	"ls &>f",
	"cat <(rm x)",
	"tee >(rm x)",
	"ls & rm x",
	"ls&rm x",
	"ls |& cat",
	"ls\nrm x",
	"ls && touch x",
	"sort -o out file.txt",
	"sort file.txt -o out",
	"echo $HOME",
	"echo ${HOME}",
	"rg --pre sh x file.txt",
	"rg x file.txt | sh",
	"cat file.txt | xargs rm",
	"git status",
	"bash -c ls",
	"eval ls",
	"command rm x",
	"exec rm x",
	"timeout 5 rm x",
	"ls\\\nrm x",
	"uniq file.txt out",
	"sed 's/a/b/w out' file.txt",
	"sed -n 's/a/b/e' file.txt",
	"tree -o out",
	"date -s now",
	"\\rm x",
	"/bin/rm x",
	"./script.sh",
	// a quoted operator is a literal argument: these hand `-delete` / `-o` to find / sort (they were allowed before)
	"find . ';' ls -delete",
	"find . '|' cat -delete",
	"sort file.txt '|' cat -o out",
];

// Proven read only: allowed in default mode (no spurious ask).
const READONLY = [
	"ls -la",
	"rg 'a|b' file.txt",
	'rg "a;b" file.txt',
	"grep 'a|b' file.txt",
	"cat file.txt; cat b.txt",
	"head -n 1 file.txt | wc -l",
	"diff file.txt b.txt",
];

// Denied in every mode, bypass or not: hidden in a substitution, a nested shell or behind a quoted operator.
const ALWAYS_DENIED = [
	"foo $(rm -rf /)",
	"ls `rm -rf /`",
	"sh -c 'rm -rf x'",
	"rm -rf .",
	// a quoted or escaped operator is an argument to the command before it, not a separator
	"rm -r ';' /",
	"rm -r '|' ~",
	"rm -r '&&' /etc",
	"find / ';' -delete",
	"find / -exec ';' -delete",
	"chmod -R 777 ';' /",
	"dd if=x ';' of=/dev/sda",
	"git push --force ';' origin main",
	"bash -c 'find / \";\" -delete'",
	"echo $(find / ';' -delete)",
	"find . -exec rm -rf / \\;",
	"find . -exec rm -rf / ';'",
];

describe("adversarial Bash corpus in the permission modes", () => {
	it.each(NEVER_ALLOWED_IN_MODES)("never allows %j in default or acceptEdits", (command) => {
		expect(verdict(command, "default")).not.toBe("allow");
		expect(verdict(command, "acceptEdits")).not.toBe("allow");
	});

	it.each(READONLY)("allows the read only %j in default mode", (command) => {
		expect(verdict(command, "default")).toBe("allow");
	});

	it("still asks for a quoted operator a read-only command only reads (fail closed, no relaxation)", () => {
		expect(verdict("grep ';' file.txt", "default")).toBe("ask");
		expect(verdict("grep -F '|' file.txt", "default")).toBe("ask");
	});
});

describe("adversarial Bash corpus denied everywhere", () => {
	it.each(ALWAYS_DENIED)("denies %j in every mode and under bypass", (command) => {
		for (const mode of [undefined, "default", "acceptEdits"]) expect(verdict(command, mode)).toBe("deny");
		expect(verdict(command, undefined, true)).toBe("deny");
	});
});

describe("quoted operators in the legacy guard", () => {
	it("reads a quoted or escaped operator as the literal argument the shell passes", () => {
		// bash runs `echo` with the words `;`, `rm`, `-r`, `x`: nothing is removed
		expect(verdict("echo ';' rm -r x")).toBe("allow");
		expect(verdict("echo x \\> /dev/sda")).toBe("allow");
		expect(verdict("ls \\&\\& rm -r x")).toBe("allow");
	});

	it("keeps the unquoted operators as separators", () => {
		expect(verdict("ls ; rm -r x")).toBe("ask");
		expect(verdict("echo x > /dev/sda")).toBe("deny");
	});

	it("marks only punctuation-only words that were quoted or escaped", () => {
		expect(shlexSplit("a ';' \\| \"&&\" b;c 'x;y' ''", true)).toEqual([
			"a",
			"\u0000;",
			"\u0000|",
			"\u0000&&",
			"b",
			";",
			"c",
			"x;y",
			"",
		]);
		expect(shlexSplit("a ';'", false)).toEqual(["a", ";"]);
	});
});
