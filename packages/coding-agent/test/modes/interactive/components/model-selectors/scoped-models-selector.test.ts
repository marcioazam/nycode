import { setKeybindings } from "@nycode/tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { ScopedModelsSelectorComponent } from "../../../../../src/modes/interactive/components/model-selectors/scoped-models-selector.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";
import { createHarness, type Harness } from "../../../../suite/harness.ts";

interface ModelState {
	id: string;
	name: string;
	enabled: boolean;
}

function getMarkerStates(selector: ScopedModelsSelectorComponent, models: ModelState[]): boolean[] {
	const lines = stripAnsi(selector.render(120).join("\n")).split("\n");
	return models.map((model) => {
		const line = lines.find((candidate) => candidate.includes(`${model.id} [`));
		if (!line) throw new Error(`Expected rendered row for ${model.id}`);
		return line.slice(2).startsWith("✓ ");
	});
}

/** The provider of the harness's first model (the harness registers every model under one provider). */
function firstProvider(active: Harness | undefined): string {
	const [first] = active?.models ?? [];
	if (!first) throw new Error("the harness registers models");
	return first.provider;
}

describe("scoped models selector", () => {
	let harness: Harness | undefined;

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	async function createSelector(models: ModelState[]) {
		harness = await createHarness({ models });
		const provider = firstProvider(harness);
		const selector = new ScopedModelsSelectorComponent(
			{
				allModels: [...harness.models],
				enabledModelIds: models.filter((model) => model.enabled).map((model) => `${provider}/${model.id}`),
			},
			{
				onChange: (enabledModelIds) => {
					for (const model of models) {
						model.enabled = enabledModelIds === null || enabledModelIds.includes(`${provider}/${model.id}`);
					}
				},
				onPersist: () => {},
				onCancel: () => {},
			},
		);
		return selector;
	}

	// #5916
	it("shows model names that differ from the ID", async () => {
		const selector = await createSelector([
			{ id: "model-a", name: "Model A", enabled: true },
			{ id: "model-b", name: "Renamed B", enabled: true },
		]);
		const provider = firstProvider(harness);

		const rows = stripAnsi(selector.render(120).join("\n"))
			.split("\n")
			.map((line) => line.slice(4).trimEnd());
		expect(rows).toContain(`model-a [${provider}]`);
		expect(rows).toContain(`model-b (Renamed B) [${provider}]`);
	});

	it("marks every model after enabling all", async () => {
		const models = [
			{ id: "model-a", name: "Model A", enabled: true },
			{ id: "model-b", name: "Model B", enabled: false },
			{ id: "model-c", name: "Model C", enabled: false },
		];
		const selector = await createSelector(models);

		selector.handleInput("\x01");

		expect(models.map((model) => model.enabled)).toEqual([true, true, true]);
		expect(getMarkerStates(selector, models)).toEqual([true, true, true]);
		expect(stripAnsi(selector.render(120).join("\n"))).toContain("all enabled");
	});

	it("disables only the selected model after enabling all", async () => {
		const models = [
			{ id: "model-a", name: "Model A", enabled: true },
			{ id: "model-b", name: "Model B", enabled: false },
			{ id: "model-c", name: "Model C", enabled: false },
		];
		const selector = await createSelector(models);

		selector.handleInput("\x01");
		selector.handleInput("\r");

		expect(models.map((model) => model.enabled)).toEqual([false, true, true]);
		expect(getMarkerStates(selector, models)).toEqual([false, true, true]);
	});

	it("enables only the selected model after clearing all", async () => {
		const models = [
			{ id: "model-a", name: "Model A", enabled: true },
			{ id: "model-b", name: "Model B", enabled: true },
			{ id: "model-c", name: "Model C", enabled: true },
		];
		const selector = await createSelector(models);

		selector.handleInput("\x18");
		expect(models.map((model) => model.enabled)).toEqual([false, false, false]);
		expect(getMarkerStates(selector, models)).toEqual([false, false, false]);

		selector.handleInput("\r");
		expect(models.map((model) => model.enabled)).toEqual([true, false, false]);
		expect(getMarkerStates(selector, models)).toEqual([true, false, false]);
	});

	it("restores the all-enabled state after re-enabling the last disabled model", async () => {
		const models = [
			{ id: "model-a", name: "Model A", enabled: true },
			{ id: "model-b", name: "Model B", enabled: false },
			{ id: "model-c", name: "Model C", enabled: false },
		];
		const selector = await createSelector(models);

		selector.handleInput("\x01"); // enable all -> null
		selector.handleInput("\r"); // disable model-a; enabled models re-sort first: [b, c, a]
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B"); // move selection back to model-a
		selector.handleInput("\r"); // re-enable model-a

		expect(models.map((model) => model.enabled)).toEqual([true, true, true]);
		expect(getMarkerStates(selector, models)).toEqual([true, true, true]);
		expect(stripAnsi(selector.render(120).join("\n"))).toContain("all enabled");
	});

	// Regression test for #12245: the /login fix applied to /scoped-models.
	it("selects the best match after typing a query, even after scrolling", async () => {
		const models = [
			{ id: "gpt-4o", name: "GPT-4o", enabled: true },
			{ id: "gpt-4o-mini", name: "GPT-4o mini", enabled: true },
			{ id: "claude", name: "Claude", enabled: true },
			{ id: "gemini", name: "Gemini", enabled: true },
		];
		const selector = await createSelector(models);

		for (let i = 0; i < 3; i++) selector.handleInput("\x1b[B");
		for (const char of "gpt-4o") selector.handleInput(char);
		selector.handleInput("\r");

		expect(models.map((model) => model.enabled)).toEqual([false, true, true, true]);
	});

	it("keeps the selection when a cursor key leaves the query unchanged", async () => {
		const models = [
			{ id: "gpt-4o", name: "GPT-4o", enabled: true },
			{ id: "gpt-4o-mini", name: "GPT-4o mini", enabled: true },
			{ id: "claude", name: "Claude", enabled: true },
		];
		const selector = await createSelector(models);

		for (const char of "gpt") selector.handleInput(char);
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[D"); // Left
		selector.handleInput("\r");

		expect(models.map((model) => model.enabled)).toEqual([true, false, true]);
	});

	it("reorders a filtered model without driving selectedIndex negative or crashing render", async () => {
		const models = [
			{ id: "a", name: "Model A", enabled: true },
			{ id: "x", name: "Model X", enabled: true },
			{ id: "needle", name: "Needle Model", enabled: true },
		];
		harness = await createHarness({ models });
		const provider = firstProvider(harness);
		let latestEnabled: string[] | null = models.map((model) => `${provider}/${model.id}`);
		const selector = new ScopedModelsSelectorComponent(
			{
				allModels: [...harness.models],
				enabledModelIds: [...latestEnabled],
			},
			{
				onChange: (enabledModelIds) => {
					latestEnabled = enabledModelIds;
				},
				onPersist: () => {},
				onCancel: () => {},
			},
		);

		for (const char of "needle") selector.handleInput(char);
		expect(() => selector.handleInput("\x1b[1;3A")).not.toThrow(); // Alt+Up

		expect(latestEnabled).toEqual([`${provider}/a`, `${provider}/needle`, `${provider}/x`]);
		const rendered = stripAnsi(selector.render(120).join("\n"));
		expect(rendered).toContain("→ ✓ needle");
		expect(rendered).toContain("Model Name: Needle Model");
	});

	// Ids, names and the saved enabled-model list are not ours to trust: an OSC 52 sequence would write the clipboard.
	it("drops terminal sequences from model ids, names and unavailable saved ids", async () => {
		const osc52 = "\x1b]52;c;ZXZpbA==\x07";
		const selector = await createSelector([{ id: `model${osc52}`, name: `Name${osc52}`, enabled: true }]);
		selector.updateModels(harness?.models ?? [], [`ghost/saved${osc52}`]);

		const out = selector.render(160).join("\n");

		expect(out).not.toContain("\x1b]52");
		expect(out).toContain("saved");
	});
});
