import { describe, expect, it } from "vitest";
import todoExtension from "../../../../examples/extensions/tools/todo.ts";
import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionToolContext,
	ToolDefinition,
} from "../../../../src/core/extensions/types.ts";

interface TodoItem {
	id: number;
	text: string;
	done: boolean;
}

interface TodoDetails {
	action: "list" | "add" | "toggle" | "clear";
	todos: TodoItem[];
	nextId: number;
	error?: string;
}

interface BranchEntry {
	type: "message";
	message: {
		role: "toolResult";
		toolName: "todo";
		details?: TodoDetails;
	};
}

function setupTodoExtension() {
	let registeredTool: ToolDefinition | undefined;
	const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => Promise<void>>();
	const api = {
		registerTool(def: ToolDefinition) {
			registeredTool = def;
		},
		registerCommand() {},
		on(event: string, handler: (event: unknown, ctx: ExtensionContext) => Promise<void>) {
			handlers.set(event, handler);
		},
	} as unknown as ExtensionAPI;

	todoExtension(api);
	if (!registeredTool) throw new Error("todo extension did not register todo tool");
	return { tool: registeredTool, handlers };
}

function makeBranchContext(entries: BranchEntry[]): ExtensionContext {
	return {
		sessionManager: {
			getBranch: () => entries,
		},
	} as unknown as ExtensionContext;
}

describe("example todo extension branch snapshot isolation (S02R1-17)", () => {
	it("preserves earlier snapshots across toggles and replays branch-accurate state", async () => {
		const { tool, handlers } = setupTodoExtension();
		const toolCtx = {} as ExtensionToolContext;

		const addResult = await tool.execute(
			"call-1",
			{ action: "add", text: "Write tests" },
			undefined,
			undefined,
			toolCtx,
		);
		const addDetails = addResult.details as TodoDetails;
		expect(addDetails.todos).toEqual([{ id: 1, text: "Write tests", done: false }]);

		const toggleResult = await tool.execute("call-2", { action: "toggle", id: 1 }, undefined, undefined, toolCtx);
		const toggleDetails = toggleResult.details as TodoDetails;
		expect(toggleDetails.todos).toEqual([{ id: 1, text: "Write tests", done: true }]);

		// Earlier snapshot must not have been mutated by toggle, nor share object identity.
		expect(addDetails.todos[0]?.done).toBe(false);
		expect(addDetails.todos[0]).not.toBe(toggleDetails.todos[0]);

		// Simulate live session branch entries retaining toolResult.details by reference.
		const addEntry: BranchEntry = {
			type: "message",
			message: { role: "toolResult", toolName: "todo", details: addDetails },
		};
		const toggleEntry: BranchEntry = {
			type: "message",
			message: { role: "toolResult", toolName: "todo", details: toggleDetails },
		};

		const onSessionTree = handlers.get("session_tree");
		expect(onSessionTree).toBeDefined();

		// Rewind to the branch ending right after add -> must replay done: false.
		await onSessionTree!({}, makeBranchContext([addEntry]));
		const listAtAdd = await tool.execute("call-3", { action: "list" }, undefined, undefined, toolCtx);
		expect((listAtAdd.details as TodoDetails).todos).toEqual([{ id: 1, text: "Write tests", done: false }]);

		// Mutating after rewind must not alias or mutate the stored addEntry snapshot either.
		await tool.execute("call-4", { action: "toggle", id: 1 }, undefined, undefined, toolCtx);
		expect(addEntry.message.details?.todos).toEqual([{ id: 1, text: "Write tests", done: false }]);

		// Reconstruct on the full original branch -> must replay done: true.
		await onSessionTree!({}, makeBranchContext([addEntry, toggleEntry]));
		const listAtToggle = await tool.execute("call-5", { action: "list" }, undefined, undefined, toolCtx);
		expect((listAtToggle.details as TodoDetails).todos).toEqual([{ id: 1, text: "Write tests", done: true }]);
	});
});
