// Enrolling and installing while an agent runs on the same state: enroll is refused, install stops the agent, and a
// replaced enrollment is never overwritten by the old grant.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { FakeRelay } from "../fixtures/agent-relay.ts";
import { cli, defer, lastJson, startAgent, stateDir, until } from "../fixtures/agent-shared.ts";

describe.skipIf(process.platform === "win32")("nycode-env agent: enrolling while an agent runs", () => {
	let fake: FakeRelay;
	let dir: string;

	beforeAll(async () => {
		fake = await new FakeRelay().start();
		defer(() => fake.close());
		dir = stateDir();
		const installed = await cli([
			"install",
			"--gateway",
			fake.url,
			"--code",
			fake.code(),
			"--state",
			dir,
			"--no-service",
		]);
		expect(installed.code, installed.stderr).toBe(0);
	});

	const relayStatus = () =>
		JSON.parse(readFileSync(join(dir, "status.json"), "utf8")) as { relay: string; error?: string };

	it("refuses enroll, and install stops the agent and says so", async () => {
		const connected = fake.waitForHost();
		const running = startAgent(dir);
		await connected;
		await until(() => relayStatus().relay === "connected", "status connected");
		const refused = await cli(["enroll", "--code", fake.code(), "--state", dir]);
		expect(refused.code).toBe(1);
		expect(refused.stderr).toContain("an agent runs with this state");
		const exited = new Promise((done) => running.child.on("exit", done));
		const again = await cli(["install", "--state", dir, "--no-service"]);
		expect(again.code, again.stderr).toBe(0);
		await exited;
		const notes = lastJson(again.stdout).notes as string[];
		expect(notes[0]).toBe(`Stopped the running agent (pid ${running.child.pid}); it was not started again.`);
		expect(relayStatus()).toMatchObject({ relay: "stopped", error: "signal 15" });
		expect(running.log()).toContain("stopping: signal 15");
	}, 30_000);

	it("never writes its old grant over a new enrollment", async () => {
		const connected = fake.waitForHost();
		const running = startAgent(dir);
		await connected;
		const exited = new Promise<number | null>((done) => running.child.on("exit", done));
		// Another enrollment replaced the credentials meanwhile.
		const replaced = {
			access_token: "new-access",
			refresh_token: "new-refresh",
			expires_at: Date.now() + 86_400_000,
		};
		writeFileSync(join(dir, "credentials.json"), JSON.stringify(replaced));
		fake.invalidateAccess();
		fake.host?.terminate();
		expect(await exited).toBe(0);
		expect(JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"))).toEqual(replaced);
		expect(relayStatus()).toMatchObject({ relay: "stopped", error: "credentials.json changed: enrolled again" });
	}, 30_000);
});
