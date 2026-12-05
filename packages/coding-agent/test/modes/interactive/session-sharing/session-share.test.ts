import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { hyperlink } from "@nycode/tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const childProcessMocks = vi.hoisted(() => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(() => ({ status: 0 })),
}));

vi.mock("node:child_process", () => childProcessMocks);

import { shareSession } from "../../../../src/modes/interactive/session-sharing/session-share.ts";
import { initTheme } from "../../../../src/modes/interactive/theme/theme.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function gistContext(overrides: { showError: (message: string) => void }): Record<string, unknown> {
	return {
		session: {
			sessionManager: { getSessionId: () => "gist", getCwd: () => "/tmp", getBranch: () => [] },
			state: { systemPrompt: "", tools: [] },
			settingsManager: { getSessionShareDestination: () => "gist" },
			modelRuntime: { getProvider: vi.fn() },
			exportToHtml: async (filePath: string) => writeFileSync(filePath, "html"),
		},
		ui: { setFocus() {}, requestRender() {} },
		editorContainer: { clear() {}, addChild() {} },
		editor: {},
		showStatus: vi.fn(),
		showTrustedStatus: vi.fn(),
		...overrides,
	};
}

describe("shareSession", () => {
	beforeAll(() => initTheme("dark"));
	beforeEach(() => vi.clearAllMocks());

	it("keeps concurrent session exports isolated", async () => {
		const uploads: string[] = [];
		childProcessMocks.spawn.mockImplementation((_command, args: string[]) => {
			uploads.push(readFileSync(args.at(-1)!, "utf8"));
			const child = Object.assign(new EventEmitter(), {
				stdout: new PassThrough(),
				stderr: new PassThrough(),
				kill: vi.fn(),
			});
			queueMicrotask(() => {
				child.stdout.end(`https://gist.github.com/test/${uploads.length}\n`);
				child.stderr.end();
				child.emit("close", 0);
			});
			return child;
		});

		const aWritten = deferred();
		const bWritten = deferred();
		const releaseB = deferred();
		const errors: string[] = [];
		const context = (name: "A" | "B") => ({
			session: {
				sessionManager: {
					getSessionId: () => name,
					getCwd: () => "/tmp",
					getBranch: () => [],
				},
				state: { systemPrompt: name, tools: [] },
				settingsManager: { getSessionShareDestination: () => "auto" },
				modelRuntime: { getProvider: () => undefined },
				exportToHtml: async (filePath: string) => {
					writeFileSync(filePath, name);
					if (name === "A") {
						aWritten.resolve();
						await bWritten.promise;
					} else {
						bWritten.resolve();
						await releaseB.promise;
					}
				},
			},
			ui: { setFocus() {}, requestRender() {} },
			editorContainer: { clear() {}, addChild() {} },
			editor: {},
			showStatus() {},
			showTrustedStatus() {},
			showError(message: string) {
				errors.push(message);
			},
		});

		const shareA = shareSession(context("A") as never);
		await aWritten.promise;
		const shareB = shareSession(context("B") as never);
		await bWritten.promise;
		await shareA;
		releaseB.resolve();
		await shareB;

		expect(uploads).toEqual(["A", "B"]);
		expect(errors).toEqual([]);
	});

	// #10870: users need persistent gist shares even when Radius authentication is configured.
	it("forces gist sharing without checking Radius authentication", async () => {
		const getProvider = vi.fn(() => ({ id: "radius" }));
		childProcessMocks.spawn.mockImplementation((_command, args: string[]) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new PassThrough(),
				stderr: new PassThrough(),
				kill: vi.fn(),
			});
			queueMicrotask(() => {
				child.stdout.end("https://gist.github.com/test/forced-gist\n");
				child.stderr.end();
				child.emit("close", 0);
			});
			expect(readFileSync(args.at(-1)!, "utf8")).toBe("html");
			return child;
		});
		const statuses: string[] = [];

		await shareSession({
			session: {
				sessionManager: { getSessionId: () => "gist", getCwd: () => "/tmp", getBranch: () => [] },
				state: { systemPrompt: "", tools: [] },
				settingsManager: { getSessionShareDestination: () => "gist" },
				modelRuntime: { getProvider },
				exportToHtml: async (filePath: string) => writeFileSync(filePath, "html"),
			},
			ui: { setFocus() {}, requestRender() {} },
			editorContainer: { clear() {}, addChild() {} },
			editor: {},
			showStatus: (message: string) => statuses.push(message),
			showTrustedStatus: (message: string) => statuses.push(message),
			showError: vi.fn(),
		} as never);

		expect(getProvider).not.toHaveBeenCalled();
		expect(childProcessMocks.spawn).toHaveBeenCalledWith("gh", [
			"gist",
			"create",
			"--public=false",
			expect.any(String),
		]);
		// No default viewer: only the gist link without NYCODE_SHARE_VIEWER_URL.
		expect(statuses[0]).toContain("Gist: ");
		expect(statuses[0]).toContain("https://gist.github.com/test/forced-gist");
		expect(statuses[0]).not.toContain("Share URL");
		// U03-INT-001: the gist link stays a terminal hyperlink (OSC 8), as before the status line was sanitized.
		expect(statuses[0]).toContain(
			hyperlink("https://gist.github.com/test/forced-gist", "https://gist.github.com/test/forced-gist"),
		);
	});

	async function shareToGist(): Promise<string[]> {
		childProcessMocks.spawn.mockImplementation(() => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new PassThrough(),
				stderr: new PassThrough(),
				kill: vi.fn(),
			});
			queueMicrotask(() => {
				child.stdout.end("https://gist.github.com/test/forced-gist\n");
				child.stderr.end();
				child.emit("close", 0);
			});
			return child;
		});
		const statuses: string[] = [];
		await shareSession({
			session: {
				sessionManager: { getSessionId: () => "gist", getCwd: () => "/tmp", getBranch: () => [] },
				state: { systemPrompt: "", tools: [] },
				settingsManager: { getSessionShareDestination: () => "gist" },
				modelRuntime: { getProvider: vi.fn() },
				exportToHtml: async (filePath: string) => writeFileSync(filePath, "html"),
			},
			ui: { setFocus() {}, requestRender() {} },
			editorContainer: { clear() {}, addChild() {} },
			editor: {},
			showStatus: (message: string) => statuses.push(message),
			showTrustedStatus: (message: string) => statuses.push(message),
			showError: vi.fn(),
		} as never);
		return statuses;
	}

	it("prints a viewer link only when NYCODE_SHARE_VIEWER_URL is configured", async () => {
		vi.stubEnv("NYCODE_SHARE_VIEWER_URL", "https://viewer.example/session/");
		const statuses = await shareToGist();
		vi.unstubAllEnvs();

		expect(statuses[0]).toContain("Share URL: ");
		expect(statuses[0]).toContain("https://viewer.example/session/#forced-gist");
	});

	it("never prints a default viewer link", async () => {
		vi.stubEnv("NYCODE_SHARE_VIEWER_URL", "");
		const statuses = await shareToGist();
		vi.unstubAllEnvs();

		expect(statuses[0]).not.toContain("Share URL");
		expect(statuses[0]).toContain("NYCODE_SHARE_VIEWER_URL");
	});

	// #10585: /share runs from the editor's submit handler, so a full or unwritable temp dir must not throw.
	it("reports a temp dir it cannot write to", async () => {
		const missing = join(tmpdir(), `nycode-share-missing-${process.pid}`, "tmp");
		for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, missing);
		const errors: string[] = [];

		await shareSession({
			session: {},
			ui: {},
			editorContainer: {},
			editor: {},
			showStatus: vi.fn(),
			showTrustedStatus: vi.fn(),
			showError: (message: string) => errors.push(message),
		} as never);

		expect(errors).toEqual([expect.stringMatching(/^Failed to export session: ENOENT/)]);
		expect(childProcessMocks.spawn).not.toHaveBeenCalled();
	});

	it("reports missing Radius authentication when Radius is forced", async () => {
		const errors: string[] = [];

		await shareSession({
			session: {
				sessionManager: { getSessionId: () => "radius", getCwd: () => "/tmp", getBranch: () => [] },
				state: { systemPrompt: "", tools: [] },
				settingsManager: { getSessionShareDestination: () => "radius" },
				modelRuntime: { getProvider: () => undefined },
			},
			ui: { setFocus() {}, requestRender() {} },
			editorContainer: { clear() {}, addChild() {} },
			editor: {},
			showStatus: vi.fn(),
			showTrustedStatus: vi.fn(),
			showError: (message: string) => errors.push(message),
		} as never);

		expect(errors).toEqual(["Radius authentication is not configured. Run '/login radius' first."]);
		expect(childProcessMocks.spawnSync).not.toHaveBeenCalled();
		expect(childProcessMocks.spawn).not.toHaveBeenCalled();
	});
	// U03-F25-001: spawnSync reports a missing binary in `error`, it does not throw.
	it("reports a missing GitHub CLI instead of a missing login", async () => {
		childProcessMocks.spawnSync.mockReturnValueOnce({
			status: null,
			error: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }),
		} as never);
		const errors: string[] = [];

		await shareSession(gistContext({ showError: (message: string) => errors.push(message) }) as never);

		expect(errors).toEqual(["GitHub CLI (gh) is not installed. Install it from https://cli.github.com/"]);
		expect(childProcessMocks.spawn).not.toHaveBeenCalled();
	});

	it("reports a gh failure that is not a missing binary with its reason", async () => {
		childProcessMocks.spawnSync.mockReturnValueOnce({
			status: null,
			error: Object.assign(new Error("spawn gh EACCES"), { code: "EACCES" }),
		} as never);
		const errors: string[] = [];

		await shareSession(gistContext({ showError: (message: string) => errors.push(message) }) as never);

		expect(errors).toEqual(["Failed to run GitHub CLI (gh): spawn gh EACCES"]);
	});

	describe("Radius upload", () => {
		function radiusContext(
			getAuth: () => Promise<unknown>,
			sink: { statuses: string[]; errors: string[] },
		): Record<string, unknown> {
			return {
				session: {
					sessionManager: { getSessionId: () => "radius", getCwd: () => "/tmp", getBranch: () => [] },
					state: { systemPrompt: "", tools: [] },
					settingsManager: { getSessionShareDestination: () => "radius" },
					modelRuntime: { getProvider: () => ({ id: "radius" }), getAuth },
				},
				ui: { setFocus() {}, requestRender() {} },
				editorContainer: { clear() {}, addChild() {} },
				editor: {},
				showStatus: (message: string) => sink.statuses.push(message),
				showTrustedStatus: (message: string) => sink.statuses.push(message),
				showError: (message: string) => sink.errors.push(message),
			};
		}

		beforeEach(() => {
			vi.stubEnv("NYCODE_RADIUS_GATEWAY", "https://radius.example");
		});
		afterEach(() => {
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
		});

		const authorized = async () => ({ auth: { apiKey: "token" } });
		const reply = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

		// U03-F25-002: a rejected token lookup used to reject shareSession and leave `/share` in the editor.
		it("shows the failure when the Radius token cannot be read", async () => {
			const sink = { statuses: [] as string[], errors: [] as string[] };
			const getAuth = async () => {
				throw new Error("refresh token revoked");
			};

			await shareSession(radiusContext(getAuth, sink) as never);

			expect(sink.errors).toEqual(["Radius authentication failed: refresh token revoked"]);
			expect(childProcessMocks.spawn).not.toHaveBeenCalled();
		});

		// U03-F25-003: the reply is wire input; a non-string URL is not a share link.
		it("rejects a reply whose canonical_url is not a string", async () => {
			const sink = { statuses: [] as string[], errors: [] as string[] };
			vi.stubGlobal("fetch", reply({ artifact: { canonical_url: 42 } }));

			await shareSession(radiusContext(authorized, sink) as never);

			expect(sink.statuses).toEqual([]);
			expect(sink.errors).toEqual(["Failed to upload Radius artifact: 200"]);
		});

		// U03-INT-001: the link is built by this process around a sanitized URL, so it stays clickable.
		it("prints the canonical URL as a terminal link", async () => {
			const sink = { statuses: [] as string[], errors: [] as string[] };
			vi.stubGlobal("fetch", reply({ artifact: { canonical_url: "https://radius.example/a/1" } }));

			await shareSession(radiusContext(authorized, sink) as never);

			expect(sink.errors).toEqual([]);
			expect(sink.statuses).toEqual([
				`Share URL: ${hyperlink("https://radius.example/a/1", "https://radius.example/a/1")}`,
			]);
		});

		it("drops terminal sequences from the URL the gateway returns before linking it", async () => {
			const sink = { statuses: [] as string[], errors: [] as string[] };
			vi.stubGlobal(
				"fetch",
				reply({ artifact: { canonical_url: "https://radius.example/a/1\u001b]52;c;AAAA\u0007" } }),
			);

			await shareSession(radiusContext(authorized, sink) as never);

			expect(sink.statuses).toEqual([
				`Share URL: ${hyperlink("https://radius.example/a/1", "https://radius.example/a/1")}`,
			]);
		});

		it("shows the error string the gateway returns", async () => {
			const sink = { statuses: [] as string[], errors: [] as string[] };
			vi.stubGlobal(
				"fetch",
				vi.fn(async () => new Response(JSON.stringify({ error: "quota exceeded" }), { status: 429 })),
			);

			await shareSession(radiusContext(authorized, sink) as never);

			expect(sink.errors).toEqual(["Failed to upload Radius artifact: quota exceeded"]);
		});
	});
});
