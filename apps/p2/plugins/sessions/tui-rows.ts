// Row model of the sessions selector: row types, the sort modes and the small pure helpers
// (age, where, operation texts, the in-flight row change) shared by the surface and its rendering.

import type { SessionChild, SessionHit } from "@p2/app/v1/tui";
import type { Project } from "../projects/contract.ts";
import type { Operation, Session } from "./contract.ts";

export type SortMode = "threaded" | "recent" | "relevance";
export const SORTS: SortMode[] = ["threaded", "recent", "relevance"];
export type Row =
	| { kind: "project"; project: Project }
	| { kind: "new"; prefix: string }
	| { kind: "session"; session: Session; prefix: string }
	| { kind: "child"; session: Session; child: SessionChild; prefix: string; indent: string }
	| { kind: "heading"; text: string; error?: boolean }
	| { kind: "message"; hit: SessionHit };

/** Nycode's `formatSessionDate`. */
export function age(timestamp: number): string {
	const minutes = Math.floor((Date.now() - timestamp) / 60000);
	if (minutes < 1) return "now";
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d`;
	if (days < 30) return `${Math.floor(days / 7)}w`;
	if (days < 365) return `${Math.floor(days / 30)}mo`;
	return `${Math.floor(days / 365)}y`;
}
export const where = (session: Session): string => `${session.env ? `${session.env}:` : ""}${session.cwd}`;

/** How operations read in the selector and on status lines, by kind. */
export const OPERATION_TEXT: Record<Operation["kind"], { running: string; failed: string; done: string }> = {
	relocate: { running: "moving…", failed: "Move failed", done: "Session moved" },
	clone: { running: "cloning…", failed: "Clone failed", done: "Clone ready" },
	fork: { running: "forking…", failed: "Fork failed", done: "Fork ready" },
	archive: { running: "archiving…", failed: "Archive failed", done: "Session archived" },
};

/** A change to one session's row while its call is in flight (a rename, a pin, an archive or restore, a move). */
export type RowGuess = {
	readonly id: string;
	readonly change: Partial<Pick<Session, "title" | "pinned" | "archivedAt" | "env" | "cwd">>;
};
export const applyRow = (rows: Session[], { id, change }: RowGuess): Session[] =>
	rows.map((row) => (row.id === id ? { ...row, ...change } : row));
