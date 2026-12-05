import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSystemPrompt, dedupeContainedContextFiles } from "../../../../src/core/prompts/system-prompt.ts";
import { loadProjectContextFiles } from "../../../../src/core/resources/resource-loader/context-files.ts";

describe("context file containment deduplication and discovery deadline", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		vi.restoreAllMocks();
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("deduplicates identical or strictly contained ancestor context files while keeping distinct rules", () => {
		const dedupedExact = dedupeContainedContextFiles([
			{ path: "/home/u/.nycode/agent/AGENTS.md", content: "# Rules\n\n- Use tabs\n" },
			{ path: "/repo/AGENTS.md", content: "# Rules\r\n\r\n- Use tabs\r\n\r\n# Extra\r\n\r\n- Run check\r\n" },
		]);
		expect(dedupedExact.map((f) => f.path)).toEqual(["/repo/AGENTS.md"]);

		const keptDistinct = dedupeContainedContextFiles([
			{ path: "/repo/AGENTS.md", content: "# Root\n\n- Root-only rule\n" },
			{ path: "/repo/pkg/AGENTS.md", content: "# Pkg\n\n- Package rule\n" },
		]);
		expect(keptDistinct.map((f) => f.path)).toEqual(["/repo/AGENTS.md", "/repo/pkg/AGENTS.md"]);

		const prompt = buildSystemPrompt({
			cwd: "/repo",
			contextFiles: [
				{ path: "/global/AGENTS.md", content: "Shared rule" },
				{ path: "/repo/AGENTS.md", content: "Shared rule\n\nRepo rule" },
			],
		});
		expect(prompt).not.toContain('path="/global/AGENTS.md"');
		expect(prompt).toContain('path="/repo/AGENTS.md"');
	});

	it("stops walking further ancestors cleanly when discovery exceeds deadlineMs", () => {
		const root = mkdtempSync(join(tmpdir(), "ctx-deadline-"));
		const mid = join(root, "mid");
		const leaf = join(mid, "leaf");
		const agentDir = mkdtempSync(join(tmpdir(), "ctx-agent-"));
		tempDirs.push(root, agentDir);
		mkdirSync(leaf, { recursive: true });
		writeFileSync(join(root, "AGENTS.md"), "Root rule");
		writeFileSync(join(leaf, "AGENTS.md"), "Leaf rule");

		const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		let clock = 0;
		const loaded = loadProjectContextFiles({
			cwd: leaf,
			agentDir,
			deadlineMs: 100,
			now: () => {
				const current = clock;
				clock += 80; // leaf runs at 80ms (<= 100), mid runs at 160ms (> 100 -> stops before root)
				return current;
			},
		});

		expect(loaded.map((f) => f.path)).toEqual([join(leaf, "AGENTS.md")]);
		expect(errSpy).toHaveBeenCalledTimes(1);
	});
});
