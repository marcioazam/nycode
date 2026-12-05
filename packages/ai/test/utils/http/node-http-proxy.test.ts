import { afterEach, describe, expect, it } from "vitest";
import {
	resolveHttpProxyUrlForTarget,
	UNSUPPORTED_PROXY_PROTOCOL_MESSAGE,
} from "../../../src/utils/http/node-http-proxy.ts";

const PROXY_ENV_KEYS = [
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"NO_PROXY",
	"ALL_PROXY",
	"http_proxy",
	"https_proxy",
	"no_proxy",
	"all_proxy",
	"npm_config_http_proxy",
	"npm_config_https_proxy",
	"npm_config_proxy",
	"npm_config_no_proxy",
] as const;

const originalEnv = new Map<string, string | undefined>();
for (const key of PROXY_ENV_KEYS) {
	originalEnv.set(key, process.env[key]);
}

function resetProxyEnv(): void {
	for (const key of PROXY_ENV_KEYS) {
		delete process.env[key];
	}
}

afterEach(() => {
	resetProxyEnv();
	for (const [key, value] of originalEnv) {
		if (value !== undefined) {
			process.env[key] = value;
		}
	}
});

describe("node HTTP proxy resolution", () => {
	it("respects NO_PROXY exclusions", () => {
		resetProxyEnv();
		process.env.HTTPS_PROXY = "http://proxy.example:8080";
		process.env.NO_PROXY = "bedrock-runtime.us-east-1.amazonaws.com";

		expect(resolveHttpProxyUrlForTarget("https://bedrock-runtime.us-east-1.amazonaws.com")).toBeUndefined();
	});

	it("resolves HTTP and HTTPS proxy URLs", () => {
		resetProxyEnv();
		process.env.HTTPS_PROXY = "http://proxy.example:8080";

		expect(resolveHttpProxyUrlForTarget("https://bedrock-runtime.us-east-1.amazonaws.com")?.toString()).toBe(
			"http://proxy.example:8080/",
		);
	});

	it("prefers scoped proxy env aliases before process env aliases", () => {
		resetProxyEnv();
		process.env.https_proxy = "http://process-proxy.example:8080";

		expect(
			resolveHttpProxyUrlForTarget("https://bedrock-runtime.us-east-1.amazonaws.com", {
				HTTPS_PROXY: "http://scoped-proxy.example:8080",
			})?.toString(),
		).toBe("http://scoped-proxy.example:8080/");
	});

	it("accepts SOCKS5 proxy URLs", () => {
		resetProxyEnv();
		for (const scheme of ["socks5", "socks5h", "socks"]) {
			process.env.HTTPS_PROXY = `${scheme}://user:pw@proxy.example:1080`;
			const proxy = resolveHttpProxyUrlForTarget("https://bedrock-runtime.us-east-1.amazonaws.com");
			expect(proxy?.protocol).toBe(`${scheme}:`);
			expect(proxy?.username).toBe("user");
		}
	});

	it("rejects SOCKS4 and PAC proxy URLs explicitly", () => {
		resetProxyEnv();
		for (const scheme of ["socks4", "socks4a", "pac+http"]) {
			process.env.HTTPS_PROXY = `${scheme}://proxy.example:1080`;
			expect(() => resolveHttpProxyUrlForTarget("https://bedrock-runtime.us-east-1.amazonaws.com")).toThrow(
				UNSUPPORTED_PROXY_PROTOCOL_MESSAGE,
			);
		}
		expect(UNSUPPORTED_PROXY_PROTOCOL_MESSAGE).toContain("SOCKS4 and PAC proxy URLs are not supported");
	});

	it("rejects an unparseable proxy URL without echoing its credentials", () => {
		resetProxyEnv();
		process.env.HTTPS_PROXY = "http://user:s3cr3t-pw@proxy.example:notaport";
		let thrown: unknown;
		try {
			resolveHttpProxyUrlForTarget("https://bedrock-runtime.us-east-1.amazonaws.com");
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(Error);
		expect((thrown as Error).message).toMatch(/^Invalid proxy URL/);
		expect((thrown as Error).message).not.toContain("s3cr3t-pw");
		expect((thrown as Error).message).not.toContain("user");
		expect((thrown as Error).cause).toBeUndefined();
	});

	it("keeps NO_PROXY working for SOCKS5 proxies", () => {
		resetProxyEnv();
		process.env.HTTPS_PROXY = "socks5://proxy.example:1080";
		process.env.NO_PROXY = "internal.example";
		expect(resolveHttpProxyUrlForTarget("https://api.internal.example")).toBeUndefined();
	});

	it("handles subdomain wildcards, IPv6, and ports in NO_PROXY", () => {
		resetProxyEnv();
		process.env.HTTPS_PROXY = "http://proxy.example:8080";
		process.env.NO_PROXY = "example.com, .wildcard.org, *.star.net, ::1, [2001:db8::1], 127.0.0.1:8080";

		expect(resolveHttpProxyUrlForTarget("https://example.com")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://api.example.com")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://wildcard.org")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://api.wildcard.org")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://star.net")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://api.star.net")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://notexample.com")?.toString()).toBe("http://proxy.example:8080/");

		expect(resolveHttpProxyUrlForTarget("https://[::1]:80")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://[2001:db8::1]")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://127.0.0.1:8080")).toBeUndefined();
		expect(resolveHttpProxyUrlForTarget("https://127.0.0.1:3000")?.toString()).toBe("http://proxy.example:8080/");
	});
});
