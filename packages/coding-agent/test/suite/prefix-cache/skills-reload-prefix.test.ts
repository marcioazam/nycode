// ZCode audit finding 10: what a mid-session skills reload does to the request prefix. The transcript stays append-only
// (the new `<skills>` section goes out as a later system message that patches the section by name), so providers that
// accept mid-conversation system messages keep their cached prefix. Providers that do not (Google, Vertex, Bedrock,
// models without `supportsMidConvoSystemMessages`) fold every patch into the leading system message, so there the
// reload rewrites the head.
import type { AgentTool } from "@nycode/agent-core";
import { collapseSystemMessages, fauxAssistantMessage, type TranscriptContext } from "@nycode/ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type { Skill } from "../../../src/core/prompts/skills.ts";
import type { ResourceLoader } from "../../../src/index.ts";
import { createTestResourceLoader } from "../../session-builders/session-builders.ts";
import { createHarness, type Harness } from "../harness.ts";
import { assertPromptPrefixAppendOnly, checkPromptTrajectoryContinuity } from "./prefix-continuity.ts";

const readTool: AgentTool = {
	name: "read",
	label: "Read",
	description: "Read a file",
	parameters: Type.Object({ path: Type.String() }),
	execute: async () => ({ content: [{ type: "text", text: "" }], details: {} }),
};

const skill = (name: string): Skill => ({
	name,
	description: `Use for ${name} tasks.`,
	filePath: `/skills/${name}/SKILL.md`,
	baseDir: `/skills/${name}`,
	sourceInfo: { path: `/skills/${name}/SKILL.md`, source: "local", scope: "user", origin: "top-level" },
	disableModelInvocation: false,
});

describe("skills reload and the request prefix", () => {
	let harness: Harness | undefined;

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("appends the new skills section instead of rewriting the head; collapsing providers rewrite it", async () => {
		const skills: Skill[] = [skill("alpha")];
		const resourceLoader: ResourceLoader = {
			...createTestResourceLoader(),
			getSkills: () => ({ skills: [...skills], diagnostics: [] }),
		};
		const captured: TranscriptContext[] = [];
		harness = await createHarness({ tools: [readTool], initialActiveToolNames: ["read"], resourceLoader });
		harness.setResponses([
			(ctx) => {
				captured.push(structuredClone(ctx));
				return fauxAssistantMessage("one");
			},
			(ctx) => {
				captured.push(structuredClone(ctx));
				return fauxAssistantMessage("two");
			},
		]);

		await harness.session.prompt("first");
		skills.push(skill("beta"));
		// reload() rebuilds the prompt from the loader's skills, but it also resets the API providers, which drops the
		// faux provider. Re-applying the tool loadout runs the same rebuild (`_rebuildSystemPrompt`).
		harness.session.setActiveToolsByName(harness.session.getActiveToolNames());
		await harness.session.prompt("second");

		expect(captured).toHaveLength(2);
		const [before, after] = captured;
		const head = before.messages[0];
		expect(head.role === "system" && head.sections?.skills).toContain("<name>alpha</name>");
		const update = after.messages.findLast((message) => message.role === "system");
		expect(update?.role === "system" && Object.keys(update.sections ?? {})).toEqual(["skills"]);
		expect(update?.role === "system" && update.sections?.skills).toContain("<name>beta</name>");
		// The transcript the providers receive is append-only across the reload.
		expect(() => assertPromptPrefixAppendOnly(captured)).not.toThrow();
		// Collapsed for a provider without mid-conversation system messages, the head itself changes.
		const violations = checkPromptTrajectoryContinuity(captured.map(collapseSystemMessages));
		expect(violations.map((violation) => violation.reason)).toEqual([
			"message[0] (role=system -> system) mutated between consecutive requests",
		]);
	});
});
