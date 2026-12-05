// The connection lifecycle of the running agent: reconnects, yielding to a replacing instance, token refresh and
// revocation.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { FakeRelay } from "../fixtures/agent-relay.ts";
import { cli, enrolledAgent, lastJson, type startAgent, until } from "../fixtures/agent-shared.ts";

describe.skipIf(process.platform === "win32")("nycode-env agent: connection lifecycle", () => {
	let relay: FakeRelay;
	let state: string;
	let agent: ReturnType<typeof startAgent>;

	beforeAll(async () => {
		({ relay, state, agent } = await enrolledAgent());
	}, 60_000);

	it("reconnects after the relay drops the host socket", async () => {
		const host = await relay.waitForHost(true);
		const next = relay.waitForHost();
		host.terminate();
		await next;
		expect(relay.connects.at(-1)?.query.get("replace")).toBe("1");
	}, 20_000);

	it("yields to another instance that replaced it, and takes over once it is gone", async () => {
		const host = await relay.waitForHost(true);
		const before = relay.connects.length;
		relay.otherHost = true;
		host.close(1012, "Server host replaced");
		await until(() => relay.connects.length > before, "a reconnect");
		expect(relay.connects[before]?.query.has("replace")).toBe(false);
		// Refused with 409 while the other instance holds the server; then it connects without replace.
		await new Promise((resume) => setTimeout(resume, 1500));
		expect(relay.host).toBeUndefined();
		const connected = relay.waitForHost();
		relay.otherHost = false;
		await connected;
		const last = relay.connects.at(-1);
		expect(last?.query.has("replace")).toBe(false);
		// Once connected, the next reconnect replaces again.
		const again = relay.waitForHost();
		relay.host?.terminate();
		await again;
		expect(relay.connects.at(-1)?.query.get("replace")).toBe("1");
	}, 60_000);

	it("refreshes a token the gateway refuses, and one about to expire", async () => {
		const refreshes = () => relay.tokenRequests.filter((request) => request.grant_type === "refresh_token").length;
		const before = refreshes();
		relay.invalidateAccess();
		const next = relay.waitForHost();
		relay.host?.terminate();
		await next;
		expect(refreshes()).toBe(before + 1);
		const credentials = JSON.parse(readFileSync(join(state, "credentials.json"), "utf8"));
		expect(relay.connects.at(-1)?.token).toBe(credentials.access_token);
		// Tokens expiring within five minutes are refreshed before they are used.
		relay.expiresIn = 60;
		relay.invalidateAccess();
		const refreshed = relay.waitForHost();
		relay.host?.terminate();
		await refreshed;
		const count = refreshes();
		const again = relay.waitForHost();
		relay.host?.terminate();
		await again;
		expect(refreshes()).toBe(count + 1);
		relay.expiresIn = 86_400;
	}, 60_000);

	it("reports a revoked machine", async () => {
		relay.revoke();
		relay.host?.terminate();
		await until(async () => {
			const status = lastJson((await cli(["status", "--state", state])).stdout);
			return (status.relay as { relay?: string } | null)?.relay === "revoked";
		}, "status revoked");
		expect(agent.log()).toContain("refused this machine's grant");
		expect(agent.child.exitCode).toBeNull();
	}, 30_000);
});
