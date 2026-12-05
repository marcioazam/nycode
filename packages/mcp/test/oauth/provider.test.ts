import { describe, expect, it } from "vitest";
import { McpOAuthProvider, type McpOAuthState } from "../../src/oauth/index.ts";

describe("McpOAuthProvider", () => {
	it("keeps saving and loading after one failed save", async () => {
		let failNextSave = true;
		let stored: McpOAuthState | undefined;
		const provider = new McpOAuthProvider({
			serverUrl: "https://mcp.example/mcp",
			redirectUrl: "http://127.0.0.1/callback",
			clientMetadata: {},
			onRedirect: () => {},
			store: {
				load: () => stored,
				save: (state) => {
					if (failNextSave) {
						failNextSave = false;
						throw new Error("disk full");
					}
					stored = state;
				},
			},
		});
		await expect(provider.saveCodeVerifier("v1")).rejects.toThrow("disk full");
		await provider.saveCodeVerifier("v2");
		expect(await provider.codeVerifier()).toBe("v2");
	});
});
