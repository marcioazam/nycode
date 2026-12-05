import { describe, expect, it, vi } from "vitest";
import planModeExtension from "../../../../../examples/extensions/agent-workflows/plan-mode/index.ts";
import type { ExtensionAPI, ExtensionContext } from "../../../../../src/core/extensions/types.ts";

type EventHandler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;

function createPlanModeHarness(options: {
	planFlag?: boolean;
	initialTools?: string[];
	sessionEntries?: Array<{ type: string; customType?: string; data?: unknown }>;
}) {
	const handlers = new Map<string, EventHandler>();
	let activeTools = [...(options.initialTools ?? ["read", "bash", "edit", "write", "grep", "find", "ls"])];

	const setActiveTools = vi.fn((tools: string[]) => {
		activeTools = [...tools];
	});
	const setStatus = vi.fn();
	const setWidget = vi.fn();
	const notify = vi.fn();

	const api = {
		registerFlag() {},
		getFlag(name: string) {
			return name === "plan" ? (options.planFlag ?? false) : undefined;
		},
		getActiveTools: () => [...activeTools],
		setActiveTools,
		appendEntry() {},
		registerCommand() {},
		registerShortcut() {},
		sendMessage() {},
		sendUserMessage() {},
		on(event: string, handler: EventHandler) {
			handlers.set(event, handler);
		},
	} as unknown as ExtensionAPI;

	planModeExtension(api);

	const ctx = {
		hasUI: true,
		sessionManager: {
			getEntries: () => options.sessionEntries ?? [],
		},
		ui: {
			setStatus,
			setWidget,
			notify,
			theme: {
				fg: (_color: string, text: string) => text,
				strikethrough: (text: string) => text,
			},
		},
	} as unknown as ExtensionContext;

	return {
		handlers,
		ctx,
		setActiveTools,
		setStatus,
		getActiveTools: () => activeTools,
	};
}

describe("examples/extensions/agent-workflows/plan-mode Wave L3-A fixes", () => {
	describe("S02R0-014: --plan CLI flag takes precedence over persisted session state on resume", () => {
		it("enables plan mode and disables write tools when resuming a session with enabled:false and --plan", async () => {
			const h = createPlanModeHarness({
				planFlag: true,
				sessionEntries: [
					{
						type: "custom",
						customType: "plan-mode",
						data: { enabled: false, executing: false, todos: [] },
					},
				],
			});

			await h.handlers.get("session_start")!({}, h.ctx);

			expect(h.setActiveTools).toHaveBeenCalled();
			expect(h.getActiveTools()).not.toContain("edit");
			expect(h.getActiveTools()).not.toContain("write");
			expect(h.setStatus).toHaveBeenCalledWith("plan-mode", "⏸ plan");

			const blocked = await h.handlers.get("tool_call")!(
				{ toolName: "bash", input: { command: "rm -rf /tmp/nonexistent" } },
				h.ctx,
			);
			expect(blocked).toMatchObject({ block: true });

			const injected = await h.handlers.get("before_agent_start")!({ messageType: "user" }, h.ctx);
			expect(injected).toMatchObject({
				message: { customType: "plan-mode-context" },
			});
		});

		it("overrides persisted executing:true when --plan is explicitly passed on resume", async () => {
			const h = createPlanModeHarness({
				planFlag: true,
				sessionEntries: [
					{
						type: "custom",
						customType: "plan-mode",
						data: {
							enabled: false,
							executing: true,
							todos: [{ step: 1, text: "Step one", completed: false }],
						},
					},
				],
			});

			await h.handlers.get("session_start")!({}, h.ctx);

			expect(h.getActiveTools()).not.toContain("edit");
			expect(h.getActiveTools()).not.toContain("write");
			expect(h.setStatus).toHaveBeenCalledWith("plan-mode", "⏸ plan");
		});

		it("still restores persisted enabled:true when --plan flag is not set", async () => {
			const h = createPlanModeHarness({
				planFlag: false,
				sessionEntries: [
					{
						type: "custom",
						customType: "plan-mode",
						data: { enabled: true, executing: false, todos: [] },
					},
				],
			});

			await h.handlers.get("session_start")!({}, h.ctx);

			expect(h.getActiveTools()).not.toContain("edit");
			expect(h.getActiveTools()).not.toContain("write");
			expect(h.setStatus).toHaveBeenCalledWith("plan-mode", "⏸ plan");
		});
	});

	describe("S02R0-015: context filter preserves genuine user messages mentioning [PLAN MODE ACTIVE]", () => {
		it("removes custom plan-mode-context messages while keeping user messages containing the literal text", async () => {
			const h = createPlanModeHarness({ planFlag: false });
			await h.handlers.get("session_start")!({}, h.ctx);

			const userStringMsg = {
				role: "user",
				content: "What does the [PLAN MODE ACTIVE] banner mean?",
				timestamp: 1,
			};
			const userArrayMsg = {
				role: "user",
				content: [{ type: "text", text: "I saw [PLAN MODE ACTIVE] in logs earlier." }],
				timestamp: 2,
			};
			const injectedCustomMsg = {
				role: "custom",
				customType: "plan-mode-context",
				content: "[PLAN MODE ACTIVE]\nYou are in plan mode...",
				display: false,
				timestamp: 3,
			};
			const assistantMsg = {
				role: "assistant",
				content: [{ type: "text", text: "Sure, let me explain." }],
				timestamp: 4,
			};

			const result = (await h.handlers.get("context")!(
				{ messages: [userStringMsg, userArrayMsg, injectedCustomMsg, assistantMsg] },
				h.ctx,
			)) as { messages: unknown[] };

			expect(result.messages).toEqual([userStringMsg, userArrayMsg, assistantMsg]);
		});
	});
});
