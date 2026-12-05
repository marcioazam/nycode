// Base code, bases built after listen, restart needed, and kit close with surfaces.

import { execFileSync } from "node:child_process";
import {
	closeSync,
	constants,
	openSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { mkdir, readFile, realpath, rename, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../src/context/index.ts";
import { contentHash } from "../../../../src/node/plugins/scripts/base-inputs.ts";
import { PluginWatcher } from "../../../../src/node/plugins/sources/watcher.ts";
import { changesOf, flushed, rejection } from "../../../support/observation.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { send } from "../../http/support.ts";
import { jsLiteral } from "../../js-literal.ts";
import { holdPipe, readerHolds, untilHeld } from "../../pipes.ts";
import { NOTES_PLUGIN, Notes, Project, tempDir, testApp, WORKER_ENTRY } from "../support.ts";
import { runStart } from "./app-test-support.ts";

describe("base code", () => {
	it("compares the server's own code from its entry, the start script and what it imports, with no `base` given", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "helper.ts"), 'export const label = "v1";\n');
		// The server marks `base` for an edit of a module the start script imports, and clears at the revert.
		const helper = JSON.stringify(join(dir, "helper.ts"));
		const stdout = await runStart(
			dir,
			['import { label } from "./helper.ts";'],
			[
				"await started.baseWatched;",
				"console.log(label, named());",
				`await writeFile(${helper}, 'export const label = "v2";\\n');`,
				'await until("helper.ts");',
				`await writeFile(${helper}, 'export const label = "v1";\\n');`,
				'await until("none");',
				'console.log("marked and cleared");',
			],
		);
		expect(stdout).toEqual(["v1 none", "marked and cleared"]);
	});

	it("starts with an entry whose inactive optional import is missing: the import is left out, the rest compared", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "helper.ts"), 'export const label = "v1";\n');
		const stdout = await runStart(
			dir,
			[
				'import { label } from "./helper.ts";',
				'if (process.env.CHORD_TEST_OPTIONAL === "yes") await import("./optional-feature-not-installed.mjs");',
				'if (process.env.CHORD_TEST_OPTIONAL === "yes") await import("optional-package-not-installed");',
			],
			[
				"await started.baseWatched;",
				'console.log("started", label, errors.length);',
				`await writeFile(${JSON.stringify(join(dir, "helper.ts"))}, 'export const label = "v2";\\n');`,
				'await until("helper.ts");',
				'console.log("marked");',
			],
		);
		expect(stdout).toEqual(["started v1 0", "marked"]);
	});

	it("starts when the scan of its entry fails (a lazy import of a file it cannot parse): reported, not compared", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "broken.mjs"), "export const = ;\n");
		const stdout = await runStart(
			dir,
			['if (process.env.CHORD_TEST_NEVER === "yes") await import("./broken.mjs");'],
			[
				'console.log("started", errors.length);',
				"await started.baseWatched;",
				'console.log("scanned", errors.map(({ kind }) => kind).join(" "));',
			],
		);
		expect(stdout).toEqual(["started 0", "scanned server_scan"]);
	});

	it.skipIf(process.platform !== "linux")(
		"answers before the scan of its own code finished: the scan runs after the start",
		async () => {
			const dir = await tempDir();
			// A file only the scan reads (Node never runs the import): a pipe, so the scan waits until it is written.
			execFileSync("mkfifo", [join(dir, "held.mjs")]);
			const stdout = await runStart(
				dir,
				['if (process.env.CHORD_TEST_NEVER === "yes") await import("./held.mjs");'],
				[
					'const owner = await fetch(new URL(started.ownerLink()).origin + "/_chord/owner");',
					'console.log("answered", owner.status);',
					// The pipe is fed from now on: each read of it (the scan's, the watcher's first comparison) gets the file.
					`let feeding = true; void (async () => { while (feeding) { try { const fd = openSync(${jsLiteral(join(dir, "held.mjs"))}, constants.O_WRONLY | constants.O_NONBLOCK); writeSync(fd, "export {};"); closeSync(fd); } catch {} await new Promise((resolve) => setTimeout(resolve, 10)); } })();`,
					"await started.baseWatched;",
					"feeding = false;",
					'console.log("scanned");',
				],
			);
			expect(stdout).toEqual(["answered 200", "scanned"]);
		},
	);

	it.skipIf(process.platform !== "linux")(
		"closes without waiting for a scan of its own code stalled on a read: the scan's child is killed (ERNDL-1243 round 2, must 3)",
		async () => {
			const dir = await tempDir();
			execFileSync("mkfifo", [join(dir, "held.mjs")]);
			const stdout = await runStart(
				dir,
				['if (process.env.CHORD_TEST_NEVER === "yes") await import("./held.mjs");'],
				[
					// Once the scan reads the pipe (a non-blocking open for writing succeeds; kept open, it ends nothing yet).
					`let fd = -1; for (;;) { try { fd = openSync(${JSON.stringify(join(dir, "held.mjs"))}, constants.O_WRONLY | constants.O_NONBLOCK); break; } catch { await new Promise((resolve) => setTimeout(resolve, 10)); } }`,
					"const origin = new URL(started.ownerLink()).origin;",
					"const at = performance.now();",
					"await started.close(context);",
					'console.log("closed", performance.now() - at < 2000);',
					// Closed: HTTP answers no more while the scan is still stalled.
					'console.log("http", await fetch(origin + "/_chord/owner").then(() => "answered", () => "refused"));',
					// The scan's child is killed: no other process holds the pipe open (its read would wait while this
					// process holds the writing end), looked up in /proc without touching the pipe.
					`const holders = () => readdirSync("/proc").filter((pid) => /^\\d+$/.test(pid) && Number(pid) !== process.pid).some((pid) => { try { return readdirSync("/proc/" + pid + "/fd").some((each) => { try { return readlinkSync("/proc/" + pid + "/fd/" + each) === ${JSON.stringify(join(dir, "held.mjs"))}; } catch { return false; } }); } catch { return false; } });`,
					"for (let tries = 0; tries < 500 && holders(); tries++) await new Promise((resolve) => setTimeout(resolve, 10));",
					'console.log("reader", holders() ? "left" : "gone");',
					"closeSync(fd);",
					"await started.baseWatched;",
					'console.log("errors", errors.length, "base", named());',
				],
			);
			expect(stdout).toEqual(["closed true", "http refused", "reader gone", "errors 0 base none"]);
		},
	);

	it("marks a file of its own code edited right after the start, before the scan read it (Node loaded the old)", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "helper.ts"), 'export const label = "v1";\n');
		const stdout = await runStart(
			dir,
			['import { label } from "./helper.ts";'],
			[
				`await writeFile(${JSON.stringify(join(dir, "helper.ts"))}, 'export const label = "v2";\\n');`,
				"await started.baseWatched;",
				"console.log(label, named());",
			],
		);
		expect(stdout).toEqual(["v1 helper.ts"]);
	});

	it("does not mark a file of its own code stamped in the future: compared by its bytes (Astra)", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "helper.ts"), 'export const label = "v1";\n');
		const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
		await utimes(join(dir, "helper.ts"), tomorrow, tomorrow);
		const stdout = await runStart(
			dir,
			['import { label } from "./helper.ts";'],
			["await started.baseWatched;", "console.log(label, named());"],
		);
		expect(stdout).toEqual(["v1 none"]);
	});

	it("settles baseWatched only once the base bundles' records were compared (an edit right after the start)", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "worker.ts"), 'export const label = "v1";\n');
		const worker = { kind: Project, entry: join(dir, "worker.ts"), start: () => null, authorize: () => true };
		// Edit after the build but before its first comparison, not after baseWatched may already have settled.
		const recordBase = PluginWatcher.prototype.recordBase;
		let edits = 0;
		const recording = vi.spyOn(PluginWatcher.prototype, "recordBase").mockImplementation(async function (
			this: PluginWatcher,
			inputs,
		) {
			if (inputs.has(worker.entry)) {
				edits++;
				await writeFile(worker.entry, 'export const label = "v2";\n');
			}
			return recordBase.call(this, inputs);
		});
		try {
			const { app } = await testApp({ workers: [worker] });
			try {
				await app.baseWatched;
				expect(edits).toBe(1);
				expect(app.plugins.state.value.base).toEqual([realpathSync(worker.entry)]);
			} finally {
				await app.close(context);
			}
		} finally {
			recording.mockRestore();
		}
	});

	it("marks base for a change of `base`'s files and directories and of a file a worker kind's base was built from, not for a rewrite with the same bytes", async () => {
		const dir = await tempDir();
		await mkdir(join(dir, "api"));
		await writeFile(join(dir, "api", "v1.ts"), "export {};");
		await writeFile(join(dir, "start.ts"), "export {};");
		await writeFile(join(dir, "worker.ts"), 'import "./shared.ts";');
		await writeFile(join(dir, "shared.ts"), "export {};");
		const worker = { kind: Project, entry: join(dir, "worker.ts"), start: () => null, authorize: () => true };
		// The entry last: its change drops its import.
		const changes = [
			join(dir, "api", "v1.ts"),
			join(dir, "start.ts"),
			join(dir, "shared.ts"),
			join(dir, "worker.ts"),
		];
		for (const changed of changes) {
			const realChanged = await realpath(changed);
			const mark = PluginWatcher.prototype.mark;
			let watcher: PluginWatcher | undefined;
			const spy = vi.spyOn(PluginWatcher.prototype, "mark").mockImplementation(function (this: PluginWatcher, path) {
				if (path === realChanged) watcher = this;
				return mark.call(this, path);
			});
			try {
				const { app } = await testApp({ base: [join(dir, "api"), join(dir, "start.ts")], workers: [worker] });
				try {
					await app.baseWatched;
					expect(app.plugins.state.value.base).toEqual([]);
					const marks = changesOf(await app.plugins.state.watch(context));
					const bytes = await readFile(changed);
					watcher = undefined;
					// Atomic (rename): `writeFile` truncates first, and a comparison reading in between sees an empty file
					// (base marked until the next one), a transient state of the test's own writer, not of the watcher.
					await writeFile(`${changed}.tmp`, bytes);
					await rename(`${changed}.tmp`, changed);
					await waitFor(() => expect(watcher).toBeDefined());
					// `recordBase` queues `#compare(realChanged)` behind `mark`'s comparison, so settling flushes it.
					await watcher!.recordBase(new Map([[realChanged, contentHash(bytes)]]));
					await flushed();
					expect(app.plugins.state.value.base).toEqual([]);
					expect(marks.some((entry) => entry.kind === "value" && entry.value.base.length > 0)).toBe(false);
					await writeFile(changed, "export const changed = 1;");
					await waitFor(() => expect(app.plugins.state.value.base).toEqual([realChanged]));
				} finally {
					await app.close(context);
				}
			} finally {
				spy.mockRestore();
			}
		}
	});
});

describe("bases built after the listen", () => {
	/** A pipe at `path` read by a base build: fed from now on (each read gets `text`) until `stop` is called. */
	function feed(path: string, text: string): { stop(): void } {
		let feeding = true;
		void (async () => {
			while (feeding) {
				try {
					// Succeeds only while a reader waits (a build, the watcher's first comparison).
					const fd = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK);
					writeSync(fd, text);
					closeSync(fd);
				} catch {}
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
		})();
		return {
			stop: () => {
				feeding = false;
			},
		};
	}

	/** Whether `promise` is still pending after 300 ms. */
	async function pending(promise: Promise<unknown>): Promise<boolean> {
		const later = Symbol("pending");
		return (await Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(later), 300))])) === later;
	}

	it.skipIf(process.platform !== "linux")(
		"answers its owner page before the web base is built; a page request waits for its base",
		async () => {
			const dir = await tempDir();
			// The entry imports a pipe: its build waits until the pipe is written.
			execFileSync("mkfifo", [join(dir, "held.ts")]);
			await writeFile(join(dir, "main.ts"), 'import "./held.ts";\nglobalThis.started = true;\n');
			const page = (_request: unknown, assets: { readonly script: string }) => `<p>${assets.script}</p>`;
			const { app, port } = await testApp({
				unbuilt: true,
				kinds: { server: { platform: "node" }, web: { platform: "browser" } },
				web: { entry: join(dir, "main.ts"), page, public: true },
			});
			try {
				expect((await send(port, "GET", "/_chord/owner")).status).toBe(200);
				expect(app.web).toEqual({ base: undefined });
				const answer = send(port, "GET", "/");
				expect(await pending(answer)).toBe(true);
				expect(await pending(app.basesBuilt)).toBe(true);
				const fed = feed(join(dir, "held.ts"), "export {};");
				try {
					const { status, body } = await answer;
					expect([status, body.toString()]).toEqual([200, `<p>/_chord/web/base.${app.web!.base}.js</p>`]);
					await app.baseWatched;
				} finally {
					fed.stop();
				}
			} finally {
				await app.close(context);
			}
		},
	);

	it.skipIf(process.platform !== "linux")(
		"answers before a worker kind's base is built; a worker start waits for its base",
		async () => {
			const dir = await tempDir();
			execFileSync("mkfifo", [join(dir, "held.ts")]);
			await writeFile(join(dir, "worker.ts"), `import "./held.ts";\nimport ${JSON.stringify(WORKER_ENTRY)};\n`);
			const starts: string[] = [];
			const worker = {
				kind: Project,
				entry: join(dir, "worker.ts"),
				execArgv: ["--conditions=source", "--experimental-strip-types", "--no-warnings"],
				start: (address: { readonly key: string }) => {
					starts.push(address.key);
					return { project: address.key };
				},
				authorize: () => true,
			};
			const { app, port } = await testApp({ unbuilt: true, plugins: { notes: NOTES_PLUGIN }, workers: [worker] });
			try {
				expect((await send(port, "GET", "/_chord/owner")).status).toBe(200);
				const notes = app.host.get(Notes, { id: "p1" }, context);
				expect(await pending(notes)).toBe(true);
				// The app's start data is asked for only once the base is built.
				expect(starts).toEqual([]);
				const fed = feed(join(dir, "held.ts"), "export {};");
				try {
					(await notes).release();
					expect(starts).toEqual(["project|p1"]);
					await app.baseWatched;
				} finally {
					fed.stop();
				}
			} finally {
				await app.close(context);
			}
		},
	);

	it.skipIf(process.platform !== "linux")(
		"a closed start's late worker-base build never touches the next start's directory: its worker still lazy-imports",
		async () => {
			const dir = await tempDir();
			execFileSync("mkfifo", [join(dir, "held.mjs")]);
			await writeFile(join(dir, "old.mjs"), 'import "./held.mjs";\n');
			// The next start's worker: the fixture worker, plus a lazy import once the test asks for it (file `go`).
			const lazily = [
				`import ${JSON.stringify(WORKER_ENTRY)};`,
				'import { existsSync, writeFileSync } from "node:fs";',
				"const poll = setInterval(async () => {",
				`\tif (!existsSync(${JSON.stringify(join(dir, "go"))})) return;`,
				"\tclearInterval(poll);",
				'\tconst label = await import("./lazy.mjs").then(({ label }) => label, (error) => "ERROR " + error.code);',
				`\twriteFileSync(${JSON.stringify(join(dir, "result"))}, label);`,
				"}, 10);",
			].join("\n");
			await writeFile(join(dir, "new.mjs"), lazily);
			await writeFile(join(dir, "lazy.mjs"), 'export const label = "lazy";\n');
			const worker = (entry: string) => ({
				kind: Project,
				entry,
				execArgv: ["--conditions=source", "--experimental-strip-types", "--no-warnings"],
				start: (address: { readonly key: string }) => ({ project: address.key }),
				authorize: () => true,
			});
			const plugins = { notes: NOTES_PLUGIN };
			const old = await testApp({ unbuilt: true, plugins, workers: [worker(join(dir, "old.mjs"))] });
			// The old start's build reads the pipe (an open for writing succeeds now); it is held until the pipe is written.
			let fd = -1;
			while (fd < 0) {
				try {
					fd = openSync(join(dir, "held.mjs"), constants.O_WRONLY | constants.O_NONBLOCK);
				} catch {
					await new Promise((resolve) => setTimeout(resolve, 10));
				}
			}
			await old.app.close(context);
			const next = await testApp({
				dataDir: old.dataDir,
				root: old.root,
				plugins,
				workers: [worker(join(dir, "new.mjs"))],
			});
			try {
				// A worker of the next start runs from `cache/workers/project/`.
				(await next.app.host.get(Notes, { id: "p1" }, context)).release();
				writeSync(fd, "export {};");
				closeSync(fd);
				fd = -1;
				await old.app.basesBuilt;
				await writeFile(join(dir, "go"), "");
				await waitFor(async () => expect(await readFile(join(dir, "result"), "utf8")).toBe("lazy"));
			} finally {
				if (fd >= 0) closeSync(fd);
				await next.app.close(context);
			}
		},
	);

	it.skipIf(process.platform !== "linux")(
		"an aborted Apply waiting for the start's recording of the bases (the initial build) stops there; the build goes on (Sol; round 2, must 2)",
		async () => {
			const dir = await tempDir();
			execFileSync("mkfifo", [join(dir, "held.ts")]);
			await writeFile(join(dir, "main.ts"), 'import "./held.ts";\nglobalThis.started = true;\n');
			const { app, port } = await testApp({
				unbuilt: true,
				kinds: { server: { platform: "node" }, web: { platform: "browser" } },
				web: { entry: join(dir, "main.ts"), page: () => "<p>page</p>", public: true },
			});
			try {
				const controller = new AbortController();
				const applied = app.applyChanges(withAbortSignal(controller.signal, context));
				expect(await pending(applied)).toBe(true);
				controller.abort(new Error("cancel Apply"));
				expect(await rejection(applied)).toMatchObject({ message: "cancel Apply" });
				const fed = feed(join(dir, "held.ts"), "export {};");
				try {
					expect((await send(port, "GET", "/")).status).toBe(200);
					await app.baseWatched;
				} finally {
					fed.stop();
				}
			} finally {
				await app.close(context);
			}
		},
	);

	it("reports a base that fails after the listen and runs on: the page answers 503, the kind's workers fail their start", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "main.ts"), "export const broken = ;\n");
		await writeFile(join(dir, "worker.ts"), "export const broken = ;\n");
		const worker = { kind: Project, entry: join(dir, "worker.ts"), start: () => null, authorize: () => true };
		const page = () => "<p>page</p>";
		const { app, port, errors } = await testApp({
			kinds: { server: { platform: "node" }, worker: { platform: "node" }, web: { platform: "browser" } },
			web: { entry: join(dir, "main.ts"), page, public: true },
			workers: [worker],
		});
		try {
			const reported = errors as { kind: string; base?: string; error?: Error }[];
			expect(reported.map(({ kind, base }) => `${kind} ${base}`).sort()).toEqual([
				"base_build project",
				"base_build web",
			]);
			expect(reported.every(({ error }) => /Unexpected ";"/.test(String(error?.message)))).toBe(true);
			expect(app.web).toEqual({ base: undefined });
			expect((await send(port, "GET", "/")).status).toBe(503);
			expect((await send(port, "GET", "/_chord/web/base")).status).toBe(503);
			expect((await send(port, "GET", "/_chord/owner")).status).toBe(200);
			const notes = app.host.hold(Notes, { id: "p1" }, context);
			await waitFor(() => expect(notes.state.value.kind).toBe("failed"));
			expect(notes.state.value).toMatchObject({ cause: { error: { message: "worker failed to start" } } });
			notes.release();
		} finally {
			await app.close(context);
		}
	});
});

describe('restart needed (decision "A base change answers restart needed")', () => {
	it("answers the base files changed since the start from applyChanges: an edit of a file the page's base read, nothing rebuilt", async () => {
		const dir = realpathSync(await tempDir());
		await writeFile(join(dir, "main.ts"), 'import { v } from "./dep.ts";\nglobalThis.v = v;\n');
		await writeFile(join(dir, "dep.ts"), "export const v = 1;\n");
		const { app } = await testApp({
			kinds: { server: { platform: "node" }, web: { platform: "browser" } },
			web: { entry: join(dir, "main.ts"), page: () => "<p/>", public: true },
		});
		try {
			await app.baseWatched;
			const base = app.web!.base;
			expect((await app.applyChanges(context)).restartNeeded).toEqual([]);
			await writeFile(join(dir, "dep.ts"), "export const v = 2;\n");
			await waitFor(() => expect(app.plugins.state.value.base).toEqual([join(dir, "dep.ts")]));
			const result = await app.applyChanges(context);
			expect(result.restartNeeded).toEqual([join(dir, "dep.ts")]);
			expect(result.steps.map(({ name, hosts }) => `${name} ${hosts.map(({ kind }) => kind).join(",")}`)).toEqual([
				"server reloaded",
				"web reloaded",
			]);
			// The page keeps the base it started with: a restart builds the new one.
			expect(app.web!.base).toBe(base);
		} finally {
			await app.close(context);
		}
	});

	it("answers a base file saved with no event-loop turn before the apply (Astra, round 2, must 1)", async () => {
		const dir = realpathSync(await tempDir());
		const file = join(dir, "server.ts");
		await writeFile(file, "v1");
		const { app } = await testApp({ base: [file] });
		// Its event marks nothing (as when it is not delivered yet): the apply's own sweep answers.
		const mark = vi.spyOn(PluginWatcher.prototype, "mark").mockImplementation(() => {});
		try {
			await app.baseWatched;
			writeFileSync(file, "v2");
			expect((await app.applyChanges(context)).restartNeeded).toEqual([file]);
		} finally {
			mark.mockRestore();
			await app.close(context);
		}
	});

	it.skipIf(process.platform !== "linux")(
		"answers no apply before the start recorded its own code: an apply during the scan waits for it (Astra, round 2, must 2)",
		async () => {
			const dir = realpathSync(await tempDir());
			const helper = join(dir, "helper.mjs");
			const pipe = join(dir, "held.mjs");
			await writeFile(helper, "export const v = 1;");
			execFileSync("mkfifo", [pipe]);
			const stdout = await runStart(
				dir,
				[
					'import { v } from "./helper.mjs";',
					// Only the scan reads it (Node never runs the import): the scan waits on the pipe.
					'if (process.env.CHORD_TEST_NEVER === "yes") await import("./held.mjs");',
					`const fd = openSync(${JSON.stringify(pipe)}, "r+");`,
				],
				[
					`const holders = () => readdirSync("/proc").filter((pid) => /^\\d+$/.test(pid) && Number(pid) !== process.pid).some((pid) => { try { return readdirSync("/proc/" + pid + "/fd").some((each) => { try { return readlinkSync("/proc/" + pid + "/fd/" + each) === ${JSON.stringify(pipe)}; } catch { return false; } }); } catch { return false; } });`,
					"while (!holders()) await new Promise((resolve) => setTimeout(resolve, 10));",
					`await writeFile(${JSON.stringify(helper)}, "export const v = 2;");`,
					`const applies = Promise.all([started.applyChanges(context), started.applyChanges(context)]).then((all) => all.map(({ restartNeeded }) => restartNeeded.includes(${JSON.stringify(helper)})));`,
					'const early = await Promise.race([applies, new Promise((resolve) => setTimeout(() => resolve("waiting"), 300))]);',
					// The scan gets the file (the pipe replaced by a regular file for the watcher's later reads).
					`unlinkSync(${JSON.stringify(pipe)}); await writeFile(${JSON.stringify(pipe)}, "export {};"); writeSync(fd, "export {};"); closeSync(fd);`,
					'console.log("loaded", v, "early", early, "answers", (await applies).join(" "));',
				],
			);
			expect(stdout).toEqual(["loaded 1 early waiting answers true true"]);
		},
	);

	it.skipIf(process.platform !== "linux")(
		"settles an apply at the close with no read left open, though a base file became a pipe (Astra, round 2, must 3)",
		async () => {
			const dir = realpathSync(await tempDir());
			const file = join(dir, "server.ts");
			await writeFile(file, "initial");
			const { app } = await testApp({ base: [file] });
			await app.baseWatched;
			const held = holdPipe(join(dir, "held.pipe"));
			await rename(join(dir, "held.pipe"), file);
			const opened = () =>
				readdirSync("/proc/self/fd").filter((fd) => {
					try {
						return readlinkSync(`/proc/self/fd/${fd}`) === file;
					} catch {
						return false;
					}
				}).length;
			try {
				const applied = app.applyChanges(context).then(
					() => "settled",
					() => "settled",
				);
				await app.close(context);
				expect(
					await Promise.race([applied, new Promise((resolve) => setTimeout(() => resolve("pending"), 400))]),
				).toBe("settled");
				// Only the test's own end of the pipe stays: the watcher never keeps it open for a read that waits.
				await waitFor(() => expect(opened()).toBe(1));
			} finally {
				held.close();
				await app.close(context);
			}
		},
	);

	it("keeps a base that did not build restart needed, also once its file is fixed (round 1, must 14)", async () => {
		const dir = realpathSync(await tempDir());
		await writeFile(join(dir, "main.ts"), "export const broken = ;\n");
		const { app } = await testApp({
			kinds: { server: { platform: "node" }, web: { platform: "browser" } },
			web: { entry: join(dir, "main.ts"), page: () => "<p/>", public: true },
		});
		try {
			await app.baseWatched;
			expect(app.plugins.state.value.base).toEqual([join(dir, "main.ts")]);
			await writeFile(join(dir, "main.ts"), "export const fixed = 1;\n");
			// No wait for the watcher: the apply's own sweep compares the file before answering (as the Astra
			// must-1 test proves), so a clearing regression would show here deterministically.
			const result = await app.applyChanges(context);
			expect(result.restartNeeded).toEqual([join(dir, "main.ts")]);
			expect(app.plugins.state.value.base).toEqual([join(dir, "main.ts")]);
		} finally {
			await app.close(context);
		}
	});
});

describe("the kit's close and its surfaces (round 1, must 5)", () => {
	it.skipIf(process.platform !== "linux")(
		"kills a page build a request waits on before draining that request",
		async () => {
			const dir = await tempDir();
			await writeFile(join(dir, "main.ts"), 'import "./held.ts";\n');
			const held = holdPipe(join(dir, "held.ts"));
			const { app, port } = await testApp({
				unbuilt: true,
				kinds: { server: { platform: "node" }, web: { platform: "browser" } },
				web: { entry: join(dir, "main.ts"), page: () => "<p/>", public: true },
			});
			const request = new AbortController();
			const asking = fetch(`http://127.0.0.1:${port}/_chord/web/base`, { signal: request.signal }).catch(
				() => undefined,
			);
			try {
				await untilHeld(join(dir, "held.ts"));
				const closing = app.close(context);
				const prompt = await Promise.race([
					closing.then(() => true),
					new Promise((resolve) => setTimeout(() => resolve(false), 1500)),
				]);
				expect(prompt).toBe(true);
				expect(readerHolds(join(dir, "held.ts"))).toBe(false);
			} finally {
				request.abort();
				held.close();
				await app.close(context);
				await asking;
			}
		},
	);
});
