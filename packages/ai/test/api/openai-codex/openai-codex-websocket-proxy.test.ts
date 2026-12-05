import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeOpenAICodexWebSocketSessions, stream } from "../../../src/api/openai-codex/openai-codex-responses.ts";
import type { Model } from "../../../src/types/model-types.ts";
import { normalizeContext } from "../../../src/utils/transcript.ts";

const PROXY_KEYS = [
	"HTTPS_PROXY",
	"https_proxy",
	"HTTP_PROXY",
	"http_proxy",
	"ALL_PROXY",
	"all_proxy",
	"NO_PROXY",
	"no_proxy",
];
const savedEnv = Object.fromEntries(PROXY_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
	vi.unstubAllGlobals();
	closeOpenAICodexWebSocketSessions();
	for (const key of PROXY_KEYS) {
		if (savedEnv[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnv[key];
	}
});

function makeJwt(): string {
	const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
	const payload = Buffer.from(
		JSON.stringify({ jti: "n1", "https://api.openai.com/auth": { chatgpt_account_id: "acct_proxy" } }),
	).toString("base64url");
	return `${header}.${payload}.sig`;
}

const model: Model<"openai-codex-responses"> = {
	id: "gpt-5.1-codex",
	name: "gpt-5.1-codex",
	api: "openai-codex-responses",
	provider: "openai-codex",
	baseUrl: "https://chatgpt.com/backend-api",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 400000,
	maxTokens: 128000,
};

/** Runs one WebSocket turn against a mock socket and returns the init the client passed to it. */
async function connectInit(proxyUrl: string, options: { bun?: boolean } = {}): Promise<{ proxy?: string } | undefined> {
	for (const key of PROXY_KEYS) delete process.env[key];
	process.env.HTTPS_PROXY = proxyUrl;
	let captured: { proxy?: string } | undefined;

	class MockWebSocket {
		readyState = 1;
		private listeners = new Map<string, Set<(event: unknown) => void>>();
		constructor(_url: string, init?: { proxy?: string }) {
			captured = init;
			queueMicrotask(() => this.dispatch("open", {}));
		}
		addEventListener(type: string, listener: (event: unknown) => void): void {
			const set = this.listeners.get(type) ?? new Set();
			set.add(listener);
			this.listeners.set(type, set);
		}
		removeEventListener(type: string, listener: (event: unknown) => void): void {
			this.listeners.get(type)?.delete(listener);
		}
		send(): void {
			queueMicrotask(() =>
				this.dispatch("message", {
					data: JSON.stringify({
						type: "response.completed",
						response: {
							id: "resp_1",
							status: "completed",
							usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
						},
					}),
				}),
			);
		}
		close(): void {
			this.readyState = 3;
		}
		private dispatch(type: string, event: unknown): void {
			for (const listener of this.listeners.get(type) ?? []) listener(event);
		}
	}

	vi.stubGlobal("WebSocket", MockWebSocket);
	const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] });
	// The Bun path subclasses the global WebSocket and is not cached when an explicit env is passed.
	const env = options.bun ? { HTTPS_PROXY: proxyUrl } : undefined;
	await stream(model, context, { apiKey: makeJwt(), sessionId: "sess_proxy", env }).result();
	return captured;
}

describe("Codex WebSocket proxy selection", () => {
	// The WebSocket client takes an HTTP(S) proxy URL only; a SOCKS URL used to throw and connect directly.
	it("passes an HTTP proxy URL to the WebSocket client", async () => {
		const init = await connectInit("http://proxy.example:8080");
		expect(init?.proxy).toBe("http://proxy.example:8080/");
	});

	it("connects directly (no proxy option) when the proxy is SOCKS5", async () => {
		const init = await connectInit("socks5://proxy.example:1080");
		expect(init).toBeDefined();
		expect(init?.proxy).toBeUndefined();
	});

	describe("under Bun (WebSocket subclass sets the proxy option)", () => {
		const versions = process.versions as Record<string, string | undefined>;
		const hadBun = "bun" in versions;
		const originalBun = versions.bun;
		beforeEach(() => {
			Object.defineProperty(process.versions, "bun", { value: "1.0.0", configurable: true, writable: true });
		});
		afterEach(() => {
			if (hadBun) Object.defineProperty(process.versions, "bun", { value: originalBun, configurable: true });
			else delete versions.bun;
		});

		it("forwards an HTTP proxy URL as the proxy option", async () => {
			const init = await connectInit("http://proxy.example:8080", { bun: true });
			expect(init?.proxy).toBe("http://proxy.example:8080/");
		});

		it("omits the proxy option for a SOCKS5 proxy, which Bun cannot use", async () => {
			const init = await connectInit("socks5://proxy.example:1080", { bun: true });
			expect(init).toBeDefined();
			expect(init?.proxy).toBeUndefined();
		});
	});
});
