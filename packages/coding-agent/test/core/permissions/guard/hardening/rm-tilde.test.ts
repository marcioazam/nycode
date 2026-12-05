// S01-005: recursive rm targets with tilde expansion, ~user, ~+, $HOME/${HOME}, and parent traversal.
import * as os from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catastrophicRmTarget } from "../../../../../src/core/permissions/guard/bash/commands.ts";
import { decide } from "../../../../../src/core/permissions/guard/decide.ts";

const HOME = ["", "home", "guard-test-user"].join("/");
const PROJECT = "/tmp/guard-project";
const CURRENT_USER = os.userInfo().username;
const LITERAL_HOME_BRACE = ["$", "{HOME}"].join("");
const LITERAL_HOME_MOD = ["$", "{HOME%/}"].join("");
let savedHome: string | undefined;

beforeAll(() => {
	savedHome = process.env.HOME;
	process.env.HOME = HOME;
});

afterAll(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
});

const bash = (command: string, bypass = false, cwd = PROJECT) =>
	decide({ tool: "Bash", input: { command }, cwd, project: PROJECT, bypass }).kind;

describe("S01-005: recursive rm tilde and home traversal denial", () => {
	const CATASTROPHIC_DENY = [
		"rm -r ~root",
		"rm -r ~root/",
		"rm -r ~root/*",
		"rm -r ~root/..",
		"rm -rf ~root/",
		"rm -r ~/../",
		"rm -r ~/..",
		"rm -r ~/../..",
		"rm -r ~/a/..",
		"rm -r ~/../../etc",
		`rm -r ~${CURRENT_USER}`,
		`rm -r ~${CURRENT_USER}/`,
		`rm -r ~${CURRENT_USER}/..`,
		`rm -r ~${CURRENT_USER}/../..`,
		`rm -r ~${CURRENT_USER}/a/..`,
		`rm -r ${LITERAL_HOME_BRACE}`,
		`rm -rf ${LITERAL_HOME_BRACE}`,
		"rm -r $HOME/..",
		"rm -rf $HOME/..",
		`rm -r ${LITERAL_HOME_BRACE}/..`,
		`rm -r ${LITERAL_HOME_BRACE}/../..`,
		`rm -r ${LITERAL_HOME_MOD}`,
		`rm -r ${LITERAL_HOME_MOD}/..`,
		"rm -r ~no-such-user-s01-005",
		"rm -r ~no-such-user-s01-005/",
		"rm -r ~no-such-user-s01-005/*",
		"rm -r ~no-such-user-s01-005/..",
		"rm -r ~no-such-user-s01-005/a/..",
		"rm -r ~-",
		"rm -r ~-/..",
		"rm -r /Users",
		"rm -r ~+/../..",
	];

	const SAFE_NEIGHBORS = [
		"rm -r ~/x",
		"rm -r ~/a/b",
		"rm -r ~/tmp/foo",
		`rm -r ~${CURRENT_USER}/subdir`,
		"rm -r ~no-such-user-s01-005/subdir",
		"rm -r $HOME/x",
		`rm -r ${LITERAL_HOME_BRACE}/x`,
		`rm -r ${LITERAL_HOME_MOD}/x`,
		"rm -r /tmp/x",
	];

	it.each(CATASTROPHIC_DENY)("denies %j even under bypass", (command) => {
		expect(bash(command, true)).toBe("deny");
		expect(bash(command, false)).toBe("deny");
	});

	it.each(SAFE_NEIGHBORS)("keeps safe neighbor %j as ask (and allow under bypass)", (command) => {
		expect(bash(command, false)).toBe("ask");
		expect(bash(command, true)).toBe("allow");
	});

	it("expands ~+ against cwd before checking catastrophic targets", () => {
		expect(bash("rm -r ~+", true, HOME)).toBe("deny");
		expect(bash("rm -r ~+/..", true, HOME)).toBe("deny");
		expect(bash("rm -r ~+", true, "/")).toBe("deny");
		expect(bash("rm -r ~+/..", true, `${HOME}/project`)).toBe("deny");
		expect(bash("rm -r ~+/../..", true, `${HOME}/project`)).toBe("deny");
		expect(bash("rm -r ~+/build", false, `${HOME}/project`)).toBe("ask");
		expect(bash("rm -r ~+/build", true, `${HOME}/project`)).toBe("allow");
	});

	it("denies ~/../ even when HOME is under /tmp", () => {
		const prev = process.env.HOME;
		process.env.HOME = "/tmp/nycode-custom-home";
		try {
			expect(bash("rm -r ~/../", true)).toBe("deny");
			expect(bash("rm -r $HOME/..", true)).toBe("deny");
			expect(bash("rm -r ~/x", true)).toBe("allow");
		} finally {
			process.env.HOME = prev;
		}
	});

	it("flags tilde and home traversal targets in catastrophicRmTarget directly", () => {
		expect(catastrophicRmTarget("~root")).toBe(true);
		expect(catastrophicRmTarget("~/../")).toBe(true);
		expect(catastrophicRmTarget(`~${CURRENT_USER}`)).toBe(true);
		expect(catastrophicRmTarget(LITERAL_HOME_BRACE)).toBe(true);
		expect(catastrophicRmTarget("$HOME/..")).toBe(true);
		expect(catastrophicRmTarget("~/x")).toBe(false);
	});
});
