import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { afterEach, describe, expect, it } from "vitest";
import { clearPermissionPolicyCache } from "../../../src/core/permissions/policy.ts";
import { InMemorySessionStore } from "../../../src/core/session/store/memory-store.ts";
import { TranscriptMirrorBatcher } from "../../../src/core/session/store/mirror-batcher.ts";
import { createHarness, getAssistantTexts, getMessageText, getToolResult, type Harness } from "../harness.ts";

describe("Claude Code v2.1.332 audit epic: end-to-end Wave 1-4 behavioral verification (faux offline)", () => {
	const harnesses: Harness[] = [];
	const savedPermMode = process.env.NYCODE_PERMISSION_MODE;

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
		if (savedPermMode === undefined) delete process.env.NYCODE_PERMISSION_MODE;
		else process.env.NYCODE_PERMISSION_MODE = savedPermMode;
		clearPermissionPolicyCache();
	});

	it("Wave 1 (Findings 16, 25): numbered read feeds FileReadState and enables atomic replaceAll edit", async () => {
		const harness = await createHarness({
			settings: {
				tools: { edit: { requireReadBeforeEdit: "strict" } },
			},
		});
		harnesses.push(harness);

		const filePath = join(harness.tempDir, "sample.ts");
		writeFileSync(filePath, "const a = foo;\nconst b = foo;\n", "utf8");

		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("read", { path: "sample.ts" })]),
			fauxAssistantMessage([
				fauxToolCall("edit", {
					path: "sample.ts",
					oldText: "foo",
					newText: "bar",
					replaceAll: true,
				}),
			]),
			fauxAssistantMessage("Updated all occurrences."),
		]);

		await harness.session.prompt("Rename foo to bar in sample.ts");

		const readRes = getToolResult(harness, "read");
		expect(readRes?.isError).toBe(false);
		expect(getMessageText(readRes!)).toContain("1\tconst a = foo;");
		expect(getMessageText(readRes!)).toContain("2\tconst b = foo;");

		const editRes = getToolResult(harness, "edit");
		expect(editRes?.isError).toBe(false);
		expect(readFileSync(filePath, "utf8")).toBe("const a = bar;\nconst b = bar;\n");
		expect(getAssistantTexts(harness).at(-1)).toContain("Updated all occurrences.");
	});

	it("Wave 2 (Finding 20): dontAsk mode and native guard block secret reads without prompting", async () => {
		process.env.NYCODE_PERMISSION_MODE = "dontAsk";
		const harness = await createHarness({
			settings: {
				permissions: { engine: "native", defaultMode: "dontAsk" },
			},
		});
		harnesses.push(harness);

		const envFile = join(harness.tempDir, ".env");
		writeFileSync(envFile, "API_KEY=dummy-not-real\n", "utf8");

		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("bash", { command: "cat .env" })]),
			fauxAssistantMessage("Access was blocked by policy."),
		]);

		await harness.session.prompt("Inspect .env");

		const bashRes = getToolResult(harness, "bash");
		expect(bashRes?.isError).toBe(true);
		expect(getMessageText(bashRes!).toLowerCase()).toMatch(/segredo|denied|blocked|bloquead/);
	});

	it("Wave 3 (Finding 29): benign stderr-free exit code 1 from grep/diff does not fail tool result", async () => {
		const harness = await createHarness();
		harnesses.push(harness);

		writeFileSync(join(harness.tempDir, "notes.txt"), "hello world\n", "utf8");

		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("bash", { command: "grep -q NEVER_MATCHES notes.txt" })]),
			fauxAssistantMessage("No match found, continuing cleanly."),
		]);

		await harness.session.prompt("Check if NEVER_MATCHES exists in notes.txt");

		const bashRes = getToolResult(harness, "bash");
		expect(bashRes?.isError).toBe(false);
		expect(getMessageText(bashRes!)).toContain("no matches found");
	});

	it("Wave 4 (Findings 12, 13): SessionStore + TranscriptMirrorBatcher mirrors live turns and context breakdown reports tokens", async () => {
		const store = new InMemorySessionStore();
		const harness = await createHarness();
		harnesses.push(harness);

		const key = { projectKey: harness.tempDir, sessionId: harness.session.sessionId };
		const batcher = new TranscriptMirrorBatcher({ store, flushMode: "eager" });
		harness.session.sessionManager.attachMirrorBatcher(batcher, key);

		mkdirSync(join(harness.tempDir, "sub"), { recursive: true });
		harness.setResponses([fauxAssistantMessage("Mirrored response OK.")]);

		await harness.session.prompt("Hello mirrored store");
		await harness.session.sessionManager.flushMirror();

		const stored = await store.load(key);
		expect(stored).not.toBeNull();
		expect(stored!.some((e) => e.type === "message")).toBe(true);

		const breakdown = harness.session.getContextUsageBreakdown();
		expect(breakdown).toBeDefined();
		expect(breakdown!.totalTokens).toBeGreaterThan(0);
		expect(breakdown!.maxTokens).toBeGreaterThan(0);
	});
});
