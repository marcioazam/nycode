import { InMemoryTelemetryContext } from "@nycode/telemetry";
import { describe, expect, it } from "vitest";
import { observeModelRequest } from "../../src/telemetry.ts";
import type { AssistantMessage } from "../../src/types/messages.ts";
import type { Model } from "../../src/types/model-types.ts";
import { sanitizeErrorText } from "../../src/utils/text/text.ts";

const dummyModel: Model<"openai-completions"> = {
	id: "gpt-test",
	name: "gpt-test",
	api: "openai-completions",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 4096,
};

describe("sanitizeErrorText and telemetry error redaction", () => {
	it("masks bearer tokens, API keys, PEM blocks, and URL credentials while bounding length", () => {
		const raw = [
			"Upstream failed: Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456", // gitleaks:allow (fake credential the redaction must mask)
			"key=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789", // gitleaks:allow (fake credential the redaction must mask)
			"gh=ghp_0123456789abcdefghijklmnopqrstuvwx", // gitleaks:allow (fake credential the redaction must mask)
			"aws=AKIAIOSFODNN7EXAMPLE", // gitleaks:allow (fake credential the redaction must mask)
			"url=https://admin:supersecret@gateway.internal.example/v1/chat?api_key=mysecret123&mode=fast", // gitleaks:allow (fake credential the redaction must mask)
			"-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----", // gitleaks:allow (fake credential the redaction must mask)
		].join(" | ");

		const sanitized = sanitizeErrorText(raw, 400);
		expect(sanitized).not.toContain("supersecret");
		expect(sanitized).not.toContain("mysecret123");
		expect(sanitized).not.toContain("sk-proj-abcdef");
		expect(sanitized).not.toContain("ghp_012345");
		expect(sanitized).not.toContain("AKIAIOSFODNN7EXAMPLE");
		expect(sanitized).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC");
		expect(sanitized).toContain("Bearer <redacted>");
		expect(sanitized).toContain("mode=fast");
		expect(sanitized.length).toBeLessThanOrEqual(400);
	});

	// CodeQL js/polynomial-redos on #455: repeated BEGIN headers without an END made the PEM pattern quadratic.
	it("redacts PEM blocks in linear time, unterminated ones included", () => {
		const start = performance.now();
		const flood = sanitizeErrorText("-----BEGIN PRIVATE KEY-----".repeat(50_000));
		expect(performance.now() - start).toBeLessThan(1000);
		expect(flood).toBe("<redacted-key>");
		const cut = sanitizeErrorText("failed: -----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC"); // gitleaks:allow (fake credential the redaction must mask)
		expect(cut).toBe("failed: <redacted-key>");
	});

	it("redacts secrets in observeModelRequest span error status", () => {
		const telemetry = new InMemoryTelemetryContext();
		telemetry.startSpan({ name: "root" }, (parent) => {
			const observer = observeModelRequest(dummyModel, { telemetry: parent }, false);
			const failedMessage: AssistantMessage = {
				role: "assistant",
				content: [],
				api: "openai-completions",
				provider: "openai",
				model: "gpt-test",
				usage: {
					input: 10,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 10,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "error",
				errorMessage: "401 Unauthorized for Bearer sk-ant-api03-secretvalue1234567890abcdef",
				timestamp: Date.now(),
			};
			observer.onResult?.(failedMessage);
		});

		const spans = telemetry.getSpans();
		const recorded = JSON.stringify(spans);
		expect(spans.length).toBeGreaterThanOrEqual(2);
		expect(recorded).toContain("Bearer <redacted>");
		expect(recorded).not.toContain("secretvalue1234567890abcdef");
	});
});
