// Ported from the upstream package's node:test file: the post-edit text keeps only errors, capped, once per session.

import { describe, expect, it } from "vitest";
import type { Diagnostic } from "vscode-languageserver-protocol";
import { filePathToUri } from "../../../src/extensions/lsp/_shared/paths.ts";
import { withTimeout } from "../../../src/extensions/lsp/client.ts";
import { DiagnosticsStore } from "../../../src/extensions/lsp/diagnostics.ts";
import { formatPostEdit, oncePerSession } from "../../../src/extensions/lsp/post-edit.ts";

const diag = (severity: number | undefined, message = "m", extra: Partial<Diagnostic> = {}): Diagnostic =>
	({
		range: { start: { line: 2, character: 4 }, end: { line: 2, character: 5 } },
		severity,
		message,
		...extra,
	}) as Diagnostic; // test fixture: only the fields the formatter reads

describe("formatPostEdit", () => {
	it("keeps only errors, capped at 10 with remainder", () => {
		const out = formatPostEdit(
			"ts",
			"/r/a.ts",
			Array.from({ length: 12 }, (_, i) => diag(1, `e${i}`)),
			"/r",
		);
		const lines = out.split("\n");
		expect(lines[0]).toBe("⚠️ ts:");
		expect(lines).toHaveLength(12);
		expect(lines[11]).toBe("… 2 more errors");
	});

	it("filters warnings, info and hints", () => {
		const out = formatPostEdit("ts", "/r/a.ts", [diag(2, "w"), diag(3, "i"), diag(4, "h"), diag(1, "boom")], "/r");
		expect(out).toContain("boom");
		expect(out.split("\n")).toHaveLength(2);
	});

	it("keeps an undefined severity", () => {
		expect(formatPostEdit("ts", "/r/a.ts", [diag(undefined, "x")], "/r")).toContain("x");
	});

	it("returns an empty string for no diagnostics or warnings only", () => {
		expect(formatPostEdit("ts", "/r/a.ts", [], "/r")).toBe("");
		expect(formatPostEdit("ts", "/r/a.ts", [diag(2), diag(4)], "/r")).toBe("");
	});

	it("formats the line with the relative path, source and code", () => {
		const out = formatPostEdit("ts", "/r/src/a.ts", [diag(1, "bad", { source: "tsc", code: 2322 })], "/r");
		expect(out).toBe("⚠️ ts:\nsrc/a.ts:3:5 - error: tsc: bad [2322]");
	});

	it("uses the basename when the file is the root, and the absolute path without a root", () => {
		expect(formatPostEdit("ts", "/r/a.ts", [diag(1)], "/r/a.ts")).toContain("\na.ts:3:5");
		expect(formatPostEdit("ts", "/r/a.ts", [diag(1)])).toContain("\n/r/a.ts:3:5");
	});
});

describe("oncePerSession", () => {
	it("is true the first time a message appears and false after", () => {
		const seen = new Set<string>();
		expect(oncePerSession(seen, "a")).toBe(true);
		expect(oncePerSession(seen, "a")).toBe(false);
		expect(oncePerSession(seen, "b")).toBe(true);
	});
});

describe("DiagnosticsStore", () => {
	it("coalesces an initial empty publishDiagnostics followed by real diagnostics within the quiet time", async () => {
		const store = new DiagnosticsStore();
		const file = "/tmp/sample.ts";
		const uri = filePathToUri(file);
		const wait = store.waitForPublish("ts", "/tmp", file, Date.now(), 0, 1_500);
		setTimeout(() => store.set("ts", "/tmp", uri, []), 10);
		setTimeout(() => store.set("ts", "/tmp", uri, [diag(1, "type error")]), 40);
		const start = Date.now();
		await wait;
		expect(Date.now() - start).toBeLessThan(500);
		expect(store.get("ts", "/tmp", file)?.diagnostics).toHaveLength(1);
		expect(store.get("ts", "/tmp", file)?.diagnostics[0]?.message).toBe("type error");
		expect(store.pendingWaiterCount()).toBe(0);
	});

	it("cleans up pending timers and listeners on dispose and abort", async () => {
		const store = new DiagnosticsStore();
		const file = "/tmp/sample.ts";
		const ac = new AbortController();
		const aborted = store.waitForPublish("ts", "/tmp", file, Date.now(), 0, 5_000, ac.signal);
		expect(store.pendingWaiterCount()).toBe(1);
		ac.abort();
		await expect(aborted).rejects.toThrow("aborted");
		expect(store.pendingWaiterCount()).toBe(0);

		const disposed = store.waitForPublish("ts", "/tmp", file, Date.now(), 0, 5_000);
		expect(store.pendingWaiterCount()).toBe(1);
		store.dispose();
		await disposed;
		expect(store.pendingWaiterCount()).toBe(0);
	});

	it("ignores non-file URIs without throwing", () => {
		const store = new DiagnosticsStore();
		expect(() => store.set("ts", "/tmp", "untitled:Untitled-1", [diag(1, "x")])).not.toThrow();
		expect(() => store.set("ts", "/tmp", "git:///repo/a.ts", [diag(1, "y")])).not.toThrow();
	});

	it("withTimeout aborts promptly on signal and suppresses late rejection from losing promise", async () => {
		const ac = new AbortController();
		let rejectLate: ((err: Error) => void) | undefined;
		const slow = new Promise<string>((_resolve, reject) => {
			rejectLate = reject;
		});
		const race = withTimeout(slow, 5_000, "init", ac.signal);
		ac.abort();
		await expect(race).rejects.toThrow("aborted");
		// Rejecting the losing promise must not trigger an unhandled rejection.
		rejectLate?.(new Error("late failure after dispose"));
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
});
