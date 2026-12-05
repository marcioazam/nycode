import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stream as streamBedrock } from "../../../../src/compat.ts";
import { getBuiltinModel } from "../../../../src/providers/all.ts";
import type { Context } from "../../../../src/types/tools-and-context.ts";

const context: Context = {
	messages: [{ role: "user", content: "hello", timestamp: Date.now() }],
};

describe("bedrock SOCKS proxy", () => {
	beforeEach(() => {
		for (const name of ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"]) {
			vi.stubEnv(name, undefined);
		}
		vi.stubEnv("AWS_REGION", "us-east-1");
		vi.stubEnv("AWS_ACCESS_KEY_ID", "AKIAEXAMPLE");
		vi.stubEnv("AWS_SECRET_ACCESS_KEY", "example-secret");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	// The Bedrock HTTP/2 handler is wired to http(s)-proxy agents only, so SOCKS must fail loudly, not bypass the proxy.
	it("refuses a SOCKS5 proxy with an explicit error instead of connecting directly", async () => {
		vi.stubEnv("HTTPS_PROXY", "socks5://127.0.0.1:1");
		const model = getBuiltinModel("amazon-bedrock", "us.anthropic.claude-opus-4-8");

		const result = await streamBedrock(model, context, { cacheRetention: "none" }).result();

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("Bedrock does not support SOCKS proxies");
	});

	it("reports an unsupported proxy scheme as an error event, not an unhandled rejection", async () => {
		vi.stubEnv("HTTPS_PROXY", "socks4://127.0.0.1:1");
		const model = getBuiltinModel("amazon-bedrock", "us.anthropic.claude-opus-4-8");

		const result = await streamBedrock(model, context, { cacheRetention: "none" }).result();

		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("SOCKS4 and PAC proxy URLs are not supported");
	});
});
