// Enrollment of `nycode-env agent` against a fake Radius relay: install by code, re-enroll codes, gateway scheme
// rules and the device flow.

import { spawn } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { daemon } from "../daemon/daemon-binary.ts";
import { FakeRelay, OWNER, PUBLIC_ORIGIN } from "../fixtures/agent-relay.ts";
import { cli, defer, lastJson, stateDir, until } from "../fixtures/agent-shared.ts";

describe.skipIf(process.platform === "win32")("nycode-env agent: enrollment", () => {
	let relay: FakeRelay;
	let state: string;

	beforeAll(async () => {
		relay = await new FakeRelay().start();
		defer(() => relay.close());
		state = stateDir();
	});

	it("installs without a service: enrolls by code, copies the binary, writes the state", async () => {
		const code = relay.code();
		const result = await cli(
			[
				"install",
				"--gateway",
				relay.url,
				"--code-stdin",
				"--name",
				"test machine",
				"--state",
				state,
				"--no-service",
			],
			`${code}\n`,
		);
		expect(result.code, result.stderr).toBe(0);
		const output = lastJson(result.stdout);
		expect(output).toMatchObject({
			server_id: relay.serverId,
			organization_id: OWNER.organization_id,
			public_origin: PUBLIC_ORIGIN,
			service: "none",
			linger: null,
		});
		expect(output.notes).toEqual([expect.stringContaining("The service was skipped (--no-service)")]);
		expect(statSync(state).mode & 0o777).toBe(0o700);
		expect(relay.serverId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(relay.tokenRequests.at(-1)).toMatchObject({ code, name: "test machine", server_id: relay.serverId });
		expect(result.stderr).toContain("nohup");
		expect(result.stderr).not.toContain("No user service manager");
		const binary = join(state, "bin", "nycode-env");
		expect(statSync(binary).mode & 0o111).not.toBe(0);
		expect(readFileSync(binary).equals(readFileSync(daemon))).toBe(true);
		const config = JSON.parse(readFileSync(join(state, "agent.json"), "utf8"));
		expect(config).toMatchObject({
			gateway: relay.url,
			serverId: relay.serverId,
			organizationId: OWNER.organization_id,
			principalId: OWNER.id,
			publicOrigin: PUBLIC_ORIGIN,
			name: "test machine",
			service: { kind: "none" },
		});
		expect(statSync(join(state, "credentials.json")).mode & 0o777).toBe(0o600);
		// Already enrolled: the server and credentials stay, nothing is requested.
		const requests = relay.tokenRequests.length;
		const again = await cli(["install", "--state", state, "--no-service"]);
		expect(again.code, again.stderr).toBe(0);
		expect(lastJson(again.stdout).server_id).toBe(relay.serverId);
		expect(relay.tokenRequests.length).toBe(requests);
	});

	it("refuses a used code", async () => {
		const fake = await new FakeRelay().start();
		defer(() => fake.close());
		const code = fake.code();
		expect((await cli(["enroll", "--gateway", fake.url, "--code", code, "--state", stateDir()])).code).toBe(0);
		const used = await cli(["enroll", "--gateway", fake.url, "--code", code, "--state", stateDir()]);
		expect(used.code).toBe(1);
		expect(used.stderr).toContain("invalid_grant");
	});

	it("redeems a code with the machine's server ID, a bound one, or a new one", async () => {
		const fake = await new FakeRelay().start();
		defer(() => fake.close());
		const dir = stateDir();
		const enroll = (code: string, at = dir) => cli(["enroll", "--gateway", fake.url, "--code", code, "--state", at]);
		const redeemed = () => fake.tokenRequests.map((request) => request.server_id);
		expect((await enroll(fake.code())).code).toBe(0);
		const first = fake.serverId as string;
		// A re-enroll code for this machine keeps its server ID: one request.
		fake.tokenRequests.length = 0;
		const again = await enroll(fake.reenrollCode(first));
		expect(again.code, again.stderr).toBe(0);
		expect(lastJson(again.stdout).server_id).toBe(first);
		expect(redeemed()).toEqual([first]);
		// An ordinary code refuses the enrolled ID: the machine gets a new one.
		fake.tokenRequests.length = 0;
		const fresh = await enroll(fake.code());
		expect(fresh.code, fresh.stderr).toBe(0);
		const second = lastJson(fresh.stdout).server_id as string;
		expect(second).not.toBe(first);
		expect(redeemed()).toEqual([first, second]);
		expect(fresh.stderr).toContain(`server ID changes from ${first} to ${second}`);
		expect(JSON.parse(readFileSync(join(dir, "agent.json"), "utf8")).serverId).toBe(second);
		// Without state, a re-enroll code names the machine it is bound to.
		fake.tokenRequests.length = 0;
		const other = stateDir();
		const bound = await enroll(fake.reenrollCode(first), other);
		expect(bound.code, bound.stderr).toBe(0);
		expect(lastJson(bound.stdout).server_id).toBe(first);
		expect(redeemed()).toHaveLength(2);
		expect(redeemed()[1]).toBe(first);
		// A machine with another ID takes the bound one as well.
		fake.tokenRequests.length = 0;
		const switched = await enroll(fake.reenrollCode(second), other);
		expect(lastJson(switched.stdout).server_id).toBe(second);
		expect(redeemed()).toEqual([first, second]);
	});

	it("refuses http:// gateways other than loopback ones", async () => {
		const refused = await cli(["enroll", "--gateway", "http://radius.example", "--code", "X", "--state", stateDir()]);
		expect(refused.code).toBe(1);
		expect(refused.stderr).toContain("http:// is only for localhost");
		// An agent whose state names such a gateway does not start either.
		const dir = stateDir();
		writeFileSync(
			join(dir, "agent.json"),
			JSON.stringify({ gateway: "http://10.0.0.1:8787", serverId: "s", organizationId: "o", principalId: "p" }),
		);
		writeFileSync(
			join(dir, "credentials.json"),
			JSON.stringify({ access_token: "a", refresh_token: "r", expires_at: Date.now() + 86_400_000 }),
		);
		const agent = await cli(["agent", "--state", dir]);
		expect(agent.code).toBe(1);
		expect(agent.stderr).toContain("http:// is only for localhost");
	});

	it("enrolls through the device flow without a code", async () => {
		const fake = await new FakeRelay().start();
		defer(() => fake.close());
		const child = spawn(daemon, ["enroll", "--gateway", fake.url, "--state", stateDir()], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stderr = "";
		let stdout = "";
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		const exited = new Promise<number | null>((done) => child.on("close", done));
		await until(() => stderr.includes("ABCD-EFGH"), "the device code");
		expect(stderr).toContain(`${fake.url}/pair/ABCD-EFGH`);
		fake.deviceApproved = true;
		expect(await exited).toBe(0);
		expect(lastJson(stdout)).toMatchObject({ server_id: fake.serverId, organization_id: OWNER.organization_id });
	});
});
