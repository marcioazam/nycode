// The forward proxy of the running agent: requests relayed to forwarded ports, body streaming and framing, head
// validation, redirects, visitors and their limits, origin rules and WebSocket piping.

import { type AddressInfo, createServer as createNetServer, type Socket } from "node:net";
import { beforeAll, describe, expect, it } from "vitest";
import { Connection } from "../../src/connection/connection.ts";
import type { FakeRelay } from "../fixtures/agent-relay.ts";
import { forwardOrigin, MEMBER, OWNER, PUBLIC_ORIGIN } from "../fixtures/agent-relay.ts";
import { type Answer, bridge, defer, enrolledAgent, localServer, until } from "../fixtures/agent-shared.ts";

describe.skipIf(process.platform === "win32")("nycode-env agent: forward proxy", () => {
	let relay: FakeRelay;
	let connection: Connection;
	const forwards: Record<string, string> = {};
	let echoRequests: string[] = [];

	async function forward(port: number, isPublic = false): Promise<string> {
		const reply = await connection.request("forwardSet", {
			port,
			public: isPublic,
			tag: { test: port, isPublic },
		});
		return (reply.json.forward as { id: string }).id;
	}

	beforeAll(async () => {
		({ relay } = await enrolledAgent());
		connection = new Connection({ command: [process.execPath, bridge, relay.clientUrl("owner")] });
		defer(() => connection.close());
		const echo = await localServer((request, body): Answer | undefined => {
			if (request.url === "/redirect")
				return { status: 302, headers: { location: `http://localhost:${echoPort}/next?a=1` }, body: "" };
			if (request.url === "/big") return { headers: { "content-type": "application/octet-stream" }, body: big };
			if (request.url === "/upload") return { body: `${body.length}:${body.equals(upload)}` };
			if (request.url === "/slow") return { body: "slow", delayMs: 300 };
			if (request.url === "/hold") return { body: "held", delayMs: 5000 };
			if (request.url === "/status-999") return { status: 999, body: "odd" };
			// An app that echoes the request into a header, as redirects with a return URL do.
			if (request.url?.startsWith("/echo-header/"))
				return { headers: { "x-echo": (request.url ?? "").repeat(3) }, body: "" };
			return undefined;
		});
		const echoPort = echo.port;
		echoRequests = echo.requests;
		forwards.echo = await forward(echoPort);
		forwards.public = await forward(echoPort, true);
		const closed = await localServer();
		const closedPort = closed.port;
		await new Promise<void>((done) => closed.server.close(() => done()));
		forwards.nothing = await forward(closedPort);
		forwards.nothingPort = String(closedPort);
		forwards.echoPort = String(echoPort);
	}, 60_000);

	/** An anonymous WebSocket channel to `forward`, once visitors have a free slot. */
	function admittedVisit(forward: string) {
		return until(async () => {
			const result = await relay.openChannel({ forward, request: { method: "GET", path: "/", headers: [] } });
			return result.channel ? result : undefined;
		}, "a free visitor slot");
	}

	const big = Buffer.alloc(3 * 1024 * 1024 + 7);
	for (let index = 0; index < big.length; index++) big[index] = (index * 31) % 251;
	const upload = Buffer.alloc(1024 * 1024 + 3, 7);

	it("relays a request to the forward's port with the local Host and Origin", async () => {
		const origin = PUBLIC_ORIGIN.replace("https://", "https://fwd--").replace(".rdtun", `--${forwards.echo}.rdtun`);
		const result = await relay.http({
			principal: OWNER,
			forward: forwards.echo,
			path: "/path?q=1",
			headers: [
				["Origin", origin],
				["Cookie", "a=b"],
				["Host", "ignored"],
			],
		});
		expect(result.status).toBe(200);
		const seen = JSON.parse(result.body.toString());
		expect(seen).toMatchObject({ method: "GET", url: "/path?q=1", length: 0 });
		expect(seen.headers).toMatchObject({
			host: `localhost:${forwards.echoPort}`,
			origin: `http://localhost:${forwards.echoPort}`,
			cookie: "a=b",
			"x-forwarded-host": new URL(origin).host,
			"x-forwarded-proto": "https",
		});
	});

	it("streams bodies both ways within the credit window", async () => {
		const window = 64 * 1024;
		const download = await relay.http({
			principal: OWNER,
			forward: forwards.echo,
			path: "/big",
			window,
			creditDelayMs: 2,
		});
		expect(download.status).toBe(200);
		expect(download.body.equals(big)).toBe(true);
		expect(download.maxOutstanding).toBeLessThanOrEqual(window);
		const sent = await relay.http({
			principal: OWNER,
			forward: forwards.echo,
			method: "POST",
			path: "/upload",
			headers: [["content-length", String(upload.length)]],
			body: upload,
			window,
		});
		expect(sent.body.toString()).toBe(`${upload.length}:true`);
		const chunked = await relay.http({
			principal: OWNER,
			forward: forwards.echo,
			method: "PUT",
			path: "/upload",
			body: upload,
			window,
		});
		expect(chunked.body.toString()).toBe(`${upload.length}:true`);
	});

	it("frames request bodies so nothing reaches the local server as a request of its own", async () => {
		// Without a length, every method but GET and HEAD sends its body chunked.
		const deleted = await relay.http({
			principal: OWNER,
			forward: forwards.echo,
			method: "DELETE",
			path: "/d",
			body: Buffer.alloc(1000, 1),
		});
		expect(JSON.parse(deleted.body.toString())).toMatchObject({ method: "DELETE", length: 1000 });
		// Nothing beyond Content-Length is written.
		const smuggled = Buffer.from("hello" + "GET /smuggled HTTP/1.1\r\nHost: x\r\n\r\n");
		const overlong = await relay.http({
			principal: OWNER,
			forward: forwards.echo,
			method: "POST",
			path: "/short",
			headers: [["Content-Length", "5"]],
			body: smuggled,
		});
		expect(overlong.closed).toBeDefined();
		// A GET without a length has no body: body frames end the channel.
		const get = await relay.http({ principal: OWNER, forward: forwards.echo, path: "/slow", body: smuggled });
		expect(get.closed).toBeDefined();
		expect(get.status).toBeUndefined();
		await new Promise((resume) => setTimeout(resume, 400));
		expect(echoRequests).not.toContain("GET /smuggled");
	});

	it("refuses requests that do not fit in a request head", async () => {
		const invalid = [
			{ path: "/a b" },
			{ path: "/a\r\nX: y" },
			{ method: "get", path: "/" },
			{ path: "/", headers: [["X-Test", "a\r\nInjected: yes"]] as [string, string][] },
			{ path: "/", headers: [["Bad Name", "a"]] as [string, string][] },
			{ path: "/", headers: [["X-Test", "a\u0000b"]] as [string, string][] },
			{
				method: "POST",
				path: "/",
				headers: [
					["Content-Length", "5"],
					["Content-Length", "6"],
				] as [string, string][],
			},
			{ method: "POST", path: "/", headers: [["Content-Length", "5x"]] as [string, string][] },
		];
		const before = echoRequests.length;
		for (const request of invalid) {
			const result = await relay.http({ principal: OWNER, forward: forwards.echo, ...request });
			expect(result.status, JSON.stringify(request)).toBe(400);
		}
		expect(echoRequests.length).toBe(before);
	});

	it("points redirects to the local address at the public origin", async () => {
		const result = await relay.http({ principal: OWNER, forward: forwards.echo, path: "/redirect" });
		expect(result.status).toBe(302);
		const location = result.headers.find(([name]) => name.toLowerCase() === "location")?.[1];
		const origin = PUBLIC_ORIGIN.replace("https://", "https://fwd--").replace(".rdtun", `--${forwards.echo}.rdtun`);
		expect(location).toBe(`${origin}/next?a=1`);
	});

	it("serves anonymous visitors only public forwards; unknown forwards are 404", async () => {
		expect((await relay.http({ forward: forwards.public, path: "/" })).status).toBe(200);
		const hidden = await relay.http({ forward: forwards.echo, path: "/" });
		expect(hidden.status).toBe(404);
		expect(hidden.body.toString()).toBe("This port forward does not exist (any more).\n");
		expect((await relay.http({ principal: OWNER, forward: "unknown123", path: "/" })).status).toBe(404);
		expect((await relay.http({ principal: MEMBER, forward: forwards.echo, path: "/" })).closed).toBe(1008);
	});

	it("answers 502 when nothing listens on the port", async () => {
		const result = await relay.http({ principal: OWNER, forward: forwards.nothing, path: "/" });
		expect(result.status).toBe(502);
		expect(result.body.toString()).toBe(`Nothing is listening on port ${forwards.nothingPort} of this machine.\n`);
	});

	it("answers 502 for response heads Radius would refuse, keeping the host socket", async () => {
		const host = await relay.waitForHost(true);
		const connects = relay.connects.length;
		const odd = await relay.http({ principal: OWNER, forward: forwards.echo, path: "/status-999" });
		expect(odd.status).toBe(502);
		expect(odd.body.toString()).toContain("cannot be passed on");
		// An anonymous visitor makes the app echo 3 × 8 KiB into a header.
		const path = `/echo-header/${"%22".repeat(2700)}`;
		const huge = await relay.http({ forward: forwards.public, path });
		expect(huge.status).toBe(502);
		const ordinary = await relay.http({ forward: forwards.public, path: "/echo-header/short" });
		expect(ordinary.status).toBe(200);
		expect(relay.host).toBe(host);
		expect(relay.connects.length).toBe(connects);
	});

	it("refuses the owner's WebSockets from foreign pages and posts from other Radius pages", async () => {
		const socket = (principal: typeof OWNER | undefined, origin: string) =>
			relay.openChannel({
				...(principal ? { principal } : {}),
				forward: forwards.public,
				request: { method: "GET", path: "/", headers: [["origin", origin]] },
			});
		const otherRadiusPage = "https://pub--someone--else12345.rdtun.test";
		expect((await socket(OWNER, "https://example.com")).refused).toBe(1008);
		expect((await socket(OWNER, otherRadiusPage)).refused).toBe(1008);
		// The machine's other forwards may (a front end on one port, its back end on another).
		const sibling = await socket(OWNER, forwardOrigin("sibling123"));
		expect(sibling.channel).toBeDefined();
		sibling.channel?.close();
		// Anonymous channels carry no credentials: their origin grants nothing and is not checked.
		const anonymous = await socket(undefined, "https://example.com");
		expect(anonymous.channel).toBeDefined();
		anonymous.channel?.close();
		const post = (origin: string) =>
			relay.http({
				principal: OWNER,
				forward: forwards.echo,
				method: "POST",
				path: "/",
				headers: [
					["origin", origin],
					["content-length", "0"],
				],
			});
		const refused = await post(otherRadiusPage);
		expect(refused.status).toBe(403);
		expect(refused.body.toString()).toBe("This page may not send requests to this port forward.\n");
		// OAuth form_post callbacks and payment redirects post from other sites.
		expect((await post("https://accounts.example.com")).status).toBe(200);
		const get = await relay.http({
			principal: OWNER,
			forward: forwards.echo,
			path: "/",
			headers: [["origin", otherRadiusPage]],
		});
		expect(get.status).toBe(200);
	});

	it("serves anonymous visitors at most 8 WebSockets at a time, never counting the owner's", async () => {
		const visit = () =>
			relay.openChannel({ forward: forwards.public, request: { method: "GET", path: "/", headers: [] } });
		// Visits of earlier tests end a moment after their channels closed.
		const visits = [];
		for (let index = 0; index < 8; index++) visits.push(await admittedVisit(forwards.public as string));
		expect((await visit()).refused).toBe(1008);
		const owner = await relay.openChannel({
			principal: OWNER,
			forward: forwards.public,
			request: { method: "GET", path: "/", headers: [] },
		});
		expect(owner.channel).toBeDefined();
		owner.channel?.close();
		visits[0]?.channel?.close();
		const next = await admittedVisit(forwards.public as string);
		for (const result of [...visits, next]) result.channel?.close();
	}, 30_000);

	it("ends visitors' channels when their forward stops being public or is removed", async () => {
		const tag = { test: "visitors" };
		const opened = await connection.request("forwardSet", { port: Number(forwards.echoPort), public: true, tag });
		const id = (opened.json.forward as { id: string }).id;
		const socket = await admittedVisit(id);
		const held = relay.http({ forward: id, path: "/hold" });
		const owner = relay.http({ principal: OWNER, forward: id, path: "/hold" });
		await until(() => echoRequests.filter((request) => request === "GET /hold").length >= 2, "the requests");
		await connection.request("forwardSet", { id, port: Number(forwards.echoPort), public: false });
		expect((await socket.channel?.closed)?.code).toBeDefined();
		expect((await held).closed).toBe(1008);
		// The owner's request was not a visit.
		expect((await owner).status).toBe(200);
		await connection.request("forwardSet", { id, port: Number(forwards.echoPort), public: true });
		const again = await admittedVisit(id);
		await connection.request("forwardRemove", { tag });
		expect((await again.channel?.closed)?.code).toBeDefined();
	}, 30_000);

	it("pipes a WebSocket with the client's first subprotocol", async () => {
		const origin = PUBLIC_ORIGIN.replace("https://", "https://fwd--").replace(".rdtun", `--${forwards.echo}.rdtun`);
		const { channel } = await relay.openChannel({
			principal: OWNER,
			forward: forwards.echo,
			request: {
				method: "GET",
				path: "/socket?x=1",
				headers: [
					["Sec-WebSocket-Protocol", "chat, other"],
					["Origin", origin],
				],
			},
		});
		expect(channel).toBeDefined();
		const hello = await channel?.next();
		const seen = JSON.parse(hello && "text" in hello ? hello.text : "{}");
		expect(seen.protocols).toEqual(["chat"]);
		expect(seen.url).toBe("/socket?x=1");
		expect(seen.headers).toMatchObject({
			host: `localhost:${forwards.echoPort}`,
			origin: `http://localhost:${forwards.echoPort}`,
		});
		channel?.send("ping");
		expect(await channel?.next()).toEqual({ text: "echo:ping" });
		channel?.send(Buffer.from([0, 1, 2, 255]));
		expect(await channel?.next()).toEqual({ binary: Buffer.from([0, 1, 2, 255]) });
		channel?.send("close:4001");
		expect(await channel?.closed).toEqual({ code: 4001, reason: "bye" });
		expect(
			(
				await relay.openChannel({
					principal: OWNER,
					forward: "unknown123",
					request: { method: "GET", path: "/", headers: [] },
				})
			).refused,
		).toBe(1008);
		expect(
			(await relay.openChannel({ forward: forwards.echo, request: { method: "GET", path: "/", headers: [] } }))
				.refused,
		).toBe(1008);
	});

	it("gives up on a local WebSocket handshake that never completes", async () => {
		const accepted: Socket[] = [];
		const silent = createNetServer((socket) => {
			// Read (and drop) the upgrade, so its end is seen; never answer.
			socket.resume();
			accepted.push(socket);
		});
		await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
		defer(() => silent.close());
		const id = await forward((silent.address() as AddressInfo).port);
		const started = Date.now();
		const result = await relay.openChannel({
			principal: OWNER,
			forward: id,
			request: { method: "GET", path: "/", headers: [] },
		});
		expect(result.refused).toBe(1011);
		expect(Date.now() - started).toBeLessThan(15_000);
		await until(
			() => accepted.length > 0 && accepted.every((socket) => socket.readableEnded || socket.destroyed),
			"the local connection to close",
		);
	}, 30_000);
});
