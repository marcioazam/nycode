// Tests of file responses (slice 10 §2): the type by extension (no active types), a `root` refusing a file whose real
// path lies outside it, and the file handle opened by the first read and closed when the request's scope seals, on
// every path (a full read, `HEAD`, a 416, a wrap replacing the response, a disconnect).

import { readdirSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "../../../../src/context/index.ts";
import type { Ctx } from "../../../../src/host/index.ts";
import { fileResponse, HttpFailure } from "../../../../src/node/http/index.ts";
import { ResponseFailure } from "../../../../src/node/http/response/response.ts";
import { contributing, send, served } from "../support.ts";

function readCtx(signal: AbortSignal): Ctx {
	const base = withAbortSignal(signal, context);
	const ctx: Ctx = {
		...base,
		abortSignal: base.abortSignal,
		principal: undefined,
		incarnation: "test",
		get: async () => {
			throw new Error("unused in fileResponse.read test");
		},
		trace: async (_name, _attrs, fn) => fn(ctx),
	};
	return ctx;
}

const dirs: string[] = [];

afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A file of `size` bytes named `name` in a fresh directory. */
async function file(name: string, size: number): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "chord-http-"));
	dirs.push(dir);
	const path = join(dir, name);
	await writeFile(path, Buffer.alloc(size, 97));
	return path;
}

/** How many descriptors of this process are open on `path` (Linux). */
function opened(path: string): number {
	let count = 0;
	for (const fd of readdirSync("/proc/self/fd")) {
		try {
			if (readlinkSync(`/proc/self/fd/${fd}`) === path) count++;
		} catch {
			// Closed meanwhile.
		}
	}
	return count;
}

/** `opened(path)` once the server side has finished: the client can hold the last byte before the request's scope
 * seals and closes the handle, so under load an immediate read raced it (seen at 1 under `./test.sh`). Waits at most 2 s. */
async function openedAfterSeal(path: string): Promise<number> {
	const deadline = Date.now() + 2000;
	while (opened(path) > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
	return opened(path);
}

describe("fileResponse", () => {
	// Fable's recheck N1: a missing file was a reported 500, one report per request from anyone.
	it("answers a missing file 404 (HttpFailure), with or without root", async () => {
		const dir = join(await file("a.txt", 1), "..");
		for (const options of [{}, { root: dir }]) {
			for (const name of ["missing.txt", "a.txt/below"]) {
				const refused = await fileResponse(join(dir, name), options).catch((error: unknown) => error);
				expect(refused).toBeInstanceOf(HttpFailure);
				expect((refused as HttpFailure).status).toBe(404);
			}
		}
	});

	// Fable's security audit M1: a symbolic link inside a served directory reached any file.
	it("with a root, refuses a file whose real path lies outside it (403); serves one inside", async () => {
		const secret = await file("secret.txt", 3);
		const root = join(secret, "..", "pub");
		await mkdir(root);
		await writeFile(join(root, "a.txt"), "a");
		await symlink(secret, join(root, "link.txt"));
		await expect(fileResponse(join(root, "a.txt"), { root })).resolves.toMatchObject({ size: 1 });
		for (const name of ["link.txt", "../secret.txt"]) {
			const refused = await fileResponse(join(root, name), { root }).catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(HttpFailure);
			expect((refused as HttpFailure).status).toBe(403);
		}
		await expect(fileResponse(join(root, "link.txt"))).resolves.toMatchObject({ size: 3 });
	});

	it("refuses a leaf or intermediate directory swapped to an outside symlink before read (s04-001)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-http-race-"));
		dirs.push(dir);
		const root = join(dir, "pub");
		const sub = join(root, "sub");
		const outside = join(dir, "outside");
		await mkdir(sub, { recursive: true });
		await mkdir(outside, { recursive: true });
		const target = join(root, "a.txt");
		const nested = join(sub, "b.txt");
		const outsideFile = join(outside, "b.txt");
		await writeFile(target, "inside");
		await writeFile(nested, "inside");
		await writeFile(outsideFile, "OUTSID");
		await symlink(target, join(root, "alias.txt"));

		// Positive control: an internal symlink inside root still reads inside bytes.
		const okController = new AbortController();
		const okResponse = await fileResponse(join(root, "alias.txt"), { root });
		expect(okResponse.kind).toBe("bytes");
		if (okResponse.kind === "bytes") {
			const bytes = await okResponse.read(0, 6, readCtx(okController.signal));
			expect(Buffer.from(bytes).toString("utf8")).toBe("inside");
		}
		okController.abort();

		// Case 1: leaf replaced by a symlink to an outside file between fileResponse() and read().
		const leafResponse = await fileResponse(target, { root });
		await unlink(target);
		await symlink(outsideFile, target);
		const leafController = new AbortController();
		expect(leafResponse.kind).toBe("bytes");
		if (leafResponse.kind === "bytes") {
			const refused = await leafResponse.read(0, 6, readCtx(leafController.signal)).catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(HttpFailure);
			expect((refused as HttpFailure).status).toBe(403);
		}
		leafController.abort();

		// Case 2: intermediate directory replaced by a symlink to an outside directory before read().
		const dirResponse = await fileResponse(nested, { root });
		await rename(sub, join(root, "sub-real"));
		await symlink(outside, sub);
		const dirController = new AbortController();
		expect(dirResponse.kind).toBe("bytes");
		if (dirResponse.kind === "bytes") {
			const refused = await dirResponse.read(0, 6, readCtx(dirController.signal)).catch((error: unknown) => error);
			expect(refused).toBeInstanceOf(HttpFailure);
			expect((refused as HttpFailure).status).toBe(403);
		}
		dirController.abort();
	});

	it("never exposes outside bytes under concurrent intermediate-directory swaps (s04-001)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-http-race-loop-"));
		dirs.push(dir);
		const root = join(dir, "pub");
		const realSub = join(root, "real-sub");
		const outside = join(dir, "outside");
		const slot = join(root, "sub");
		const candidate = join(slot, "data.txt");
		await mkdir(realSub, { recursive: true });
		await mkdir(outside, { recursive: true });
		await writeFile(join(realSub, "data.txt"), "inside");
		await writeFile(join(outside, "data.txt"), "OUTSID");
		await symlink(realSub, slot);

		let running = true;
		const swapper = (async () => {
			let toOutside = true;
			while (running) {
				const staging = join(root, `.swap-${toOutside ? "out" : "in"}`);
				await rm(staging, { force: true });
				await symlink(toOutside ? outside : realSub, staging);
				await rename(staging, slot);
				toOutside = !toOutside;
			}
		})();

		try {
			const reads = Array.from({ length: 40 }, async () => {
				const controller = new AbortController();
				try {
					const response = await fileResponse(candidate, { root });
					if (response.kind !== "bytes") return;
					const bytes = await response.read(0, 6, readCtx(controller.signal));
					expect(Buffer.from(bytes).toString("utf8")).toBe("inside");
				} catch (error) {
					if (!(error instanceof HttpFailure) || (error.status !== 403 && error.status !== 404)) {
						throw error;
					}
				} finally {
					controller.abort();
				}
			});
			await Promise.all(reads);
		} finally {
			running = false;
			await swapper;
		}
	});

	it("fails loud on first read when the file is resized or replaced after stat (S04F-TOCTOU)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "chord-http-toctou-"));
		dirs.push(dir);
		const plain = join(dir, "plain.txt");
		const replaced = join(dir, "replaced.txt");
		const confined = join(dir, "confined.txt");
		await writeFile(plain, "inside");
		await writeFile(replaced, "inside");
		await writeFile(confined, "inside");

		// Unconfined in-place resize (grew larger so read(0, 6) would silently truncate without fstat verification).
		const resizedResponse = await fileResponse(plain);
		await writeFile(plain, "longer-content");
		const c1 = new AbortController();
		expect(resizedResponse.kind).toBe("bytes");
		if (resizedResponse.kind === "bytes") {
			await expect(resizedResponse.read(0, 6, readCtx(c1.signal))).rejects.toBeInstanceOf(ResponseFailure);
		}
		c1.abort();

		// Unconfined atomic replacement with same-size different inode.
		const replacedResponse = await fileResponse(replaced);
		const staging = join(dir, "staging.txt");
		await writeFile(staging, "OTHER!");
		await rename(staging, replaced);
		const c2 = new AbortController();
		expect(replacedResponse.kind).toBe("bytes");
		if (replacedResponse.kind === "bytes") {
			await expect(replacedResponse.read(0, 6, readCtx(c2.signal))).rejects.toBeInstanceOf(ResponseFailure);
		}
		c2.abort();

		// Confined in-place resize (same dev/ino inside root, different size).
		const confinedResponse = await fileResponse(confined, { root: dir });
		await writeFile(confined, "longer-content");
		const c3 = new AbortController();
		expect(confinedResponse.kind).toBe("bytes");
		if (confinedResponse.kind === "bytes") {
			await expect(confinedResponse.read(0, 6, readCtx(c3.signal))).rejects.toBeInstanceOf(ResponseFailure);
		}
		c3.abort();
	});

	it("types by extension: text, images, audio, video; never HTML or SVG unless named", async () => {
		const types = await Promise.all(
			["a.txt", "a.png", "a.mp3", "a.webm", "a.html", "a.svg", "a.bin"].map(async (name) => {
				const response = await fileResponse(await file(name, 1));
				return response.kind === "bytes" ? response.mime : response.kind;
			}),
		);
		expect(types).toEqual([
			"text/plain; charset=utf-8",
			"image/png",
			"audio/mpeg",
			"video/webm",
			"application/octet-stream",
			"application/octet-stream",
			"application/octet-stream",
		]);
		expect(await fileResponse(await file("b.svg", 1), { mime: "image/svg+xml" })).toMatchObject({
			mime: "image/svg+xml",
		});
		await expect(fileResponse(join(tmpdir(), "chord-http-missing"))).rejects.toThrow();
	});

	it.skipIf(process.platform !== "linux")(
		"closes its handle on every path; opens none when nothing is written",
		async () => {
			const path = await file("big.bin", 50 * 1024 * 1024);
			const server = await served({
				"@app/a": contributing({
					routes: {
						"GET /f": {
							public: true,
							handler: async () => fileResponse(path, { ranges: true, download: "big.bin" }),
						},
						"GET /wrapped": { public: true, handler: async () => fileResponse(path) },
					},
					wraps: [
						{
							name: "replace",
							phase: "transform",
							route: "GET /wrapped",
							wrap: async () => ({ kind: "error", status: 403 }),
						},
					],
				}),
			});
			const { port } = server;
			const full = await send(port, "GET", "/f");
			expect([full.status, full.body.length, await openedAfterSeal(path)]).toEqual([200, 50 * 1024 * 1024, 0]);
			expect([(await send(port, "HEAD", "/f")).status, await openedAfterSeal(path)]).toEqual([200, 0]);
			const past = await send(port, "GET", "/f", { headers: { range: "bytes=999999999-" } });
			expect([past.status, await openedAfterSeal(path)]).toEqual([416, 0]);
			expect([(await send(port, "GET", "/wrapped")).status, await openedAfterSeal(path)]).toEqual([403, 0]);
			await new Promise<void>((resolve) => {
				const request = httpRequest({ host: "127.0.0.1", port, path: "/f", agent: false }, (response) => {
					response.once("data", () => {
						expect(opened(path)).toBe(1);
						request.destroy();
						resolve();
					});
				});
				request.end();
			});
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(opened(path)).toBe(0);
			await server.close();
		},
	);
});
