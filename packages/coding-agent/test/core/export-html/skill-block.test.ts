import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportFromFile } from "../../../src/core/export-html/index.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader } from "../../../src/core/session/session-manager.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";

interface ExportedViewer {
	renderEntry(entry: unknown): string;
	getTreeNodeDisplayHtml(entry: unknown, label?: string): string;
	entries: unknown[];
}

function loadExportedViewer(html: string): ExportedViewer {
	const sessionData = html.match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/)?.[1];
	const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
	const viewer = scripts.pop();
	if (!sessionData || !viewer) throw new Error("Missing exported session data or viewer script");

	const noopClassList = { add() {}, remove() {}, toggle() {} };
	const stubElement = () => ({
		addEventListener() {},
		classList: noopClassList,
		style: { setProperty() {} },
		dataset: {},
		getBoundingClientRect: () => ({ width: 400 }),
		setAttribute() {},
	});
	const context = createContext({
		atob,
		TextDecoder,
		URLSearchParams,
		getComputedStyle: () => ({ getPropertyValue: () => "" }),
		localStorage: { getItem: () => null, setItem() {} },
		document: {
			getElementById: (id: string) => (id === "session-data" ? { textContent: sessionData } : stubElement()),
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
			documentElement: { style: { setProperty() {} } },
			body: { classList: noopClassList },
		},
		window: {
			location: { search: "" },
			addEventListener() {},
			removeEventListener() {},
			matchMedia: () => ({ matches: false }),
			innerWidth: 1200,
		},
	});

	for (const script of scripts) {
		runInContext(script, context);
	}

	const sentinel = "// Initial render";
	if (!viewer.includes(sentinel)) {
		throw new Error("Expected viewer script to contain initialization marker");
	}
	return runInContext(
		viewer.replace(sentinel, "return { renderEntry, getTreeNodeDisplayHtml, entries };\n// Initial render"),
		context,
	) as ExportedViewer;
}

describe("export HTML skill block rendering", () => {
	let tempDir: string;
	let viewer: ExportedViewer;

	beforeAll(async () => {
		initTheme("dark");
		tempDir = mkdtempSync(join(tmpdir(), "nycode-export-skill-"));
		const header: SessionHeader = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: "skill-session-1",
			timestamp: new Date(0).toISOString(),
			cwd: tempDir,
		};
		const sessionEntries = [
			{
				type: "message",
				id: "e1",
				parentId: null,
				timestamp: new Date(1000).toISOString(),
				message: {
					role: "user",
					content:
						'<skill name="deploy-check" location="/skills/deploy-check/SKILL.md">\n# Deploy Guide\n\nRun **checks** before deploy.\n</skill>\n\nPlease check **prod**.',
					timestamp: 1000,
				},
			},
			{
				type: "message",
				id: "e2",
				parentId: "e1",
				timestamp: new Date(2000).toISOString(),
				message: {
					role: "user",
					content: '<skill name="only-skill" location="/skills/only-skill/SKILL.md">\n- Step 1\n</skill>',
					timestamp: 2000,
				},
			},
			{
				type: "message",
				id: "e3",
				parentId: "e2",
				timestamp: new Date(3000).toISOString(),
				message: {
					role: "user",
					content: [
						{
							type: "text",
							text: '<skill name="image-skill" location="/skills/image-skill/SKILL.md">\nInspect image.\n</skill>',
						},
						{ type: "image", mimeType: "image/png", data: "AAAA" },
					],
					timestamp: 3000,
				},
			},
		];
		const sessionPath = join(tempDir, "session.jsonl");
		const jsonl = [header, ...sessionEntries].map((item) => JSON.stringify(item)).join("\n");
		writeFileSync(sessionPath, `${jsonl}\n`);
		const outPath = await exportFromFile(sessionPath, join(tempDir, "out.html"));
		viewer = loadExportedViewer(readFileSync(outPath, "utf-8"));
	});

	afterAll(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("strips skill wrapper XML from user message rendering", () => {
		const html = viewer.renderEntry(viewer.entries[0]);
		expect(html).not.toContain("<skill ");
		expect(html).not.toContain("&lt;skill");
		expect(html).not.toContain("</skill>");
		expect(html).not.toContain("&lt;/skill&gt;");

		const userBlockStart = html.indexOf('<div class="user-message">');
		expect(userBlockStart).toBeGreaterThan(-1);
		const userBlockHtml = html.slice(userBlockStart);
		expect(userBlockHtml).toContain("Please check <strong>prod</strong>.");
		expect(userBlockHtml).not.toContain("Deploy Guide");
	});

	it("renders skill invocation and user message as separate sibling blocks", () => {
		const html = viewer.renderEntry(viewer.entries[0]);
		expect(html).toContain('<div class="skill-user-entry" id="entry-e1">');

		const skillStart = html.indexOf('<div class="skill-invocation"');
		const userStart = html.indexOf('<div class="user-message">');
		expect(skillStart).toBeGreaterThan(-1);
		expect(userStart).toBeGreaterThan(skillStart);

		// Verify .skill-invocation closes before .user-message opens (siblings, not nested).
		const between = html.slice(skillStart, userStart);
		const opens = (between.match(/<div\b/g) ?? []).length;
		const closes = (between.match(/<\/div>/g) ?? []).length;
		expect(opens).toBe(closes);

		// A skill block with no user prompt and no images omits .user-message.
		const skillOnlyHtml = viewer.renderEntry(viewer.entries[1]);
		expect(skillOnlyHtml).toContain('<div class="skill-invocation"');
		expect(skillOnlyHtml).not.toContain('<div class="user-message">');

		// A skill block with an image and no user text still emits .user-message for the image.
		const imageSkillHtml = viewer.renderEntry(viewer.entries[2]);
		expect(imageSkillHtml).toContain('<div class="skill-invocation"');
		expect(imageSkillHtml).toContain('<div class="user-message"><div class="message-images">');
		expect(imageSkillHtml).toContain('src="data:image/png;base64,AAAA"');
	});

	it("renders skill content as markdown, not raw text", () => {
		const html = viewer.renderEntry(viewer.entries[0]);
		const contentMatch = html.match(/<div class="skill-invocation-content markdown-content">([\s\S]*?)<\/div>/);
		expect(contentMatch?.[1]).toBeDefined();
		const skillContentHtml = contentMatch?.[1] ?? "";
		expect(skillContentHtml).toContain("<h1>Deploy Guide</h1>");
		expect(skillContentHtml).toContain("Run <strong>checks</strong> before deploy.");
		expect(skillContentHtml).not.toContain("# Deploy Guide");
		expect(skillContentHtml).not.toContain("**checks**");
	});

	it("shows skill name and user message in the sidebar tree", () => {
		const withPrompt = viewer.getTreeNodeDisplayHtml(viewer.entries[0]);
		expect(withPrompt).toContain('<span class="tree-role-skill">skill:</span> deploy-check');
		expect(withPrompt).toContain('<span class="tree-role-user">user:</span> Please check **prod**.');

		const skillOnly = viewer.getTreeNodeDisplayHtml(viewer.entries[1]);
		expect(skillOnly).toContain('<span class="tree-role-skill">skill:</span> only-skill');
		expect(skillOnly).not.toContain("tree-role-user");
	});
});
