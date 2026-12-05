/**
 * Plan task parsing, step completion tracking, and persisted plan-state restoration.
 */

export interface TodoItem {
	step: number;
	text: string;
	completed: boolean;
	/** Todo mode only: the todo tool marks it in progress (false: pending). Unset in plan mode. */
	doing?: boolean;
	/** Shown by the Plan table when set: a step that is neither done nor in progress. */
	status?: "blocked" | "failed" | "skipped";
	/** Reason, question or error of a blocked/failed/skipped step (or any step): the Plan table prints it under the row. */
	note?: string;
	/** Subagent running the step; shown by the Plan table when set. */
	agent?: string;
	/** The '-' bullets under the task in the plan text, one per line (plan modal and drawer); absent when it has none. */
	description?: string;
}

const TODO_STATUS_MARKS: Record<string, TodoItem["status"]> = {
	failed: "failed",
	blocked: "blocked",
	cancelled: "skipped",
};

/** The todo tool's `nycode:todos` payload as Plan rows: cancelled shows as skipped, failed/blocked as is, reason as the note. */
export function todosToItems(
	todos: ReadonlyArray<{ id: number; text: string; status: string; reason?: string }>,
): TodoItem[] {
	return todos.map((t) => {
		const status = Object.hasOwn(TODO_STATUS_MARKS, t.status) ? TODO_STATUS_MARKS[t.status] : undefined;
		return {
			step: t.id,
			text: t.text,
			completed: t.status === "completed",
			doing: t.status === "in_progress",
			...(status !== undefined ? { status } : {}),
			...(status !== undefined && t.reason !== undefined ? { note: t.reason } : {}),
		};
	});
}

/** Progress of todo rows (todosToItems): cancelled todos arrive as skipped and leave the count, like todo/status.ts todoProgress. */
export function todoRowsProgress(items: readonly TodoItem[]): { done: number; total: number } {
	const scope = items.filter((i) => i.status !== "skipped");
	return { done: scope.filter((i) => i.completed).length, total: scope.length };
}

/** The plan state persisted in a session entry, once each field has been checked.
 * A field the restore cannot recognize is simply absent, so the caller keeps its
 * current value. */
export interface RestoredPlanState {
	enabled?: boolean;
	todos?: TodoItem[];
	executing?: boolean;
	savedTools?: string[];
}

const VALID_ITEM_STATUSES = new Set<string>(["blocked", "failed", "skipped"]);

const isTodoItem = (value: unknown): value is TodoItem => {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const item = value as Record<string, unknown>;
	return (
		typeof item.step === "number" &&
		Number.isFinite(item.step) &&
		typeof item.text === "string" &&
		typeof item.completed === "boolean" &&
		(item.doing === undefined || typeof item.doing === "boolean") &&
		(item.status === undefined || (typeof item.status === "string" && VALID_ITEM_STATUSES.has(item.status))) &&
		(item.note === undefined || typeof item.note === "string") &&
		(item.agent === undefined || typeof item.agent === "string") &&
		(item.description === undefined || typeof item.description === "string")
	);
};

/** Read a persisted plan-mode entry, keeping only fields of the expected shape.
 * The session file is data on disk, and `savedTools` feeds the active tool set: a
 * string there would be spread character by character into the tool gating, and a
 * non-array `todos` throws on the first restore that iterates it. */
export function restoredPlanState(data: unknown): RestoredPlanState {
	if (data === null || typeof data !== "object" || Array.isArray(data)) return {};
	const raw = data as Record<string, unknown>;
	const state: RestoredPlanState = {};
	if (typeof raw.enabled === "boolean") state.enabled = raw.enabled;
	if (typeof raw.executing === "boolean") state.executing = raw.executing;
	if (Array.isArray(raw.todos) && raw.todos.every(isTodoItem)) state.todos = raw.todos;
	if (Array.isArray(raw.savedTools) && raw.savedTools.every((tool) => typeof tool === "string"))
		state.savedTools = raw.savedTools;
	return state;
}

export function cleanStepText(text: string, cut = true): string {
	let cleaned = text
		.replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1") // Remove bold/italic
		.replace(/`([^`]+)`/g, "$1") // Remove code
		.replace(
			/^(Use|Run|Execute|Create|Write|Read|Check|Verify|Update|Modify|Add|Remove|Delete|Install)\s+(the\s+)?/i,
			"",
		)
		.replace(/\s+/g, " ")
		.trim();

	if (cleaned.length > 0) {
		cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	}
	if (cut && cleaned.length > 50) {
		cleaned = `${cleaned.slice(0, 47)}...`;
	}
	return cleaned;
}

// Anchored to line start (m flag) so a prose line merely ending in "plan:" is not taken
// for the header, which would slice the plan section mid-list and drop earlier steps.
// Horizontal whitespace only ([^\S\n]): \s would include \n itself and overlap the
// following \n. The runs are bounded rather than unbounded: an unbounded run retried
// from every position on a long whitespace-only line is what backtracks super-linearly,
// and a real header carries at most a few spaces of indentation.
export const PLAN_HEADER = /^[^\S\n]{0,8}\*{0,2}Plan:\*{0,2}[^\S\n]{0,8}\n/im;
export const LINT_LINE_MAX = 1000;

const isBlank = (ch: string | undefined): boolean => ch !== undefined && ch !== "\n" && ch.trim() === "";

/**
 * Text of a `1. step` / `2) step` line, stopping at an inline `*`, or undefined when
 * the line is not a numbered step. Scanned rather than matched: the equivalent
 * pattern needs adjacent quantifiers over overlapping classes, which backtracks
 * super-linearly on a long line that turns out not to be a step.
 */
export function numberedMarker(line: string): { num: string; start: number } | undefined {
	let i = 0;
	while (isBlank(line[i])) i++;

	const digitsStart = i;
	for (;;) {
		const ch = line[i];
		if (ch === undefined || ch < "0" || ch > "9") break;
		i++;
	}
	if (i === digitsStart) return undefined;
	const num = line.slice(digitsStart, i);

	if (line[i] !== "." && line[i] !== ")") return undefined;
	i++;

	const spaceStart = i;
	while (isBlank(line[i])) i++;
	if (i === spaceStart) return undefined; // the marker must be followed by whitespace
	return { num, start: i };
}

export function numberedStepText(line: string): string | undefined {
	const marker = numberedMarker(line);
	if (!marker) return undefined;
	let i = marker.start;

	for (let stars = 0; stars < 2 && line[i] === "*"; stars++) i++;
	const first = line[i];
	if (first === undefined || first === "*" || isBlank(first)) return undefined;

	const rest = line.slice(i);
	const star = rest.indexOf("*");
	return star === -1 ? rest : rest.slice(0, star);
}

const DESCRIPTION_MAX = 1200;

export interface PlanTask {
	item: TodoItem;
	/** The number written in the plan (lint messages cite it). */
	num: string;
	/** '-'/'*' bullets under the task. */
	bullets: number;
	lines: string[];
}

/**
 * Numbered tasks of a plan with what follows each one: `-`/`*` bullets and indented continuation
 * lines, up to the next numbered line, a heading or a flush-left prose line. A numbered line that is
 * not accepted as a task ends the previous task's description too.
 */
export function planTasks(message: string): PlanTask[] {
	const tasks: PlanTask[] = [];
	const headerMatch = PLAN_HEADER.exec(message);
	if (!headerMatch) return tasks;

	const planSection = message.slice(message.indexOf(headerMatch[0]) + headerMatch[0].length);
	let current: PlanTask | undefined;

	for (const line of planSection.split("\n")) {
		const marker = numberedMarker(line);
		if (marker) {
			current = undefined;
			const captured = numberedStepText(line);
			if (captured === undefined) continue;
			const text = captured
				.trim()
				.replace(/\*{1,2}$/, "")
				.trim();
			if (text.length > 5 && !text.startsWith("`") && !text.startsWith("/") && !text.startsWith("-")) {
				const cleaned = cleanStepText(text);
				if (cleaned.length > 3) {
					current = {
						item: { step: tasks.length + 1, text: cleaned, completed: false },
						num: marker.num,
						bullets: 0,
						lines: [],
					};
					tasks.push(current);
				}
			}
			continue;
		}
		if (!current) continue;
		const body = line.slice(0, LINT_LINE_MAX).trim();
		if (body === "") continue;
		const bullet = (body[0] === "-" || body[0] === "*") && isBlank(body[1]);
		if (body.startsWith("#") || (!bullet && !isBlank(line[0]))) {
			current = undefined;
			continue;
		}
		const text = (bullet ? body.slice(1) : body)
			.replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1")
			.replace(/`([^`]+)`/g, "$1")
			.replace(/\s+/g, " ")
			.trim();
		if (text === "") continue;
		if (bullet) current.bullets++;
		// A continuation line belongs to the bullet above it: one bullet per line.
		if (bullet || current.lines.length === 0) {
			current.lines.push(text);
		} else {
			const lastIdx = current.lines.length - 1;
			current.lines[lastIdx] = `${current.lines[lastIdx] ?? ""} ${text}`;
		}
	}
	for (const task of tasks) {
		const description = task.lines.join("\n");
		if (description)
			task.item.description =
				description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description;
	}
	return tasks;
}

export function extractTodoItems(message: string): TodoItem[] {
	return planTasks(message).map((task) => task.item);
}

function extractDoneSteps(message: string): number[] {
	const steps: number[] = [];
	for (const match of message.matchAll(/\[DONE:(\d+)\]/gi)) {
		const step = Number(match[1]);
		if (Number.isFinite(step)) steps.push(step);
	}
	return steps;
}

export function markCompletedSteps(text: string, items: TodoItem[]): number {
	const doneSteps = extractDoneSteps(text);
	for (const step of doneSteps) {
		const item = items.find((t) => t.step === step);
		if (item) item.completed = true;
	}
	return doneSteps.length;
}

/**
 * Parse an explicitly submitted plan (from the plan_mode_complete tool) into
 * todo items. Unlike extractTodoItems, the Plan: header is optional because
 * the tool input is already known to be the plan itself.
 */
export function planToTodos(plan: string): TodoItem[] {
	const withHeader = PLAN_HEADER.test(plan) ? plan : `Plan:\n${plan}`;
	return extractTodoItems(withHeader);
}
