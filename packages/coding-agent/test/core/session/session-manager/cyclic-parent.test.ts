import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportFromFile } from "../../../../src/core/export-html/index.ts";
import {
	buildContextEntries,
	buildSessionContext,
	CURRENT_SESSION_VERSION,
	type SessionEntry,
	type SessionHeader,
	SessionManager,
	type SessionMessageEntry,
	type SessionTreeNode,
} from "../../../../src/core/session/session-manager.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

interface ViewerTreeNode {
	entry: SessionEntry;
	children: ViewerTreeNode[];
}

interface ViewerApi {
	buildTree: () => ViewerTreeNode[];
	buildActivePathIds: (targetId: string) => Set<string>;
	flattenTree: (roots: ViewerTreeNode[], activePathIds: Set<string>) => Array<{ node: ViewerTreeNode }>;
	findNewestLeaf: (nodeId: string) => string;
	getPath: (targetId: string) => SessionEntry[];
	isLeadingSystemEntry: (entry: SessionEntry) => boolean;
	filterNodes: (flatNodes: Array<{ node: ViewerTreeNode }>, currentLeafId: string) => Array<{ node: ViewerTreeNode }>;
}

function makeMessageEntry(id: string, parentId: string | null, text: string, tsOffset: number): SessionMessageEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: new Date(1_700_000_000_000 + tsOffset * 1000).toISOString(),
		message: { role: "user", content: text, timestamp: 1_700_000_000_000 + tsOffset * 1000 },
	};
}

function writeSessionFile(dir: string, name: string, entries: SessionEntry[]): string {
	const header: SessionHeader = {
		type: "session",
		version: CURRENT_SESSION_VERSION,
		id: `cyclic-${name}`,
		timestamp: new Date(1_700_000_000_000).toISOString(),
		cwd: dir,
	};
	const filePath = join(dir, `${name}.jsonl`);
	const lines = [JSON.stringify(header), ...entries.map((entry) => JSON.stringify(entry))];
	writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
	return filePath;
}

function collectTreeIds(roots: SessionTreeNode[]): string[] {
	const ids: string[] = [];
	const seen = new Set<SessionTreeNode>();
	const stack = [...roots];
	while (stack.length > 0) {
		const node = stack.pop()!;
		if (seen.has(node)) {
			throw new Error(`Cycle detected in getTree() output at ${node.entry.id}`);
		}
		seen.add(node);
		ids.push(node.entry.id);
		stack.push(...node.children);
	}
	return ids;
}

function loadViewerApi(html: string): ViewerApi {
	const sessionData = html.match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/)?.[1];
	const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
	const viewer = scripts.pop();
	if (!sessionData || !viewer) throw new Error("Missing exported session data or viewer script");
	const context = createContext({
		atob,
		TextDecoder,
		URLSearchParams,
		document: { getElementById: () => ({ textContent: sessionData }), querySelector: () => null },
		window: { location: { search: "" } },
	});
	return runInContext(
		viewer.replace(
			"let currentLeafId = leafId;",
			"return { buildTree, buildActivePathIds, flattenTree, findNewestLeaf, getPath, isLeadingSystemEntry, filterNodes };",
		),
		context,
		{ timeout: 1000 },
	);
}

describe("cyclic parentId protection in SessionManager and HTML export viewer (S01B0-003)", () => {
	let tempDir: string;

	beforeEach(() => {
		initTheme("dark");
		tempDir = mkdtempSync(join(tmpdir(), "nycode-cyclic-session-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("terminates cleanly on a 2-node A <-> B parentId cycle in SessionManager", () => {
		const entries = [makeMessageEntry("a", "b", "hello a", 1), makeMessageEntry("b", "a", "hello b", 2)];
		const sessionPath = writeSessionFile(tempDir, "two-cycle", entries);

		const session = SessionManager.open(sessionPath, tempDir);
		const branch = session.getBranch();
		expect(branch.map((e) => e.id)).toEqual(["a", "b"]);

		const contextEntries = buildContextEntries(session.getEntries(), session.getLeafId());
		expect(contextEntries.map((e) => e.id)).toEqual(["a", "b"]);

		const ctx = session.buildSessionContext();
		expect(ctx.messages).toHaveLength(2);

		const tree = session.getTree();
		expect(collectTreeIds(tree).sort()).toEqual(["a", "b"]);
	});

	it("terminates cleanly on a 3-node A -> B -> C -> A cycle and a branch entering the cycle", () => {
		const entries = [
			makeMessageEntry("a", "c", "msg a", 1),
			makeMessageEntry("b", "a", "msg b", 2),
			makeMessageEntry("c", "b", "msg c", 3),
			makeMessageEntry("d", "a", "msg d", 4),
		];
		const sessionPath = writeSessionFile(tempDir, "three-cycle", entries);

		const session = SessionManager.open(sessionPath, tempDir);
		const branch = session.getBranch("d");
		expect(branch.map((e) => e.id)).toEqual(["b", "c", "a", "d"]);

		const ctx = buildSessionContext(session.getEntries(), "d");
		expect(ctx.messages).toHaveLength(4);

		const tree = session.getTree();
		expect(collectTreeIds(tree).sort()).toEqual(["a", "b", "c", "d"]);
	});

	it("exported HTML viewer terminates cleanly on cyclic parentId chains", async () => {
		const entries = [
			makeMessageEntry("a", "c", "msg a", 1),
			makeMessageEntry("b", "a", "msg b", 2),
			makeMessageEntry("c", "b", "msg c", 3),
		];
		const sessionPath = writeSessionFile(tempDir, "export-cycle", entries);
		const outPath = join(tempDir, "out.html");
		await exportFromFile(sessionPath, outPath);

		const api = loadViewerApi(readFileSync(outPath, "utf8"));
		const tree = api.buildTree();
		expect(tree.length).toBeGreaterThan(0);

		const activeIds = api.buildActivePathIds("c");
		expect([...activeIds].sort()).toEqual(["a", "b", "c"]);

		const path = api.getPath("c");
		expect(path.map((e) => e.id)).toEqual(["a", "b", "c"]);

		const flat = api.flattenTree(tree, activeIds);
		expect(flat.map((f) => f.node.entry.id).sort()).toEqual(["a", "b", "c"]);

		const filtered = api.filterNodes(flat, "c");
		expect(filtered.map((f) => f.node.entry.id).sort()).toEqual(["a", "b", "c"]);

		expect(typeof api.findNewestLeaf("a")).toBe("string");
		expect(api.isLeadingSystemEntry(entries[0])).toBe(true);
	});
});
