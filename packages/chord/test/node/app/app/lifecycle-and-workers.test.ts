// Starting and closing, workers, installed built-in roots and applying changes sequentially.

import { chmod, mkdir, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context } from "../../../../src/context/index.ts";
import { hostKind, remote, str, unknown } from "../../../../src/contracts/index.ts";
import { AppInfo, type AppOptions } from "../../../../src/node/app/index.ts";
import { changesOf, flushed, rejection } from "../../../support/observation.ts";
import { waitFor } from "../../../waiting/wait-for.ts";
import { send } from "../../http/support.ts";
import { writePlugin } from "../../plugins/support.ts";
import {
	ECHO_SERVER,
	NOTES_PLUGIN,
	Notes,
	Project,
	startTestApp,
	tempDir,
	testApp,
	type UserPrincipal,
	userOwnerApp,
	WORKER_ENTRY,
} from "../support.ts";
import { ada, Echo } from "./app-test-support.ts";

describe("starting and closing", () => {
	it("lays out the data directory, serves AppInfo and the server's plugins, and closes everything", async () => {
		const { app, dataDir, port } = await testApp({ plugins: { echo: { "server.ts": ECHO_SERVER } } });
		expect((await readdir(dataDir)).sort()).toEqual(["cache", "logs", "owner-token", "plugins", "server", "workers"]);
		expect((await readdir(join(dataDir, "server"))).filter((name) => !name.startsWith("."))).toEqual(
			expect.arrayContaining(["cookie-secret", "store.sqlite"]),
		);
		const info = await app.host.get(AppInfo, {}, context);
		expect([info.dataDir.value, info.name.value, info.version.value, info.owner.value]).toEqual([
			dataDir,
			"chord-test",
			"v1",
			{ kind: "owner" },
		]);
		expect((await app.host.get(Echo, {}, context)).text.value).toBe("echo");
		expect(app.ownerLink()).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/_chord/owner#[A-Za-z0-9_-]{43}$`));
		expect(app.workers.size).toBe(0);
		await app.close(context);
		// HTTP closed first: the port answers nothing any more; a second close is the same close.
		await expect(send(port, "GET", "/")).rejects.toThrow();
		await app.close(context);
	});

	it("refuses a second server on the same data directory while the first runs", async () => {
		const first = await testApp();
		const second = await rejection(testApp({ dataDir: first.dataDir, root: first.root }));
		expect(String(second)).toContain(`another server runs on ${first.dataDir}`);
		await first.app.close(context);
		const third = await testApp({ dataDir: first.dataDir, root: first.root });
		await third.app.close(context);
	});

	it("refuses a second server on the same data directory through a symbolic link (review L3)", async () => {
		const first = await testApp();
		const link = join(await tempDir(), "link");
		await symlink(first.dataDir, link);
		expect(String(await rejection(testApp({ dataDir: link, root: first.root })))).toContain("another server runs on");
		await first.app.close(context);
	});

	it("makes the data directory private at every start, also when it existed looser (review M3)", async () => {
		const dataDir = join(await tempDir(), "data");
		await mkdir(join(dataDir, "server"), { recursive: true, mode: 0o775 });
		await chmod(dataDir, 0o755);
		await chmod(join(dataDir, "server"), 0o775);
		const { app } = await testApp({ dataDir });
		const mode = async (path: string) => (await stat(join(dataDir, path))).mode & 0o777;
		const paths = [
			".",
			"server",
			"workers",
			"plugins",
			"logs",
			"cache",
			"cache/workers",
			"cache/node",
			"server/store.sqlite",
			"server/cookie-secret",
			"owner-token",
		];
		expect(await Promise.all(paths.map(mode))).toEqual([
			0o700, 0o700, 0o700, 0o700, 0o700, 0o700, 0o700, 0o700, 0o600, 0o600, 0o600,
		]);
		await app.close(context);
		await chmod(join(dataDir, "server", "store.sqlite"), 0o644);
		await chmod(join(dataDir, "owner-token"), 0o644);
		const again = await testApp({ dataDir });
		expect([await mode("server/store.sqlite"), await mode("owner-token")]).toEqual([0o600, 0o600]);
		await again.app.close(context);
	});

	it("refuses a data directory the kit must not tighten: home, root, another user's, also through a link (recheck N4)", async () => {
		const homeMode = (await stat(homedir())).mode & 0o777;
		expect(String(await rejection(testApp({ dataDir: homedir() })))).toContain("is the home directory");
		expect(String(await rejection(testApp({ dataDir: "/" })))).toContain("is a file system's root");
		const link = join(await tempDir(), "home-link");
		await symlink(homedir(), link);
		expect(String(await rejection(testApp({ dataDir: link })))).toContain("is the home directory");
		expect((await stat(homedir())).mode & 0o777).toBe(homeMode);
		if (process.getuid?.() !== 0) {
			// `/tmp`'s owner is root.
			expect(String(await rejection(testApp({ dataDir: "/tmp" })))).toContain("belongs to another user");
		}
	});

	it("names the address listened on in the owner link (review L4)", async () => {
		const { app } = await testApp({ listen: { host: "::1", port: 0 } });
		expect(app.ownerLink()).toMatch(/^http:\/\/\[::1\]:\d+\/_chord\/owner#/);
		await app.close(context);
	});

	it("rejects when a plugin of the app's root fails, with everything closed", async () => {
		const base = await tempDir();
		const root = join(base, "plugins");
		await writePlugin(root, "broken", "@test/broken", { "server.ts": "export default {" });
		const dataDir = join(base, "data");
		const error = await rejection(testApp({ root, dataDir }));
		expect(error).toMatchObject({ name: "PluginError" });
		expect(String(error)).toContain('"@test/broken"');
		// Closed: the data directory's lock is free again (a second start fails only on the same plugin).
		expect(await rejection(testApp({ root, dataDir }))).toMatchObject({ name: "PluginError" });
	});

	it("starts without worker kinds and without `principal.worker`; worker kinds need it (a type error)", async () => {
		const { app } = await startTestApp<UserPrincipal>({ server: { kind: "server" }, owner: ada }, {});
		expect(app.workers.size).toBe(0);
		await app.close(context);
		// Type-checked only: the `@ts-expect-error` below is the test.
		const worker = { kind: Project, entry: WORKER_ENTRY, start: () => null, authorize: () => true };
		const principal: { server: UserPrincipal; owner: UserPrincipal } = { server: { kind: "server" }, owner: ada };
		void ((options: AppOptions<UserPrincipal>) => {
			// @ts-expect-error worker kinds without `principal.worker`
			const refused: AppOptions<UserPrincipal> = { ...options, principal, workers: [worker] };
			return refused;
		});
	});

	it("refuses an owner that is not strict JSON or is the server's principal, before it opens anything", async () => {
		const notJson = await rejection(userOwnerApp({ kind: "user", id: "u1", name: undefined }));
		expect(String(notJson)).toContain("principal.owner must be strict JSON");
		const server = await rejection(userOwnerApp({ kind: "server" }));
		expect(String(server)).toContain("principal.owner must not be the server's principal");
	});
});

describe("workers", () => {
	it("starts a worker per address with the kit's start data and its own directory; two kinds side by side", async () => {
		const Team = hostKind("team", { id: str() });
		const Members = remote("test.members", {
			version: 1,
			params: { id: str() },
			hostAddress: ({ id }) => Team({ id }),
			state: { start: unknown() },
		});
		const team = [
			'import { defineFacet, hostKind, remote, str, unknown, WorkerInfo } from "@test/app/v1";',
			'const Team = hostKind("team", { id: str() });',
			'const Members = remote("test.members", { version: 1, params: { id: str() }, hostAddress: ({ id }) => Team({ id }), state: { start: unknown() } });',
			"export default defineFacet((host) => host.serve(Members, (_params, _principal, self) => {",
			"\tconst info = self.get(WorkerInfo, {});",
			"\treturn { start: self.derive([info.start], ([value]) => value) };",
			"}));",
		].join("\n");
		const base = await tempDir();
		const root = join(base, "plugins");
		await writePlugin(root, "notes", "@test/notes", NOTES_PLUGIN);
		await writePlugin(root, "team", "@test/team", { "teamworker.ts": team });
		const { app, dataDir } = await testApp({
			root,
			withWorkers: true,
			kinds: { server: { platform: "node" }, worker: { platform: "node" }, teamworker: { platform: "node" } },
			workers: [
				{
					kind: Project,
					entry: WORKER_ENTRY,
					execArgv: ["--conditions=source", "--experimental-strip-types", "--no-warnings"],
					start: (address) => ({ project: address.key }),
					authorize: () => true,
				},
				{
					kind: Team,
					entry: WORKER_ENTRY,
					facet: "teamworker",
					execArgv: ["--conditions=source", "--experimental-strip-types", "--no-warnings"],
					start: (address) => ({ team: address.key }),
					authorize: () => true,
				},
			],
		});
		const notes = await app.host.get(Notes, { id: "p1" }, context);
		const members = await app.host.get(Members, { id: "t1" }, context);
		expect([notes.start.value, members.start.value]).toEqual([{ project: "project|p1" }, { team: "team|t1" }]);
		expect(await readdir(join(dataDir, "workers"))).toEqual(["project", "team"]);
		expect(await readdir(join(dataDir, "workers", "project"))).toEqual(["project%7Cp1"]);
		notes.release();
		members.release();
		await app.close(context);
	});

	it("applies changes: builds the dirty plugins and rolls them out to the server, then the workers", async () => {
		const { app, root } = await testApp({ plugins: { echo: { "server.ts": ECHO_SERVER } } });
		const echo = await app.host.get(Echo, {}, context);
		await writeFile(join(root, "echo", "server.ts"), ECHO_SERVER.replace('"echo"', '"changed"'));
		while (!app.plugins.state.value.dirty.includes("@test/echo"))
			await new Promise((resolve) => setTimeout(resolve, 10));
		const result = await app.applyChanges(context);
		expect(result.stopped).toBeUndefined();
		expect(result.steps.map(({ name }) => name)).toEqual(["server"]);
		// Restarted: the new attempt goes live once the old one ended.
		await flushed();
		expect(echo.text.value).toBe("changed");
		expect(app.plugins.state.value.dirty).toEqual([]);
		await app.close(context);
	});
});

describe("an installed built-in root (D26, D210)", () => {
	it("never builds an edit of a built-in root the app marks installed: it is listed once, never watched or read", async () => {
		const { app, root } = await testApp({ plugins: { echo: { "server.ts": ECHO_SERVER } }, rootInstalled: true });
		const echo = await app.host.get(Echo, {}, context);
		await writeFile(join(root, "echo", "server.ts"), ECHO_SERVER.replace('"echo"', '"changed"'));
		const result = await app.applyChanges(context);
		expect(result.stopped).toBeUndefined();
		await flushed();
		expect(echo.text.value).toBe("echo");
		expect(app.plugins.state.value).toMatchObject({ dirty: [], set: false });
		await app.close(context);
	});
});

describe("applying changes one after another", () => {
	it("starts a later applyChanges after the earlier one rolled out, so the newest build stays deployed", async () => {
		const { app, root } = await testApp({ plugins: { echo: { "server.ts": ECHO_SERVER } } });
		const echo = await app.host.get(Echo, {}, context);
		const component = app.plugins.component;
		const build = component.build.bind(component);
		const reload = component.reload.bind(component);
		const events: string[] = [];
		const built = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		// The first build read its files, then waits: unserialized, the second would build and roll out meanwhile.
		component.build = async (names, ctx) => {
			const n = events.filter((event) => event.startsWith("build")).length + 1;
			events.push(`build ${n}`);
			const result = await build(names, ctx);
			if (n === 1) {
				built.resolve();
				await gate.promise;
			}
			return result;
		};
		// The server's rollout step reloads its host through the component: a rollout reaching the server.
		component.reload = async (host, result, ctx) => {
			events.push("rollout");
			return reload(host, result, ctx);
		};
		const marks = changesOf(await app.plugins.state.watch(context));
		const edit = async (text: string): Promise<void> => {
			const seen = marks.length;
			await writeFile(join(root, "echo", "server.ts"), ECHO_SERVER.replace('"echo"', JSON.stringify(text)));
			await waitFor(() => expect(marks.length).toBeGreaterThan(seen));
		};
		try {
			await edit("v2");
			const first = app.applyChanges(context);
			await built.promise;
			await edit("v3");
			const second = app.applyChanges(context);
			await flushed();
			expect(events).toEqual(["build 1"]);
			gate.resolve();
			await first;
			await second;
			expect(events).toEqual(["build 1", "rollout", "build 2", "rollout"]);
			await flushed();
			expect(echo.text.value).toBe("v3");
		} finally {
			echo.release();
			await app.close(context);
		}
	});
});
