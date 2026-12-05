/**
 * Agent team entry (local patch, team.patch): the `team` tool, the /team command, the
 * lead's inbox and the peer feed. Everything is inert unless NYCODE_TEAMS=1 (or /team on):
 * no tool, no prompt section, no timer. Contract: types.ts.
 */

import { type Static, Type } from "typebox";
import type { ExtensionAPI } from "../../../core/extensions/types.ts";
import { addPromptSection } from "../../_shared/commands/prompt-options.ts";
import { stringEnum } from "../../_shared/model/string-enum.ts";
import { currentFleetDir, readJsonl } from "../fleet/store.ts";
import { subagentDepth } from "../nesting/index.ts";
import { digest, type FeedState, newFeedState } from "./feed.ts";
import { sendMessage } from "./route.ts";
import { mainInboxFile, selfOf } from "./store.ts";
import {
	addTask,
	appendBoard,
	claimTask,
	doneTask,
	listTasks,
	readBoard,
	releaseTask,
	roster,
	updateTask,
} from "./tasks.ts";
import { BOARD_KINDS, KINDS, type Result, teamEnabled } from "./types.ts";

const TICK_MS = 1000;
const SLOT = Symbol.for("nycode.team.state");

interface Slot {
	timer?: ReturnType<typeof setInterval>;
	mainOffset: number;
	feed: FeedState;
}
const slot = (): Slot => {
	const holder = globalThis as Record<symbol, Slot | undefined>;
	const state = holder[SLOT] ?? { mainOffset: 0, feed: newFeedState() };
	holder[SLOT] = state;
	return state;
};

interface Sink {
	sendUserMessage(text: string, options?: { deliverAs?: "steer" | "followUp" }): unknown;
}

/** The lead's inbox: every pending message in ONE followUp, so a batch costs one main turn. Returns the next offset. */
export function pollMainInbox(nycode: Sink, fleetDir: string, from: number): number {
	const { items, next } = readJsonl<{ text: string }>(mainInboxFile(fleetDir), from);
	if (items.length > 0) {
		try {
			nycode.sendUserMessage(items.map((m) => m.text).join("\n\n"), { deliverAs: "followUp" });
		} catch {
			/* the session is switching: the batch is lost like an unacked steer */
		}
	}
	return next;
}

/** A member's peer feed: one steer when the digest is due and not empty. */
export function pollFeed(nycode: Sink, fleetDir: string, selfId: string, state: FeedState, now: number): void {
	const text = digest(fleetDir, selfId, state, now);
	if (!text) return;
	try {
		nycode.sendUserMessage(text, { deliverAs: "steer" });
	} catch {
		/* run is finishing */
	}
}

function tick(nycode: Sink): void {
	const dir = currentFleetDir();
	if (!teamEnabled() || !dir) return;
	const s = slot();
	if (subagentDepth() === 0) s.mainOffset = pollMainInbox(nycode, dir, s.mainOffset);
	else pollFeed(nycode, dir, selfOf(dir).id, s.feed, Date.now());
}

export function stopTeamTimer(): void {
	const s = slot();
	if (s.timer) clearInterval(s.timer);
	delete s.timer;
}

function startTeamTimer(nycode: Sink): void {
	stopTeamTimer();
	if (!teamEnabled()) return;
	const timer = setInterval(() => tick(nycode), TICK_MS);
	timer.unref();
	slot().timer = timer;
}

const Params = Type.Object({
	action: stringEnum(["send", "roster", "board", "tasks"] as const, {
		description: "send a message, list the roster, use the board, or use the task queue",
	}),
	to: Type.Optional(
		Type.String({ description: "send: run id, agent name (unique in the tree), parent, lead or all" }),
	),
	kind: Type.Optional(stringEnum(KINDS, { description: "send: message kind" })),
	text: Type.Optional(Type.String({ description: "send: message, at most 2000 chars" })),
	append: Type.Optional(
		Type.Object(
			{ kind: stringEnum(BOARD_KINDS), text: Type.String({ description: "at most 1000 chars" }) },
			{ description: "board: add an entry" },
		),
	),
	since: Type.Optional(Type.Number({ description: "board: entries after this cursor (the `next` of the last read)" })),
	add: Type.Optional(
		Type.Object(
			{
				title: Type.String(),
				files: Type.Optional(Type.Array(Type.String())),
				blockedBy: Type.Optional(Type.Array(Type.String(), { description: "task ids that must be done first" })),
			},
			{ description: "tasks: add a task" },
		),
	),
	update: Type.Optional(
		Type.Object(
			{
				id: Type.String(),
				expectedRevision: Type.Number({ description: "the revision you last read (from list)" }),
				title: Type.Optional(Type.String()),
				blockedBy: Type.Optional(Type.Array(Type.String())),
			},
			{ description: "tasks: change title or blockers (rejected if the revision changed or a cycle forms)" },
		),
	),
	claim: Type.Optional(
		Type.Object({ id: Type.String() }, { description: "tasks: claim a task exclusively (one open claim per agent)" }),
	),
	release: Type.Optional(
		Type.Object(
			{ id: Type.String() },
			{ description: "tasks: release an unfinished claim (self, lead, or non-running holder)" },
		),
	),
	done: Type.Optional(
		Type.Object(
			{ id: Type.String(), note: Type.Optional(Type.String()) },
			{ description: "tasks: finish your claimed task" },
		),
	),
	list: Type.Optional(Type.Boolean({ description: "tasks: list tasks" })),
});
type Args = Static<typeof Params>;

const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
const show = <T extends object>(r: Result<T>, ok: (r: T & { ok: true }) => string): string => (r.ok ? ok(r) : r.error);

/** Runs one tool call against the fleet dir; pure of Nycode so the tests drive it directly. */
export function runTeamTool(dir: string, args: Args): string {
	const self = selfOf(dir);
	switch (args.action) {
		case "send": {
			const kind = KINDS.find((k) => k === args.kind);
			if (!kind) return `team: kind must be one of ${KINDS.join(", ")}`;
			const r = sendMessage(dir, self, { to: args.to ?? "", kind, text: args.text ?? "" });
			return r.ok ? `sent to ${r.delivered.map((t) => `${t.agent} (${t.id})`).join(", ")}` : r.error;
		}
		case "roster":
			return JSON.stringify(roster(dir));
		case "board": {
			if (args.append)
				return show(appendBoard(dir, self, args.append.kind, args.append.text), () => "board entry added");
			return JSON.stringify(readBoard(dir, args.since));
		}
		default: {
			if (args.add)
				return show(addTask(dir, self, args.add.title, args.add.files, args.add.blockedBy), (r) => `added ${r.id}`);
			if (args.update) {
				const update = args.update;
				return show(
					updateTask(dir, self, update.id, update.expectedRevision, {
						...(update.title !== undefined ? { title: update.title } : {}),
						...(update.blockedBy !== undefined ? { blockedBy: update.blockedBy } : {}),
					}),
					(r) => `${update.id} updated to revision ${r.revision}`,
				);
			}
			if (args.claim) {
				const claim = args.claim;
				return show(
					claimTask(dir, self, claim.id),
					(r) => `claimed ${claim.id}; files reserved: ${JSON.stringify(r.task.files)}`,
				);
			}
			if (args.release) return show(releaseTask(dir, self, args.release.id), () => `${args.release?.id} released`);
			if (args.done)
				return show(doneTask(dir, self, args.done.id, args.done.note ?? ""), () => `${args.done?.id} done`);
			return JSON.stringify(listTasks(dir));
		}
	}
}

const GUIDE =
	"Team mode is on: other agents of this tree are running. Use the `team` tool (send, roster, board, tasks) for short typed messages, shared facts and exclusive task claims; replies reach the recipient at its next turn. Keep messages short; claim a task before editing its files.";

export function registerTeam(nycode: ExtensionAPI): void {
	let registered = false;
	const registerTool = (): void => {
		if (registered) return;
		registered = true;
		nycode.registerTool({
			name: "team",
			label: "Team",
			description:
				"Talk to the other agents of this run tree: send short typed messages (to a run id, agent name, parent, lead or all), read the roster, append to or read the shared board, and add, claim or finish tasks with exclusive claims.",
			parameters: Params,
			async execute(_id, params) {
				if (!teamEnabled()) return reply("team mode is off");
				const dir = currentFleetDir();
				if (!dir) return reply("team: no fleet directory (team mode needs NYCODE_TEAMS=1 in the main session)");
				return reply(runTeamTool(dir, params));
			},
		});
	};
	const setTool = (on: boolean): void => {
		const active = nycode.getActiveTools?.() ?? [];
		if (on && !active.includes("team")) nycode.setActiveTools?.([...active, "team"]);
		if (!on && active.includes("team")) nycode.setActiveTools?.(active.filter((n) => n !== "team"));
	};

	if (teamEnabled()) {
		registerTool();
		startTeamTimer(nycode);
	}

	nycode.on("before_agent_start", (event) => {
		if (!teamEnabled() || !nycode.getActiveTools().includes("team")) return;
		if (addPromptSection(event, "team", GUIDE)) return;
		return { systemPrompt: `${event.systemPrompt}\n\n## Team\n\n${GUIDE}` };
	});
	nycode.on("session_shutdown", () => stopTeamTimer());

	if (subagentDepth() > 0) return;
	nycode.registerCommand("team", {
		description: "Agent team mode: /team on|off|status",
		handler: async (args, ctx) => /* NOSONAR typescript:S7503 - handler type is Promise<void> */ {
			const word = args.trim().toLowerCase();
			if (word === "on" || word === "off") {
				if (word === "on") {
					process.env.NYCODE_TEAMS = "1";
					registerTool();
					setTool(true);
					startTeamTimer(nycode);
				} else {
					process.env.NYCODE_TEAMS = "0";
					stopTeamTimer();
					setTool(false);
				}
				ctx.ui.notify(`team mode ${word}${word === "on" ? " (agents started from now on join it)" : ""}`, "info");
				return;
			}
			const dir = currentFleetDir();
			const live = dir ? roster(dir).filter((r) => r.state === "running").length : 0;
			ctx.ui.notify(
				`team mode ${teamEnabled() ? "on" : "off"}; ${live} running member${live === 1 ? "" : "s"}`,
				"info",
			);
		},
	});
}
