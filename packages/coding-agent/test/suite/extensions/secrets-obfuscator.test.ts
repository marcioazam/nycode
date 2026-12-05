// Audit finding 20: secrets never reach the model; tool arguments get them back.
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";
import {
	collectEnvSecrets,
	placeholderKey,
	shannonEntropy,
} from "../../../src/extensions/secrets-obfuscator/collect.ts";
import secretsObfuscatorExtension from "../../../src/extensions/secrets-obfuscator/index.ts";
import { SecretObfuscator } from "../../../src/extensions/secrets-obfuscator/obfuscator.ts";
import { createHarness } from "../harness.ts";

// Fake secrets are assembled at run time so leak scanners do not flag them.
const ENV_SECRET = ["q8Zr2Lx9", "Vb4Nc7Mk1Pw5"].join("");
const AWS_KEY = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
const key = Buffer.alloc(32, 7);

describe("SecretObfuscator", () => {
	const obfuscator = new SecretObfuscator(key, [ENV_SECRET]);

	it("masks known values, credential shapes and URL passwords, the same way every time", () => {
		const url = ["postgres", "://app:", "hunter22pw", "@db:5432/x"].join("");
		const text = `token ${ENV_SECRET} key sk-ant-abcdefghijklmnopqrstuv url ${url} ${AWS_KEY}`;
		const masked = obfuscator.maskText(text);
		expect(masked).not.toContain(ENV_SECRET);
		expect(masked).not.toContain("sk-ant-abcdefghijklmnopqrstuv");
		expect(masked).not.toContain("hunter22pw");
		expect(masked).toContain("postgres://app:«secret:");
		expect(masked).not.toContain(AWS_KEY);
		expect(obfuscator.maskText(text)).toBe(masked);
		expect(obfuscator.unmaskText(masked)).toBe(text);
	});

	it("leaves ordinary code, thinking blocks, ids and unchanged messages alone", () => {
		const code = "const password = process.env.DB_PASSWORD; // sk- prefix check";
		expect(obfuscator.maskText(code)).toBe(code);
		const messages = [
			{ role: "assistant", content: [{ type: "thinking", thinking: ENV_SECRET, thinkingSignature: "sig" }] },
			{ role: "toolResult", toolCallId: ENV_SECRET, content: [{ type: "text", text: "clean" }] },
		];
		expect(obfuscator.mask(messages)).toBe(messages);
	});

	it("restores only placeholders it issued", () => {
		const masked = obfuscator.maskText(ENV_SECRET);
		const args: Record<string, unknown> = {
			command: `echo ${masked} «secret:000000000000»`,
			nested: { v: [masked] },
		};
		obfuscator.unmaskInPlace(args);
		expect(args).toEqual({ command: `echo ${ENV_SECRET} «secret:000000000000»`, nested: { v: [ENV_SECRET] } });
	});
});

describe("collection", () => {
	it("keeps long random values of sensitive names only", () => {
		expect(
			collectEnvSecrets({
				API_KEY: ENV_SECRET,
				TEST_TOKEN: "test",
				SECRET: "aaaaaaaaaaaaaaaaaaaa",
				PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin",
				GITHUB_TOKEN: undefined,
			}),
		).toEqual([ENV_SECRET]);
		expect(shannonEntropy("aaaa")).toBe(0);
	});

	it("creates a private per-install key once", () => {
		const dir = mkdtempSync(join(tmpdir(), "secret-key-"));
		const first = placeholderKey(dir);
		expect(placeholderKey(dir).equals(first)).toBe(true);
		expect(statSync(join(dir, "secret-placeholder.key")).mode & 0o777).toBe(0o600);
	});
});

describe("session wiring (NYCODE_SECRETS_OBFUSCATE=1)", () => {
	it("masks the request and unmasks the bash command", async () => {
		const agentDir = mkdtempSync(join(tmpdir(), "secret-agent-"));
		const env = { NYCODE_SECRETS_OBFUSCATE: "1", MY_API_KEY: ENV_SECRET };
		const seen: string[] = [];
		const harness = await createHarness({
			extensionFactories: [
				{
					name: "secrets",
					factory: (nycode: ExtensionAPI) => secretsObfuscatorExtension(nycode, env, () => agentDir),
				},
			],
		});
		try {
			harness.setResponses([
				(context) => {
					const json = JSON.stringify(context);
					seen.push(json);
					const placeholder = /«secret:[0-9a-f]{12}»/.exec(json)?.[0] ?? "none";
					return fauxAssistantMessage(fauxToolCall("bash", { command: `echo got-${placeholder}` }, { id: "b1" }), {
						stopReason: "toolUse",
					});
				},
				(context) => {
					seen.push(JSON.stringify(context));
					return fauxAssistantMessage("done");
				},
			]);
			await harness.session.prompt(`use ${ENV_SECRET} please`);
			expect(seen).toHaveLength(2);
			for (const json of seen) expect(json).not.toContain(ENV_SECRET);
			const output = harness.session.agent.state.messages.find((m) => m.role === "toolResult");
			expect(JSON.stringify(output)).toContain(`got-${ENV_SECRET}`);
		} finally {
			harness.cleanup();
		}
	});
});
