// Uninstalling the agent: a SIGTERM stops it cleanly and `uninstall` keeps or removes the state as asked.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FakeRelay } from "../fixtures/agent-relay.ts";
import { cli, enrolledAgent, lastJson, type startAgent, stateDir } from "../fixtures/agent-shared.ts";

describe.skipIf(process.platform === "win32")("nycode-env agent: uninstall", () => {
	let relay: FakeRelay;
	let state: string;
	let agent: ReturnType<typeof startAgent>;

	beforeAll(async () => {
		({ relay, state, agent } = await enrolledAgent());
	}, 60_000);

	it("uninstalls, removing its state", async () => {
		const exited = new Promise((done) => agent.child.on("exit", done));
		agent.child.kill("SIGTERM");
		await exited;
		expect(JSON.parse(readFileSync(join(state, "status.json"), "utf8")).relay).toBe("stopped");
		const dir = stateDir();
		writeFileSync(
			join(dir, "agent.json"),
			JSON.stringify({ gateway: relay.url, serverId: "s", organizationId: "o", principalId: "p" }),
		);
		const kept = await cli(["uninstall", "--state", dir, "--keep-state"]);
		expect(lastJson(kept.stdout)).toEqual({ uninstalled: true, stateRemoved: false });
		expect(existsSync(join(dir, "agent.json"))).toBe(true);
		const removed = await cli(["uninstall", "--state", dir]);
		expect(lastJson(removed.stdout)).toEqual({ uninstalled: true, stateRemoved: true });
		expect(existsSync(dir)).toBe(false);
	});
});
