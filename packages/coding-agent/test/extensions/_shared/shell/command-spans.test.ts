import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CommandExec, expandDynamicContent } from "../../../../src/extensions/_shared/shell/command-spans.ts";

const noCommands: CommandExec = async () => {
	throw new Error("no command is expected to run");
};

describe("expandDynamicContent @path references", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "command-spans-"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("inlines a file inside the project in a <file> block", async () => {
		fs.writeFileSync(path.join(dir, "notes.md"), "hello\n");
		expect(await expandDynamicContent("see @notes.md", dir, noCommands)).toBe(
			'see \n<file path="notes.md">\nhello\n</file>\n',
		);
	});

	// The reference is typed by whoever wrote the command: a quote or an angle bracket must not close the attribute.
	it("escapes the reference in the path attribute", async () => {
		const name = 'a"b<c>&d.md';
		fs.writeFileSync(path.join(dir, name), "x\n");
		const out = await expandDynamicContent(`@${name}`, dir, noCommands);
		expect(out).toContain('<file path="a&quot;b&lt;c&gt;&amp;d.md">');
		expect(out).not.toContain(`path="${name}"`);
	});

	it("leaves a reference outside the project as typed", async () => {
		expect(await expandDynamicContent("@../outside.md", dir, noCommands)).toBe("@../outside.md");
	});
});
