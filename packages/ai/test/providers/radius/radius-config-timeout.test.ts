import { afterEach, describe, expect, it, vi } from "vitest";
import { loadRadiusGatewayConfig } from "../../../src/providers/radius/radius-config.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("loadRadiusGatewayConfig", () => {
	it("gives up when the gateway does not answer within the request timeout", async () => {
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new Error("timed out")));
		vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
			init?.signal?.throwIfAborted();
			return new Response(JSON.stringify({ baseUrl: "https://radius.example/v1", models: [] }), { status: 200 });
		});

		await expect(loadRadiusGatewayConfig("https://radius.example", "key")).rejects.toThrow("timed out");
	});

	it("still honors the caller's own abort signal", async () => {
		vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
			init?.signal?.throwIfAborted();
			return new Response("{}", { status: 200 });
		});

		await expect(
			loadRadiusGatewayConfig("https://radius.example", "key", AbortSignal.abort(new Error("caller"))),
		).rejects.toThrow("caller");
	});
});
