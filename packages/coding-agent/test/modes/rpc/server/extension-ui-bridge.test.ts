// The extension UI bridge of RPC mode: dialogs go to the client and its answers are wire input.

import { describe, expect, it, vi } from "vitest";
import { RpcControlPlane } from "../../../../src/modes/rpc/rpc-control.ts";
import type { RpcExtensionUIResponse } from "../../../../src/modes/rpc/rpc-types.ts";
import { createExtensionUiBridge } from "../../../../src/modes/rpc/server/extension-ui-bridge.ts";

vi.mock("../../../../src/modes/interactive/theme/theme.js", () => ({ theme: {} }));

function setup() {
	const sent: Array<{ id: string; method: string }> = [];
	const bridge = createExtensionUiBridge(
		(message) => sent.push(message as { id: string; method: string }),
		new RpcControlPlane(() => {}),
	);
	return { sent, bridge, ui: bridge.createUiContext() };
}

function firstRequestId(sent: Array<{ id: string }>): string {
	const first = sent[0];
	if (!first) throw new Error("no extension_ui_request was sent");
	return first.id;
}

// A client answer as it comes off the wire: the fields are not checked by the type system.
function wireAnswer(id: string, fields: Record<string, unknown>): RpcExtensionUIResponse {
	return { type: "extension_ui_response", id, ...fields } as unknown as RpcExtensionUIResponse;
}

describe("RPC extension UI bridge", () => {
	it.each([
		{ fields: { confirmed: true }, expected: true },
		{ fields: { confirmed: false }, expected: false },
		{ fields: { cancelled: true }, expected: false },
		// Wire input: only the boolean true approves; a truthy string must not.
		{ fields: { confirmed: "yes" }, expected: false },
		{ fields: { confirmed: 1 }, expected: false },
		{ fields: { value: "yes" }, expected: false },
	])("answers confirm with $expected for $fields", async ({ fields, expected }) => {
		const { sent, bridge, ui } = setup();
		const answer = ui.confirm("Allow?", "run it");
		await vi.waitFor(() => expect(sent).toHaveLength(1));

		bridge.resolveResponse(wireAnswer(firstRequestId(sent), fields));

		await expect(answer).resolves.toBe(expected);
	});

	it.each([
		{ fields: { value: "b" }, expected: "b" },
		{ fields: { cancelled: true }, expected: undefined },
		// Wire input: a value that is not a string reads as a cancellation.
		{ fields: { value: 42 }, expected: undefined },
		{ fields: { confirmed: true }, expected: undefined },
	])("answers select with $expected for $fields", async ({ fields, expected }) => {
		const { sent, bridge, ui } = setup();
		const answer = ui.select("Pick", ["a", "b"]);
		expect(sent).toHaveLength(1);

		bridge.resolveResponse(wireAnswer(firstRequestId(sent), fields));

		await expect(answer).resolves.toBe(expected);
	});

	it("ignores an answer for an unknown request and cancels an open dialog by id", async () => {
		const { sent, bridge, ui } = setup();
		const answer = ui.input("Name", "x");

		bridge.resolveResponse(wireAnswer("nobody", { value: "late" }));
		expect(bridge.cancelRequest("nobody")).toBe(false);
		expect(bridge.cancelRequest(firstRequestId(sent))).toBe(true);

		await expect(answer).resolves.toBeUndefined();
	});

	it("ends every open dialog with its default answer when closing", async () => {
		const { sent, bridge, ui } = setup();
		const select = ui.select("Pick", ["a"]);
		const editor = ui.editor("Edit", "text");
		expect(sent.map((message) => message.method)).toEqual(["select", "editor"]);

		bridge.cancelAll();

		await expect(select).resolves.toBeUndefined();
		await expect(editor).resolves.toBeUndefined();
	});
});
