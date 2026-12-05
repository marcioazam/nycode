// Port of patches/nycode/zzzzzzzzzzzzzzzzzz-memory-notice (node:test).
// "Memory: 11 memories loaded" becomes `◆ memória  11 notas · 7 projeto · … · /memory`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import memoryExtension, { memoryDir } from "../../../src/extensions/memory/index.ts";
import { memoryNotice } from "../../../src/extensions/memory/notice.ts";

const tmp = mkdtempSync(join(tmpdir(), "memory-notice-test-"));
afterAll(() => rmSync(tmp, { recursive: true }));

const dir = join(tmp, "mem");
mkdirSync(dir);
const note = (name: string, type?: string) =>
	writeFileSync(join(dir, `${name}.md`), type ? `---\ntype: ${type}\n---\n# ${name}\n` : `# ${name}\n`);
note("a", "project");
note("b", "project");
note("c", "feedback");
note("d", "user");
note("e", "reference");
note("f");
note("g", "coisa-estranha");
const index = [
	"# Memory index",
	..."abcdefg".split("").map((n) => `- [${n}](${n}.md): resumo`),
	"- [sumiu](sumiu.md): arquivo ausente",
	"texto solto",
].join("\n");
const theme = {
	fg: (color: string, text: string) => `<${color}>${text}</>`,
	bold: (text: string) => `*${text}*`,
} as unknown as Parameters<typeof memoryNotice>[2];

describe("memoryNotice", () => {
	it('counts by type, in Portuguese, most common first; no type, unknown type and missing file fall under "sem tipo"', () => {
		expect(memoryNotice(dir, index, theme, {})).toBe(
			"<accent>◆</> <text>*memória*</>  <muted>8 notas</> <dim>·</> <muted>3 sem tipo · 2 projeto · 1 orientação · 1 usuário · 1 referência</> <dim>· /memory</>",
		);
	});

	it("one note: singular; a single type; no theme prints no color", () => {
		expect(memoryNotice(dir, "- [a](a.md): x", undefined, {})).toBe("◆ memória  1 nota · 1 projeto · /memory");
	});

	it("empty index: no notice", () => {
		expect(memoryNotice(dir, "# Memory index\n")).toBeUndefined();
	});

	it("a link leaving the memory directory is not read", () => {
		writeFileSync(join(tmp, "fora.md"), "---\ntype: project\n---\n");
		expect(memoryNotice(dir, "- [x](../fora.md): y", undefined, {})).toBe("◆ memória  1 nota · 1 sem tipo · /memory");
	});

	// Minimal brain icon for memory, only where a Nerd Font renders (kitty or NYCODE_NERD_FONT=1);
	// an ASCII request or an unknown terminal keeps the diamond.
	it("icon: brain with a Nerd Font, diamond without", () => {
		const iconDir = mkdtempSync(join(tmpdir(), "mem-icone-"));
		writeFileSync(join(iconDir, "a.md"), "---\ntype: project\n---\nx");
		const de = (env: Record<string, string>) =>
			memoryNotice(iconDir, "- [a](a.md): x", undefined, env)?.split(" ")[0];
		expect(de({ TERM: "xterm-kitty" })).toBe("\uee9c");
		expect(de({ KITTY_WINDOW_ID: "3" })).toBe("\uee9c");
		expect(de({ NYCODE_NERD_FONT: "1" })).toBe("\uee9c");
		expect(de({ TERM: "xterm-kitty", NYCODE_ASCII_ICONS: "1" })).toBe("◆");
		expect(de({ TERM: "xterm-256color" })).toBe("◆");
		rmSync(iconDir, { recursive: true });
	});

	// The memory notice in a neutral-background box. The notify goes out marked with U+2063 (invisible)
	// and the core draws the box; without the mark the box is not drawn.
	it("the start notice goes out marked for the neutral box", () => {
		const sessionTmp = mkdtempSync(join(tmpdir(), "memory-notice-session-"));
		const projectDir = join(sessionTmp, "project");
		const agentDir = join(sessionTmp, "agent");
		mkdirSync(projectDir, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		vi.stubEnv("NYCODE_CODING_AGENT_DIR", agentDir);
		vi.stubEnv("NYCODE_SUBAGENT", "");
		vi.stubEnv("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "");
		setManagedSettingsPath(join(sessionTmp, "no-managed.json"));
		try {
			const storeDir = memoryDir(projectDir);
			mkdirSync(storeDir, { recursive: true });
			writeFileSync(join(storeDir, "a.md"), "---\ntype: project\n---\n# a\n");
			const indexContent = "# Memory index\n- [a](a.md): resumo\n";
			writeFileSync(join(storeDir, "MEMORY.md"), indexContent);

			const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
			const api = {
				on: (name: string, fn: (event: unknown, ctx: unknown) => void) => handlers.set(name, fn),
				registerTool() {},
				registerCommand() {},
				getSettings: () => ({}),
			};
			memoryExtension(api as unknown as ExtensionAPI);

			const notifications: Array<{ text: string; level: string }> = [];
			const ctx = {
				cwd: projectDir,
				isProjectTrusted: () => false,
				ui: {
					theme,
					notify: (text: string, level: string) => notifications.push({ text, level }),
				},
			};
			const onStart = handlers.get("session_start");
			expect(onStart).toBeDefined();
			onStart?.({}, ctx);

			expect(notifications).toHaveLength(1);
			expect(notifications[0].level).toBe("info");
			expect(notifications[0].text.codePointAt(0)).toBe(0x2063);
			expect(notifications[0].text.slice(1)).toBe(memoryNotice(storeDir, indexContent, theme));
		} finally {
			setManagedSettingsPath(undefined);
			vi.unstubAllEnvs();
			rmSync(sessionTmp, { recursive: true, force: true });
		}
	});
});
