import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import truncatedTool from "../../../../examples/extensions/tools/truncated-tool.ts";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "../../../../src/core/extensions/types.ts";

function registerRgTool(): ToolDefinition {
	const tools = new Map<string, ToolDefinition>();
	const api = {
		registerTool(def: ToolDefinition) {
			tools.set(def.name, def);
		},
		on() {},
	} as unknown as ExtensionAPI;
	truncatedTool(api);
	const rg = tools.get("rg");
	if (!rg) throw new Error("rg tool not registered");
	return rg;
}

describe("examples/extensions/truncated-tool execution safety (S02R3-14)", () => {
	let workDir: string;
	let markerDir: string;
	let rgTool: ToolDefinition;

	beforeAll(() => {
		workDir = mkdtempSync(join(tmpdir(), "nycode-rg-exec-work-"));
		markerDir = mkdtempSync(join(tmpdir(), "nycode-rg-exec-marker-"));
		writeFileSync(join(workDir, "sample.ts"), 'const needle = "hello world";\nexport const ok = 42;\n', "utf8");
		writeFileSync(join(workDir, "notes.txt"), "needle in txt\n", "utf8");

		const trickyDir = join(workDir, 'dir with spaces "quotes" ; semi');
		mkdirSync(trickyDir, { recursive: true });
		writeFileSync(join(trickyDir, "data.txt"), 'match "hello; world" here\n', "utf8");

		rgTool = registerRgTool();
	});

	afterAll(() => {
		rmSync(workDir, { recursive: true, force: true });
		rmSync(markerDir, { recursive: true, force: true });
	});

	const makeCtx = () => ({ cwd: workDir }) as unknown as ExtensionToolContext;

	it("does not execute shell commands injected via pattern, path, or glob", async () => {
		const m1 = join(markerDir, "m1");
		const m2 = join(markerDir, "m2");
		const m3 = join(markerDir, "m3");
		const m4 = join(markerDir, "m4");
		const m5 = join(markerDir, "m5");
		const m6 = join(markerDir, "m6");

		// Pattern injection via semicolon and command substitution
		const patRes = await rgTool.execute(
			"call-1",
			{ pattern: `needle; touch ${m1}; $(touch ${m2})` },
			undefined,
			undefined,
			makeCtx(),
		);
		expect(existsSync(m1)).toBe(false);
		expect(existsSync(m2)).toBe(false);
		expect(patRes.content[0]).toEqual({ type: "text", text: "No matches found" });

		// Path injection via semicolon and command substitution (non-existent literal path may fail rg with status 2)
		try {
			await rgTool.execute(
				"call-2",
				{ pattern: "needle", path: `.; touch ${m3}; $(touch ${m4})` },
				undefined,
				undefined,
				makeCtx(),
			);
		} catch {
			// Expected: rg exits with error because the literal path does not exist.
		}
		expect(existsSync(m3)).toBe(false);
		expect(existsSync(m4)).toBe(false);

		// Glob injection via semicolon and command substitution
		const globRes = await rgTool.execute(
			"call-3",
			{ pattern: "needle", glob: `*.ts; touch ${m5}; $(touch ${m6})` },
			undefined,
			undefined,
			makeCtx(),
		);
		expect(existsSync(m5)).toBe(false);
		expect(existsSync(m6)).toBe(false);
		expect(globRes.content[0]).toEqual({ type: "text", text: "No matches found" });
	});

	it("prevents ripgrep option injection for dash-prefixed pattern and glob", async () => {
		const mOpt = join(markerDir, "m-opt");
		const patOptRes = await rgTool.execute(
			"call-opt-1",
			{ pattern: `--pre=sh -c "touch ${mOpt}"` },
			undefined,
			undefined,
			makeCtx(),
		);
		expect(existsSync(mOpt)).toBe(false);
		expect(patOptRes.content[0]).toEqual({ type: "text", text: "No matches found" });

		const globOptRes = await rgTool.execute(
			"call-opt-2",
			{ pattern: "needle", glob: "--pre=sh" },
			undefined,
			undefined,
			makeCtx(),
		);
		expect(globOptRes.content[0]).toEqual({ type: "text", text: "No matches found" });
	});

	it("passes pattern and path with spaces, quotes, and semicolons as literal argv", async () => {
		const res = await rgTool.execute(
			"call-literal",
			{
				pattern: 'match "hello; world"',
				path: 'dir with spaces "quotes" ; semi',
			},
			undefined,
			undefined,
			makeCtx(),
		);
		const first = res.content[0];
		expect(first?.type).toBe("text");
		if (first?.type === "text") {
			expect(first.text).toContain('match "hello; world" here');
		}
		expect((res.details as { matchCount: number }).matchCount).toBe(1);
	});

	it("preserves normal regex search with glob filtering", async () => {
		const res = await rgTool.execute(
			"call-normal",
			{ pattern: "const\\s+needle", glob: "*.ts" },
			undefined,
			undefined,
			makeCtx(),
		);
		const first = res.content[0];
		expect(first?.type).toBe("text");
		if (first?.type === "text") {
			expect(first.text).toContain("sample.ts:1:const needle");
		}
		expect((res.details as { matchCount: number }).matchCount).toBe(1);
	});
});
