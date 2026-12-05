// File responses (slice 10 §2; decision "Slice 10 fix round, three small points" (1)): a file as a `bytes` response.
// `fileResponse` stats the file at once (with a `root`, it resolves the path, opens it without following a final link,
// verifies the open descriptor lies inside `root`, and records its identity before closing it); the file handle is
// opened by the first `read` (re-verifying the descriptor, pinned identity, and size via `fstat`) and closed when the
// request's scope seals (its signal aborts), so a response nobody writes (`HEAD`, a 416, a disconnect, a wrap that
// replaced it) opens nothing and leaks nothing.

import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open, readlink, realpath, stat } from "node:fs/promises";
import { basename, extname, sep } from "node:path";
import type { Context } from "../../../context/index.ts";
import { HttpFailure } from "../request/request.ts";
import { type HttpResponse, ResponseFailure } from "./response.ts";

/** What `fileResponse` takes besides the path. */
export type FileResponseOptions = {
	/** Saved under this name. */
	readonly download?: string;
	/** Shown in the browser instead of saved (an image, a video), with a `sandbox` CSP. */
	readonly inline?: true;
	/**
	 * The directory the file must lie in once its symbolic links are resolved: one outside it (a link out) is refused
	 * 403. Without it the path is trusted (a plugin's own file).
	 */
	readonly root?: string;
	/** Whether a single range is answered 206 (audio and video seek with it). */
	readonly ranges?: boolean;
	/** The type; by default from the extension (text, images, audio, video), else `application/octet-stream`. */
	readonly mime?: string;
};

/**
 * The file at `path` as a `bytes` response; `HttpFailure` 404 for a missing one (anyone may ask for one: no failure
 * of the route, Fable's recheck N1), 403 for one outside `root`; throws what else `stat` or `open` throws.
 */
export async function fileResponse(given: string, options: FileResponseOptions = {}): Promise<HttpResponse> {
	let pinned: Pinned;
	try {
		if (options.root === undefined) {
			const info = await stat(given);
			pinned = { path: given, dev: info.dev, ino: info.ino, size: info.size };
		} else {
			pinned = await probeInside(given, options.root);
		}
	} catch (error) {
		const code = errnoCode(error);
		if (code === "ENOENT" || code === "ENOTDIR") throw new HttpFailure(404, "no such file");
		throw error;
	}
	let handle: Promise<FileHandle> | undefined;
	const read = async (offset: number, length: number, context: Context): Promise<Uint8Array> => {
		handle ??= opened(pinned, context);
		const file = await handle;
		// Only the bytes read are handed out.
		const buffer = Buffer.allocUnsafe(length);
		const { bytesRead } = await file.read(buffer, 0, length, offset);
		return buffer.subarray(0, bytesRead);
	};
	return {
		kind: "bytes",
		mime: options.mime ?? mimeOf(pinned.path),
		size: pinned.size,
		read,
		...(options.download === undefined ? {} : { download: options.download }),
		...(options.inline === undefined ? {} : { inline: options.inline }),
		...(options.ranges === undefined ? {} : { ranges: options.ranges }),
	};
}

/** Location, identity and size pinned by `fileResponse` at stat time; `base` is set for a `root`-confined file. */
type Pinned = {
	readonly base?: string;
	readonly path: string;
	readonly dev: number;
	readonly ino: number;
	readonly size: number;
};

/**
 * Resolves `path` against `root`, opens it without following a final link, verifies the open descriptor lies inside
 * `root`, closes it immediately so unopened responses leak nothing, and returns the pinned confinement metadata.
 */
async function probeInside(path: string, root: string): Promise<Pinned> {
	const [real, base] = await Promise.all([realpath(path), realpath(root)]);
	if (!isInside(real, base)) throw new HttpFailure(403, "the file lies outside its root");
	const { file, info } = await openVerified(real, base);
	await file.close();
	return { base, path: real, dev: info.dev, ino: info.ino, size: info.size };
}

/**
 * Opens `path` with `O_NOFOLLOW`, verifies the open descriptor still lies inside `base` (and matches `pinned` when
 * reopening on `read`), and closes the handle before throwing on any refusal.
 */
async function openVerified(
	path: string,
	base: string,
	pinned?: Pinned,
): Promise<{ readonly file: FileHandle; readonly info: Stats }> {
	const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
	let file: FileHandle;
	try {
		file = await open(path, flags);
	} catch (error) {
		const code = errnoCode(error);
		if (code === "ELOOP" || code === "EMLINK") throw new HttpFailure(403, "the file lies outside its root");
		if (code === "ENOENT" || code === "ENOTDIR") throw new HttpFailure(404, "no such file");
		throw error;
	}
	try {
		const info = await file.stat();
		if (pinned !== undefined && (info.dev !== pinned.dev || info.ino !== pinned.ino)) {
			throw new HttpFailure(403, "the file lies outside its root");
		}
		await verifyDescriptor(file, path, base, info);
		if (pinned !== undefined && info.size !== pinned.size) {
			throw new ResponseFailure(`fileResponse(${basename(path)}): file changed after stat`);
		}
		return { file, info };
	} catch (error) {
		await file.close().catch(() => {});
		throw error;
	}
}

/**
 * Confirms the already-open `file` resolves inside `base`, defending against an intermediate directory swapped to a
 * symlink before `open`. On Linux, `/proc/self/fd/<fd>` reads the kernel's opened path directly; elsewhere, re-resolves
 * `path` and checks that the resolved non-symlink target still has the same `(dev, ino)` as `info`.
 */
async function verifyDescriptor(file: FileHandle, path: string, base: string, info: Stats): Promise<void> {
	if (process.platform === "linux") {
		try {
			const actual = await readlink(`/proc/self/fd/${file.fd}`);
			if (!isInside(actual, base)) throw new HttpFailure(403, "the file lies outside its root");
			return;
		} catch (error) {
			if (error instanceof HttpFailure) throw error;
			const code = errnoCode(error);
			if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM") throw error;
		}
	}
	let after: string;
	let afterInfo: Stats;
	try {
		after = await realpath(path);
		if (!isInside(after, base)) throw new HttpFailure(403, "the file lies outside its root");
		afterInfo = await lstat(after);
	} catch (error) {
		if (error instanceof HttpFailure) throw error;
		throw new HttpFailure(403, "the file lies outside its root");
	}
	if (afterInfo.isSymbolicLink() || afterInfo.dev !== info.dev || afterInfo.ino !== info.ino) {
		throw new HttpFailure(403, "the file lies outside its root");
	}
}

/** Whether `path` equals `base` or lies strictly beneath it. */
function isInside(path: string, base: string): boolean {
	return path === base || path.startsWith(base.endsWith(sep) ? base : base + sep);
}

/** Opens `pinned.path`, closed when `context` (the request's scope) aborts; at once when it aborted already. */
async function opened(pinned: Pinned, context: Context): Promise<FileHandle> {
	const signal = context.abortSignal;
	if (signal === undefined) throw new Error(`fileResponse(${basename(pinned.path)}): read outside a request's scope`);
	const file =
		pinned.base === undefined
			? await openUnconfined(pinned)
			: (await openVerified(pinned.path, pinned.base, pinned)).file;
	const close = (): void => void file.close().catch(() => {});
	if (signal.aborted) close();
	else signal.addEventListener("abort", close, { once: true });
	return file;
}

/** Opens an unconfined file and verifies via `fstat` that it still matches the identity and size announced at stat time. */
async function openUnconfined(pinned: Pinned): Promise<FileHandle> {
	const file = await open(pinned.path, "r");
	try {
		const info = await file.stat();
		if (info.dev !== pinned.dev || info.ino !== pinned.ino || info.size !== pinned.size) {
			throw new ResponseFailure(`fileResponse(${basename(pinned.path)}): file changed after stat`);
		}
		return file;
	} catch (error) {
		await file.close().catch(() => {});
		throw error;
	}
}

/** Extracts the Node errno code from an unknown thrown value. */
function errnoCode(error: unknown): string | undefined {
	return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

const MIME: Readonly<Record<string, string>> = {
	".txt": "text/plain; charset=utf-8",
	".log": "text/plain; charset=utf-8",
	".md": "text/markdown; charset=utf-8",
	".csv": "text/csv; charset=utf-8",
	".json": "application/json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".mp3": "audio/mpeg",
	".m4a": "audio/mp4",
	".ogg": "audio/ogg",
	".opus": "audio/ogg",
	".wav": "audio/wav",
	".flac": "audio/flac",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mov": "video/quicktime",
};

/**
 * The type of `path` by its extension: text, images, audio and video only. Active types (HTML, SVG) never come from
 * here: a route serving one names it (`mime`).
 */
function mimeOf(path: string): string {
	return MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
}
