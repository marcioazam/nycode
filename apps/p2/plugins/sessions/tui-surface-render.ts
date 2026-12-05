// Rendering of the sessions selector: header with scope/sort/pinned state and key hints, the activity
// marker, one row's line and the surface's frame. Free functions over the surface's public state.

import { truncateToWidth, visibleWidth } from "@nycode/tui";
import { keyHint, lineText } from "@p2/app/v1/tui";
import { placeLabel } from "../projects/contract.ts";
import { PLACE_MARK, placeProblem } from "./tui-projects.ts";
import { age, type Row, where } from "./tui-rows.ts";
import type { SessionsSurface } from "./tui-surface.ts";

export function surfaceHeader(surface: SessionsSurface, width: number): string[] {
	const theme = surface.runtime.theme.current;
	// The grouped list has no scope: every session shows.
	const grouped = surface.grouped;
	const title = surface.archived
		? "Archived Sessions"
		: grouped
			? "Resume Session"
			: surface.scopeAll
				? "Resume Session (All)"
				: "Resume Session (Current Folder)";
	const scope = grouped
		? ""
		: surface.scopeAll
			? `${theme.fg("muted", "○ Current Folder | ")}${theme.fg("accent", "◉ All")}  `
			: `${theme.fg("accent", "◉ Current Folder")}${theme.fg("muted", " | ○ All")}  `;
	const sortLabel = surface.sort === "threaded" ? "Threaded" : surface.sort === "recent" ? "Recent" : "Relevance";
	const right = truncateToWidth(
		`${scope}${theme.fg("muted", "Pinned: ")}${theme.fg("accent", surface.pinnedOnly ? "Only" : "All")}  ${theme.fg("muted", "Sort: ")}${theme.fg("accent", sortLabel)}`,
		width,
		"",
	);
	const left = truncateToWidth(theme.bold(title), Math.max(0, width - visibleWidth(right) - 1), "");
	const line = `${left}${" ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right)))}${right}`;
	const sep = theme.fg("muted", " · ");
	const ctx = surface.ctx;
	let hints: string[];
	if (surface.confirming)
		hints = [
			theme.fg(
				"error",
				`Archive "${lineText(surface.confirming.title)}"? ${ctx.keyText("tui.select.confirm")} confirm · ${ctx.keyText("tui.select.cancel")} cancel`,
			),
			"",
		];
	else if (surface.status) hints = [theme.fg(surface.status.error ? "error" : "accent", surface.status.text), ""];
	else {
		const hint = (id: string, label: string) => (ctx.keyText(id) ? keyHint(ctx, id, label) : "");
		const place =
			surface.selected()?.kind === "project" && ctx.keyText("tui.editor.cursorLeft")
				? theme.fg("dim", `${ctx.keyText("tui.editor.cursorLeft")}/${ctx.keyText("tui.editor.cursorRight")}`) +
					theme.fg("muted", " place")
				: "";
		hints = [
			[
				grouped ? "" : hint("tui.input.tab", "scope"),
				place,
				theme.fg("muted", "literal message search; no regex or phrases"),
			]
				.filter(Boolean)
				.join(sep),
			[
				hint("app.session.toggleSort", "sort"),
				hint("app.session.toggleNamedFilter", "pinned"),
				hint("app.session.toggleArchived", surface.archived ? "active" : "archived"),
				...(surface.owner
					? [
							hint("app.session.delete", surface.archived ? "restore" : "archive"),
							hint("app.session.rename", "rename"),
							hint("p2.session.pin", "pin"),
						]
					: []),
				hint("app.session.togglePath", `ids ${surface.showIds ? "(on)" : "(off)"}`),
			]
				.filter(Boolean)
				.join(sep),
		];
	}
	return [line, ...hints.map((text) => truncateToWidth(text, width, "…"))];
}

/**
 * A row's activity marker, two columns wide on every row so titles do not shift: working (accent dot), a failed
 * worker (error), an unread answer (muted ring), else blank. A subagent row is working when its conversation is.
 */
export function surfaceMarker(surface: SessionsSurface, row: Row): string {
	const theme = surface.runtime.theme.current;
	if (row.kind !== "session" && row.kind !== "child") return "  ";
	const id = row.session.id;
	const status = surface.statuses[id];
	const busy = status?.busy ?? [];
	if (row.kind === "child") return busy.includes(row.child.conversationId) ? theme.fg("accent", "● ") : "  ";
	if (busy.length) return theme.fg("accent", "● ");
	if (status?.error) return theme.fg("error", "! ");
	if ((surface.answers[id] ?? 0) > (surface.reads[id] ?? 0)) return theme.fg("muted", "◦ ");
	return "  ";
}

export function surfaceRowLine(surface: SessionsSurface, row: Row, selected: boolean, width: number): string {
	const theme = surface.runtime.theme.current;
	const cursor = selected ? theme.fg("accent", "› ") : "  ";
	let left: string;
	let right = "";
	if (row.kind === "new") left = theme.fg("accent", "+ New session");
	else if (row.kind === "heading")
		return truncateToWidth(theme.fg(row.error ? "error" : "muted", `  ${lineText(row.text)}`), width);
	else if (row.kind === "project") {
		const target = surface.target(row.project);
		const places = row.project.places.map((place) => {
			const label = lineText(placeLabel(place, surface.localLabel));
			const mark = PLACE_MARK[surface.probes.state(place).kind];
			return `${place === target ? theme.fg("accent", label) : label} ${theme.fg(mark.color, mark.text)}`;
		});
		left = `${lineText(row.project.name)}   ${places.join("   ")}`;
	} else if (row.kind === "message") {
		left = `${lineText(row.hit.title || "Untitled")}${theme.fg("muted", ` — ${lineText(row.hit.text)}`)}`;
		right = row.hit.role;
	} else if (row.kind === "child") {
		left = `${theme.fg("dim", row.prefix)}${theme.fg("accent", lineText(row.child.name))}`;
		right = `${lineText(row.child.model)} conv ${row.child.conversationId}`;
	} else {
		const session = row.session;
		const isCurrent = session.id === surface.runtime.session;
		const text = lineText(session.title || "Untitled");
		const color =
			surface.confirming?.id === session.id
				? "error"
				: isCurrent
					? "accent"
					: session.pinned
						? "warning"
						: undefined;
		// An archived project: the session waits under "Other", dimmed, with the old name.
		const project = surface.projectOf(session.id);
		const gone = project !== undefined && !surface.projects.some((each) => each.name === project);
		const shown = gone ? theme.fg("dim", `${text} (${lineText(project)})`) : color ? theme.fg(color, text) : text;
		left = shown;
		right = `${surface.operationText(session.id)}${surface.scopeAll || surface.grouped ? `${lineText(where(session))} ` : ""}${surface.showIds ? `${session.id} ` : ""}${age(session.updatedAt)}`;
	}
	// A group's rows are indented before their activity marker; a project row is its group's heading, without one.
	const indent = row.kind === "session" || row.kind === "new" ? row.prefix : row.kind === "child" ? row.indent : "";
	const lead = cursor + indent + (row.kind === "project" ? "" : surfaceMarker(surface, row));
	const available = Math.max(10, width - visibleWidth(lead) - visibleWidth(right) - 2);
	let styled = truncateToWidth(left, available, "…");
	if (selected) styled = theme.bold(styled);
	const leftPart = lead + styled;
	const line =
		leftPart + " ".repeat(Math.max(1, width - visibleWidth(leftPart) - visibleWidth(right))) + theme.fg("dim", right);
	return truncateToWidth(selected ? theme.bg("selectedBg", line) : line, width);
}

export function surfaceRender(surface: SessionsSurface, width: number): string[] {
	const theme = surface.runtime.theme.current;
	if (surface.mode === "create" && surface.location) return surface.location.render(width);
	if (surface.mode !== "list") {
		return [
			theme.fg("accent", "Rename session"),
			...surface.prompt.render(width),
			theme.fg(
				"dim",
				`${surface.ctx.keyText("tui.select.confirm")} saves · ${surface.ctx.keyText("tui.select.cancel")} cancels`,
			),
		];
	}
	const lines = [...surfaceHeader(surface, width), "", ...surface.search.render(width), ""];
	if (surface.visible.length === 0) {
		const empty = surface.archived
			? "  No archived sessions."
			: surface.scopeAll
				? "  No sessions found"
				: "  No sessions in current folder. Press Tab to view all.";
		lines.push(theme.fg("muted", empty));
		return lines;
	}
	const maxVisible = Math.max(3, surface.runtime.tui.terminal.rows - 14);
	const start = Math.max(
		0,
		Math.min(surface.selectedIndex - Math.floor(maxVisible / 2), surface.visible.length - maxVisible),
	);
	const end = Math.min(start + maxVisible, surface.visible.length);
	for (let index = start; index < end; index++) {
		const row = surface.visible[index]!;
		lines.push(surfaceRowLine(surface, row, index === surface.selectedIndex, width));
		if (index === surface.selectedIndex && row.kind === "project") {
			// The selected project's unusable places, with why: a mark alone does not say.
			const problems = row.project.places.flatMap(
				(place) => placeProblem(placeLabel(place, surface.localLabel), surface.probes.state(place)) ?? [],
			);
			if (problems.length)
				lines.push(truncateToWidth(theme.fg("muted", `    ${lineText(problems.join(" · "))}`), width, "…"));
		}
	}
	if (start > 0 || end < surface.visible.length)
		lines.push(theme.fg("muted", `  (${surface.selectedIndex + 1}/${surface.visible.length})`));
	return lines;
}
