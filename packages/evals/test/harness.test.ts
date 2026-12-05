import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { getDocsPath, getExamplesPath, getReadmePath } from "@nycode/coding-agent";
import { describe, expect, it, vi } from "vitest";
import { buildSystemPrompt } from "../../coding-agent/src/core/prompts/system-prompt.ts";
import {
	applyIsolatedEnvironment,
	createNycodeCodingAgentHarness,
	createNycodeDocumentationEvalHarness,
	DOCUMENTATION_EVAL_TOOLS,
	excludeNycodeDocumentation,
	resolveDocumentationVariant,
	resolveModelSelection,
	seedWorkspace,
	verifySystemPrompt,
} from "../src/harness.ts";

describe("resolveModelSelection", () => {
	it("prefers an explicit harness model", () => {
		expect(
			resolveModelSelection(
				{ provider: "anthropic", id: "claude-opus-4-6" },
				{ NYCODE_PROVIDER: "openai-codex", NYCODE_MODEL: "gpt-5.6-sol" },
			),
		).toEqual({ provider: "anthropic", id: "claude-opus-4-6" });
	});

	it("uses trimmed environment defaults", () => {
		expect(
			resolveModelSelection(undefined, { NYCODE_PROVIDER: " openai-codex ", NYCODE_MODEL: " gpt-5.6-sol " }),
		).toEqual({
			provider: "openai-codex",
			id: "gpt-5.6-sol",
		});
	});

	it.each([
		{},
		{ NYCODE_PROVIDER: "openai-codex" },
		{ NYCODE_MODEL: "gpt-5.6-sol" },
	])("rejects incomplete model selection", (environment) => {
		expect(() => resolveModelSelection(undefined, environment)).toThrow("Select a harness model explicitly");
	});
});

describe("tool sandbox identity (U10F-004)", () => {
	it("refuses a sandbox identity outside the eval container before touching the host credentials", async () => {
		const hostAgentDir = mkdtempSync(join(tmpdir(), "nycode-eval-host-agent-"));
		const authPath = join(hostAgentDir, "auth.json");
		writeFileSync(authPath, JSON.stringify({ anthropic: { type: "api_key", key: "fixture-key" } }));
		vi.stubEnv("NYCODE_CODING_AGENT_DIR", hostAgentDir);
		vi.stubEnv("NYCODE_EVAL_SANDBOX_UID", "65532");
		vi.stubEnv("NYCODE_EVAL_SANDBOX_GID", "65532");
		vi.stubEnv("NYCODE_EVAL_CONTAINER", undefined);
		vi.stubEnv("NYCODE_OFFLINE", "1");
		try {
			const harness = createNycodeCodingAgentHarness({
				model: { provider: "anthropic", id: "claude-opus-4-6" },
				noTools: "all",
			});
			const failure = await harness.run("prompt", { artifacts: {}, setArtifact: () => {} }).then(
				() => undefined,
				(error: unknown) => error,
			);
			expect(existsSync(authPath)).toBe(true);
			expect(failure).toMatchObject({ message: expect.stringContaining("only inside the eval container") });
		} finally {
			vi.unstubAllEnvs();
			rmSync(hostAgentDir, { recursive: true });
		}
	});
});

describe("seedWorkspace", () => {
	async function withWorkspace(check: (workspace: string) => Promise<void>): Promise<void> {
		const workspace = mkdtempSync(join(tmpdir(), "nycode-eval-seed-"));
		try {
			await check(workspace);
		} finally {
			rmSync(workspace, { recursive: true });
		}
	}

	it("writes nested fixtures readable only by their owner", async () => {
		await withWorkspace(async (workspace) => {
			await seedWorkspace(workspace, { "src/a.ts": "a", "b.md": "b" });
			expect(readFileSync(join(workspace, "src/a.ts"), "utf8")).toBe("a");
			expect(readFileSync(join(workspace, "b.md"), "utf8")).toBe("b");
			expect(statSync(join(workspace, "src/a.ts")).mode & 0o777).toBe(0o600);
		});
	});

	it("writes nothing without fixtures", async () => {
		await withWorkspace(async (workspace) => {
			await seedWorkspace(workspace, undefined);
			expect(existsSync(join(workspace, "a"))).toBe(false);
		});
	});

	it.each(["", "/etc/passwd", "../escape.txt", "a/../../escape.txt"])("rejects the fixture path %j", async (name) => {
		await withWorkspace(async (workspace) => {
			await expect(seedWorkspace(workspace, { [name]: "x" })).rejects.toThrow(
				/Invalid workspace fixture path|escapes/,
			);
		});
	});
});

describe("applyIsolatedEnvironment", () => {
	it("removes runner metadata and restores the process environment", () => {
		vi.stubEnv("NYCODE_EVAL_VARIANT", "with_docs");
		vi.stubEnv("NYCODE_EVAL_ARTIFACT_DIR", "/tmp/artifacts");
		const oldHome = process.env.HOME;
		try {
			const restore = applyIsolatedEnvironment("/tmp/eval-home", "/tmp/eval-agent");
			try {
				expect(homedir()).toBe("/tmp/eval-home");
				expect(process.env.NYCODE_CODING_AGENT_DIR).toBe("/tmp/eval-agent");
				expect(process.env.NYCODE_EVAL_VARIANT).toBeUndefined();
				expect(process.env.NYCODE_EVAL_ARTIFACT_DIR).toBeUndefined();
			} finally {
				restore();
			}
			expect(process.env.HOME).toBe(oldHome);
			expect(process.env.NYCODE_EVAL_VARIANT).toBe("with_docs");
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("documentation variant", () => {
	it.each(["without_docs", "with_docs"] as const)("accepts %s", (variant) => {
		expect(resolveDocumentationVariant(variant)).toBe(variant);
	});

	it.each([undefined, "", "other"])("rejects invalid variant %s", (variant) => {
		expect(() => resolveDocumentationVariant(variant)).toThrow("NYCODE_EVAL_VARIANT");
	});

	it("strips only the documentation routing section from the default Nycode prompt", () => {
		const prompt = buildSystemPrompt({
			cwd: "/workspace",
			selectedTools: [...DOCUMENTATION_EVAL_TOOLS],
		});
		expect(prompt).toContain("\n<docs>\nNycode documentation (read only");
		expect(prompt).toContain("\n<rules>\n");
		expect(prompt).toContain("\n<cwd>\n/workspace\n</cwd>");
		expect(prompt).toContain("docs/models.md");

		const stripped = excludeNycodeDocumentation(prompt);
		expect(stripped).toContain("\n<rules>\n");
		expect(stripped).toContain("\n<cwd>\n/workspace\n</cwd>");
		expect(stripped).not.toContain("<docs>");
		expect(stripped).not.toContain("Nycode documentation");
		expect(stripped).not.toContain("docs/models.md");
		expect(stripped).not.toContain(getReadmePath());
		expect(stripped).not.toContain(getDocsPath());
		expect(stripped).not.toContain(getExamplesPath());
	});

	it("verifies the prompt that was sent", () => {
		const prompt = buildSystemPrompt({
			cwd: "/workspace",
			selectedTools: [...DOCUMENTATION_EVAL_TOOLS],
		});
		const stripped = excludeNycodeDocumentation(prompt);

		expect(verifySystemPrompt(stripped, { name: "without_docs", expectedNycodeDocumentation: false })).toBe(stripped);
		expect(() => verifySystemPrompt(prompt, { name: "without_docs", expectedNycodeDocumentation: false })).toThrow(
			"does not match",
		);
	});

	it("fails closed when prompt markers are missing", () => {
		expect(() => excludeNycodeDocumentation("Instructions")).toThrow("no Nycode documentation section");
		expect(() => excludeNycodeDocumentation("\n<docs>\nNycode documentation\n</docs>")).toThrow(
			"no working-directory section",
		);
	});

	it("rejects documentation harnesses outside the container sandbox", () => {
		expect(() => createNycodeDocumentationEvalHarness()).toThrow("isolated container sandbox");
	});
});
