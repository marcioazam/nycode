import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { getSystemMessageText, renderSystemMessageUpdate, type SystemMessage } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import { exportFromFile } from "../../../../src/core/export-html/index.ts";
import { loadExportTemplateJs } from "../../../../src/core/export-html/template-assets.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader } from "../../../../src/core/session/session-manager.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

interface SystemHelpers {
	getSystemMessageText(message: SystemMessage): string;
	renderSystemMessageUpdate(message: SystemMessage): string;
	isLeadingSystemEntry(entry: { id: string; parentId: string | null }): boolean;
	describeSystemUpdate(message: SystemMessage): string;
}

interface ExportedViewer {
	renderEntry(entry: unknown): string;
	renderHeader(): string;
	getTreeNodeDisplayHtml(entry: unknown, label?: string): string;
	entries: unknown[];
}

const templateJs = loadExportTemplateJs();

function loadSystemHelpers(entries: unknown[]): SystemHelpers {
	const start = templateJs.indexOf("function systemContentText(content)");
	const end = templateJs.indexOf("const hasSystemEntries");
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	const context: { entries: unknown[]; helpers?: SystemHelpers } = { entries };
	runInNewContext(
		`const byId = new Map(entries.map(entry => [entry.id, entry]));
		${templateJs.slice(start, end)}
		helpers = { getSystemMessageText, renderSystemMessageUpdate, isLeadingSystemEntry, describeSystemUpdate };`,
		context,
	);
	if (!context.helpers) throw new Error("Failed to load system helpers from export template");
	return context.helpers;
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
			"return { renderEntry, renderHeader, getTreeNodeDisplayHtml, entries };\n// Initial render",
		),
		context,
	) as ExportedViewer;
}

const initial: SystemMessage = {
	role: "system",
	content: "You are a helpful assistant.",
	sections: { rules: "<rules>\nbe concise\n</rules>", project_context: "<project_context>\nv1\n</project_context>" },
	toolsAdded: [{ name: "read", description: "Read a file", parameters: { type: "object", properties: {} } as never }],
	timestamp: 1,
};

const update: SystemMessage = {
	role: "system",
	content: [{ type: "text", text: "Extra instructions" }],
	sections: { project_context: "<project_context>\nv2\n</project_context>", rules: null },
	toolsAdded: [
		{ name: "bash", description: "Run a command", parameters: { type: "object", properties: {} } as never },
	],
	toolsRemoved: [{ name: "read" }],
	timestamp: 2,
};

const entries = [
	{ type: "message", id: "s1", parentId: null, timestamp: new Date(1000).toISOString(), message: initial },
	{
		type: "message",
		id: "u1",
		parentId: "s1",
		timestamp: new Date(2000).toISOString(),
		message: { role: "user", content: "hi", timestamp: 2000 },
	},
	{ type: "message", id: "s2", parentId: "u1", timestamp: new Date(3000).toISOString(), message: update },
];

// Regression tests for #11261: system messages were stored in the export but never rendered.
describe("export HTML system messages", () => {
	it("renders system message text the same way the model receives it", () => {
		const helpers = loadSystemHelpers(entries);
		expect(helpers.getSystemMessageText(initial)).toBe(getSystemMessageText(initial));
		expect(helpers.renderSystemMessageUpdate(update)).toBe(renderSystemMessageUpdate(update));
	});

	it("renders a sectionUpdates note in place of the full section, as the model receives it", () => {
		const helpers = loadSystemHelpers(entries);
		const noted: SystemMessage = {
			...update,
			sections: { project_context: "<project_context>\nv2\n</project_context>", rules: null, other: "full text" },
			// `rules` is removed, so its note is never sent; `other` has none and keeps the full text.
			sectionUpdates: { project_context: "- v1 -> v2", rules: "ignored", missing: "ignored" },
		};
		const text = helpers.renderSystemMessageUpdate(noted);
		expect(text).toBe(renderSystemMessageUpdate(noted));
		expect(text).toContain('Changes to system prompt section "project_context"');
		expect(text).toContain("- v1 -> v2");
		expect(text).not.toContain("<project_context>");
		expect(text).toContain('Removed system prompt section "rules".');
		expect(text).not.toContain("ignored");
		expect(text).toContain('Updated system prompt section "other":\n\nfull text');
	});

	it("renders the first system entry on a branch as the prompt and later ones as updates", () => {
		const helpers = loadSystemHelpers(entries);
		expect(helpers.isLeadingSystemEntry(entries[0])).toBe(true);
		expect(helpers.isLeadingSystemEntry(entries[2])).toBe(false);
		expect(helpers.describeSystemUpdate(update)).toBe("instructions, project_context, -rules, tools +bash -read");
	});

	it("treats a compaction snapshot as earlier system state", () => {
		const helpers = loadSystemHelpers([
			{ type: "compaction", id: "c1", parentId: null, systemMessage: initial },
			{ type: "message", id: "s2", parentId: "c1", message: update },
		]);
		expect(helpers.isLeadingSystemEntry({ id: "s2", parentId: "c1" })).toBe(false);
	});

	it("renders system entries in the transcript", async () => {
		initTheme("dark");
		const tempDir = mkdtempSync(join(tmpdir(), "nycode-export-system-"));
		try {
			const header: SessionHeader = {
				type: "session",
				version: CURRENT_SESSION_VERSION,
				id: "sys-session-1",
				timestamp: new Date(0).toISOString(),
				cwd: tempDir,
			};
			const sessionPath = join(tempDir, "session.jsonl");
			const jsonl = [header, ...entries].map((item) => JSON.stringify(item)).join("\n");
			writeFileSync(sessionPath, `${jsonl}\n`);

			const outPath = await exportFromFile(sessionPath, join(tempDir, "out.html"));
			const viewer = loadExportedViewer(readFileSync(outPath, "utf-8"));

			const initialHtml = viewer.renderEntry(viewer.entries[0]);
			expect(initialHtml).toContain('<div class="system-entry" id="entry-s1">');
			expect(initialHtml).toContain('<div class="system-prompt-header">System Prompt</div>');
			expect(initialHtml).toContain("You are a helpful assistant.");
			expect(initialHtml).toContain("&lt;rules&gt;\nbe concise\n&lt;/rules&gt;");
			expect(initialHtml).toContain('<div class="tools-header">Available Tools</div>');
			expect(initialHtml).toContain('<span class="tool-item-name">read</span>');
			expect(initialHtml).toContain('<span class="tool-item-desc">Read a file</span>');

			const updateHtml = viewer.renderEntry(viewer.entries[2]);
			expect(updateHtml).toContain('<div class="system-entry" id="entry-s2">');
			expect(updateHtml).toContain(
				'<div class="system-prompt-header">System Prompt Update: instructions, project_context, -rules, tools +bash -read</div>',
			);
			expect(updateHtml).toContain("Extra instructions");
			expect(updateHtml).toContain("&lt;project_context&gt;\nv2\n&lt;/project_context&gt;");
			expect(updateHtml).toContain('<div class="tools-header">Tools Added</div>');
			expect(updateHtml).toContain('<span class="tool-item-name">bash</span>');
			expect(updateHtml).toContain('<span class="tool-item-desc">Run a command</span>');
			expect(updateHtml).toContain('<div class="tools-header">Tools Removed</div>');
			expect(updateHtml).toContain('<span class="tool-item-name">read</span>');

			// Sessions with system entries render them in the transcript, not duplicated in the header.
			const headerHtml = viewer.renderHeader();
			expect(headerHtml).not.toContain("System Prompt");
			expect(headerHtml).not.toContain("Available Tools");

			expect(viewer.getTreeNodeDisplayHtml(viewer.entries[0])).toContain("[system prompt]");
			expect(viewer.getTreeNodeDisplayHtml(viewer.entries[2])).toContain(
				"[system update: instructions, project_context, -rules, tools +bash -read]",
			);
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});
});
