import { request } from "node:http";
import { describe, expect, it } from "vitest";
import { OAuthCallbackServer } from "../../../src/oauth/index.ts";

function get(port: number, path: string): Promise<number | undefined> {
	return new Promise((resolve, reject) => {
		request({ host: "127.0.0.1", port, path }, (response) => {
			response.resume();
			resolve(response.statusCode);
		})
			.on("error", reject)
			.end();
	});
}

describe("OAuthCallbackServer", () => {
	it("answers a request target that is not a URL with 400 and keeps serving", async () => {
		const server = await OAuthCallbackServer.listen();
		try {
			const port = Number(new URL(server.redirectUrl).port);
			expect(await get(port, "//")).toBe(400);
			const callback = server.waitForCallback("s1");
			expect(await get(port, "/callback?state=s1&code=c1")).toBe(200);
			await expect(callback).resolves.toEqual({ code: "c1", state: "s1" });
		} finally {
			await server.close();
		}
	});
});
