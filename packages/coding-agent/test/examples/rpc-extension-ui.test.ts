import type { Component } from "@nycode/tui";
import { describe, expect, it } from "vitest";
import { createExtensionUIController, type ExtensionUIRequest } from "../../examples/rpc-extension-ui.ts";

function setupHarness() {
	const sent: Record<string, unknown>[] = [];
	const logs: string[] = [];
	let activeDialog: Component | null = null;
	let focused: Component | null = null;
	let promptShown = 0;

	const controller = createExtensionUIController({
		send: (obj) => sent.push(obj),
		showDialog: (dialog, focus) => {
			activeDialog = dialog;
			focused = focus ?? dialog;
		},
		showPrompt: () => {
			activeDialog = null;
			focused = null;
			promptShown += 1;
		},
		appendLog: (line) => logs.push(line),
		setEditorText: () => {},
		requestRender: () => {},
		onCtrlD: () => {},
	});

	return {
		controller,
		sent,
		logs,
		getActiveDialog: () => activeDialog,
		getFocused: () => focused,
		getPromptShown: () => promptShown,
	};
}

describe("rpc-extension-ui concurrent extension UI requests (S02R0-001)", () => {
	it("queues concurrent select and confirm requests so both resolve in order", () => {
		const harness = setupHarness();
		const req1: ExtensionUIRequest = {
			type: "extension_ui_request",
			id: "req-1",
			method: "select",
			title: "Pick one",
			options: ["Alpha", "Beta"],
		};
		const req2: ExtensionUIRequest = {
			type: "extension_ui_request",
			id: "req-2",
			method: "confirm",
			title: "Proceed?",
		};

		harness.controller.handleExtensionUI(req1);
		harness.controller.handleExtensionUI(req2);

		// First dialog should still be active and receive the first Enter press.
		const first = harness.getFocused();
		expect(first).not.toBeNull();
		first?.handleInput?.("\r");

		expect(harness.sent).toEqual([{ type: "extension_ui_response", id: "req-1", value: "Alpha" }]);
		// Second dialog should now be open instead of returning to the prompt.
		expect(harness.getPromptShown()).toBe(0);

		const second = harness.getFocused();
		expect(second).not.toBeNull();
		second?.handleInput?.("\r");

		expect(harness.sent).toEqual([
			{ type: "extension_ui_response", id: "req-1", value: "Alpha" },
			{ type: "extension_ui_response", id: "req-2", confirmed: true },
		]);
		expect(harness.getActiveDialog()).toBeNull();
		expect(harness.getPromptShown()).toBe(1);
	});

	it("queues concurrent input and editor requests and preserves cancellation", () => {
		const harness = setupHarness();
		harness.controller.handleExtensionUI({
			type: "extension_ui_request",
			id: "in-1",
			method: "input",
			title: "Name",
		});
		harness.controller.handleExtensionUI({
			type: "extension_ui_request",
			id: "ed-2",
			method: "editor",
			title: "Body",
			prefill: "hello",
		});

		// Cancel first dialog with Escape.
		harness.getFocused()?.handleInput?.("\x1b");
		expect(harness.sent).toEqual([{ type: "extension_ui_response", id: "in-1", cancelled: true }]);

		// Submit second dialog with Enter (uses prefill "hello").
		harness.getFocused()?.handleInput?.("\r");
		expect(harness.sent).toEqual([
			{ type: "extension_ui_response", id: "in-1", cancelled: true },
			{ type: "extension_ui_response", id: "ed-2", value: "hello" },
		]);
		expect(harness.getPromptShown()).toBe(1);
	});

	it("processes fire-and-forget notifications immediately without clobbering an open dialog", () => {
		const harness = setupHarness();
		harness.controller.handleExtensionUI({
			type: "extension_ui_request",
			id: "req-1",
			method: "select",
			title: "Pick one",
			options: ["Alpha", "Beta"],
		});
		const openDialog = harness.getActiveDialog();

		harness.controller.handleExtensionUI({
			type: "extension_ui_request",
			id: "note-1",
			method: "notify",
			message: "Background update",
		});

		expect(harness.logs.some((line) => line.includes("Background update"))).toBe(true);
		expect(harness.getActiveDialog()).toBe(openDialog);
	});
});
