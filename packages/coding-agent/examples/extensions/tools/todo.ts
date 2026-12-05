/**
 * Todo Extension - Demonstrates state management via session entries
 *
 * This extension:
 * - Registers a `todo` tool for the LLM to manage todos
 * - Registers a `/todos` command for users to view the list
 *
 * State is stored in tool result details (not external files), which allows
 * proper branching - when you branch, the todo state is automatically
 * correct for that point in history.
 */

import { StringEnum } from "@nycode/ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@nycode/coding-agent";
import { matchesKey, Text, truncateToWidth } from "@nycode/tui";
import { Type } from "typebox";

interface Todo {
	id: number;
	text: string;
	done: boolean;
}

interface TodoDetails {
	action: "list" | "add" | "toggle" | "clear";
	todos: Todo[];
	nextId: number;
	error?: string;
}

const TodoParams = Type.Object({
	action: StringEnum(["list", "add", "toggle", "clear"] as const),
	text: Type.Optional(Type.String({ description: "Todo text (for add)" })),
	id: Type.Optional(Type.Number({ description: "Todo ID (for toggle)" })),
});

const TERMINAL_SEQ_RE =
	/\u001b(?:\][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)|[P^_X][^\u001b\u009c]*(?:\u001b\\|\u009c)|\[[0-9:;<=>?]*[ -/]*[@-~])|\u009b[0-9:;<=>?]*[ -/]*[@-~]|[\u0090\u0098\u009d\u009e\u009f][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g;

function sanitizePlainText(text: string): string {
	return text
		.replace(TERMINAL_SEQ_RE, "")
		.replace(/\r/g, "")
		.replace(/\t/g, "   ")
		.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");
}

function sanitizeInline(text: string): string {
	return text
		.replace(TERMINAL_SEQ_RE, "")
		.replace(/\r/g, "")
		.replace(/[\n\t]+/g, " ")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

/**
 * UI component for the /todos command
 */
class TodoListComponent {
	private todos: Todo[];
	private theme: Theme;
	private onClose: () => void;
	private cachedWidth?: number;
	private cachedLines?: string[];

	constructor(todos: Todo[], theme: Theme, onClose: () => void) {
		this.todos = todos;
		this.theme = theme;
		this.onClose = onClose;
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
			this.onClose();
		}
	}

	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width) {
			return this.cachedLines;
		}

		const lines: string[] = [];
		const th = this.theme;

		lines.push("");
		const title = th.fg("accent", " Todos ");
		const headerLine =
			th.fg("borderMuted", "─".repeat(3)) + title + th.fg("borderMuted", "─".repeat(Math.max(0, width - 10)));
		lines.push(truncateToWidth(headerLine, width));
		lines.push("");

		if (this.todos.length === 0) {
			lines.push(truncateToWidth(`  ${th.fg("dim", "No todos yet. Ask the agent to add some!")}`, width));
		} else {
			const done = this.todos.filter((t) => t.done).length;
			const total = this.todos.length;
			lines.push(truncateToWidth(`  ${th.fg("muted", `${done}/${total} completed`)}`, width));
			lines.push("");

			for (const todo of this.todos) {
				const check = todo.done ? th.fg("success", "✓") : th.fg("dim", "○");
				const id = th.fg("accent", `#${sanitizeInline(String(todo.id))}`);
				const safeText = sanitizeInline(todo.text);
				const text = todo.done ? th.fg("dim", safeText) : th.fg("text", safeText);
				lines.push(truncateToWidth(`  ${check} ${id} ${text}`, width));
			}
		}

		lines.push("");
		lines.push(truncateToWidth(`  ${th.fg("dim", "Press Escape to close")}`, width));
		lines.push("");

		this.cachedWidth = width;
		this.cachedLines = lines;
		return lines;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}
}

export default function (nycode: ExtensionAPI) {
	// In-memory state (reconstructed from session on load)
	let todos: Todo[] = [];
	let nextId = 1;

	// Session entries retain toolResult.details by reference, so every snapshot
	// and reconstruction copies each Todo object rather than sharing references.
	const snapshot = (items: Todo[] = todos): Todo[] => items.map((t) => ({ ...t }));

	/**
	 * Reconstruct state from session entries.
	 * Scans tool results for this tool and applies them in order.
	 */
	const reconstructState = (ctx: ExtensionContext) => {
		todos = [];
		nextId = 1;

		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "message") continue;
			const msg = entry.message;
			if (msg.role !== "toolResult" || msg.toolName !== "todo") continue;

			const details = msg.details as TodoDetails | undefined;
			if (details) {
				todos = snapshot(details.todos);
				nextId = details.nextId;
			}
		}
	};

	// Reconstruct state on session events
	nycode.on("session_start", async (_event, ctx) => reconstructState(ctx));
	nycode.on("session_tree", async (_event, ctx) => reconstructState(ctx));

	// Register the todo tool for the LLM
	nycode.registerTool({
		name: "todo",
		label: "Todo",
		description: "Manage a todo list. Actions: list, add (text), toggle (id), clear",
		parameters: TodoParams,

		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			switch (params.action) {
				case "list":
					return {
						content: [
							{
								type: "text",
								text: todos.length
									? todos.map((t) => `[${t.done ? "x" : " "}] #${t.id}: ${t.text}`).join("\n")
									: "No todos",
							},
						],
						details: { action: "list", todos: snapshot(), nextId } as TodoDetails,
					};

				case "add": {
					if (!params.text) {
						return {
							content: [{ type: "text", text: "Error: text required for add" }],
							details: { action: "add", todos: snapshot(), nextId, error: "text required" } as TodoDetails,
						};
					}
					const newTodo: Todo = { id: nextId++, text: params.text, done: false };
					todos.push(newTodo);
					return {
						content: [{ type: "text", text: `Added todo #${newTodo.id}: ${newTodo.text}` }],
						details: { action: "add", todos: snapshot(), nextId } as TodoDetails,
					};
				}

				case "toggle": {
					if (params.id === undefined) {
						return {
							content: [{ type: "text", text: "Error: id required for toggle" }],
							details: { action: "toggle", todos: snapshot(), nextId, error: "id required" } as TodoDetails,
						};
					}
					const todoIndex = todos.findIndex((t) => t.id === params.id);
					if (todoIndex === -1) {
						return {
							content: [{ type: "text", text: `Todo #${params.id} not found` }],
							details: {
								action: "toggle",
								todos: snapshot(),
								nextId,
								error: `#${params.id} not found`,
							} as TodoDetails,
						};
					}
					const toggled: Todo = { ...todos[todoIndex], done: !todos[todoIndex].done };
					todos[todoIndex] = toggled;
					return {
						content: [
							{ type: "text", text: `Todo #${toggled.id} ${toggled.done ? "completed" : "uncompleted"}` },
						],
						details: { action: "toggle", todos: snapshot(), nextId } as TodoDetails,
					};
				}

				case "clear": {
					const count = todos.length;
					todos = [];
					nextId = 1;
					return {
						content: [{ type: "text", text: `Cleared ${count} todos` }],
						details: { action: "clear", todos: [], nextId: 1 } as TodoDetails,
					};
				}

				default:
					return {
						content: [{ type: "text", text: `Unknown action: ${params.action}` }],
						details: {
							action: "list",
							todos: snapshot(),
							nextId,
							error: `unknown action: ${params.action}`,
						} as TodoDetails,
					};
			}
		},

		renderCall(args, theme, _context) {
			let text =
				theme.fg("toolTitle", theme.bold("todo ")) + theme.fg("muted", sanitizeInline(String(args.action ?? "")));
			if (args.text) text += ` ${theme.fg("dim", `"${sanitizeInline(args.text)}"`)}`;
			if (args.id !== undefined) text += ` ${theme.fg("accent", `#${sanitizeInline(String(args.id))}`)}`;
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme, _context) {
			const details = result.details as TodoDetails | undefined;
			if (!details) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? sanitizePlainText(text.text) : "", 0, 0);
			}

			if (details.error) {
				return new Text(theme.fg("error", `Error: ${sanitizeInline(details.error)}`), 0, 0);
			}

			const todoList = details.todos;

			switch (details.action) {
				case "list": {
					if (todoList.length === 0) {
						return new Text(theme.fg("dim", "No todos"), 0, 0);
					}
					let listText = theme.fg("muted", `${todoList.length} todo(s):`);
					const display = expanded ? todoList : todoList.slice(0, 5);
					for (const t of display) {
						const check = t.done ? theme.fg("success", "✓") : theme.fg("dim", "○");
						const safeText = sanitizeInline(t.text);
						const itemText = t.done ? theme.fg("dim", safeText) : theme.fg("muted", safeText);
						listText += `\n${check} ${theme.fg("accent", `#${sanitizeInline(String(t.id))}`)} ${itemText}`;
					}
					if (!expanded && todoList.length > 5) {
						listText += `\n${theme.fg("dim", `... ${todoList.length - 5} more`)}`;
					}
					return new Text(listText, 0, 0);
				}

				case "add": {
					const added = todoList[todoList.length - 1];
					return new Text(
						theme.fg("success", "✓ Added ") +
							theme.fg("accent", `#${sanitizeInline(String(added.id))}`) +
							" " +
							theme.fg("muted", sanitizeInline(added.text)),
						0,
						0,
					);
				}

				case "toggle": {
					const text = result.content[0];
					const msg = text?.type === "text" ? sanitizePlainText(text.text) : "";
					return new Text(theme.fg("success", "✓ ") + theme.fg("muted", msg), 0, 0);
				}

				case "clear":
					return new Text(theme.fg("success", "✓ ") + theme.fg("muted", "Cleared all todos"), 0, 0);

				default:
					return new Text(
						result.content[0]?.type === "text"
							? theme.fg("error", sanitizePlainText(result.content[0].text))
							: "",
						0,
						0,
					);
			}
		},
	});

	// Register the /todos command for users
	nycode.registerCommand("todos", {
		description: "Show all todos on the current branch",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/todos requires interactive mode", "error");
				return;
			}

			await ctx.ui.custom<void>((_tui, theme, _kb, done) => {
				return new TodoListComponent(snapshot(), theme, () => done());
			});
		},
	});
}
