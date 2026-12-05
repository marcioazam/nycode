import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import * as undici from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	applyHttpProxySettings,
	configureHttpDispatcher,
	createPolicyHttpDispatcher,
} from "../../../src/core/http/http-dispatcher.ts";

const PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY"] as const;
const DISPATCHER_PROXY_ENV_KEYS = [...PROXY_ENV_KEYS, "http_proxy", "https_proxy", "NO_PROXY", "no_proxy"] as const;

/** Minimal no-auth SOCKS5 server: greeting, CONNECT to a domain, then pipe to the local origin port. */
async function startSocksServer(originPort: number, requestedTargets: string[]): Promise<net.Server> {
	const socks = net.createServer((client) => {
		client.on("error", () => client.destroy());
		client.once("data", () => {
			client.write(Buffer.from([0x05, 0x00]));
			client.once("data", (request) => {
				// VER CMD RSV ATYP(3 = domain) LEN HOST... PORT(2)
				const hostLength = request[4] ?? 0;
				requestedTargets.push(
					`${request.subarray(5, 5 + hostLength).toString()}:${request.readUInt16BE(5 + hostLength)}`,
				);
				const upstream = net.connect(originPort, "127.0.0.1", () => {
					client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
					client.pipe(upstream).pipe(client);
				});
				upstream.on("error", () => client.destroy());
				client.on("close", () => upstream.destroy());
			});
		});
	});
	await new Promise<void>((resolve) => socks.listen(0, "127.0.0.1", resolve));
	return socks;
}

describe("http proxy settings", () => {
	let savedEnv: Record<(typeof PROXY_ENV_KEYS)[number], string | undefined>;

	beforeEach(() => {
		savedEnv = Object.fromEntries(PROXY_ENV_KEYS.map((key) => [key, process.env[key]])) as Record<
			(typeof PROXY_ENV_KEYS)[number],
			string | undefined
		>;
		for (const key of PROXY_ENV_KEYS) {
			delete process.env[key];
		}
	});

	afterEach(() => {
		for (const key of PROXY_ENV_KEYS) {
			const value = savedEnv[key];
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	});

	it("applies httpProxy to HTTP_PROXY and HTTPS_PROXY", () => {
		applyHttpProxySettings("http://127.0.0.1:7890");

		expect(process.env.HTTP_PROXY).toBe("http://127.0.0.1:7890");
		expect(process.env.HTTPS_PROXY).toBe("http://127.0.0.1:7890");
	});

	it("does not override existing proxy env vars", () => {
		process.env.HTTP_PROXY = "http://env-http:8080";
		process.env.HTTPS_PROXY = "http://env-https:8080";

		applyHttpProxySettings("http://settings:7890");

		expect(process.env.HTTP_PROXY).toBe("http://env-http:8080");
		expect(process.env.HTTPS_PROXY).toBe("http://env-https:8080");
	});

	it("ignores empty values", () => {
		applyHttpProxySettings("   ");

		expect(process.env.HTTP_PROXY).toBeUndefined();
		expect(process.env.HTTPS_PROXY).toBeUndefined();
	});
});

describe("http dispatcher", () => {
	const originalDispatcher = undici.getGlobalDispatcher();
	const originalFetch = globalThis.fetch;
	let savedProxyEnv: Record<(typeof DISPATCHER_PROXY_ENV_KEYS)[number], string | undefined>;

	beforeEach(() => {
		savedProxyEnv = Object.fromEntries(DISPATCHER_PROXY_ENV_KEYS.map((key) => [key, process.env[key]])) as Record<
			(typeof DISPATCHER_PROXY_ENV_KEYS)[number],
			string | undefined
		>;
		for (const key of DISPATCHER_PROXY_ENV_KEYS) {
			delete process.env[key];
		}
	});

	afterEach(async () => {
		const dispatcher = undici.getGlobalDispatcher();
		if (dispatcher !== originalDispatcher) {
			await dispatcher.close();
			undici.setGlobalDispatcher(originalDispatcher);
		}
		for (const key of DISPATCHER_PROXY_ENV_KEYS) {
			const value = savedProxyEnv[key];
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
		globalThis.fetch = originalFetch;
		vi.restoreAllMocks();
	});

	it("tunnels proxied HTTP origins and sends loopback origins direct even with HTTP_PROXY", async () => {
		const origin = http.createServer((_request, response) => {
			response.end("origin");
		});
		await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
		const originAddress = origin.address();
		if (!originAddress || typeof originAddress === "string") {
			throw new Error("Origin did not bind to a TCP port");
		}

		const proxyRequestLines: string[] = [];
		const proxy = net.createServer((client) => {
			client.once("data", (data) => {
				const [requestLine = ""] = data.toString().split("\r\n");
				proxyRequestLines.push(requestLine);
				if (!requestLine.startsWith("CONNECT ")) {
					client.end("HTTP/1.1 501 Not Implemented\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
					return;
				}

				const upstream = net.connect(originAddress.port, "127.0.0.1", () => {
					client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
					client.pipe(upstream).pipe(client);
				});
				upstream.on("error", () => client.destroy());
				client.on("error", () => upstream.destroy());
			});
		});
		await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
		const proxyAddress = proxy.address();
		if (!proxyAddress || typeof proxyAddress === "string") {
			throw new Error("Proxy did not bind to a TCP port");
		}

		process.env.HTTP_PROXY = `http://127.0.0.1:${proxyAddress.port}`;
		configureHttpDispatcher();
		const dispatcher = undici.getGlobalDispatcher();
		try {
			// Loopback targets always bypass the proxy (http-proxy-policy.ts); a non-loopback name goes through it,
			// and the test proxy connects every CONNECT to the local origin, so no DNS lookup happens.
			const originUrl = `http://origin.test:${originAddress.port}/v1/chat/completions`;
			await expect(undici.fetch(originUrl).then((response) => response.text())).resolves.toBe("origin");
			await expect(undici.fetch(originUrl).then((response) => response.text())).resolves.toBe("origin");
			expect(proxyRequestLines).not.toHaveLength(0);
			expect(proxyRequestLines).toEqual(
				expect.arrayContaining([expect.stringMatching(`^CONNECT origin\\.test:${originAddress.port} HTTP/1\\.1$`)]),
			);
			// Achado 26 contract: a loopback target never goes through the proxy, NO_PROXY or not.
			const proxiedRequests = proxyRequestLines.length;
			const loopbackUrl = `http://127.0.0.1:${originAddress.port}/v1/chat/completions`;
			await expect(undici.fetch(loopbackUrl).then((response) => response.text())).resolves.toBe("origin");
			expect(proxyRequestLines).toHaveLength(proxiedRequests);
		} finally {
			await dispatcher.close();
			undici.setGlobalDispatcher(originalDispatcher);
			await Promise.all([
				new Promise<void>((resolve) => proxy.close(() => resolve())),
				new Promise<void>((resolve) => origin.close(() => resolve())),
			]);
		}
	});

	it("routes origins through a SOCKS5 proxy, and NO_PROXY hosts bypass it", async () => {
		const origin = http.createServer((_request, response) => {
			response.end("origin");
		});
		await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
		const originAddress = origin.address();
		if (!originAddress || typeof originAddress === "string") {
			throw new Error("Origin did not bind to a TCP port");
		}

		const requestedTargets: string[] = [];
		const socks = await startSocksServer(originAddress.port, requestedTargets);
		const socksAddress = socks.address() as net.AddressInfo;

		process.env.HTTP_PROXY = `socks5://127.0.0.1:${socksAddress.port}`;
		process.env.NO_PROXY = "bypass.test";
		configureHttpDispatcher();
		const dispatcher = undici.getGlobalDispatcher();
		try {
			await expect(undici.fetch("http://origin.test:8080/x").then((response) => response.text())).resolves.toBe(
				"origin",
			);
			expect(requestedTargets).toEqual(["origin.test:8080"]);

			// NO_PROXY host goes direct (and fails DNS) without touching the SOCKS server.
			await expect(undici.fetch("http://bypass.test:8080/x")).rejects.toThrow();
			expect(requestedTargets).toEqual(["origin.test:8080"]);
		} finally {
			await dispatcher.close();
			undici.setGlobalDispatcher(originalDispatcher);
			await Promise.all([
				new Promise<void>((resolve) => socks.close(() => resolve())),
				new Promise<void>((resolve) => origin.close(() => resolve())),
			]);
		}
	});

	it("applies the idle timeout to requests routed through a SOCKS5 proxy (0 disables it)", async () => {
		const origin = http.createServer((_request, response) => {
			setTimeout(() => response.end("slow"), 1500);
		});
		await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
		const socks = await startSocksServer((origin.address() as net.AddressInfo).port, []);
		const env = { HTTP_PROXY: `socks5://127.0.0.1:${(socks.address() as net.AddressInfo).port}` };
		const limited = createPolicyHttpDispatcher(100, env);
		const unlimited = createPolicyHttpDispatcher(0, env);
		try {
			await expect(
				undici.fetch("http://origin.test:8080/x", { dispatcher: limited }).then((response) => response.text()),
			).rejects.toThrow();
			await expect(
				undici.fetch("http://origin.test:8080/x", { dispatcher: unlimited }).then((response) => response.text()),
			).resolves.toBe("slow");
		} finally {
			await Promise.all([limited.close(), unlimited.close()]);
			origin.closeAllConnections();
			await Promise.all([
				new Promise<void>((resolve) => socks.close(() => resolve())),
				new Promise<void>((resolve) => origin.close(() => resolve())),
			]);
		}
	});

	it("allows two seconds for HTTPS connection attempts without changing the Node default", async () => {
		// Preserve a deliberate host fetch override while testing the dispatcher itself.
		globalThis.fetch = async () => {
			throw new Error("Unexpected global fetch");
		};
		const originalAttemptTimeoutMs = net.getDefaultAutoSelectFamilyAttemptTimeout();
		const connectSpy = vi.spyOn(tls, "connect").mockImplementation(() => {
			throw new Error("Connection captured");
		});

		configureHttpDispatcher();
		await expect(undici.fetch("https://example.invalid")).rejects.toThrow();

		expect(connectSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				autoSelectFamilyAttemptTimeout: 2_000,
			}),
		);
		expect(connectSpy.mock.calls[0]?.[0]).not.toHaveProperty("autoSelectFamily");
		expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(originalAttemptTimeoutMs);
	});
});
