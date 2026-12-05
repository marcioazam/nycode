import { afterEach, describe, expect, it, vi } from "vitest";
import { getShellEnv, withoutSecretEnv } from "../../src/process/shell.ts";

// Audit 11: provider keys can be kept out of the commands the model runs.
afterEach(() => {
	vi.unstubAllEnvs();
});

describe("shell environment filter", () => {
	it("drops credential-looking names and keeps operational ones", () => {
		expect(
			withoutSecretEnv({
				OPENAI_API_KEY: "a",
				GITHUB_TOKEN: "b",
				AWS_SECRET_ACCESS_KEY: "c",
				DB_PASSWORD: "d",
				PATH: "/bin",
				HOME: "/h",
				LANG: "C",
				SSH_AUTH_SOCK: "/tmp/agent",
			}),
		).toEqual({ PATH: "/bin", HOME: "/h", LANG: "C", SSH_AUTH_SOCK: "/tmp/agent" });
	});

	it("is applied only under NYCODE_SHELL_ENV_FILTER=1", () => {
		vi.stubEnv("ANTHROPIC_API_KEY", "secret");
		expect(getShellEnv().ANTHROPIC_API_KEY).toBe("secret");
		vi.stubEnv("NYCODE_SHELL_ENV_FILTER", "1");
		expect(getShellEnv().ANTHROPIC_API_KEY).toBeUndefined();
		expect(getShellEnv().PATH).toBeDefined();
	});
});
