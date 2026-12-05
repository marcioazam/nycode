import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getExportTemplateDir } from "../../../src/config.ts";
import { exportFromFile } from "../../../src/core/export-html/index.ts";
import { loadExportTemplateJs } from "../../../src/core/export-html/template-assets.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader } from "../../../src/core/session/session-manager.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";

interface ExportedViewer {
	safeMarkedParse(text: string): string;
	sanitizeMarkdownUrl(value: unknown): string | null;
	renderEntry(entry: unknown): string;
	renderHeader(): string;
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
		viewer.replace(
			sentinel,
			"return { safeMarkedParse, sanitizeMarkdownUrl, renderEntry, renderHeader, getTreeNodeDisplayHtml, entries };\n// Initial render",
		),
		context,
	) as ExportedViewer;
}

describe("export HTML XSS sanitization", () => {
	let tempDir: string;
	let exportedHtml: string;
	let viewer: ExportedViewer;

	const headerPayloadId = 'sess"<img src=x onerror=alert(1)>';
	const maliciousEntryId = 'entry" onclick="alert(1)';
	const maliciousMimeType = 'image/png" onerror="alert(1)';
	const maliciousImageData = 'AAAA" onload="alert(1)';
	const maliciousProvider = 'prov<script>alert("p")</script>';
	const maliciousModel = 'mod"><img src=x onerror=alert(1)>';
	const maliciousThinking = '<script>alert("t")</script>';
	const maliciousToolName = "<svg onload=alert(1)>";
	const maliciousRole = '<img src=x onerror=alert("r")>';
	const maliciousEntryType = '<script>alert("type")</script>';

	beforeAll(async () => {
		initTheme("dark");
		tempDir = mkdtempSync(join(tmpdir(), "nycode-export-xss-"));
		const header: SessionHeader = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: headerPayloadId,
			timestamp: new Date(0).toISOString(),
			cwd: tempDir,
		};
		const entries = [
			{
				type: "message",
				id: maliciousEntryId,
				parentId: null,
				timestamp: new Date(1000).toISOString(),
				message: {
					role: "user",
					content: [
						{ type: "text", text: "See [evil](javascript:alert(1)) and [safe](https://example.com)" },
						{ type: "image", mimeType: maliciousMimeType, data: maliciousImageData },
					],
					timestamp: 1000,
				},
			},
			{
				type: "message",
				id: "a1",
				parentId: maliciousEntryId,
				timestamp: new Date(2000).toISOString(),
				message: {
					role: "assistant",
					provider: maliciousProvider,
					model: maliciousModel,
					api: "anthropic-messages",
					content: [
						{ type: "text", text: "Assistant reply" },
						{ type: "toolCall", id: 'tc" onmouseover="alert(1)', name: "read", arguments: { path: "a.txt" } },
					],
					usage: {
						input: 1,
						output: 1,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 2,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 2000,
				},
			},
			{
				type: "message",
				id: "tr1",
				parentId: "a1",
				timestamp: new Date(3000).toISOString(),
				message: {
					role: "toolResult",
					toolCallId: 'tc" onmouseover="alert(1)',
					toolName: "read",
					content: [{ type: "image", mimeType: maliciousMimeType, data: maliciousImageData }],
					isError: false,
					timestamp: 3000,
				},
			},
			{
				type: "message",
				id: "tr-orphan",
				parentId: "tr1",
				timestamp: new Date(3500).toISOString(),
				message: {
					role: "toolResult",
					toolCallId: "missing-call-id",
					toolName: maliciousToolName,
					content: [{ type: "text", text: "ok" }],
					isError: false,
					timestamp: 3500,
				},
			},
			{
				type: "model_change",
				id: "mc1",
				parentId: "tr-orphan",
				timestamp: new Date(4000).toISOString(),
				provider: maliciousProvider,
				modelId: maliciousModel,
			},
			{
				type: "thinking_level_change",
				id: "tl1",
				parentId: "mc1",
				timestamp: new Date(5000).toISOString(),
				thinkingLevel: maliciousThinking,
			},
			{
				type: "message",
				id: "weird-role",
				parentId: "tl1",
				timestamp: new Date(6000).toISOString(),
				message: { role: maliciousRole, content: "x", timestamp: 6000 },
			},
			{
				type: maliciousEntryType,
				id: "weird-type",
				parentId: "weird-role",
				timestamp: new Date(7000).toISOString(),
			},
		];
		const sessionPath = join(tempDir, "session.jsonl");
		const jsonl = [header, ...entries].map((item) => JSON.stringify(item)).join("\n");
		writeFileSync(sessionPath, `${jsonl}\n`);
		const outPath = await exportFromFile(sessionPath, join(tempDir, "out.html"));
		exportedHtml = readFileSync(outPath, "utf8");
		viewer = loadExportedViewer(exportedHtml);
	});

	afterAll(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("blocks dangerous markdown link schemes including C0-obfuscated javascript: URLs", () => {
		for (const payload of [
			"[x](javascript:alert(1))",
			"[x](JaVaScRiPt:alert(1))",
			"[x](<java\x00script:alert(1)>)",
			"[x](<java\x01script:alert(1)>)",
			"[x](<java\tscript:alert(1)>)",
			"[x](vbscript:msgbox(1))",
			"[x](data:text/html,<script>alert(1)</script>)",
		]) {
			const html = viewer.safeMarkedParse(payload);
			expect(html).toBe("<p>x</p>\n");
		}
		expect(viewer.sanitizeMarkdownUrl("\x01\t\njava\x00script:alert(1)")).toBeNull();
		// Entity-encoded control characters stay inert because escapeHtml encodes '&' as '&amp;'.
		expect(viewer.safeMarkedParse("[x](java&#x09;script:alert(1))")).toBe(
			'<p><a href="java&amp;#x09;script:alert(1)">x</a></p>\n',
		);
	});

	it("blocks dangerous markdown image schemes and escapes alt text", () => {
		const jsImg = viewer.safeMarkedParse('!["><img src=x onerror=alert(1)>](javascript:alert(1))');
		expect(jsImg).toBe("<p>&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</p>\n");

		const dataImg = viewer.safeMarkedParse("![svg](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+)");
		expect(dataImg).toBe("<p>svg</p>\n");

		const tabC0Img = viewer.safeMarkedParse("![pic](<java\tscript:alert(1)>)");
		expect(tabC0Img).toBe("<p>pic</p>\n");

		const nulC0Img = viewer.safeMarkedParse("![pic](<java\x00script:alert(1)>)");
		expect(nulC0Img).toBe("<p>pic</p>\n");
	});

	it("escapes markdown link href/title attributes to prevent attribute breakout", () => {
		const html = viewer.safeMarkedParse(
			'[click](<https://example.com/" autofocus onerror="alert(1)> "title\\"><script>alert(1)</script>")',
		);
		expect(html).toContain("<a href=");
		expect(html).not.toContain('" autofocus onerror="');
		expect(html).not.toContain("<script>");
		expect(html).toContain("&quot;");
		expect(html).toContain("&lt;script&gt;");
	});

	it("preserves benign allow-listed links and images", () => {
		expect(viewer.safeMarkedParse("[web](https://example.com/path?a=1&b=2)")).toContain(
			'<a href="https://example.com/path?a=1&amp;b=2">web</a>',
		);
		expect(viewer.safeMarkedParse("[mail](mailto:user@example.com)")).toContain(
			'<a href="mailto:user@example.com">mail</a>',
		);
		expect(viewer.safeMarkedParse("[call](tel:+123456)")).toContain('<a href="tel:+123456">call</a>');
		expect(viewer.safeMarkedParse("[ftp](ftp://files.example.com/a)")).toContain(
			'<a href="ftp://files.example.com/a">ftp</a>',
		);
		expect(viewer.safeMarkedParse("[rel](/docs/page)")).toContain('<a href="/docs/page">rel</a>');
		expect(viewer.safeMarkedParse('![pic](https://example.com/a.png "ok")')).toContain(
			'<img src="https://example.com/a.png" alt="pic" title="ok">',
		);
	});

	it("escapes raw HTML tags in markdown instead of rendering active elements", () => {
		const html = viewer.safeMarkedParse("<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>");
		expect(html).not.toContain("<script>");
		expect(html).not.toContain("<img");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
	});

	it("escapes entry IDs and image mimeType/data attributes in rendered user and tool entries", () => {
		const userHtml = viewer.renderEntry(viewer.entries[0]);
		expect(userHtml).toContain('id="entry-entry&quot; onclick=&quot;alert(1)"');
		expect(userHtml).toContain('data-entry-id="entry&quot; onclick=&quot;alert(1)"');
		expect(userHtml).not.toContain('onclick="alert(1)"');
		expect(userHtml).toContain(
			'src="data:image/png&quot; onerror=&quot;alert(1);base64,AAAA&quot; onload=&quot;alert(1)"',
		);
		expect(userHtml).not.toContain('onerror="alert(1)"');
		expect(userHtml).not.toContain('onload="alert(1)"');
		expect(userHtml).not.toContain("javascript:alert(1)");
		expect(userHtml).toContain('<a href="https://example.com">safe</a>');

		const assistantHtml = viewer.renderEntry(viewer.entries[1]);
		expect(assistantHtml).toContain('id="tool-call-tc&quot; onmouseover=&quot;alert(1)"');
		expect(assistantHtml).not.toContain('onmouseover="alert(1)"');
		expect(assistantHtml).toContain(
			'src="data:image/png&quot; onerror=&quot;alert(1);base64,AAAA&quot; onload=&quot;alert(1)"',
		);
		expect(assistantHtml).not.toContain('onerror="alert(1)"');
		expect(assistantHtml).not.toContain('onload="alert(1)"');
	});

	it("escapes session header id and model names in rendered header HTML", () => {
		const headerHtml = viewer.renderHeader();
		expect(headerHtml).not.toContain("<script>");
		expect(headerHtml).not.toContain("<img");
		expect(headerHtml).toContain("sess&quot;&lt;img src=x onerror=alert(1)&gt;");
		expect(headerHtml).toContain(
			"prov&lt;script&gt;alert(&quot;p&quot;)&lt;/script&gt;/mod&quot;&gt;&lt;img src=x onerror=alert(1)&gt;",
		);
	});

	it("escapes tree metadata rendered from session fields", () => {
		const orphanToolTree = viewer.getTreeNodeDisplayHtml(viewer.entries[3]);
		expect(orphanToolTree).not.toContain("<svg");
		expect(orphanToolTree).toContain("[&lt;svg onload=alert(1)&gt;]");

		const modelTree = viewer.getTreeNodeDisplayHtml(viewer.entries[4]);
		expect(modelTree).not.toContain("<img");
		expect(modelTree).toContain("[model: mod&quot;&gt;&lt;img src=x onerror=alert(1)&gt;]");

		const thinkingTree = viewer.getTreeNodeDisplayHtml(viewer.entries[5]);
		expect(thinkingTree).not.toContain("<script>");
		expect(thinkingTree).toContain("[thinking: &lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;]");

		const unknownRoleTree = viewer.getTreeNodeDisplayHtml(viewer.entries[6]);
		expect(unknownRoleTree).not.toContain("<img");
		expect(unknownRoleTree).toContain("[&lt;img src=x onerror=alert(&quot;r&quot;)&gt;]");

		const unknownTypeTree = viewer.getTreeNodeDisplayHtml(viewer.entries[7]);
		expect(unknownTypeTree).not.toContain("<script>");
		expect(unknownTypeTree).toContain("[&lt;script&gt;alert(&quot;type&quot;)&lt;/script&gt;]");
	});

	it("embeds template and vendor JavaScript assets verbatim without $-replacement corruption", () => {
		const templateDir = getExportTemplateDir();
		const templateJs = loadExportTemplateJs(templateDir);
		const markedJs = readFileSync(join(templateDir, "vendor", "marked.min.js"), "utf8");
		const markedCjkFriendlyJs = readFileSync(join(templateDir, "vendor", "marked-cjk-friendly.min.js"), "utf8");
		const hljsJs = readFileSync(join(templateDir, "vendor", "highlight.min.js"), "utf8");

		expect(exportedHtml).toContain(templateJs);
		expect(exportedHtml).toContain(markedJs);
		expect(exportedHtml).toContain(markedCjkFriendlyJs);
		expect(exportedHtml).toContain(hljsJs);
	});
});
