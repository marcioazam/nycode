import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultSandboxConfig } from "../../../src/core/sandbox/config.ts";
import { EgressProxy, MAX_BUFFERED_BODY } from "../../../src/core/sandbox/egress-proxy.ts";

const UPSTREAM_HOST = "upstream.test";
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
	for (const close of closers.splice(0).reverse()) await close();
});

function listen(server: net.Server): Promise<number> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			closers.push(() => new Promise((done) => server.close(() => done())));
			const address = server.address();
			resolve(typeof address === "object" && address ? address.port : 0);
		});
	});
}

/** A proxy that allows `upstream.test`, resolved to loopback after `dnsDelayMs`. */
async function startProxy(dnsDelayMs = 0): Promise<{ httpPort: number; socksPort: number }> {
	const network = defaultSandboxConfig().network;
	network.allowLocalBinding = true;
	network.allowedDomains = [UPSTREAM_HOST];
	const proxy = new EgressProxy({
		network,
		transport: { kind: "tcp" },
		dnsLookup: async () => {
			await new Promise((resolve) => setTimeout(resolve, dnsDelayMs));
			return [{ address: "127.0.0.1", family: 4 }];
		},
	});
	closers.push(() => proxy.close());
	const endpoint = await proxy.start();
	if (endpoint.kind !== "tcp") throw new Error("expected a tcp endpoint");
	return { httpPort: endpoint.httpPort, socksPort: endpoint.socksPort };
}

function timeout<T>(ms: number, value: T): Promise<T> {
	return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

describe("EgressProxy request and tunnel lifecycle", () => {
	// U01-SET-014: past the buffer limit the body was replaced by a zero-filled buffer and forwarded upstream.
	it("refuses a body over the buffered limit with 413 instead of forwarding a zero-filled body", async () => {
		const received: number[] = [];
		const upstream = http.createServer((req, res) => {
			let length = 0;
			req.on("data", (chunk: Buffer) => {
				length += chunk.length;
			});
			req.on("end", () => {
				received.push(length);
				res.end("ok");
			});
		});
		const upstreamPort = await listen(upstream);
		const { httpPort } = await startProxy();

		const status = await new Promise<number>((resolve, reject) => {
			const req = http.request(
				{
					host: "127.0.0.1",
					port: httpPort,
					method: "POST",
					path: `http://${UPSTREAM_HOST}:${upstreamPort}/upload`,
				},
				(res) => {
					res.resume();
					resolve(res.statusCode ?? 0);
				},
			);
			req.on("error", reject);
			req.end(Buffer.alloc(MAX_BUFFERED_BODY + 1, 0x61));
		});

		expect(status).toBe(413);
		expect(received).toEqual([]);
	});

	// U01-SET-015: a client that aborts its upload rejected the body read inside a `void`-ed handler: an unhandled
	// rejection, which ends the Nycode process.
	it("survives a client that aborts its upload", async () => {
		const rejections: unknown[] = [];
		const onRejection = (reason: unknown) => rejections.push(reason);
		process.on("unhandledRejection", onRejection);
		closers.push(async () => {
			process.off("unhandledRejection", onRejection);
		});
		const upstream = http.createServer((_req, res) => res.end("ok"));
		const upstreamPort = await listen(upstream);
		const { httpPort } = await startProxy();

		const client = net.connect(httpPort, "127.0.0.1");
		await new Promise((resolve) => client.once("connect", resolve));
		client.write(
			`POST http://${UPSTREAM_HOST}:${upstreamPort}/ HTTP/1.1\r\nHost: ${UPSTREAM_HOST}:${upstreamPort}\r\nContent-Length: 1000\r\n\r\npartial`,
		);
		await timeout(50, undefined);
		client.destroy();
		await timeout(50, undefined);

		const status = await new Promise<number>((resolve, reject) => {
			http
				.get({ host: "127.0.0.1", port: httpPort, path: `http://${UPSTREAM_HOST}:${upstreamPort}/` }, (res) => {
					res.resume();
					resolve(res.statusCode ?? 0);
				})
				.on("error", reject);
		});
		expect(status).toBe(200);
		expect(rejections).toEqual([]);
	});

	// U01-SET-017: the upstream response was piped with `pipe`, which never ends the client's response when the
	// upstream is cut mid-body, so the client waited forever.
	it("closes the client's response when the upstream cuts the body", async () => {
		const upstream = http.createServer((_req, res) => {
			res.writeHead(200, { "content-length": "100" });
			res.write("0123456789", () => setTimeout(() => res.socket?.destroy(), 20));
		});
		const upstreamPort = await listen(upstream);
		const { httpPort } = await startProxy();

		const outcome = await Promise.race([
			new Promise<string>((resolve) => {
				http
					.get({ host: "127.0.0.1", port: httpPort, path: `http://${UPSTREAM_HOST}:${upstreamPort}/` }, (res) => {
						res.resume();
						res.on("error", () => {});
						res.on("close", () => resolve(res.complete ? "complete" : "closed"));
					})
					.on("error", () => resolve("closed"));
			}),
			timeout(2_000, "hang"),
		]);

		expect(outcome).toBe("closed");
	});

	// U01-SET-018: after the SOCKS request the socket stayed flowing with no data listener until the upstream
	// connected, so bytes the client sent in that window were dropped.
	it("keeps bytes a SOCKS client sends before the upstream connects", async () => {
		let upstreamReceived = "";
		let onPing: () => void = () => {};
		const gotPing = new Promise<void>((resolve) => {
			onPing = resolve;
		});
		const upstream = net.createServer((sock) => {
			sock.on("data", (chunk: Buffer) => {
				upstreamReceived += chunk.toString("utf-8");
				if (upstreamReceived.includes("PING")) onPing();
			});
		});
		const upstreamPort = await listen(upstream);
		const { socksPort } = await startProxy(150);

		const client = net.connect(socksPort, "127.0.0.1");
		client.on("error", () => {});
		await new Promise((resolve) => client.once("connect", resolve));
		const host = Buffer.from(UPSTREAM_HOST, "ascii");
		const port = Buffer.alloc(2);
		port.writeUInt16BE(upstreamPort);
		client.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x05, 0x01, 0x00, 0x03, host.length]), host, port]));
		await timeout(30, undefined);
		client.write("PING");

		await Promise.race([gotPing, timeout(2_000, undefined)]);
		client.destroy();
		expect(upstreamReceived).toBe("PING");
	});

	// U01-SET-019: an upstream error after the CONNECT tunnel opened wrote "HTTP/1.1 502" into the client's stream.
	it("does not write a proxy status line into an open CONNECT tunnel when the upstream fails", async () => {
		const upstream = net.createServer((sock) => {
			sock.write("HELLO", () => setTimeout(() => sock.resetAndDestroy(), 20));
		});
		const upstreamPort = await listen(upstream);
		const { httpPort } = await startProxy();

		const received = await new Promise<string>((resolve, reject) => {
			const req = http.request({
				host: "127.0.0.1",
				port: httpPort,
				method: "CONNECT",
				path: `${UPSTREAM_HOST}:${upstreamPort}`,
			});
			req.on("connect", (res, socket) => {
				let text = `${res.statusCode ?? 0} `;
				socket.on("data", (chunk: Buffer) => {
					text += chunk.toString("utf-8");
				});
				socket.on("error", () => {});
				socket.on("close", () => resolve(text));
			});
			req.on("error", reject);
			req.end();
		});

		expect(received.startsWith("200 ")).toBe(true);
		expect(received).not.toContain("HTTP/1.1 502");
	});

	// U01-SET-036: if socksServer fails to bind after httpServer is already listening, httpServer and its socket leaked.
	it("closes httpServer and unlinks its UDS socket when socksServer fails to bind in start()", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "egress-partial-bind-"));
		closers.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
		const httpSocketPath = path.join(dir, "http.sock");
		const socksSocketPath = path.join(dir, "missing-subdir", "socks.sock");
		const proxy = new EgressProxy({
			network: defaultSandboxConfig().network,
			transport: { kind: "uds", httpSocketPath, socksSocketPath },
		});

		await expect(proxy.start()).rejects.toThrow();
		expect(fs.existsSync(httpSocketPath)).toBe(false);
		expect(proxy.getEndpoint()).toBeUndefined();
	});

	// U01-SET-036: if the client disconnects during DNS resolution, do not open an orphaned upstream connection.
	it("does not connect upstream when a CONNECT client closes while DNS resolution is pending", async () => {
		let upstreamConnections = 0;
		const upstream = net.createServer((sock) => {
			upstreamConnections++;
			sock.destroy();
		});
		const upstreamPort = await listen(upstream);
		const { httpPort } = await startProxy(120);

		const client = net.connect(httpPort, "127.0.0.1");
		client.on("error", () => {});
		await new Promise((resolve) => client.once("connect", resolve));
		client.write(
			`CONNECT ${UPSTREAM_HOST}:${upstreamPort} HTTP/1.1\r\nHost: ${UPSTREAM_HOST}:${upstreamPort}\r\n\r\n`,
		);
		await timeout(30, undefined);
		client.destroy();

		await timeout(200, undefined);
		expect(upstreamConnections).toBe(0);
	});
});
