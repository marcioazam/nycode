// Relocating the viewed session (the web's Relocate): `/cd [env:]path`, the `/envs` move and the session's
// place (`where`/`moveTo`), with the web's cross-environment confirmation and directory resolution.

import { BACKGROUND_CONTEXT } from "@p2/app/v1";
import type { TuiContext } from "@p2/app/v1/tui";
import { confirm, lineText, type TuiSessionPlace } from "@p2/app/v1/tui";
import type { Session } from "./contract.ts";
import { envNames, type Location, LocationInput, locationLabel, ownerEnvs, parseLocation } from "./tui-location.ts";
import { surfaceOf } from "./tui-surface.ts";

/**
 * Moves the viewed session (the web's Relocate, `Sessions.relocate`): the location is resolved and checked as the
 * web's DirectoryPicker does (`Envs.listDirectory`, `~` expanded on the session's environment), then the session row
 * shows the listed path at once while the move runs; a refused move (a busy session) rolls back with the server's
 * text. Another environment is confirmed first with the web's note.
 */
export async function relocate(
	ctx: TuiContext,
	session: Session,
	location: Location,
	confirmed = false,
): Promise<void> {
	const moving = location.env !== (session.env ?? null);
	// The prompt shows the note above its input, as the web's "Move session to" button: Enter is the confirmation.
	if (
		moving &&
		!confirmed &&
		!(await confirm(ctx, [
			`Move this session to ${locationLabel(location)}?`,
			`Tools will run ${location.env === null ? "on this device" : `on ${lineText(location.env)}`}. The history stays; files are not copied.`,
		]))
	)
		return;
	const envs = await ownerEnvs(ctx);
	const { path } = await envs.listDirectory(
		{ path: location.path, ...(location.env ? { env: location.env } : {}) },
		BACKGROUND_CONTEXT,
	);
	// A move is long work (a job): the row says "moving…" until it is done ("Session moved"), or failed.
	const catalog = surfaceOf(ctx)?.catalog;
	if (!catalog) return;
	ctx.notify(`Moving to ${lineText(locationLabel({ env: location.env, path }))}…`);
	await catalog.relocate({ id: session.id, env: location.env, cwd: path }, BACKGROUND_CONTEXT);
}

/**
 * `/envs`, Enter on an environment: the viewed session moves there. The directory prompt opens on that environment,
 * prefilled with the session's directory when it exists there, else that machine's home; its note confirms the move
 * (as in `/cd`), then `Sessions.relocate`.
 */
async function moveTo(ctx: TuiContext, env: string | null): Promise<void> {
	const session = surfaceOf(ctx)?.session(ctx.identity.session);
	if (!session) {
		ctx.notify("Open a session to move it", "warning");
		return;
	}
	const envs = await ownerEnvs(ctx);
	const list = (path: string) => envs.listDirectory({ path, ...(env ? { env } : {}) }, BACKGROUND_CONTEXT);
	let path = "~";
	let error: string | undefined;
	try {
		path = (await list(session.cwd)).path;
	} catch {
		try {
			path = (await list("~")).path;
		} catch (caught) {
			error = caught instanceof Error ? caught.message : String(caught);
		}
	}
	const overlay = ctx.overlay(
		"cd",
		new LocationInput(ctx, {
			title: "Working directory",
			action: "moves the session",
			env,
			path,
			moving: true,
			movingFrom: session.env ?? null,
			...(error ? { error } : {}),
			onSubmit: (location) => {
				overlay.close();
				void relocate(ctx, session, location, true).catch((caught: unknown) => ctx.fail(caught));
			},
			onCancel: () => overlay.close(),
		}),
		{ width: "100%", anchor: "bottom-center" },
	);
}

export const PLACE: TuiSessionPlace = {
	where: (ctx) => {
		const session = surfaceOf(ctx)?.session(ctx.identity.session);
		return session ? { env: session.env ?? null, cwd: session.cwd } : undefined;
	},
	moveTo,
};

export async function changeDirectory(ctx: TuiContext, argument: string): Promise<void> {
	const session = surfaceOf(ctx)?.session(ctx.identity.session);
	if (!session) return;
	const fallback = { env: session.env ?? null, cwd: session.cwd };
	if (argument) {
		const parsed = parseLocation(argument, await envNames(ctx), fallback);
		if (parsed.kind === "invalid") ctx.notify(parsed.error, "error");
		else await relocate(ctx, session, parsed.location);
		return;
	}
	const overlay = ctx.overlay(
		"cd",
		new LocationInput(ctx, {
			title: "Working directory",
			action: "moves the session",
			env: fallback.env,
			path: session.cwd,
			moving: true,
			onSubmit: (location) => {
				overlay.close();
				void relocate(ctx, session, location, true).catch((error: unknown) => ctx.fail(error));
			},
			onCancel: () => overlay.close(),
		}),
		{ width: "100%", anchor: "bottom-center" },
	);
}
