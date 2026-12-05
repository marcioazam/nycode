import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildPostCompactionAttachment } from "../../../src/core/compaction/post-compact.ts";
import type { SessionEntry } from "../../../src/core/session/session-manager.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("buildPostCompactionAttachment XML escaping", () => {
	it("escapes XML attribute special characters in both restored file paths and skill names (U01-CMP-007)", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "post-compact-"));
		dirs.push(dir);
		const weirdFile = 'a"b&c<d>.txt';
		writeFileSync(path.join(dir, weirdFile), "hello", "utf8");
		const entries: SessionEntry[] = [
			{
				type: "message",
				id: "m1",
				parentId: null,
				timestamp: new Date(1).toISOString(),
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: "tc1", name: "read", arguments: { path: weirdFile } }],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "test",
					usage: {
						input: 1,
						output: 1,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 2,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 1,
				},
			},
		];

		const result = buildPostCompactionAttachment({
			entriesBeforeCompact: entries,
			cwd: dir,
			activeSkills: [{ name: 'my"skill&<tag>', content: "instructions" }],
		});

		expect(result.content).toContain('<file path="a&quot;b&amp;c&lt;d&gt;.txt">');
		expect(result.content).toContain('<skill name="my&quot;skill&amp;&lt;tag&gt;">');
	});
});
