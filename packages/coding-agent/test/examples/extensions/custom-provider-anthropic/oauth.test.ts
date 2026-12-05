import type { OAuthCredentials, OAuthLoginCallbacks } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import registerCustomAnthropic from "../../../../examples/extensions/custom-provider-anthropic/index.ts";
import type { ExtensionAPI, ProviderConfig } from "../../../../src/core/extensions/types.ts";

function getLoginFn(): (callbacks: OAuthLoginCallbacks) => Promise<OAuthCredentials> {
	let registered: ProviderConfig | undefined;
	const api = {
		registerProvider: (_name: string, config: ProviderConfig) => {
			registered = config;
		},
	} as unknown as ExtensionAPI;

	registerCustomAnthropic(api);
	if (!registered?.oauth) {
		throw new Error("custom-anthropic did not register oauth config");
	}
	return registered.oauth.login;
}

describe("custom-provider-anthropic OAuth state validation (S02R0-004)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("rejects tampered state before calling token exchange fetch", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const login = getLoginFn();
		let authUrl = "";

		await expect(
			login({
				onAuth: ({ url }) => {
					authUrl = url;
				},
				onDeviceCode: () => {},
				onPrompt: async () => "valid-auth-code#tampered-state",
				onSelect: async () => undefined,
			}),
		).rejects.toThrow(/state/i);

		expect(authUrl).toContain("state=");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects missing state before calling token exchange fetch", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const login = getLoginFn();

		await expect(
			login({
				onAuth: () => {},
				onDeviceCode: () => {},
				onPrompt: async () => "valid-auth-code",
				onSelect: async () => undefined,
			}),
		).rejects.toThrow(/state/i);

		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("exchanges tokens when returned state matches the generated state", async () => {
		const fetchMock = vi.fn(async () => ({
			ok: true,
			json: async () => ({
				access_token: "sk-ant-oat-access",
				refresh_token: "sk-ant-ort-refresh",
				expires_in: 3600,
			}),
		}));
		vi.stubGlobal("fetch", fetchMock);

		const login = getLoginFn();
		let expectedState = "";

		const credentials = await login({
			onAuth: ({ url }) => {
				expectedState = new URL(url).searchParams.get("state") ?? "";
			},
			onDeviceCode: () => {},
			onPrompt: async () => `auth-code-123#${expectedState}`,
			onSelect: async () => undefined,
		});

		expect(expectedState.length).toBeGreaterThan(0);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(credentials.access).toBe("sk-ant-oat-access");
		expect(credentials.refresh).toBe("sk-ant-ort-refresh");
	});
});
