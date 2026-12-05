import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { Type } from "typebox";
import { describe, expect, test } from "vitest";
import {
	extractCompactInstructions,
	planToolResultClearing,
	redactSecrets,
	serializeConversation,
} from "../../../../src/core/compaction/index.ts";
import type { ExtensionFactory } from "../../../../src/core/extensions/types.ts";
import type { SessionEntry } from "../../../../src/core/session/session-manager.ts";
import { createHarness } from "../../../suite/harness.ts";

describe("WP-06: compaction secret redaction, ## Compact Instructions, and Stage-1 tool-result clearing", () => {
	test("redactSecrets redacts PEM keys, AWS/GitHub/OpenAI keys, Bearer tokens, and env assignments", () => {
		const input = [
			"-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----",
			"aws=AKIAIOSFODNN7EXAMPLE",
			"gh=ghp_1234567890abcdefghijklmnopqrstuvwxyz1234",
			"oa=sk-proj-1234567890abcdefghijklmnop",
			"Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig",
			"API_KEY=supersecretvalue123456",
			"normal path: packages/coding-agent/src/core/compaction/utils.ts",
		].join("\n");

		const redacted = redactSecrets(input);
		expect(redacted).toContain("[REDACTED_PRIVATE_KEY]");
		expect(redacted).not.toContain("MIIEowIBAAKCAQEA");
		expect(redacted).not.toContain("AKIAIOSFODNN7EXAMPLE");
		expect(redacted).not.toContain("ghp_1234567890");
		expect(redacted).not.toContain("sk-proj-1234567890");
		expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
		expect(redacted).not.toContain("supersecretvalue123456");
		expect(redacted).toContain("packages/coding-agent/src/core/compaction/utils.ts");
	});

	test("serializeConversation redacts secrets in user text, tool calls, and tool results", () => {
		const out = serializeConversation([
			{ role: "user", content: [{ type: "text", text: "use AKIAIOSFODNN7EXAMPLE" }], timestamp: 1 },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "1", name: "bash", arguments: { command: "echo sk-1234567890abcdefghij" } },
				],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "test",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "toolUse",
				timestamp: 2,
			},
			{
				role: "toolResult",
				toolCallId: "1",
				toolName: "bash",
				content: [{ type: "text", text: "Authorization: Bearer my-secret-token-value" }],
				isError: false,
				timestamp: 3,
			},
		]);
		expect(out).not.toContain("AKIAIOSFODNN7EXAMPLE");
		expect(out).not.toContain("sk-1234567890abcdefghij");
		expect(out).not.toContain("my-secret-token-value");
		expect(out).toContain("[REDACTED]");
	});

	test("extractCompactInstructions extracts ## Compact Instructions sections and stops at next ## heading", () => {
		const extracted = extractCompactInstructions([
			{
				path: "AGENTS.md",
				content:
					"# Rules\n\n## Compact Instructions\nAlways keep migration IDs.\n### Sub-note\nKeep test commands.\n\n## Other\nDo not include this.",
			},
		]);
		expect(extracted).toContain("Always keep migration IDs.");
		expect(extracted).toContain("Keep test commands.");
		expect(extracted).not.toContain("Do not include this.");
		expect(extractCompactInstructions([{ path: "AGENTS.md", content: "# Only rules\n" }])).toBeUndefined();
	});

	test("planToolResultClearing clears stale oversized tool results while keeping recent tail and errors", () => {
		const big = "x".repeat(20_000);
		const entries: SessionEntry[] = [
			{
				type: "message",
				id: "u1",
				parentId: null,
				timestamp: "2026-01-01T00:00:00Z",
				message: { role: "user", content: [{ type: "text", text: "read files" }], timestamp: 1 },
			},
			{
				type: "message",
				id: "t1",
				parentId: "u1",
				timestamp: "2026-01-01T00:00:01Z",
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "read",
					content: [{ type: "text", text: big }],
					isError: false,
					timestamp: 2,
				},
			},
			{
				type: "message",
				id: "t-err",
				parentId: "t1",
				timestamp: "2026-01-01T00:00:02Z",
				message: {
					role: "toolResult",
					toolCallId: "c2",
					toolName: "bash",
					content: [{ type: "text", text: big }],
					isError: true,
					timestamp: 3,
				},
			},
			{
				type: "message",
				id: "t-recent",
				parentId: "t-err",
				timestamp: "2026-01-01T00:00:03Z",
				message: {
					role: "toolResult",
					toolCallId: "c3",
					toolName: "read",
					content: [{ type: "text", text: "r".repeat(4_000) }],
					isError: false,
					timestamp: 4,
				},
			},
		];

		const plan = planToolResultClearing(
			entries,
			{ enabled: true, reserveTokens: 1000, keepRecentTokens: 1000 },
			12_000,
		);
		expect(plan.edits).toHaveLength(1);
		expect(plan.edits[0].targetId).toBe("t1");
		expect(plan.shouldApply).toBe(true);
		expect(plan.reclaimedTokens).toBeGreaterThan(4000);
		expect(plan.projectedTokensAfter).toBeLessThanOrEqual(12_000 * 0.85);
	});

	test("M4: extractCompactInstructions ignores fenced code blocks and redactSecrets handles unclosed PEM headers in linear time", () => {
		const extracted = extractCompactInstructions([
			{
				path: "AGENTS.md",
				content: [
					"```md",
					"## Compact Instructions",
					"Ignore this example inside fence.",
					"```",
					"## Compact Instructions",
					"Keep real rule.",
					"```bash",
					"## Not a heading boundary",
					"echo ok",
					"```",
					"Still inside compact instructions.",
					"## Next",
					"Stop here.",
				].join("\n"),
			},
		]);
		expect(extracted).toContain("Keep real rule.");
		expect(extracted).toContain("Still inside compact instructions.");
		expect(extracted).not.toContain("Ignore this example");
		expect(extracted).not.toContain("Stop here.");

		const start = performance.now();
		const adversarial = `${"-----BEGIN RSA PRIVATE KEY-----\n".repeat(3000)}tail`;
		const out = redactSecrets(adversarial);
		expect(performance.now() - start).toBeLessThan(100);
		expect(out).toBe(adversarial);
	});

	test("C3: session_before_compact preserves earlier extension compaction when later extension returns customInstructions", async () => {
		const planResetExt: ExtensionFactory = (nycode) => {
			nycode.on("session_before_compact", (event) => ({
				compaction: {
					summary: "DETERMINISTIC PLAN HANDOFF",
					firstKeptEntryId: event.preparation.firstKeptEntryId,
					tokensBefore: event.preparation.tokensBefore,
				},
			}));
		};
		const preCompactHookExt: ExtensionFactory = (nycode) => {
			nycode.on("session_before_compact", () => ({
				customInstructions: "Keep API contracts intact",
			}));
		};
		const harness = await createHarness({
			extensionFactories: [planResetExt, preCompactHookExt],
			settings: { compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 10 } },
		});
		try {
			harness.setResponses([fauxAssistantMessage("turn 1 ".repeat(30)), fauxAssistantMessage("turn 2 ".repeat(30))]);
			await harness.session.prompt("hello 1 ".repeat(30));
			await harness.session.prompt("hello 2 ".repeat(30));
			const compacted = await harness.session.compact();
			expect(compacted.summary).toBe("DETERMINISTIC PLAN HANDOFF");
		} finally {
			harness.cleanup();
		}
	});

	test("C3: session_before_compact concatenates customInstructions from multiple handlers", async () => {
		const extA: ExtensionFactory = (nycode) => {
			nycode.on("session_before_compact", () => ({ customInstructions: "Rule A" }));
		};
		const extB: ExtensionFactory = (nycode) => {
			nycode.on("session_before_compact", () => ({ customInstructions: "Rule B" }));
		};
		const harness = await createHarness({ extensionFactories: [extA, extB] });
		try {
			const res = await harness.session.extensionRunner.emit({
				type: "session_before_compact",
				preparation: {
					messagesToSummarize: [],
					turnPrefixMessages: [],
					isSplitTurn: false,
					tokensBefore: 100,
					firstKeptEntryId: "e1",
					fileOps: { read: new Set(), written: new Set(), edited: new Set() },
					settings: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1000 },
				},
				branchEntries: [],
				customInstructions: undefined,
				reason: "manual",
				willRetry: false,
				signal: new AbortController().signal,
			});
			expect(res?.customInstructions).toBe("Rule A\n\nRule B");
		} finally {
			harness.cleanup();
		}
	});

	test("C2: mid-run threshold compaction runs Stage-1 tool clearing without calling LLM summarization", async () => {
		let compactionEvents = 0;
		const dumpBigTool = {
			name: "dump_big",
			label: "dump_big",
			description: "Return large or medium payload.",
			parameters: Type.Object({ chars: Type.Number() }),
			execute: async (_id: string, params: unknown) => ({
				content: [{ type: "text" as const, text: "x".repeat((params as { chars: number }).chars) }],
				details: undefined,
			}),
		};
		const harness = await createHarness({
			models: [{ id: "small-ctx", contextWindow: 10_000, maxTokens: 1_000 }],
			tools: [dumpBigTool],
			initialActiveToolNames: ["dump_big"],
			settings: { compaction: { enabled: true, reserveTokens: 1_000, keepRecentTokens: 1_000 } },
		});
		try {
			// Stage-1 clearing rewrites an old tool result on purpose, so the next request leaves the cached prefix.
			harness.allowPrefixBreak("Stage-1 tool-result clearing mutates history on purpose", 1);
			harness.session.subscribe((ev) => {
				if (ev.type === "compaction_start") compactionEvents++;
			});
			// Turn 1 returns 26k chars (~6500 tokens, below threshold 9000); turn 2 returns 12k chars (~3000 tokens,
			// exceeding keepRecentTokens 1000 and pushing total over 9000 mid-run before turn 3).
			// _compactBeforeNextAssistantResponse must run Stage-1 clearing on turn 1 with 0 LLM compactions.
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("dump_big", { chars: 26_000 })], { stopReason: "toolUse" }),
				{
					...fauxAssistantMessage([fauxToolCall("dump_big", { chars: 12_000 })], { stopReason: "toolUse" }),
					usage: {
						input: 6_800,
						output: 50,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 6_850,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
				},
				fauxAssistantMessage("done after mid-run stage-1 clear"),
			]);
			await harness.session.prompt("run tools");
			const contextEdits = harness.sessionManager.getBranch().filter((e) => e.type === "context_edit");
			expect(contextEdits.length).toBeGreaterThanOrEqual(1);
			expect(compactionEvents).toBe(0);
		} finally {
			harness.cleanup();
		}
	});
});
