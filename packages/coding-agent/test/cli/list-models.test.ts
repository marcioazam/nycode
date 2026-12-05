import type { Api, Model } from "@nycode/ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listModels } from "../../src/cli/list-models.ts";

function makeModel(provider: string, id: string): Model<Api> {
	return {
		id,
		name: id,
		api: "anthropic-messages",
		provider,
		baseUrl: "https://example.invalid",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_500_000,
		maxTokens: 64_000,
	};
}

function runtimeWith(models: Model<Api>[]) {
	return { getError: () => undefined, getAvailable: async () => models };
}

describe("listModels", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("prints the models sorted by provider and id with humanized sizes", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		await listModels(runtimeWith([makeModel("zed", "b"), makeModel("acme", "z"), makeModel("acme", "a")]));
		const lines = log.mock.calls.map(([line]) => String(line));
		expect(lines[0]).toMatch(/^provider\s+model\s+context\s+max-out\s+thinking\s+images$/);
		expect(lines.slice(1).map((line) => line.split(/\s+/).slice(0, 2))).toEqual([
			["acme", "a"],
			["acme", "z"],
			["zed", "b"],
		]);
		expect(lines[1]).toMatch(/1\.5M\s+64K\s+yes\s+yes\s*$/);
	});

	it("replaces terminal control characters in provider and model ids from a server catalog", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		await listModels(runtimeWith([makeModel("evil\u001b]0;pwned\u0007", "m\u001b[2Jodel\nrow")]));
		const printed = log.mock.calls.map(([line]) => String(line)).join("\n");
		expect(printed).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f]/);
		expect(printed).toContain("evil ]0;pwned");
		expect(printed).toContain("m [2Jodel row");
	});

	it("reports a missing match", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		await listModels(runtimeWith([makeModel("acme", "a")]), "zzzz-nothing");
		expect(log).toHaveBeenCalledWith('No models matching "zzzz-nothing"');
	});
});
