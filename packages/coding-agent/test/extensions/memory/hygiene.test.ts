import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import { setManagedSettingsPath } from "../../../src/extensions/_shared/settings/managed-settings.ts";
import {
	auditMemoryStore,
	filterMissingIndexEntries,
	formatMemoryAgeHeader,
	withMemoryStoreLock,
} from "../../../src/extensions/memory/hygiene.ts";
import memoryExtension, { memoryDir } from "../../../src/extensions/memory/index.ts";
import { memoryNotice } from "../../../src/extensions/memory/notice.ts";

describe("WP-13 (#28, #95): memory lockfile, CRLF/nested notice, hygiene audit, and commands", () => {
	const tmpDirs: string[] = [];
	const makeTmp = (): string => {
		const d = mkdtempSync(path.join(tmpdir(), "memory-hygiene-"));
		tmpDirs.push(d);
		return d;
	};

	afterEach(() => {
		setManagedSettingsPath(undefined);
		vi.unstubAllEnvs();
		for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	it("withMemoryStoreLock serializes concurrent writers and reclaims stale lockfiles", async () => {
		const dir = makeTmp();
		const order: string[] = [];
		const p1 = withMemoryStoreLock(dir, async () => {
			order.push("start-1");
			await new Promise((r) => setTimeout(r, 40));
			order.push("end-1");
		});
		const p2 = withMemoryStoreLock(dir, async () => {
			order.push("start-2");
			order.push("end-2");
		});
		await Promise.all([p1, p2]);
		expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);

		// Stale lock held by dead PID or expired mtime is reclaimed automatically.
		const lockPath = path.join(dir, ".memory.lock");
		writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, token: "dead", t: 0 }));
		const past = new Date(Date.now() - 60_000);
		utimesSync(lockPath, past, past);
		const result = await withMemoryStoreLock(dir, () => "reclaimed", { staleMs: 1_000 });
		expect(result).toBe("reclaimed");

		// C8: concurrent contenders racing to reclaim a stale lock serialize cleanly without overlapping.
		writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, token: "dead-race", t: 0 }));
		utimesSync(lockPath, past, past);
		let active = 0;
		let maxOverlap = 0;
		await Promise.all(
			Array.from({ length: 5 }, (_, idx) =>
				withMemoryStoreLock(
					dir,
					async () => {
						active++;
						maxOverlap = Math.max(maxOverlap, active);
						await new Promise((r) => setTimeout(r, 10));
						active--;
						return idx;
					},
					{ staleMs: 1_000 },
				),
			),
		);
		expect(maxOverlap).toBe(1);

		// C8: fresh .memory.lock.reclaim held by another process must back off and respect timeoutMs (no busy-spin).
		writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, token: "dead-busy", t: 0 }));
		utimesSync(lockPath, past, past);
		writeFileSync(`${lockPath}.reclaim`, "other-proc");
		await expect(withMemoryStoreLock(dir, () => "never", { timeoutMs: 60, staleMs: 10_000 })).rejects.toThrow(
			/memory store lock busy/,
		);
	});

	it("memoryNotice classifies CRLF and Claude nested metadata.type frontmatter", () => {
		const dir = makeTmp();
		writeFileSync(path.join(dir, "crlf.md"), "---\r\ntype: feedback\r\n---\r\nbody\r\n");
		writeFileSync(
			path.join(dir, "claude.md"),
			'---\nname: claude\ndescription: "nested"\nmetadata:\n  type: user\n---\nbody\n',
		);
		const index = ["# Memory index", "- [crlf](crlf.md): one", "- [claude](claude.md): two"].join("\n");
		const notice = memoryNotice(dir, index, undefined, {});
		expect(notice).toContain("2 notas");
		expect(notice).toContain("1 orientação");
		expect(notice).toContain("1 usuário");
		expect(notice).not.toContain("sem tipo");
	});

	it("auditMemoryStore flags broken links, path traversal, orphan files, and stale notes", () => {
		const dir = makeTmp();
		const now = Date.parse("2026-12-03T12:00:00.000Z");
		writeFileSync(path.join(dir, "fresh.md"), "---\nmodified: 2026-12-01T00:00:00.000Z\n---\nfresh\n");
		writeFileSync(path.join(dir, "old.md"), "---\nmodified: 2026-10-01T00:00:00.000Z\n---\nold\n");
		writeFileSync(path.join(dir, "orphan.md"), "# unindexed\n");
		writeFileSync(path.join(dir, "ignore.txt"), "not markdown");

		const index = [
			"# Memory index",
			"- [fresh](fresh.md): ok",
			"- [old](old.md): stale",
			"- [gone](missing.md): missing file",
			"- [escape](../outside.md): traversal",
		].join("\n");

		const audit = auditMemoryStore(dir, index, now);
		expect(audit.brokenLinks).toEqual(["missing.md", "../outside.md"]);
		expect(audit.orphanFiles).toEqual(["orphan.md"]);
		expect(audit.staleFiles.map((s) => s.file)).toEqual(["old.md"]);
		expect(audit.staleFiles[0]?.ageDays).toBeGreaterThanOrEqual(60);

		const filtered = filterMissingIndexEntries(dir, index);
		expect(filtered).toContain("fresh.md");
		expect(filtered).toContain("old.md");
		expect(filtered).not.toContain("missing.md");
		expect(filtered).not.toContain("../outside.md");

		expect(
			formatMemoryAgeHeader(path.join(dir, "fresh.md"), readFileSync(path.join(dir, "fresh.md"), "utf-8"), now),
		).toBe("[modified: 2026-12-01 (2d ago)]\n");
		expect(
			formatMemoryAgeHeader(path.join(dir, "old.md"), readFileSync(path.join(dir, "old.md"), "utf-8"), now),
		).toContain("stale; verify against current code/git");
	});

	it("wires memory read age header, list hygiene notice, /memory check, and explicit /memory consolidate", async () => {
		const root = makeTmp();
		const projectDir = path.join(root, "proj");
		const agentDir = path.join(root, "agent");
		mkdirSync(projectDir, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		vi.stubEnv("NYCODE_CODING_AGENT_DIR", agentDir);
		vi.stubEnv("NYCODE_SUBAGENT", "");
		vi.stubEnv("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "");
		setManagedSettingsPath(path.join(root, "no-managed.json"));

		const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
		const tools = new Map<
			string,
			{ execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }> }
		>();
		const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
		const sentMessages: Array<{ text: string; options?: unknown }> = [];

		const api = {
			on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, fn),
			registerTool: (def: {
				name: string;
				execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
			}) => tools.set(def.name, def),
			registerCommand: (name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
				commands.set(name, def),
			sendUserMessage: (text: string, options?: unknown) => sentMessages.push({ text, options }),
		};
		memoryExtension(api as unknown as ExtensionAPI);

		const notes: Array<{ text: string; level: string }> = [];
		let idle = true;
		const ctx = {
			cwd: projectDir,
			isIdle: () => idle,
			isProjectTrusted: () => false,
			sessionManager: { getSessionDir: () => path.join(root, "sessions") },
			ui: {
				notify: (text: string, level: string) => notes.push({ text, level }),
			},
		};
		handlers.get("session_start")?.({}, ctx);

		const memTool = tools.get("memory")!;
		await memTool.execute("1", {
			action: "save",
			name: "arch-rule",
			description: "Use strict types",
			content: "---\ntype: project\n---\nNo any allowed.\n",
		});

		// Clean store: list has no hygiene warning, read includes [modified: ...] header.
		const cleanList = await memTool.execute("2", { action: "list" });
		expect(cleanList.content[0].text).not.toContain("Memory store hygiene");

		const readRes = await memTool.execute("3", { action: "read", name: "arch-rule" });
		expect(readRes.content[0].text).toMatch(/^\[modified: \d{4}-\d{2}-\d{2} \(\d+d ago\)\]\n/);

		// Introduce an orphan file -> list surfaces anomaly, /memory check reports deterministically without sendUserMessage.
		const store = memoryDir(projectDir);
		writeFileSync(path.join(store, "stray.md"), "# stray\n");
		const dirtyList = await memTool.execute("4", { action: "list" });
		expect(dirtyList.content[0].text).toContain("orphan topic files: stray.md");

		const cmd = commands.get("memory")!;
		await cmd.handler("check", ctx);
		expect(notes.at(-1)?.text).toContain("Orphan files: stray.md");
		expect(sentMessages).toHaveLength(0);

		// Explicit /memory consolidate dispatches one bounded user turn referencing store + sessions dir.
		await cmd.handler("consolidate", ctx);
		expect(sentMessages).toHaveLength(1);
		expect(sentMessages[0]?.text).toContain("Orphan files (1): stray.md");
		expect(sentMessages[0]?.text).toContain(path.join(root, "sessions"));
		expect(sentMessages[0]?.options).toEqual({});

		// M2: mid-stream invocation queues as followUp instead of throwing.
		idle = false;
		await cmd.handler("consolidate", ctx);
		expect(sentMessages).toHaveLength(2);
		expect(sentMessages[1]?.options).toEqual({ deliverAs: "followUp" });
	});
});
