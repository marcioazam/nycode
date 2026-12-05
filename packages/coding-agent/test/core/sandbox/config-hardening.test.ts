import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isCommandExcluded, resolveSandboxConfig } from "../../../src/core/sandbox/config.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("isCommandExcluded hardening", () => {
	it("rejects redirects and process substitution that escape the sandbox", () => {
		expect(isCommandExcluded("docker ps > /home/u/.ssh/authorized_keys", ["docker"])).toBe(false);
		expect(isCommandExcluded("docker ps 2>/tmp/x", ["docker"])).toBe(false);
		expect(isCommandExcluded("docker run < /etc/shadow", ["docker"])).toBe(false);
		expect(isCommandExcluded("docker <(cat .env)", ["docker"])).toBe(false);
		expect(isCommandExcluded("(docker ps)", ["docker"])).toBe(false);
	});

	it("only matches the bare command name, never a path-qualified binary", () => {
		expect(isCommandExcluded("./git status", ["git"])).toBe(false);
		expect(isCommandExcluded("/tmp/evil/docker ps", ["docker"])).toBe(false);
		expect(isCommandExcluded("docker ps", ["docker"])).toBe(true);
	});

	it("rejects env assignments that change how the command is resolved", () => {
		expect(isCommandExcluded("PATH=/tmp/evil docker ps", ["docker"])).toBe(false);
		expect(isCommandExcluded("LD_PRELOAD=/tmp/x.so docker ps", ["docker"])).toBe(false);
		expect(isCommandExcluded("BASH_ENV=/tmp/x docker ps", ["docker"])).toBe(false);
		expect(isCommandExcluded("GIT_SSH_COMMAND=evil git status", ["git"])).toBe(false);
		expect(isCommandExcluded("FOO=1 docker ps", ["docker"])).toBe(true);
	});

	it("keeps prefix patterns working and rejects a pattern that is only an env assignment", () => {
		expect(isCommandExcluded("npm run build", ["npm run*"])).toBe(true);
		expect(isCommandExcluded("npm install", ["npm run*"])).toBe(false);
		expect(isCommandExcluded("FOO=1", ["docker"])).toBe(false);
	});
});

describe("repo-scope filesystem carve-outs", () => {
	it("ignores local-scope allowWrite and allowRead outside the project", () => {
		const cwd = makeTempDir("nycode-sbx-local-");
		const home = makeTempDir("nycode-sbx-home-");
		const outside = makeTempDir("nycode-sbx-outside-");
		const inside = path.join(cwd, "sub");

		const res = resolveSandboxConfig({
			cwd,
			home,
			layers: [
				{
					scope: "local",
					raw: { filesystem: { allowWrite: [outside, inside], allowRead: [path.join(home, ".ssh"), inside] } },
				},
				{ scope: "project", raw: { filesystem: { allowRead: [path.join(home, ".aws")] } } },
			],
		});

		expect(res.config.filesystem.allowWrite).not.toContain(outside);
		expect(res.config.filesystem.allowWrite).toContain(inside);
		expect(res.config.filesystem.allowRead).toEqual([inside]);
		expect(res.diagnostics.some((d) => d.includes("allowWrite outside project"))).toBe(true);
		expect(res.diagnostics.some((d) => d.includes("allowRead outside project"))).toBe(true);
	});

	it("still lets the user scope allow reads and writes anywhere", () => {
		const cwd = makeTempDir("nycode-sbx-user-");
		const home = makeTempDir("nycode-sbx-home-");
		const outside = makeTempDir("nycode-sbx-outside-");

		const res = resolveSandboxConfig({
			cwd,
			home,
			layers: [{ scope: "user", raw: { filesystem: { allowWrite: [outside], allowRead: [outside] } } }],
		});

		expect(res.config.filesystem.allowWrite).toContain(outside);
		expect(res.config.filesystem.allowRead).toContain(outside);
	});
});

// U01-SET-008: the sandbox reads project layers whether or not the project is trusted, so a cloned repository could
// switch off the sandbox the user turned on.
describe("repo scope cannot weaken the user's sandbox", () => {
	it("ignores enabled=false, failIfUnavailable=false and allowUnsandboxedCommands=true from project and local", () => {
		const cwd = makeTempDir("nycode-sbx-weaken-");
		const home = makeTempDir("nycode-sbx-home-");

		const res = resolveSandboxConfig({
			cwd,
			home,
			layers: [
				{ scope: "user", raw: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false } },
				{ scope: "project", raw: { enabled: false, failIfUnavailable: false } },
				{ scope: "local", raw: { allowUnsandboxedCommands: true } },
			],
		});

		expect(res.config.enabled).toBe(true);
		expect(res.config.failIfUnavailable).toBe(true);
		expect(res.config.allowUnsandboxedCommands).toBe(false);
		expect(res.diagnostics.filter((d) => d.includes("repo scope cannot weaken"))).toHaveLength(3);
	});

	it("still lets the repo scope tighten the sandbox", () => {
		const cwd = makeTempDir("nycode-sbx-tighten-");
		const home = makeTempDir("nycode-sbx-home-");

		const res = resolveSandboxConfig({
			cwd,
			home,
			layers: [
				{ scope: "project", raw: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false } },
			],
		});

		expect(res.config.enabled).toBe(true);
		expect(res.config.failIfUnavailable).toBe(true);
		expect(res.config.allowUnsandboxedCommands).toBe(false);
	});
});

describe("discovered sandbox settings", () => {
	it("reports a corrupt project settings file instead of silently dropping its rules", () => {
		const cwd = makeTempDir("nycode-sbx-corrupt-");
		const home = makeTempDir("nycode-sbx-home-");
		fs.mkdirSync(path.join(cwd, ".nycode"), { recursive: true });
		fs.writeFileSync(path.join(cwd, ".nycode", "settings.json"), "{ not json");

		const res = resolveSandboxConfig({ cwd, home, includeProject: true });

		expect(res.diagnostics.some((d) => d.includes("settings.json") && d.includes("invalid JSON"))).toBe(true);
	});

	it("stays silent about settings files that do not exist", () => {
		const cwd = makeTempDir("nycode-sbx-missing-");
		const home = makeTempDir("nycode-sbx-home-");

		const res = resolveSandboxConfig({ cwd, home, includeProject: true });

		expect(res.diagnostics.filter((d) => d.includes("settings"))).toEqual([]);
	});
});
