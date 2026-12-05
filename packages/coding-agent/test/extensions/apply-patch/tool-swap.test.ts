// OpenCode audit finding 17: apply_patch stands in for edit/write on GPT-5+ models, only with the flag on.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import applyPatchExtension, { usesPatchFormat } from "../../../src/extensions/apply-patch/index.ts";
import type { ExtensionAPI } from "../../../src/index.ts";
import { createHarness, type Harness } from "../../suite/harness.ts";

const models = [{ id: "gpt-5.1" }, { id: "claude-sonnet-4" }, { id: "gpt-4o" }];

let harness: Harness | undefined;

afterEach(() => {
	harness?.cleanup();
	harness = undefined;
	vi.unstubAllEnvs();
});

async function start(settings: Record<string, unknown>, env: Record<string, string> = {}): Promise<Harness> {
	harness = await createHarness({
		models,
		settings: settings as never,
		extensionFactories: [(nycode: ExtensionAPI) => applyPatchExtension(nycode, env)],
	});
	await harness.session.bindExtensions({});
	return harness;
}

const active = (h: Harness) => h.session.getActiveToolNames();
const select = (h: Harness, id: string) => h.session.setModel(h.getModel(id) as never);

describe("usesPatchFormat", () => {
	it.each(["gpt-5", "gpt-5.1-codex", "openai/gpt-5-mini", "GPT-6", "gpt-10"])("%s uses the patch format", (id) => {
		expect(usesPatchFormat(id)).toBe(true);
	});

	it.each(["gpt-4o", "gpt-4.1", "chatgpt-5", "gpt-oss-120b", "claude-sonnet-5", "o3", ""])("%s does not", (id) => {
		expect(usesPatchFormat(id)).toBe(false);
	});

	it("is false without a model", () => {
		expect(usesPatchFormat(undefined)).toBe(false);
	});
});

describe("apply_patch tool swap", () => {
	it("replaces edit and write on a GPT-5 model at session start", async () => {
		const h = await start({ experimental: { applyPatch: true } });
		expect(active(h)).toContain("apply_patch");
		expect(active(h)).not.toContain("edit");
		expect(active(h)).not.toContain("write");
		expect(active(h)).toContain("read");
	});

	it("follows the model: other models get edit and write back, GPT-5+ swaps again", async () => {
		const h = await start({ experimental: { applyPatch: true } });
		await select(h, "claude-sonnet-4");
		expect(active(h)).toEqual(expect.arrayContaining(["edit", "write", "read"]));
		expect(active(h)).not.toContain("apply_patch");
		await select(h, "gpt-5.1");
		expect(active(h)).toContain("apply_patch");
		expect(active(h)).not.toContain("edit");
		await select(h, "gpt-4o");
		expect(active(h)).toEqual(expect.arrayContaining(["edit", "write"]));
		expect(active(h)).not.toContain("apply_patch");
	});

	it("leaves a non-GPT-5 model alone from the start", async () => {
		const h = await start({ experimental: { applyPatch: true } });
		await select(h, "claude-sonnet-4");
		await select(h, "gpt-4o");
		expect(active(h)).not.toContain("apply_patch");
	});

	it("does nothing with the flag off: no tool, edit and write stay", async () => {
		const h = await start({});
		expect(active(h)).toEqual(expect.arrayContaining(["edit", "write"]));
		expect(active(h)).not.toContain("apply_patch");
		expect(h.session.getAllTools().map((tool) => tool.name)).not.toContain("apply_patch");
		await select(h, "claude-sonnet-4");
		await select(h, "gpt-5.1");
		expect(active(h)).toEqual(expect.arrayContaining(["edit", "write"]));
	});

	it("follows NYCODE_EXP_APPLY_PATCH", async () => {
		const h = await start({}, { NYCODE_EXP_APPLY_PATCH: "1" });
		expect(active(h)).toContain("apply_patch");
	});

	it("does not add write ability to a set without edit or write", async () => {
		const h = await start({ experimental: { applyPatch: true } });
		h.session.setActiveToolsByName(["read"]);
		await select(h, "claude-sonnet-4");
		await select(h, "gpt-5.1");
		expect(active(h)).toEqual(["read"]);
	});

	it("swaps only when edit and write are both active, and restores exactly what it took out", async () => {
		const h = await start({ experimental: { applyPatch: true } });
		for (const only of [
			["read", "edit"],
			["read", "write"],
		]) {
			await select(h, "claude-sonnet-4");
			h.session.setActiveToolsByName(only);
			await select(h, "gpt-5.1");
			expect(active(h)).toEqual(only);
		}
		await select(h, "claude-sonnet-4");
		h.session.setActiveToolsByName(["read", "edit", "write"]);
		await select(h, "gpt-5.1");
		expect(active(h).sort()).toEqual(["apply_patch", "read"]);
		await select(h, "claude-sonnet-4");
		expect(active(h).sort()).toEqual(["edit", "read", "write"]);
	});

	it("runs a model's apply_patch call through the session", async () => {
		const h = await start({ experimental: { applyPatch: true } });
		const patchText = "*** Begin Patch\n*** Add File: hello.txt\n+hi\n*** End Patch";
		h.setResponses([
			fauxAssistantMessage(fauxToolCall("apply_patch", { patchText }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await h.session.prompt("write hello.txt");
		expect(readFileSync(join(h.tempDir, "hello.txt"), "utf8")).toBe("hi\n");
	});
});
