import { describe, expect, it } from "vitest";
import { type SelectState, selectKey } from "../../../../src/extensions/_shared/ui/question-nav.ts";

function emptyState(): SelectState {
	return { index: 0, checked: [], expanded: false, mode: "select", exit: 0 };
}

describe("selectKey empty options guard", () => {
	it("does not throw when opts is empty on navigation, confirm, space, or note keys", () => {
		for (const key of ["\r", " ", "n", "g", "G", "\u001b[A", "\u001b[B"]) {
			expect(selectKey(key, emptyState(), [], true)).toBeUndefined();
			expect(selectKey(key, emptyState(), [], false)).toBeUndefined();
		}
		expect(selectKey("s", emptyState(), [], false)).toEqual({
			kind: "done",
			done: { answer: "", wasCustom: false, skipped: true },
		});
		expect(selectKey("d", emptyState(), [], false)).toEqual({ kind: "edit", edit: "delegate" });
	});
});
