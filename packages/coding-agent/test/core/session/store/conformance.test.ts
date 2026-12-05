import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSessionStoreConformance } from "../../../../src/core/session/store/conformance.ts";
import { LocalFileSessionStore } from "../../../../src/core/session/store/file-store.ts";
import { InMemorySessionStore } from "../../../../src/core/session/store/memory-store.ts";
import { foldSessionSummary } from "../../../../src/core/session/store/summary.ts";
import type { SessionKey, SessionStore, SessionStoreEntry } from "../../../../src/core/session/store/types.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("SessionStore 14-contract conformance suite", () => {
	it("passes all 14/14 contracts on InMemorySessionStore", async () => {
		const results = await runSessionStoreConformance(() => new InMemorySessionStore());
		expect(results).toHaveLength(14);
		expect(results.every((r) => r.status === "passed")).toBe(true);
	});

	it("passes all 14/14 contracts on LocalFileSessionStore", async () => {
		const results = await runSessionStoreConformance(() => {
			const dir = makeTempDir("nycode-file-store-conf-");
			return new LocalFileSessionStore({ baseDir: dir });
		});
		expect(results).toHaveLength(14);
		expect(results.every((r) => r.status === "passed")).toBe(true);
	});

	it("LocalFileSessionStore backfills missing summary sidecars and handles special path segments safely", async () => {
		const dir = makeTempDir("nycode-file-store-edge-");
		const store = new LocalFileSessionStore({ baseDir: dir });
		const key: SessionKey = { projectKey: "../weird/proj", sessionId: "sess..1", subpath: "subagents/a/b" };
		const mainKey: SessionKey = { projectKey: "../weird/proj", sessionId: "sess..1" };

		await store.append(mainKey, [
			{ type: "session", version: 3, id: "sess..1", timestamp: "2026-11-30T00:00:00.000Z", cwd: "/tmp/repo" },
		]);
		await store.append(key, [
			{
				type: "message",
				id: "m1",
				parentId: null,
				timestamp: "2026-11-30T00:00:01.000Z",
				message: { role: "user", content: "subagent hello", timestamp: 1_764_460_801_000 },
			},
		]);

		expect(await store.listSubkeys(mainKey)).toEqual(["subagents/a/b"]);
		expect((await store.load(key))?.length).toBe(1);

		// Remove sidecar to exercise lazy backfill in listSessionSummaries.
		const projDir = join(dir, encodeURIComponent("../weird/proj").replaceAll(".", "%2E"));
		const sidecar = join(projDir, `${encodeURIComponent("sess..1").replaceAll(".", "%2E")}.summary.json`);
		rmSync(sidecar);
		// Also write a corrupt sidecar first to verify resilience:
		writeFileSync(sidecar, "{bad-json");
		const summaries = await store.listSessionSummaries("../weird/proj");
		expect(summaries).toHaveLength(1);
		expect(summaries[0].sessionId).toBe("sess..1");
		expect(summaries[0].data.cwd).toBe("/tmp/repo");
	});

	it("skips optional contracts cleanly for minimal append/load-only stores", async () => {
		const results = await runSessionStoreConformance(() => {
			const backing = new InMemorySessionStore();
			const minimal: SessionStore = {
				append: (k, e) => backing.append(k, e),
				load: (k) => backing.load(k),
			};
			return minimal;
		});
		expect(results.filter((r) => r.status === "passed")).toHaveLength(6);
		expect(results.filter((r) => r.status === "skipped")).toHaveLength(8);
	});
});

describe("SessionStore conformance negative mutation checks", () => {
	it("catches mtime returned in seconds instead of epoch-ms (contract 7)", async () => {
		await expect(
			runSessionStoreConformance(() => {
				const inner = new InMemorySessionStore();
				return {
					append: (k, e) => inner.append(k, e),
					load: (k) => inner.load(k),
					listSessions: async (projectKey) =>
						(await inner.listSessions(projectKey)).map((item) => ({
							...item,
							mtime: Math.floor(item.mtime / 1000),
						})),
				};
			}),
		).rejects.toThrow(/contract 7: mtime must be epoch-ms/);
	});

	it("catches listSessions leaking subpath keys (contract 8)", async () => {
		await expect(
			runSessionStoreConformance(() => {
				const inner = new InMemorySessionStore();
				const leaked = new Map<string, Set<string>>();
				return {
					append: async (k, e) => {
						await inner.append(k, e);
						if (e.length > 0 && k.subpath) {
							const set = leaked.get(k.projectKey) ?? new Set<string>();
							set.add(`${k.sessionId}:${k.subpath}`);
							leaked.set(k.projectKey, set);
						}
					},
					load: (k) => inner.load(k),
					listSessions: async (projectKey) => {
						const base = await inner.listSessions(projectKey);
						const extras = [...(leaked.get(projectKey) ?? [])].map((sessionId) => ({
							sessionId,
							mtime: Date.now(),
						}));
						return [...base, ...extras];
					},
				};
			}),
		).rejects.toThrow(/contract 8: listSessions must exclude subpaths/);
	});

	it("catches delete failing to cascade subkeys (contract 10)", async () => {
		await expect(
			runSessionStoreConformance(() => {
				const inner = new InMemorySessionStore();
				const subBackup = new Map<string, SessionStoreEntry[]>();
				const idOf = (k: SessionKey) => `${k.projectKey}\0${k.sessionId}\0${k.subpath ?? ""}`;
				return {
					append: async (k, e) => {
						await inner.append(k, e);
						if (k.subpath && e.length > 0) {
							subBackup.set(idOf(k), [...(subBackup.get(idOf(k)) ?? []), ...e]);
						}
					},
					load: async (k) => (k.subpath ? (subBackup.get(idOf(k)) ?? null) : inner.load(k)),
					delete: async (k) => {
						if (k.subpath) {
							subBackup.delete(idOf(k));
						} else {
							await inner.delete(k);
						}
					},
				};
			}),
		).rejects.toThrow(/contract 10: sub1 must cascade-delete/);
	});

	it("catches append([]) creating an empty session (contract 4)", async () => {
		await expect(
			runSessionStoreConformance(() => {
				const map = new Map<string, SessionStoreEntry[]>();
				const idOf = (k: SessionKey) => `${k.projectKey}\0${k.sessionId}\0${k.subpath ?? ""}`;
				return {
					append: async (k, e) => {
						map.set(idOf(k), [...(map.get(idOf(k)) ?? []), ...e]);
					},
					load: async (k) => map.get(idOf(k)) ?? null,
				};
			}),
		).rejects.toThrow(/contract 4: append\(\[\]\) must not create/);
	});

	it("catches listSessionSummaries returning stale mtime behind listSessions (contract 14)", async () => {
		await expect(
			runSessionStoreConformance(() => {
				const inner = new InMemorySessionStore();
				return {
					append: (k, e) => inner.append(k, e),
					load: (k) => inner.load(k),
					listSessions: (p) => inner.listSessions(p),
					listSessionSummaries: async (p) =>
						(await inner.listSessionSummaries(p)).map((s) => ({ ...s, mtime: s.mtime - 5000 })),
				};
			}),
		).rejects.toThrow(/contract 14: summary\.mtime/);
	});
});

describe("foldSessionSummary", () => {
	it("folds incrementally without mutating previous summary", () => {
		const key: SessionKey = { projectKey: "p1", sessionId: "s1" };
		const first = foldSessionSummary(
			undefined,
			key,
			[
				{ type: "session", version: 3, id: "s1", timestamp: "2026-11-30T00:00:00.000Z", cwd: "/repo" },
				{
					type: "message",
					id: "m1",
					parentId: null,
					timestamp: "2026-11-30T00:00:10.000Z",
					message: { role: "user", content: "first question", timestamp: 1_764_460_810_000 },
				},
			],
			1_764_460_810_000,
		);
		const second = foldSessionSummary(
			first,
			key,
			[
				{
					type: "session_info",
					id: "i1",
					parentId: "m1",
					timestamp: "2026-11-30T00:00:20.000Z",
					name: "  Renamed  ",
				},
			],
			1_764_460_820_000,
		);
		expect(first.data.name).toBeUndefined();
		expect(second.data.name).toBe("Renamed");
		expect(second.data.firstMessage).toBe("first question");
		expect(second.data.messageCount).toBe(1);
	});
});
