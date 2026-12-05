import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	bugReportFiles,
	collectBugReportDiagnostics,
	collectBugReportMetadata,
	redactJsonValue,
	redactSessionJsonl,
} from "../../../src/core/bug-report/bug-report.ts";
import { recordCrash } from "../../../src/core/bug-report/crash-log.ts";
import type { ModelRuntime } from "../../../src/core/models/model-runtime.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";
import { redactSecretsText } from "../../../src/text/redact-secrets.ts";

// Fake secrets are assembled at runtime so the repository's leak scanners never see a literal credential.
const fake = (...parts: string[]) => parts.join("");
const OPENAI_SAMPLE = fake("sk-", "proj", "A1b2C3d4E5f6G7h8I9j0K1l2");
const ANTHROPIC_SAMPLE = fake("sk-", "ant-", "x".repeat(24));
const AWS_SAMPLE = fake("AKIA", "ABCDEFGHIJKLMNOP");
const GITHUB_SAMPLE = fake("gh", "p_", "abcdefghijklmnopqrstuvwxyz0123");
const BEARER_SAMPLE = fake("abcdefghij", "0123456789", "XYZ");
const JWT_SAMPLE = fake("eyJ", "hbGciOiJIUzI1", ".", "eyJzdWIiOiIxMjM0", ".", "c2lnbmF0dXJl");

describe("redactSecretsText", () => {
	it("redacts bearer tokens, provider keys, cloud keys, JWTs, URL userinfo and key=value secrets", () => {
		const text = [
			`Authorization: Bearer ${BEARER_SAMPLE}`,
			`openai ${OPENAI_SAMPLE} anthropic ${ANTHROPIC_SAMPLE}`,
			`aws ${AWS_SAMPLE} gh ${GITHUB_SAMPLE} jwt ${JWT_SAMPLE}`,
			`proxy ${fake("https://", "me:", "hunter22", "@proxy.example/")}`,
			`api_key=${fake("s3cr3t", "value")} password: "${fake("hunter", "2222")}"`,
		].join("\n");
		const out = redactSecretsText(text);
		for (const secret of [
			BEARER_SAMPLE,
			OPENAI_SAMPLE,
			ANTHROPIC_SAMPLE,
			AWS_SAMPLE,
			GITHUB_SAMPLE,
			JWT_SAMPLE,
			"hunter22",
			"s3cr3tvalue",
		]) {
			expect(out).not.toContain(secret);
		}
		expect(out).toContain("Bearer <redacted>");
		expect(out).toContain("https://<redacted>@proxy.example/");
		expect(out).toContain('password: "<redacted>"');
		expect(redactSecretsText(out)).toBe(out);
	});

	it("keeps ordinary text, short values and token counts", () => {
		const text = "token count 16384, maxTokens: 8000, sk-short, Bearer abc, model=gpt";
		expect(redactSecretsText(text)).toBe(text);
	});

	it("stays linear on hostile input", () => {
		const hostile = `${"Bearer ".repeat(20_000)}${"https://a:".repeat(20_000)}${"token= ".repeat(20_000)}`;
		const start = performance.now();
		redactSecretsText(hostile);
		expect(performance.now() - start).toBeLessThan(1_000);
	});
});

describe("crash log redaction", () => {
	let dir: string | undefined;
	afterEach(() => {
		if (dir) rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	});

	it("redacts secrets in the persisted message and stack", () => {
		dir = mkdtempSync(join(tmpdir(), "nycode-crash-"));
		const path = join(dir, "crashes.json");
		const error = new Error(`request failed with Authorization: Bearer ${BEARER_SAMPLE}`);
		error.stack = `Error: key ${OPENAI_SAMPLE}\n    at fetch (file:///x.js:1:1)`;
		recordCrash({ kind: "fatal_error", error, cwd: "/tmp" }, path);
		const persisted = readFileSync(path, "utf8");
		expect(persisted).not.toContain(BEARER_SAMPLE);
		expect(persisted).not.toContain(OPENAI_SAMPLE);
		expect(persisted).toContain("Bearer <redacted>");
	});
});

describe("bug report free-text redaction", () => {
	it("redacts secrets inside non-sensitive JSON strings", () => {
		expect(redactJsonValue({ note: `curl -H "Authorization: Bearer ${BEARER_SAMPLE}"` })).toEqual({
			note: 'curl -H "Authorization: Bearer <redacted>"',
		});
	});

	it("redacts the hint and extension errors", () => {
		const metadata = collectBugReportMetadata({
			hint: `it broke after I set ${fake("api_key=", "abcdefgh12345")}`,
			sessionId: "s",
			cwd: "/tmp",
			includeSession: false,
			includeSummary: false,
			messageCount: 0,
			modelRuntime: {} as ModelRuntime,
			thinkingLevel: "off",
			extensions: [],
			extensionErrors: [{ path: "/ext.ts", error: `401 for key ${ANTHROPIC_SAMPLE}` }],
			globalSettings: {},
			projectSettings: {},
		});
		expect(metadata.hint).toBe("it broke after I set api_key=<redacted>");
		expect(metadata.extensionErrors[0]?.error).toBe("401 for key <redacted>");
	});

	// U01-RB-011
	it("redacts secrets from malformed or truncated JSONL lines in session.jsonl", () => {
		const truncatedLine = `{"type":"message","text":"failed with ${OPENAI_SAMPLE} and ${GITHUB_SAMPLE} and ${fake("api_key=", "secret987654321")}`;
		const redacted = redactSessionJsonl(truncatedLine);
		expect(redacted).not.toContain(OPENAI_SAMPLE);
		expect(redacted).not.toContain(GITHUB_SAMPLE);
		expect(redacted).not.toContain("secret987654321");
		expect(redacted).toContain("<redacted>");
	});

	// U01-RB-012
	it("redacts secrets echoed into the LLM-generated summary.md file", () => {
		const metadata = collectBugReportMetadata({
			sessionId: "s",
			cwd: "/tmp",
			includeSession: false,
			includeSummary: true,
			messageCount: 1,
			modelRuntime: {} as ModelRuntime,
			thinkingLevel: "off",
			extensions: [],
			extensionErrors: [],
			globalSettings: {},
			projectSettings: {},
		});
		const files = bugReportFiles({
			metadata,
			diagnostics: collectBugReportDiagnostics(SessionManager.inMemory()),
			summary: `Quoted error: 401 for ${ANTHROPIC_SAMPLE} and ${AWS_SAMPLE}`,
		});
		const summaryFile = files.find((f) => f.name === "summary.md");
		expect(summaryFile).toBeDefined();
		expect(summaryFile?.data).not.toContain(ANTHROPIC_SAMPLE);
		expect(summaryFile?.data).not.toContain(AWS_SAMPLE);
		expect(summaryFile?.data).toContain("<redacted>");
	});
});
