import { describe, expect, it } from "vitest";
import { scrubAmbientTestProxyEnv } from "../../../../vitest.base.ts";

describe("scrubAmbientTestProxyEnv", () => {
	it("strips ambient upper/lower proxy env vars and NODE_USE_ENV_PROXY when NYCODE_TEST_LIVE is unset", () => {
		const env: NodeJS.ProcessEnv = {
			HTTP_PROXY: "http://proxy.internal:8080",
			HTTPS_PROXY: "http://proxy.internal:8443",
			ALL_PROXY: "socks5://127.0.0.1:1080",
			NO_PROXY: "localhost",
			http_proxy: "http://proxy.internal:8080",
			https_proxy: "http://proxy.internal:8443",
			all_proxy: "socks5://127.0.0.1:1080",
			no_proxy: "localhost",
			NODE_USE_ENV_PROXY: "1",
			PATH: "/usr/bin",
		};
		scrubAmbientTestProxyEnv(env);
		expect(env).toEqual({ PATH: "/usr/bin" });
	});

	it("preserves proxy env vars when NYCODE_TEST_LIVE=1", () => {
		const env: NodeJS.ProcessEnv = {
			NYCODE_TEST_LIVE: "1",
			HTTPS_PROXY: "http://proxy.internal:8443",
			NODE_USE_ENV_PROXY: "1",
		};
		scrubAmbientTestProxyEnv(env);
		expect(env.HTTPS_PROXY).toBe("http://proxy.internal:8443");
		expect(env.NODE_USE_ENV_PROXY).toBe("1");
	});
});
