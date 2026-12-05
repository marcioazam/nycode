/**
 * Clicking an image in the transcript (@nycode/tui Image: tool result, screenshot, MCP) opens the
 * file in the system viewer. Defines Image.prototype.handleMouse; only a plain left click
 * (release without drag or modifiers) acts, everything else returns undefined so selection and
 * scrolling stay intact.
 * Opener override: NYCODE_IMAGE_OPENER (tests). Temp files live in os.tmpdir()/nycode-images-<uid>-<pid>
 * (mode 0700) and are removed on exit. Also paints the tool background behind the image (image-background.ts).
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Image, type TuiMouseEvent, type TuiMouseEventResult } from "@nycode/tui";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { ToolExecutionComponent } from "../../modes/interactive/components/tool-output/tool-execution.ts";
import { errorMessage } from "../_shared/util/values.ts";
import { instalarFundo } from "./image-background.ts";

const EXT = new Map<string, string>([
	["image/png", "png"],
	["image/jpeg", "jpg"],
	["image/jpg", "jpg"],
	["image/gif", "gif"],
	["image/webp", "webp"],
]);
type ImagemClicavel = { base64Data: string; mimeType: string };
export const MAX_BYTES = 50 * 1024 * 1024;
// One temp directory per process so another exiting session never deletes this session's files.
const dir = () => join(tmpdir(), `nycode-images-${process.getuid?.() ?? 0}-${process.pid}`);
let cleanup = false;

/** Writes the image (content-hashed filename) and returns its path; returns undefined on empty/invalid
 * base64, unknown MIME type, or oversized payload; throws if the temp directory/file is unsafe. */
export function writeTemp(base64: string, mime: string, d = dir()): string | undefined {
	const ext = typeof mime === "string" ? EXT.get(mime.toLowerCase()) : undefined;
	if (
		!ext ||
		typeof base64 !== "string" ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(base64.trim()) ||
		base64.length > MAX_BYTES * 1.4
	)
		return undefined;
	const bytes = Buffer.from(base64, "base64");
	if (bytes.length === 0 || bytes.length > MAX_BYTES) return undefined;
	mkdirSync(d, { recursive: true, mode: 0o700 });
	const uid = process.getuid?.() ?? 0;
	const sd = lstatSync(d); // /tmp is shared: require a real, user-owned 0700 directory (refuse rather than chmod)
	if (!sd.isDirectory() || sd.uid !== uid || (sd.mode & 0o777) !== 0o700)
		throw new Error(`diretório temporário inseguro: ${d}`);
	const file = join(d, `${createHash("sha256").update(bytes).digest("hex").slice(0, 24)}.${ext}`);
	try {
		writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		const sf = lstatSync(file); // already exists: only reuse a regular user-owned file (never a symlink)
		if (!sf.isFile() || sf.uid !== uid) throw new Error(`arquivo temporário inseguro: ${file}`);
	}
	if (!cleanup) {
		cleanup = true;
		process.on("exit", () => {
			try {
				rmSync(dir(), { recursive: true });
			} catch {}
		});
	}
	return file;
}

export function openFile(file: string, onError: (m: string) => void): void {
	const opener = process.env.NYCODE_IMAGE_OPENER || (process.platform === "darwin" ? "open" : "xdg-open");
	try {
		const child = spawn(opener, [file], { detached: true, stdio: "ignore" });
		child.on("error", (e) => onError(`não abriu a imagem: ${errorMessage(e)}`));
		child.unref();
	} catch (e) {
		onError(`não abriu a imagem: ${errorMessage(e)}`);
	}
}

let notify: (m: string) => void = () => {};

// Repeated clicks on the same image avoid re-decoding and re-hashing (up to 70 MB), keyed by base64Data.
const CACHE_MAX = 8;
const cache = new Map<string, { mime: string; dir: string; file: string }>();

function cacheSet(base64: string, entry: { mime: string; dir: string; file: string }): void {
	if (cache.size >= CACHE_MAX) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(base64, entry);
}

/** Cheap click-time pre-check (without scanning up to 70 MB) matching what writeTemp rejects upfront. */
const plausible = (base64: unknown, mime: string): base64 is string =>
	typeof base64 === "string" &&
	base64.length > 0 &&
	base64.length <= MAX_BYTES * 1.4 &&
	typeof mime === "string" &&
	EXT.has(mime.toLowerCase()) &&
	/^[A-Za-z0-9+/]+={0,2}$/.test(base64.slice(0, 256)) &&
	/^[A-Za-z0-9+/=]+$/.test(base64.slice(-256));

/** Verifies the cached path is still a regular file owned by this user (never follow symlinks in /tmp). */
function cachedFile(base64: string, mime: string, d: string): string | undefined {
	const hit = cache.get(base64);
	if (!hit || hit.mime !== mime || hit.dir !== d) return undefined;
	try {
		const st = lstatSync(hit.file);
		if (st.isFile() && st.uid === (process.getuid?.() ?? 0)) return hit.file;
	} catch {
		/* deleted */
	}
	cache.delete(base64);
	return undefined;
}

let ultima: { base64: string; mime: string } | undefined;

/** Opens the most recently clicked image through the same write, cache, and opener path. */
export function abrirUltima(): boolean {
	if (!ultima || !plausible(ultima.base64, ultima.mime)) return false;
	const d = dir();
	const file = cachedFile(ultima.base64, ultima.mime, d) ?? writeTemp(ultima.base64, ultima.mime, d);
	if (!file) return false;
	if (!cache.has(ultima.base64)) cacheSet(ultima.base64, { mime: ultima.mime, dir: d, file });
	openFile(file, notify);
	return true;
}

export function handleMouse(this: ImagemClicavel, event: TuiMouseEvent): TuiMouseEventResult | undefined {
	if (event?.type !== "click" || event.button !== "left" || event.shift || event.alt || event.ctrl) return undefined;
	const { base64Data, mimeType } = this;
	if (!plausible(base64Data, mimeType)) return undefined;
	ultima = { base64: base64Data, mime: mimeType };
	const d = dir(); // pinned at click time
	const cached = cachedFile(base64Data, mimeType, d);
	if (cached) openFile(cached, notify);
	else {
		// Defer heavy work (full validation, decoding, hashing, writing) out of the mouse handler.
		setImmediate(() => {
			try {
				const file = writeTemp(base64Data, mimeType, d);
				if (!file) return;
				cacheSet(base64Data, { mime: mimeType, dir: d, file });
				openFile(file, notify);
			} catch (e) {
				notify(`não abriu a imagem: ${errorMessage(e)}`);
			}
		});
	}
	return { handled: true };
}

type Peca = { render(w: number): string[]; handleMouse?: (e: TuiMouseEvent) => TuiMouseEventResult | undefined };
/** Private slice of ToolExecutionComponent read by routing (core does not export it). */
type Corpo = {
	getRenderShell?(): string;
	imageComponents?: Peca[];
	imageSpacers?: Peca[];
	selfRenderHeight?: number;
};
type Rotavel = { handleMouse?: (this: Corpo, event: TuiMouseEvent) => TuiMouseEventResult | undefined };
const rotas = new WeakSet<object>();
/** In core, ToolExecutionComponent with renderShell 'self' only forwards clicks to its own content;
 * images render below it (blank line, content, then spacer + image per attachment). Route clicks
 * below the content to the matching image with local y, mirroring tool-execution.ts render order. */
export function rotearImagens(proto: Rotavel): void {
	// Track on the wrapper function rather than the prototype so /reload restores and re-wraps cleanly.
	if (proto.handleMouse && rotas.has(proto.handleMouse)) return;
	const orig = proto.handleMouse;
	const rota = function (this: Corpo, event: TuiMouseEvent) {
		const r = orig?.call(this, event);
		if (r || this.getRenderShell?.() !== "self" || !this.imageComponents?.length) return r;
		const alto = this.selfRenderHeight ?? 0;
		let y = alto > 0 ? alto + 1 : 0;
		for (let i = 0; i < this.imageComponents.length; i++) {
			y += this.imageSpacers?.[i]?.render(event.width).length ?? 0;
			const img = this.imageComponents[i];
			if (!img) continue;
			const h = img.render(event.width).length;
			if (event.y >= y && event.y < y + h) return img.handleMouse?.({ ...event, y: event.y - y, height: h });
			y += h;
		}
		return undefined;
	};
	rotas.add(rota);
	proto.handleMouse = rota;
}

export default function (nycode: ExtensionAPI) {
	// Image has no mouse handler of its own: this extension adds one on the prototype.
	(Image.prototype as unknown as { handleMouse: typeof handleMouse }).handleMouse = handleMouse;
	// The ToolExecutionComponent members these wrappers use are private; they are reached through structural types.
	instalarFundo(ToolExecutionComponent.prototype as unknown as Parameters<typeof instalarFundo>[0]);
	rotearImagens(ToolExecutionComponent.prototype as unknown as Rotavel);
	nycode.on("session_start", (_e, ctx) => {
		if (ctx.hasUI) notify = (m) => ctx.ui.notify(m, "warning");
	});
	nycode.registerCommand("imagem", {
		description: "Abre a última imagem do transcript no visualizador",
		handler: async (_args, ctx) => {
			if (!abrirUltima()) ctx.ui.notify("não há imagem para abrir", "warning");
		},
	});
}
