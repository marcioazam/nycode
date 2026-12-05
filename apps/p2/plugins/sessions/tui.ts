// The sessions TUI facet: the selector surface slot, its commands (`/resume`, `/new`, `/cd`, `/move`, `/name`,
// the selector keys) and the session place. The surface lives in tui-surface.ts, relocation in tui-relocate.ts.

import { contribute, defineFacet } from "@p2/app/v1";
import {
	type TuiCommand,
	TuiCommands,
	type TuiRuntime,
	TuiSessionPlaces,
	TuiSlots,
	type TuiSurface,
} from "@p2/app/v1/tui";
import { completeLocation } from "./tui-location.ts";
import { completeMove, runMove } from "./tui-move.ts";
import { changeDirectory, PLACE, relocate } from "./tui-relocate.ts";
import { SessionsSurface, surfaceOf } from "./tui-surface.ts";

const openSessions: TuiCommand["run"] = (ctx) => ctx.navigate("sessions");

/** The selector's own keys: more specific than app.exit/app.clear so Ctrl+D archives here, as Nycode's Ctrl+D deletes. */
const SELECTOR = "sessions && selector && !overlay && !creating";
const selectorCommand = (title: string, run: (surface: SessionsSurface) => void, keys?: string): TuiCommand => ({
	title,
	category: "Sessions",
	when: SELECTOR,
	palette: false,
	...(keys ? { keys: keys as TuiCommand["keys"] } : {}),
	run: (ctx) => {
		const surface = surfaceOf(ctx);
		if (surface) run(surface);
	},
});

const SESSION_COMMANDS: Record<string, TuiCommand> = {
	// Nycode's app.session.* are unbound by default; p2.sessions keeps Ctrl+R in the chat context (section 1.11).
	"p2.sessions": {
		title: "Sessions",
		category: "Session",
		keys: "ctrl+r",
		when: "chat",
		slash: { name: "sessions" },
		run: openSessions,
	},
	"app.session.resume": {
		title: "Resume a session",
		category: "Session",
		when: "!overlay",
		slash: { name: "resume" },
		run: openSessions,
	},
	"app.session.new": {
		title: "New session",
		category: "Session",
		when: "owner && !overlay",
		slash: {
			name: "new",
			argumentHint: "[[env:]path]",
			complete: (prefix, ctx) => completeLocation(ctx, prefix, { env: null }),
			tabOnly: true,
		},
		run: async (ctx, args) => {
			ctx.navigate("sessions");
			const surface = surfaceOf(ctx);
			if (!surface) return;
			// Nycode's `/new` starts over in the same directory; without a session to follow, ask for one.
			if (args?.trim() || ctx.identity.session) await surface.createIn(args?.trim());
			else surface.command("new");
		},
	},
	"p2.session.cd": {
		title: "Change the working directory",
		category: "Session",
		when: "chat && owner && !overlay",
		slash: {
			name: "cd",
			argumentHint: "[[env:]path]",
			complete: (prefix, ctx) => {
				const session = surfaceOf(ctx)?.session(ctx.identity.session);
				return session ? completeLocation(ctx, prefix, { env: session.env ?? null, cwd: session.cwd }) : null;
			},
			tabOnly: true,
		},
		run: (ctx, args) => changeDirectory(ctx, args?.trim() ?? ""),
	},
	"p2.session.move": {
		title: "Move the session to its project on another machine",
		category: "Session",
		when: "chat && owner && !overlay",
		slash: {
			name: "move",
			argumentHint: "[env]",
			complete: (prefix, ctx) => {
				const surface = surfaceOf(ctx);
				return surface ? completeMove(ctx, surface, prefix) : null;
			},
			tabOnly: true,
		},
		run: async (ctx, args) => {
			const surface = surfaceOf(ctx);
			if (surface)
				await runMove(ctx, surface, args?.trim() ?? "", (session, location) => relocate(ctx, session, location));
		},
	},
	"p2.session.name": {
		title: "Name the session",
		category: "Session",
		when: "chat && owner && !overlay",
		slash: { name: "name", argumentHint: "<title>" },
		run: (ctx, args) => {
			const session = ctx.identity.session;
			const title = args?.trim();
			if (!session) return;
			if (title) surfaceOf(ctx)?.renameSession(session, title);
			else ctx.notify("Usage: /name <title>");
		},
	},
	"p2.session.dismissFailed": {
		title: "Dismiss failed session operations",
		category: "Session",
		when: "owner && !overlay",
		slash: { name: "dismiss-failed" },
		run: (ctx) => surfaceOf(ctx)?.dismissFailed(),
	},
	"app.session.toggleSort": selectorCommand("Toggle session sort", (surface) => surface.toggleSort()),
	"app.session.toggleNamedFilter": selectorCommand("Toggle pinned filter", (surface) => surface.togglePinned()),
	"app.session.toggleArchived": selectorCommand(
		"Toggle archived sessions",
		(surface) => surface.toggleArchived(),
		"ctrl+a",
	),
	"app.session.togglePath": selectorCommand("Toggle session IDs", (surface) => surface.toggleIds()),
	"app.session.delete": selectorCommand("Archive or restore session", (surface) => surface.archive()),
	"app.session.rename": selectorCommand("Rename session", (surface) => surface.rename()),
	"p2.session.pin": selectorCommand("Pin or unpin session", (surface) => surface.pin(), "alt+p"),
};

export default defineFacet((host) =>
	contribute(host, "p2.tui-sessions", (self) => {
		self.contribute(TuiSlots, { sessions: (runtime: TuiRuntime): TuiSurface => new SessionsSurface(runtime) });
		self.contribute(TuiCommands, SESSION_COMMANDS);
		self.contribute(TuiSessionPlaces, { sessions: PLACE });
	}),
);
