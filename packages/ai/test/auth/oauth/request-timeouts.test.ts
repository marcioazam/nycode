import { afterEach, describe, expect, it, vi } from "vitest";
import { anthropicOAuth } from "../../../src/auth/oauth/authorization-code/anthropic.ts";
import { openaiChatGPTOAuth } from "../../../src/auth/oauth/authorization-code/openai-chatgpt.ts";
import { githubCopilotOAuth } from "../../../src/auth/oauth/device-code/github-copilot.ts";
import { metaOAuth } from "../../../src/auth/oauth/device-code/meta.ts";
import { xaiOAuth } from "../../../src/auth/oauth/device-code/xai.ts";
import { openaiCodexOAuth } from "../../../src/auth/oauth/openai-codex.ts";
import { createRadiusOAuth } from "../../../src/auth/oauth/radius.ts";
import { OAUTH_REQUEST_TIMEOUT_MS, oauthRequestSignal } from "../../../src/auth/oauth/request-signal.ts";
import type { OAuthAuth, OAuthCredential } from "../../../src/auth/types.ts";

const credential: OAuthCredential = { type: "oauth", access: "access", refresh: "refresh", expires: 0 };

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("oauthRequestSignal", () => {
	it("bounds one request by the default timeout", () => {
		const timeout = vi.spyOn(AbortSignal, "timeout");
		oauthRequestSignal();
		expect(timeout).toHaveBeenCalledWith(OAUTH_REQUEST_TIMEOUT_MS);
	});

	it("aborts when the timeout elapses", async () => {
		const signal = oauthRequestSignal(undefined, 20);
		expect(signal.aborted).toBe(false);
		await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
		expect(signal.aborted).toBe(true);
	});

	it("aborts with the caller's signal and keeps its reason", () => {
		const controller = new AbortController();
		const signal = oauthRequestSignal(controller.signal);
		const reason = new Error("cancelled by the caller");
		controller.abort(reason);
		expect(signal.aborted).toBe(true);
		expect(signal.reason).toBe(reason);
	});
});

// U06-F2G-010: the token requests of these flows were bound only by the caller's signal, so a stalled endpoint held
// the login or the refresh open until the user gave up.
describe("OAuth token requests are bounded by a timeout", () => {
	const flows: [string, OAuthAuth, OAuthCredential][] = [
		["anthropic", anthropicOAuth, credential],
		["openai-codex", openaiCodexOAuth, credential],
		["openai-chatgpt", openaiChatGPTOAuth, { ...credential, clientId: "client" }],
		["github-copilot", githubCopilotOAuth, credential],
		["meta", metaOAuth, credential],
		["xai", xaiOAuth, credential],
		["radius", createRadiusOAuth({ name: "Radius", gateway: "https://radius.example.test" }), credential],
	];

	it.each(flows)("%s refresh stops when its request times out", async (_name, oauth, stored) => {
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new Error("request timed out")));
		// Settles only through the request signal, like a server that accepts the connection and never answers.
		vi.stubGlobal(
			"fetch",
			vi.fn(
				(_input: unknown, init?: RequestInit) =>
					new Promise<Response>((_resolve, reject) => {
						const signal = init?.signal;
						if (!signal) return;
						if (signal.aborted) reject(signal.reason);
						else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
					}),
			),
		);

		await expect(oauth.refresh(stored, new AbortController().signal)).rejects.toThrow();
	});
});
