// The running agent as a relay host: its host connection, env channels running nycode-env sessions, forward
// management over a channel and the channels and origins it refuses.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { getOrThrow } from "@nycode/durable/env";
import { beforeAll, describe, expect, it } from "vitest";
import { Connection } from "../../src/connection/connection.ts";
import { RemoteExecutionEnv } from "../../src/execution-env/remote-execution-env.ts";
import type { FakeRelay } from "../fixtures/agent-relay.ts";
import { MEMBER, OWNER, PUBLIC_ORIGIN } from "../fixtures/agent-relay.ts";
import {
	alive,
	bridge,
	cli,
	context,
	defer,
	enrolledAgent,
	lastJson,
	stateDir,
	until,
} from "../fixtures/agent-shared.ts";

describe.skipIf(process.platform === "win32")("nycode-env agent: relay host", () => {
	let relay: FakeRelay;
	let state: string;
	beforeAll(async () => {
		const running = await enrolledAgent();
		relay = running.relay;
		state = running.state;
	}, 60_000);

	it("connects with its token, the host protocol, replace and its name", async () => {
		const connect = relay.connects.at(-1);
		expect(connect?.serverId).toBe(relay.serverId);
		expect(connect?.protocol).toBe("nycode-server.host.v5");
		expect(connect?.query.get("replace")).toBe("1");
		expect(connect?.query.get("name")).toBe("test machine");
		const status = await until(async () => {
			const result = lastJson((await cli(["status", "--state", state])).stdout);
			return (result.relay as { relay?: string } | null)?.relay === "connected" ? result : undefined;
		}, "status connected");
		expect(status).toMatchObject({
			enrolled: true,
			serverId: relay.serverId,
			gateway: relay.url,
			service: { kind: "none" },
		});
	});

	it("serves a nycode-env session over an env channel", async () => {
		const connection = new Connection({ command: [process.execPath, bridge, relay.clientUrl("owner")] });
		defer(() => connection.close());
		const info = await connection.info();
		expect(info.features).toContain("forwards");
		expect(info.features).toContain("process");
		const cwd = realpathSync(stateDir());
		const env = new RemoteExecutionEnv({ connection, id: "nycode-env:agent", cwd });
		getOrThrow(await env.writeFile("hello.txt", "through the relay", context));
		expect(readFileSync(join(cwd, "hello.txt"), "utf8")).toBe("through the relay");
		expect(getOrThrow(await env.readTextFile("hello.txt", context))).toBe("through the relay");
		let output = "";
		const result = await env.exec(
			[process.execPath, "-e", "process.stdout.write(process.cwd() + ':' + 'x'.repeat(200000))"],
			{
				onOutput: (text: string) => {
					output += text;
				},
			},
			context,
		);
		expect(getOrThrow(result).exitCode).toBe(0);
		expect(output).toBe(`${cwd}:${"x".repeat(200_000)}`);
		const listing = getOrThrow(await env.listFiles(".", {}, context));
		expect(listing.entries).toEqual([{ path: "hello.txt", kind: "file" }]);
	});

	it("kills what a session started when its channel ends", async () => {
		const connection = new Connection({ command: [process.execPath, bridge, relay.clientUrl("owner")] });
		const cwd = stateDir();
		const env = new RemoteExecutionEnv({ connection, id: "nycode-env:agent-kill", cwd });
		const running = env.exec(
			[
				process.execPath,
				"-e",
				"require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)",
			],
			{},
			context,
		);
		const pid = Number(
			await until(() => existsSync(join(cwd, "pid")) && readFileSync(join(cwd, "pid"), "utf8"), "the pid"),
		);
		expect(alive(pid)).toBe(true);
		connection.close();
		await running.catch(() => {});
		await until(() => !alive(pid), "the command to be killed");
	}, 30_000);

	it("keeps a session's commands running when another channel ends", async () => {
		const start = async (name: string) => {
			const connection = new Connection({ command: [process.execPath, bridge, relay.clientUrl("owner")] });
			const cwd = stateDir();
			const env = new RemoteExecutionEnv({ connection, id: `nycode-env:agent-${name}`, cwd });
			const running = env.exec(
				[
					process.execPath,
					"-e",
					"require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)",
				],
				{},
				context,
			);
			const pid = Number(
				await until(() => existsSync(join(cwd, "pid")) && readFileSync(join(cwd, "pid"), "utf8"), "the pid"),
			);
			return { connection, env, running, pid };
		};
		const [first, second] = await Promise.all([start("first"), start("second")]);
		first.connection.close();
		await first.running.catch(() => {});
		await until(() => !alive(first.pid), "the first command to be killed");
		expect(alive(second.pid)).toBe(true);
		const echo = await second.env.exec([process.execPath, "-e", "process.stdout.write('still here')"], {}, context);
		expect(getOrThrow(echo).exitCode).toBe(0);
		second.connection.close();
		await second.running.catch(() => {});
		await until(() => !alive(second.pid), "the second command to be killed");
	}, 30_000);

	it("manages forwards over an env channel", async () => {
		const connection = new Connection({ command: [process.execPath, bridge, relay.clientUrl("owner")] });
		defer(() => connection.close());
		const tag = { p2: "instance", session: "s1" };
		const set = await connection.request("forwardSet", { port: 5173, name: "vite", tag });
		const forward = set.json.forward as Record<string, unknown>;
		expect(forward).toMatchObject({ port: 5173, name: "vite", public: false, tag });
		expect(forward.id).toMatch(/^[a-z0-9]{10}$/);
		expect(forward.url).toBe(
			PUBLIC_ORIGIN.replace("https://", "https://fwd--").replace(".rdtun", `--${forward.id}.rdtun`),
		);
		const again = await connection.request("forwardSet", { port: 5173, tag, public: true });
		expect((again.json.forward as Record<string, unknown>).id).toBe(forward.id);
		expect((again.json.forward as Record<string, unknown>).publicUrl).toBe(
			PUBLIC_ORIGIN.replace("https://", "https://pub--").replace(".rdtun", `--${forward.id}.rdtun`),
		);
		const list = await connection.request("forwards", {});
		expect(list.json).toMatchObject({ origin: PUBLIC_ORIGIN, forwards: [{ id: forward.id, public: true }] });
		const saved = JSON.parse(readFileSync(join(state, "forwards.json"), "utf8"));
		expect(saved.forwards).toEqual([{ id: forward.id, port: 5173, name: "vite", public: true, tag }]);
		expect((await connection.request("forwardRemove", { tag })).json).toEqual({ removed: 1 });
		expect((await connection.request("forwards", {})).json.forwards).toEqual([]);
		await expect(connection.request("forwardSet", { port: 70_000 })).rejects.toMatchObject({ code: "EINVAL" });
	});

	it("refuses channels of anyone but the owner, and channels without a valid head", async () => {
		expect((await relay.openChannel({ principal: MEMBER })).refused).toBe(1008);
		expect((await relay.openChannel({})).refused).toBe(1008);
		// A browser's WebSocket to the machine's own origin, with the owner's cookie, is not a client channel.
		const browser = await relay.openChannel({
			principal: OWNER,
			publicOrigin: PUBLIC_ORIGIN,
			request: { method: "GET", path: "/", headers: [["Origin", PUBLIC_ORIGIN]] },
		});
		expect(browser.refused).toBe(1008);
		expect((await relay.openChannel({ principal: OWNER, publicOrigin: PUBLIC_ORIGIN })).refused).toBe(1008);
		const noHead = await relay.openChannel({ principal: OWNER });
		noHead.channel?.send(JSON.stringify({ type: "nycode-env", token: "NOT-HEX" }));
		expect((await noHead.channel?.closed)?.code).toBe(1008);
		const textAfter = await relay.openChannel({ principal: OWNER });
		textAfter.channel?.send(JSON.stringify({ type: "nycode-env", token: "abc123" }));
		const first = await textAfter.channel?.next();
		expect(first && "binary" in first && first.binary.toString()).toBe("PI-ENV abc123\n");
		textAfter.channel?.send("text is not allowed after the head");
		expect((await textAfter.channel?.closed)?.code).toBe(1008);
	});

	it("answers the owner's requests to the machine's own origin with 404", async () => {
		const result = await relay.http({ principal: OWNER, path: "/" });
		expect(result.status).toBe(404);
		expect(result.body.toString()).toBe("This machine runs nycode-env without Nycode.\n");
		expect((await relay.http({ principal: MEMBER, path: "/" })).closed).toBe(1008);
	});
});
