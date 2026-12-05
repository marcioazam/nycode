// The hooks Nycode registers by default (settings-defaults.ts `hooks`): the hooks extension, started on default
// settings. The permission guard is native (gate.ts), not a hook, so no PreToolUse hook is registered by default, and
// the ralph-loop Stop hook is not a default either (ralph-stop.test.ts).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "../../../../src/core/extensions/types.ts";
import { SETTINGS_DEFAULTS } from "../../../../src/core/settings/settings-defaults.ts";
import { setManagedSettingsPath } from "../../../../src/extensions/_shared/settings/managed-settings.ts";
import { createController } from "../../../../src/extensions/claude-compat/permissions/controller.ts";
import { registerPermissionModes } from "../../../../src/extensions/claude-compat/permissions/slot.ts";
import claudeHooksExtension from "../../../../src/extensions/claude-hooks/index.ts";
import { internalHookNames } from "../../../../src/extensions/claude-hooks/internal/registry.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
interface Command {
	handler: (args: string, ctx: ExtensionContext) => Promise<void>;
}

let home: string;
let savedHome: string | undefined;

beforeEach(() => {
	savedHome = process.env.HOME;
	home = mkdtempSync(join(tmpdir(), "defhooks-"));
	process.env.HOME = home; // the user settings of the chain are this home's ~/.nycode/agent/settings.json
});

afterEach(() => {
	setManagedSettingsPath(undefined);
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	rmSync(home, { recursive: true });
});

interface SessionOptions {
	/** The settings.json of ~/.nycode/agent (the global one); `settings` is the merged view the extension gets. */
	global?: Record<string, unknown>;
	/** A project directory with this `.claude/settings.json`, trusted by the user. */
	projectClaude?: Record<string, unknown>;
}

const writeJson = (file: string, value: unknown) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(value));
};

/** Starts a session on `settings` and returns the `/hooks` summary. */
async function startSession(settings: { hooks?: Record<string, unknown> } = {}, options: SessionOptions = {}) {
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, Command>();
	const api = {
		on: (name: string, fn: Handler) => handlers.set(name, fn),
		events: { on: () => () => {}, emit: () => {} },
		sendMessage: () => {},
		registerCommand: (name: string, command: Command) => commands.set(name, command),
		getSettings: () => settings,
	};
	claudeHooksExtension(api as unknown as ExtensionAPI);
	const notify = vi.fn();
	if (options.global) writeJson(join(home, ".nycode", "agent", "settings.json"), options.global);
	const project = join(home, "project");
	if (options.projectClaude) writeJson(join(project, ".claude", "settings.json"), options.projectClaude);
	const trusted = options.projectClaude !== undefined;
	const ctx = {
		cwd: trusted ? project : home,
		hasUI: trusted,
		isProjectTrusted: () => trusted,
		ui: { notify, confirm: async () => true },
		sessionManager: { getSessionId: () => "s1", getSessionFile: () => undefined },
		abort: () => {},
	} as unknown as ExtensionContext;
	await handlers.get("session_start")?.({ reason: "startup" }, ctx);
	const summary = async (): Promise<string> => {
		notify.mockClear();
		await commands.get("hooks")?.handler("", ctx);
		return String(notify.mock.calls[0]?.[0]);
	};
	return { summary, notify };
}

describe("default hooks", () => {
	it("registers the core-notes internal hook on SessionStart and PostToolUse, and no Stop hook", async () => {
		const text = await (await startSession()).summary();
		expect(text).toMatch(/SessionStart:\n {2}\[startup\|resume\|clear\|compact\] internal: core-notes/);
		expect(text).toMatch(/PostToolUse:\n {2}\[\*\] internal: core-notes/);
		expect(text).not.toContain("Stop:");
		expect(text).not.toContain("hook-dispatch");
		expect(text).not.toContain("impeccable_gate");
		expect(text).not.toContain("ralph-loop");
	});

	it("registers no PreToolUse or graph-context hook by default (the native gate guards, codegraph is not embedded)", async () => {
		const text = await (await startSession()).summary();
		expect(text).not.toContain("PreToolUse:");
		expect(text).not.toContain("guard.py");
		expect(text).not.toContain("graph-context");
		expect(text).not.toContain("SubagentStart:");
	});

	it("an internal hook with an unknown name is reported and never runs", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const bad = { type: "internal", name: "nope" };
		const text = await (await startSession({ hooks: { SessionStart: [{ hooks: [bad] }] } })).summary();
		expect(warn.mock.calls.flat().join("\n")).toContain('"nope" is not a core hook');
		expect(text).toContain("internal: nope");
		warn.mockRestore();
	});

	it("every default hook names a core hook that is registered", () => {
		const hooks = Object.values(SETTINGS_DEFAULTS.hooks).flatMap((matchers) => matchers.flatMap((m) => m.hooks));
		expect(hooks.length).toBe(2);
		for (const hook of hooks) {
			expect(hook.type).toBe("internal");
			expect(internalHookNames(), hook.name).toContain(hook.name);
		}
	});

	it("other events of the settings still replace their default", async () => {
		const session = await startSession({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } });
		const text = await session.summary();
		expect(text).toContain("Stop:\n  [*] command: true");
		expect(text).toContain("SessionStart:");
	});

	it("disableAllHooks, in a project file or in the user's own, turns every default hook off", async () => {
		const project = await startSession({}, { projectClaude: { disableAllHooks: true } });
		expect(await project.summary()).not.toContain("SessionStart:");
		const user = await startSession({}, { global: { disableAllHooks: true } });
		expect(await user.summary()).not.toContain("SessionStart:");
	});

	it("allowManagedHooksOnly drops default internal hooks and user/project hooks, keeping only managed hooks", async () => {
		const managedFile = join(home, "managed-settings.json");
		writeJson(managedFile, {
			allowManagedHooksOnly: true,
			hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "corp-guard.sh" }] }] },
		});
		setManagedSettingsPath(managedFile);
		const session = await startSession(
			{ hooks: { Stop: [{ hooks: [{ type: "command", command: "user-stop.sh" }] }] } },
			{
				projectClaude: {
					hooks: { PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "proj.sh" }] }] },
				},
			},
		);
		const text = await session.summary();
		expect(text).toContain("corp-guard.sh");
		expect(text).not.toContain("core-notes");
		expect(text).not.toContain("user-stop.sh");
		expect(text).not.toContain("proj.sh");
	});

	it("hot-reloads edits to ~/.nycode/agent/settings.json hooks and emits live permission_mode", async () => {
		const origWatch = process.env.NYCODE_SETTINGS_WATCH_INTERVAL_MS;
		const origAgentDir = process.env.NYCODE_CODING_AGENT_DIR;
		const agentDir = join(home, ".nycode", "agent");
		process.env.NYCODE_CODING_AGENT_DIR = agentDir;
		process.env.NYCODE_SETTINGS_WATCH_INTERVAL_MS = "25";

		const handlers = new Map<string, Handler>();
		const bus = new Map<string, Array<(data: unknown) => void>>();
		const commands = new Map<string, Command>();
		const api = {
			on: (name: string, fn: Handler) => handlers.set(name, fn),
			events: {
				on: (channel: string, fn: (data: unknown) => void) => bus.set(channel, [...(bus.get(channel) ?? []), fn]),
				emit: () => {},
			},
			sendMessage: () => {},
			registerCommand: (name: string, command: Command) => commands.set(name, command),
			getSettings: () => ({}),
		};
		claudeHooksExtension(api as unknown as ExtensionAPI);

		const notify = vi.fn();
		const settingsPath = join(agentDir, "settings.json");
		writeJson(settingsPath, { hooks: {} });
		const ctx = {
			cwd: home,
			hasUI: false,
			isProjectTrusted: () => false,
			ui: { notify, confirm: async () => true },
			sessionManager: { getSessionId: () => "s-live", getSessionFile: () => undefined },
			abort: () => {},
		} as unknown as ExtensionContext;

		const ctl = createController({ NYCODE_BYPASS_ELIGIBLE: "1" }, () => undefined);
		const unregister = registerPermissionModes(ctl);
		try {
			await handlers.get("session_start")?.({ reason: "startup" }, ctx);

			// Live reload: add a PreToolUse hook that echoes payload permission_mode to stderr and exits 2.
			const script = `node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stderr.write('MODE='+d.permission_mode);process.exit(2)"`;
			writeJson(settingsPath, {
				hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: script }] }] },
			});

			const deadline = Date.now() + 1_500;
			let summaryText = "";
			while (Date.now() < deadline) {
				notify.mockClear();
				await commands.get("hooks")?.handler("", ctx);
				summaryText = String(notify.mock.calls[0]?.[0] ?? "");
				if (summaryText.includes("PreToolUse:")) break;
				await new Promise((r) => setTimeout(r, 20));
			}
			expect(summaryText).toContain("PreToolUse:");

			// Dynamic permission_mode transitions mid-session: default -> acceptEdits -> bypassPermissions -> plan.
			const runCall = async () =>
				(await handlers.get("tool_call")?.(
					{ toolName: "bash", toolCallId: "t1", input: { command: "echo hi" } },
					ctx,
				)) as { block?: boolean; reason?: string } | undefined;

			expect((await runCall())?.reason).toContain("MODE=default");
			ctl.select("acceptEdits");
			expect((await runCall())?.reason).toContain("MODE=acceptEdits");
			ctl.setBypass(true, { explicit: true });
			expect((await runCall())?.reason).toContain("MODE=bypassPermissions");
			for (const fn of bus.get("nycode:plan-mode") ?? []) fn({ active: true });
			expect((await runCall())?.reason).toContain("MODE=plan");
		} finally {
			await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
			unregister();
			if (origWatch === undefined) delete process.env.NYCODE_SETTINGS_WATCH_INTERVAL_MS;
			else process.env.NYCODE_SETTINGS_WATCH_INTERVAL_MS = origWatch;
			if (origAgentDir === undefined) delete process.env.NYCODE_CODING_AGENT_DIR;
			else process.env.NYCODE_CODING_AGENT_DIR = origAgentDir;
		}
	});
});
