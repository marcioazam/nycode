// The sessions selector surface: the catalog watch and its live view (sorts, scopes, grouping by project,
// threaded subagents, message hits), the create/rename/archive prompts and the selector actions the commands

// The sessions screen: Nycode's `/resume` session selector (coding-agent interactive/components/session-selectors/session-selector.ts) on
// p2's data, with the adaptations of p2-tui-port.md section 1.17:
// - one line per session (activity marker, title, env:cwd in the "all" scope, age); Tab switches the current env:cwd /
//   all sessions; the marker is the web drawer's dot: working, a failed worker, else an unread answer (owner); the
//   chat showing a session's main conversation reads it through its latest answer, as the web does;
// - local fuzzy filtering over title, env:cwd and ID; message hits come from `Search` (owner), in a separate
//   "Messages" group of literal matches; Nycode's phrases and `re:` are unsupported (the hint says so);
// - sorts: threaded (sessions with their subagent conversations nested, `Subagents`), recent, relevance;
// - Nycode's named filter is a pinned filter; delete means archive (confirmed), restored from the archived scope (Ctrl+A);
// - rename and pin (owner). Selecting a subagent opens its conversation: the (session, conversation) identity.
// `+ New session` asks for a working directory, Tab choosing the environment; `/new [env:]path` creates one directly;
// `/cd [env:]path` relocates the viewed session (the web's Relocate); `/name`, `/session` live here and in the status
// plugin. With projects (the projects plugin, owner) and an empty search, the list is grouped: each project's row (its
// places probed in the background; Enter creates a session in the project at the first reachable place, or the one
// picked with left/right) with its sessions below it, then "Other" ("+ New session" and the sessions of no project).
// The grouped list shows every session; Tab's scope (current folder / all) applies to the flat lists. `/move` moves the
// viewed session within its project (tui-move.ts).
// route to. Rendering lives in tui-surface-render.ts; the members it reads are public.

import { type Component, type Focusable, fuzzyFilter, Input } from "@nycode/tui";
import { BACKGROUND_CONTEXT, followRegistry, live, liveWith, type Ref } from "@p2/app/v1";
import type { TuiContext } from "@p2/app/v1/tui";
import {
	lineText,
	type OptimisticAdd,
	type SessionChild,
	type SessionHit,
	type TuiRuntime,
	TuiScope,
	type TuiSessionSource,
	TuiSessionSources,
	type TuiSurface,
} from "@p2/app/v1/tui";
import { type Project, type ProjectPlace, Projects, placeLabel } from "../projects/contract.ts";
import { SessionReads } from "../search/contract.ts";
import { SessionStatus, type Status } from "../status/contract.ts";
import { MAX_TITLE, type Operation, SESSIONS_OWNER, type Session, Sessions, type SessionsOwner } from "./contract.ts";
import { envNames, fillInput, type Location, LocationInput, parseLocation } from "./tui-location.ts";
import { PlaceProbes, placeProblem } from "./tui-projects.ts";
import { applyRow, OPERATION_TEXT, type Row, type RowGuess, SORTS, type SortMode, where } from "./tui-rows.ts";
import { surfaceRender } from "./tui-surface-render.ts";

export class SessionsSurface implements TuiSurface {
	readonly scope: TuiScope;
	readonly runtime: TuiRuntime;
	/** The search box; the cwd and rename prompts reuse `prompt`. */
	readonly search = new Input();
	readonly prompt = new Input();
	focus: Component & Focusable = this.search;
	/** The "+ New session" prompt (directory and environment). */
	location: LocationInput | undefined;
	private received: Session[] = [];
	/** The catalog's lifecycle operations (owner): running ones mark their rows, failed ones are announced. */
	private operations: Operation[] = [];
	/** Row changes whose calls are in flight: the list shows them at once and rolls back a refused one. */
	private shownRows: () => Session[];
	private editing: OptimisticAdd<RowGuess>;
	private children: Readonly<Record<string, SessionChild[]>> = {};
	/** Each session's worker status (`SessionStatus`): its busy conversations and a failure. */
	statuses: Readonly<Record<string, Status>> = {};
	/** Each session's latest root answer and how far the owner read it (`SessionReads`, owner only). */
	answers: Readonly<Record<string, number>> = {};
	reads: Readonly<Record<string, number>> = {};
	private marks: Ref<typeof SessionReads> | undefined;
	/** The last `markRead` sent (`session:through`): runtime changes come often, the call goes once per answer. */
	private marked = "";
	private hits: SessionHit[] = [];
	private sources: TuiSessionSource[] = [];
	private stopSources: (() => void)[] = [];
	private stopRegistry: () => void = () => {};
	private hitsQuery = "";
	private searchTimer: ReturnType<typeof setTimeout> | undefined;
	owner = false;
	private defaultCwd = "~";
	private defaultEnv: string | null = null;
	mode: "list" | "create" | "rename" = "list";
	private renaming: Session | undefined;
	confirming: Session | undefined;
	status: { text: string; error: boolean } | undefined;
	scopeAll = false;
	archived = false;
	pinnedOnly = false;
	showIds = false;
	sort: SortMode = "threaded";
	selectedIndex = 0;
	visible: Row[] = [];
	private service: Ref<typeof Sessions>;
	/** The owner's live projects and this device's name in their rows. */
	private projectList: readonly Project[] = [];
	private label = "this device";
	/** The sessions' projects by session ID (`Projects.sessions`): a name may be an archived project's. */
	private memberships: Readonly<Record<string, string>> = {};
	private projectsRef: Ref<typeof Projects> | undefined;
	readonly probes: PlaceProbes;
	/**
	 * The place picked with left/right per project name until the selector is shown again; without one, Enter takes the
	 * first reachable place.
	 */
	private readonly picked = new Map<string, number>();
	/** Counts Enters on project rows: only the latest one, still on the selector, creates a session. */
	private openAttempt = 0;
	/** Whether the selector was shown at the last change: showing it probes every place again. */
	private shown = false;

	constructor(runtime: TuiRuntime) {
		this.runtime = runtime;
		this.scope = new TuiScope(runtime);
		this.probes = new PlaceProbes(runtime.ctx, () => this.rebuild());
		[this.shownRows, this.editing] = this.scope.optimistic(() => this.received, applyRow);
		this.service = this.scope.watch(Sessions, {}, (ref, follow) => {
			const owner = liveWith(ref, ...SESSIONS_OWNER);
			this.owner = owner !== undefined;
			const viewer = liveWith(ref, "sessions");
			if (!viewer) return;
			follow(viewer.sessions, (rows) => {
				this.received = rows;
				this.followMains(rows);
				this.rebuild();
			});
			if (owner) {
				// Unread answers are the owner's (any device); guests see none.
				this.marks = this.scope.watch(SessionReads, {}, (reads, followReads) => {
					followReads(reads.answers, (answers) => {
						this.answers = answers;
						this.markShownRead();
					});
					followReads(reads.reads, (value) => {
						this.reads = value;
						this.markShownRead();
					});
				});
				this.followProjects();
				follow(owner.operations, (operations) => this.followOperations(operations));
				follow(owner.defaultCwd, (value) => {
					this.defaultCwd = value ?? "~";
					this.rebuild();
				});
				follow(owner.defaultEnv, (value) => {
					this.defaultEnv = value ?? null;
					this.rebuild();
				});
			}
		});
		// Owners and guests are readers (a guest's view holds its granted sessions, without error texts).
		this.scope.watch(SessionStatus, {}, (ref, follow) => {
			const reader = liveWith(ref, "statuses");
			if (reader)
				follow(reader.statuses, (statuses) => {
					this.statuses = statuses;
				});
		});
		// Optional sources (subagents, message search) from the plugins that have them.
		this.stopRegistry = followRegistry(runtime.host, TuiSessionSources, (table) => {
			for (const stop of this.stopSources.splice(0)) stop();
			this.sources = [...table.values()];
			this.children = {};
			for (const source of this.sources)
				if (source.children)
					this.stopSources.push(
						source.children(runtime, (children) => {
							this.children = children;
							this.rebuild();
						}),
					);
			this.rebuild();
		});
		this.prompt.onSubmit = () => this.submitPrompt();
		// "Current folder" follows the viewed session; showing the selector probes the projects' places again.
		let viewed = runtime.session;
		const changed = (): void => {
			this.markShownRead();
			const shown = runtime.screen === "sessions";
			if (shown && !this.shown) {
				this.picked.clear();
				this.probes.restart(this.projects.flatMap((project) => project.places));
			}
			this.shown = shown;
			if (runtime.session === viewed) return;
			viewed = runtime.session;
			this.rebuild();
		};
		runtime.listeners.add(changed);
		this.stopListening = () => runtime.listeners.delete(changed);
	}
	private stopListening: () => void;

	get ctx(): TuiContext {
		return this.runtime.ctx;
	}

	/** The chat showing a session's main conversation reads it through its latest answer (the web's rule, owner). */
	private markShownRead(): void {
		const { screen, session, conversation } = this.runtime;
		const marks = live(this.marks);
		if (!marks || screen !== "chat" || !session || conversation !== this.runtime.mainOf(session)) return;
		const latest = this.answers[session] ?? 0;
		const key = `${session}:${latest}`;
		if (latest <= (this.reads[session] ?? 0) || key === this.marked) return;
		this.marked = key;
		void marks.markRead({ session, through: latest }, BACKGROUND_CONTEXT).catch(() => {
			if (this.marked === key) this.marked = "";
		});
	}

	/** Follows the owner's projects (once): new places are probed at once while the selector is shown. */
	private followProjects(): void {
		if (this.projectsRef) return;
		this.projectsRef = this.scope.watch(Projects, {}, (ref, follow) => {
			follow(ref.projects, (projects) => {
				this.projectList = projects;
				if (this.shown) this.probes.probe(projects.flatMap((project) => project.places));
				this.rebuild();
			});
			follow(ref.local, (label) => {
				this.label = label;
				this.rebuild();
			});
			follow(ref.sessions, (sessions) => {
				this.memberships = sessions;
				this.rebuild();
			});
		});
	}

	/** The owner's live projects, in the owner's order (`/move` reads them too). */
	get projects(): readonly Project[] {
		return this.projectList;
	}

	/** This device's name in place labels: the server's hostname. */
	get localLabel(): string {
		return this.label;
	}

	/** The project session `id` belongs to, by name (perhaps an archived one). */
	projectOf(id: string): string | undefined {
		return this.memberships[id];
	}

	/**
	 * Announces what changed in the lifecycle operations: a failure (as an error line until `/dismiss-failed`), and a
	 * running operation that ended without one (a move done, a copy ready).
	 */
	private followOperations(operations: Operation[]): void {
		const before = new Map(this.operations.map((operation) => [operation.id, operation]));
		this.operations = operations;
		for (const operation of operations)
			if (operation.phase === "failed" && before.get(operation.id)?.phase !== "failed")
				this.runtime.notify(
					`${OPERATION_TEXT[operation.kind].failed}: ${lineText(operation.error)} · /dismiss-failed`,
					"error",
				);
		for (const [id, operation] of before)
			if (operation.phase === "running" && !operations.some((each) => each.id === id))
				this.runtime.notify(OPERATION_TEXT[operation.kind].done);
		this.rebuild();
	}

	/** What a row says about an operation on it: failed, running, or a copy into it whose files are copied. */
	operationText(session: string): string {
		const operation =
			this.operations.find((each) => each.phase === "failed" && each.session === session) ??
			this.operations.find((each) => each.session === session) ??
			this.operations.find((each) => each.phase === "running" && each.target === session && each.copying);
		if (!operation) return "";
		if (operation.phase === "failed") return `${OPERATION_TEXT[operation.kind].failed} `;
		return operation.session === session ? `${OPERATION_TEXT[operation.kind].running} ` : "copying files… ";
	}

	/** `/dismiss-failed`: forgets every failed operation (their lines go from every client's list). */
	dismissFailed(): void {
		const catalog = this.catalog;
		const failed = this.operations.filter((operation) => operation.phase === "failed");
		if (!catalog || !failed.length) {
			this.runtime.notify("No failed operations");
			return;
		}
		for (const operation of failed)
			this.runtime.perform(catalog.dismissOperation({ operation: operation.id }, BACKGROUND_CONTEXT));
	}

	/** The catalog as shown: the server's rows with the changes in flight. */
	private get rows(): Session[] {
		return this.shownRows();
	}

	/** The owner's live catalog, which every change goes through. */
	get catalog(): SessionsOwner | undefined {
		return liveWith(this.service, ...SESSIONS_OWNER);
	}

	/**
	 * Changes a row: shown at once, `done` once the server took it (the selector's status, else a status line); a
	 * refused change rolls back and its error shows as a status line.
	 */
	edit(guess: RowGuess, call: (catalog: SessionsOwner) => Promise<unknown>, done: string): void {
		const catalog = this.catalog;
		if (!catalog) return;
		const settled = this.editing(guess, call(catalog)).then(() => {
			if (this.runtime.screen === "sessions") this.setStatus(done);
			else this.runtime.notify(done);
		});
		this.rebuild();
		this.runtime.perform(settled.finally(() => this.rebuild()));
	}

	/** The viewed session, which "current folder" means. */
	private get current(): Session | undefined {
		return this.rows.find((row) => row.id === this.runtime.session);
	}

	private inScope(session: Session): boolean {
		if ((session.archivedAt !== null) !== this.archived) return false;
		if (this.pinnedOnly && !session.pinned) return false;
		if (this.scopeAll || this.grouped) return true;
		const current = this.current;
		const env = current ? (current.env ?? null) : this.defaultEnv;
		const cwd = current ? current.cwd : this.defaultCwd;
		return (session.env ?? null) === env && session.cwd === cwd;
	}

	/**
	 * Whether the list is grouped by project: the owner's active sessions without a search, with projects. It shows every
	 * session, so Tab's scope does not apply.
	 */
	get grouped(): boolean {
		return this.owner && !this.archived && this.projects.length > 0 && !this.search.getValue().trim();
	}

	/** Recomputes the rows shown (Nycode's `filterSessions`). */
	private rebuild(): void {
		const query = this.search.getValue().trim();
		const candidates = this.rows.filter((session) => this.inScope(session));
		const rows: Row[] = [];
		const byRecent = (a: Session, b: Session) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt;
		const creating = this.owner && !this.archived && !query;
		if (this.grouped) this.groupRows(rows, candidates.toSorted(byRecent));
		else if (creating) {
			rows.push({ kind: "new", prefix: "" });
			this.sessionRows(rows, candidates.toSorted(byRecent), "");
		} else {
			const matched = query
				? fuzzyFilter(candidates, query, (session) => `${session.title} ${where(session)} ${session.id}`)
				: candidates;
			this.sessionRows(rows, query && this.sort === "relevance" ? matched : matched.toSorted(byRecent), "");
		}
		if (query && this.hits.length && this.hitsQuery === query) {
			rows.push({ kind: "heading", text: "Messages (literal matches)" });
			for (const hit of this.hits) rows.push({ kind: "message", hit });
		}
		this.visible = rows;
		this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, rows.length - 1));
		if (this.visible[this.selectedIndex]?.kind === "heading") this.selectedIndex++;
		this.runtime.tui.requestRender();
	}

	/**
	 * The grouped list (empty search, owner): each project's row with its sessions below it, in the owner's order,
	 * then "Other": "+ New session" and the sessions of no project, or of an archived one.
	 */
	private groupRows(rows: Row[], sessions: readonly Session[]): void {
		for (const project of this.projects) {
			rows.push({ kind: "project", project });
			this.sessionRows(
				rows,
				sessions.filter((session) => this.projectOf(session.id) === project.name),
				"  ",
			);
		}
		rows.push({ kind: "heading", text: "Other" });
		rows.push({ kind: "new", prefix: "  " });
		const grouped = new Set(this.projects.map((project) => project.name));
		this.sessionRows(
			rows,
			sessions.filter((session) => !grouped.has(this.projectOf(session.id) ?? "")),
			"  ",
		);
	}

	/**
	 * Session rows indented by `indent`; in the threaded sort without a search, each with its named subagent
	 * conversations below it (one-shot agents and archived ones are not listed).
	 */
	private sessionRows(rows: Row[], sessions: readonly Session[], indent: string): void {
		const threaded = this.sort === "threaded" && !this.search.getValue().trim();
		for (const session of sessions) {
			rows.push({ kind: "session", session, prefix: indent });
			const kids = threaded ? (this.children[session.id] ?? []) : [];
			for (const [index, child] of kids.entries())
				rows.push({ kind: "child", session, child, prefix: index === kids.length - 1 ? "└─ " : "├─ ", indent });
		}
	}

	/** Message hits for the query, debounced (Search is literal and bounded, section 1.17). */
	private queueSearch(): void {
		clearTimeout(this.searchTimer);
		const query = this.search.getValue().trim();
		if (!query) {
			this.hits = [];
			this.hitsQuery = "";
			return;
		}
		const search = this.sources.find((source) => source.search)?.search;
		if (!search || !this.owner) return;
		this.searchTimer = setTimeout(() => {
			void search(this.runtime, query, this.archived)
				.then((hits) => {
					if (this.search.getValue().trim() !== query) return;
					this.hits = hits.slice(0, 40);
					this.hitsQuery = query;
					this.rebuild();
				})
				.catch(() => {});
		}, 200);
	}

	private setStatus(text: string, error = false): void {
		this.status = { text, error };
		this.runtime.tui.requestRender();
	}

	/** Context terms (section 6.3): the selector's own keys apply only while its list has the keys. */
	*contexts(): Iterable<string> {
		if (this.mode === "list" && !this.confirming) yield "selector";
		else yield "creating";
		const input =
			this.mode === "list"
				? this.search
				: this.mode === "create" && this.location
					? this.location.input
					: this.prompt;
		yield "editorFocused";
		if (!input.getValue()) yield "editorEmpty";
	}

	selected(): Row | undefined {
		return this.visible[this.selectedIndex];
	}

	/** A session of the catalog by ID (the viewed one for `/cd`). */
	session(id: string | undefined): Session | undefined {
		return id === undefined ? undefined : this.rows.find((row) => row.id === id);
	}

	command(name: string): void {
		if (name === "new" && this.catalog) {
			this.mode = "create";
			const current = this.current;
			this.location = new LocationInput(this.ctx, {
				title: "New session",
				action: "creates",
				env: current ? (current.env ?? null) : this.defaultEnv,
				path: current?.cwd ?? this.defaultCwd,
				onSubmit: (location) => this.create(location),
				onCancel: () => this.closePrompt(),
			});
			this.location.focused = this.runtime.focused;
			this.focus = this.location;
			this.runtime.changed();
		}
	}

	/**
	 * Keeps the runtime's main conversations; a `/tree` switch (here or on another device) moves a TUI viewing the
	 * previous main conversation to the new one.
	 */
	private followMains(rows: readonly Session[]): void {
		const runtime = this.runtime;
		for (const row of rows) {
			const before = runtime.mains.get(row.id);
			runtime.mains.set(row.id, row.main);
			if (
				before !== undefined &&
				before !== row.main &&
				runtime.session === row.id &&
				runtime.conversation === before
			)
				runtime.navigate(runtime.screen, row.id, row.main);
		}
	}

	/**
	 * Creates a session and opens it at once: this TUI chooses its ID, and the conversation shows loading until the
	 * session's worker runs. From a project row it belongs to `project`, recorded first (`Projects.assign`) so its row
	 * never shows under "Other". A refused creation comes back to the selector with the error.
	 */
	private create(location: Location, project?: string): void {
		const catalog = this.catalog;
		if (!catalog) return;
		const projects = this.projectsRef && live(this.projectsRef);
		const id = crypto.randomUUID();
		if (this.mode === "create") this.closePrompt();
		this.runtime.navigate("chat", id);
		const assigned =
			project && projects ? projects.assign({ session: id, project }, BACKGROUND_CONTEXT) : Promise.resolve(null);
		void assigned
			.then(() => catalog.create({ id, cwd: location.path, env: location.env }, BACKGROUND_CONTEXT))
			.catch((error: unknown) => {
				if (this.runtime.session === id) this.runtime.navigate("sessions", undefined);
				this.runtime.fail(error);
			});
	}

	/**
	 * `/new [env:]path`: a session there (no prefix: this device, as the footer writes it; a relative path is below the
	 * home directory), or without an argument in the viewed session's env:cwd; opened at once (Nycode's `/new`).
	 */
	async createIn(argument: string | undefined): Promise<void> {
		const current = this.current;
		if (!argument) {
			this.create({ env: current ? (current.env ?? null) : this.defaultEnv, path: current?.cwd ?? this.defaultCwd });
			return;
		}
		const parsed = parseLocation(argument, await envNames(this.ctx), { env: null });
		if (parsed.kind === "invalid") this.runtime.fail(new Error(parsed.error));
		else this.create(parsed.location);
	}

	private submitPrompt(): void {
		const value = this.prompt.getValue().trim();
		if (this.mode !== "rename" || !this.renaming || !value) return;
		this.renameSession(this.renaming.id, value);
		this.closePrompt();
	}

	/** Renames session `id` (the selector's prompt, `/name`): the new title shows at once. */
	renameSession(id: string, value: string): void {
		const title = value.slice(0, MAX_TITLE);
		this.edit(
			{ id, change: { title } },
			(catalog) => catalog.rename({ id, title }, BACKGROUND_CONTEXT),
			`Session name: ${lineText(title)}`,
		);
	}

	private closePrompt(): void {
		this.mode = "list";
		this.renaming = undefined;
		this.location = undefined;
		this.focus = this.search;
		this.runtime.changed();
	}

	// ── Nycode's selector actions (registered as commands below, so the dispatcher routes their keys here) ──

	toggleSort(): void {
		this.sort = SORTS[(SORTS.indexOf(this.sort) + 1) % SORTS.length]!;
		this.rebuild();
	}
	togglePinned(): void {
		this.pinnedOnly = !this.pinnedOnly;
		this.selectedIndex = 0;
		this.rebuild();
	}
	toggleArchived(): void {
		this.archived = !this.archived;
		this.confirming = undefined;
		this.selectedIndex = 0;
		this.queueSearch();
		this.rebuild();
	}
	toggleIds(): void {
		this.showIds = !this.showIds;
		this.runtime.tui.requestRender();
	}
	rename(): void {
		const row = this.selected();
		if (!this.owner || row?.kind !== "session") return;
		this.mode = "rename";
		this.renaming = row.session;
		fillInput(this.prompt, row.session.title);
		this.focus = this.prompt;
		this.runtime.changed();
	}
	pin(): void {
		const row = this.selected();
		if (row?.kind !== "session") return;
		const { id } = row.session;
		const pinned = !row.session.pinned;
		this.edit(
			{ id, change: { pinned } },
			(catalog) => catalog.pin({ id, pinned }, BACKGROUND_CONTEXT),
			pinned ? "Pinned" : "Unpinned",
		);
	}
	/** Delete = archive (Nycode asks to confirm); in the archived scope it restores. */
	archive(): void {
		const row = this.selected();
		if (!this.owner || row?.kind !== "session") return;
		if (this.archived) {
			const { id } = row.session;
			this.edit(
				{ id, change: { archivedAt: null } },
				(catalog) => catalog.restore({ id }, BACKGROUND_CONTEXT),
				"Session restored",
			);
			return;
		}
		this.confirming = row.session;
		this.runtime.tui.requestRender();
	}

	/** The place Enter on `project`'s row uses: the one picked with left/right, else the first reachable one. */
	target(project: Project): ProjectPlace | undefined {
		const picked = this.picked.get(project.name);
		const place = picked === undefined ? undefined : project.places[picked];
		return place ?? project.places.find((each) => this.probes.state(each).kind === "reachable");
	}

	/** Left/right on a project row: the previous or next place becomes Enter's. */
	private pickPlace(project: Project, delta: number): void {
		const target = this.target(project);
		const index = target ? project.places.indexOf(target) : delta > 0 ? -1 : 0;
		const count = project.places.length;
		this.picked.set(project.name, (index + delta + count) % count);
	}

	/**
	 * Enter on a project row: a session at the picked place, else at the first reachable place in preference order,
	 * waiting for the probes still running; the reasons when none is reachable. A later Enter, or leaving the selector,
	 * abandons the wait.
	 */
	private async openProject(project: Project): Promise<void> {
		const attempt = ++this.openAttempt;
		const picked = this.picked.get(project.name);
		const chosen = picked === undefined ? undefined : project.places[picked];
		const failures: string[] = [];
		this.setStatus(`Checking ${lineText(project.name)}'s places…`);
		for (const place of chosen ? [chosen] : project.places) {
			const state = await this.probes.result(place);
			if (attempt !== this.openAttempt || this.runtime.screen !== "sessions") return;
			if (state.kind === "reachable") {
				this.status = undefined;
				this.create({ env: place.env, path: state.path }, project.name);
				return;
			}
			const problem = placeProblem(placeLabel(place, this.localLabel), state);
			if (problem) failures.push(problem);
		}
		this.setStatus(`No reachable place: ${lineText(failures.join(" · "))}`, true);
	}

	private open(row: Row | undefined): void {
		if (!row) return;
		if (row.kind === "project")
			void this.openProject(row.project).catch((error: unknown) => this.runtime.fail(error));
		else if (row.kind === "new") this.command("new");
		else if (row.kind === "session") this.runtime.navigate("chat", row.session.id, row.session.main);
		else if (row.kind === "child") this.runtime.navigate("chat", row.session.id, row.child.conversationId);
		else if (row.kind === "message") this.runtime.navigate("chat", row.hit.session, row.hit.conversationId);
	}

	private move(delta: number): void {
		if (!this.visible.length) return;
		let index = this.selectedIndex;
		for (let step = 0; step < this.visible.length; step++) {
			index = (index + delta + this.visible.length) % this.visible.length;
			if (this.visible[index]?.kind !== "heading") break;
		}
		this.selectedIndex = index;
	}

	handleInput(data: string): void {
		const keys = this.runtime.keys;
		this.status = undefined;
		if (this.mode === "create" && this.location) {
			this.location.handleInput(data);
			return;
		}
		if (this.mode !== "list") {
			if (keys.matches(data, "tui.select.cancel")) this.closePrompt();
			else this.prompt.handleInput(data);
			return;
		}
		if (this.confirming) {
			if (keys.matches(data, "tui.select.confirm")) {
				const { id } = this.confirming;
				this.edit(
					{ id, change: { archivedAt: Date.now() } },
					(catalog) => catalog.archive({ id }, BACKGROUND_CONTEXT),
					"Session archived",
				);
			}
			this.confirming = undefined;
			this.runtime.tui.requestRender();
			return;
		}
		// Left/right pick a project row's place: those rows show only while the search is empty, whose cursor stays put.
		const row = this.selected();
		const pick = keys.matches(data, "tui.editor.cursorLeft")
			? -1
			: keys.matches(data, "tui.editor.cursorRight")
				? 1
				: 0;
		if (keys.matches(data, "tui.select.up")) this.move(-1);
		else if (keys.matches(data, "tui.select.down")) this.move(1);
		else if (keys.matches(data, "tui.select.pageUp")) this.move(-10);
		else if (keys.matches(data, "tui.select.pageDown")) this.move(10);
		else if (keys.matches(data, "tui.select.confirm")) this.open(this.selected());
		else if (keys.matches(data, "tui.select.cancel")) {
			if (this.search.getValue()) {
				this.search.setValue("");
				this.selectedIndex = 0;
				this.queueSearch();
				this.rebuild();
			} else if (this.runtime.session) this.runtime.navigate("chat");
		} else if (row?.kind === "project" && pick) this.pickPlace(row.project, pick);
		else if (keys.matches(data, "tui.input.tab")) {
			if (this.grouped) return;
			this.scopeAll = !this.scopeAll;
			this.selectedIndex = 0;
			this.rebuild();
		} else {
			const grouped = this.grouped;
			this.search.handleInput(data);
			// A search typed in the grouped list (which shows every session) searches every session; Tab narrows it.
			if (grouped && !this.grouped) this.scopeAll = true;
			this.selectedIndex = 0;
			this.queueSearch();
			this.rebuild();
		}
		this.runtime.tui.requestRender();
	}

	render(width: number): string[] {
		return surfaceRender(this, width);
	}

	invalidate(): void {
		this.search.invalidate();
		this.prompt.invalidate();
		this.location?.invalidate();
	}

	dispose(): void {
		this.stopListening();
		clearTimeout(this.searchTimer);
		this.stopRegistry();
		for (const stop of this.stopSources.splice(0)) stop();
		this.scope.dispose();
	}
}

/** The sessions surface of this TUI, when the selector is its live surface. */
export const surfaceOf = (ctx: TuiContext): SessionsSurface | undefined => {
	const surface = ctx.surface("sessions");
	return surface instanceof SessionsSurface ? surface : undefined;
};
