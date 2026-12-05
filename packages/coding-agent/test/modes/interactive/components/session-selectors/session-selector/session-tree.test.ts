import { describe, expect, it } from "vitest";
import type { SessionInfo } from "../../../../../../src/core/session/session-manager.ts";
import {
	buildSessionTree,
	flattenSessionTree,
} from "../../../../../../src/modes/interactive/components/session-selectors/session-selector/session-tree.ts";

function session(id: string, parent?: string, modified = 0): SessionInfo {
	return {
		path: `/nonexistent-session-tree/${id}.jsonl`,
		id,
		cwd: "",
		name: undefined,
		parentSessionPath: parent === undefined ? undefined : `/nonexistent-session-tree/${parent}.jsonl`,
		created: new Date(0),
		modified: new Date(modified),
		messageCount: 1,
		firstMessage: id,
		allMessagesText: id,
	};
}

const rows = (sessions: SessionInfo[]) =>
	flattenSessionTree(buildSessionTree(sessions)).map((node) => `${"  ".repeat(node.depth)}${node.session.id}`);

describe("buildSessionTree", () => {
	it("nests a fork under its parent and orders roots by the latest activity in their subtree", () => {
		expect(rows([session("a", undefined, 1), session("b", "a", 5), session("c", undefined, 3)])).toEqual([
			"a",
			"  b",
			"c",
		]);
	});

	// Session files that name each other as parent used to hide every session of the loop.
	it("shows each session of a parent loop as a root", () => {
		expect(rows([session("a", "b", 2), session("b", "a", 1)])).toEqual(["a", "b"]);
	});

	it("shows a session that names itself as parent as a root", () => {
		expect(rows([session("a", "a")])).toEqual(["a"]);
	});

	it("keeps a fork of a session in a loop under that session", () => {
		expect(rows([session("a", "b", 2), session("b", "a", 1), session("c", "a", 0)])).toEqual(["a", "  c", "b"]);
	});

	// The same file listed twice used to show twice.
	it("shows a session listed twice once", () => {
		expect(rows([session("a"), session("a")])).toEqual(["a"]);
	});
});
