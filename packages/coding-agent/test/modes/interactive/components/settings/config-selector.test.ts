import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setKeybindings } from "@nycode/tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import type { ResolvedPaths } from "../../../../../src/core/resources/package-manager/types.ts";
import { SettingsManager } from "../../../../../src/core/settings/settings-manager.ts";
import { InMemorySettingsStorage } from "../../../../../src/core/settings/storage/settings-storage.ts";
import { ConfigSelectorComponent } from "../../../../../src/modes/interactive/components/settings/config-selector.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";

describe("config selector search", () => {
	let tempDir: string;

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
		tempDir = mkdtempSync(join(tmpdir(), "nycode-config-selector-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("keeps the selection when a cursor key leaves the query unchanged", () => {
		const packageRoot = join(tempDir, "pkg");
		const resolvedPaths: ResolvedPaths = {
			extensions: ["tool-a.ts", "tool-b.ts", "other.ts"].map((name) => ({
				path: join(packageRoot, "extensions", name),
				enabled: true,
				metadata: { source: "npm:pi-tools", scope: "user", origin: "package", baseDir: packageRoot },
			})),
			skills: [],
			prompts: [],
			themes: [],
		};
		const selector = new ConfigSelectorComponent(
			{ global: resolvedPaths, project: resolvedPaths },
			SettingsManager.fromStorage(new InMemorySettingsStorage(), { projectTrusted: true }),
			tempDir,
			join(tempDir, "agent"),
			() => {},
			() => {},
			() => {},
		);
		const list = selector.getResourceList();
		const selectedRow = () =>
			stripAnsi(list.render(120).join("\n"))
				.split("\n")
				.find((line) => line.startsWith(">") && line.includes(".ts"));

		for (const char of "tool") list.handleInput(char);
		list.handleInput("\x1b[B");
		expect(selectedRow()).toContain("tool-b");
		list.handleInput("\x1b[D"); // Left
		list.handleInput("\x1b[H"); // Home

		expect(selectedRow()).toContain("tool-b");
	});

	it("inserts space into non-empty search query instead of toggling the selected resource", () => {
		const packageRoot = join(tempDir, "pkg");
		const resolvedPaths: ResolvedPaths = {
			extensions: ["tool one.ts", "tool two.ts"].map((name) => ({
				path: join(packageRoot, "extensions", name),
				enabled: true,
				metadata: { source: "npm:pi-tools", scope: "user", origin: "package", baseDir: packageRoot },
			})),
			skills: [],
			prompts: [],
			themes: [],
		};
		const settingsManager = SettingsManager.fromStorage(new InMemorySettingsStorage(), { projectTrusted: true });
		const selector = new ConfigSelectorComponent(
			{ global: resolvedPaths, project: resolvedPaths },
			settingsManager,
			tempDir,
			join(tempDir, "agent"),
			() => {},
			() => {},
			() => {},
		);
		const list = selector.getResourceList();

		for (const char of "tool two") list.handleInput(char);

		const rendered = stripAnsi(list.render(120).join("\n"));
		expect(rendered).toContain("tool two.ts");
		expect(rendered).not.toContain("tool one.ts");
		expect(rendered).toContain("[x] tool two.ts");
		expect(settingsManager.getGlobalSettings().extensions).toBeUndefined();
	});

	it("syncs inherited state into project scope after toggling a user resource in global scope", () => {
		const packageRoot = join(tempDir, "pkg");
		const makeResolvedPaths = (): ResolvedPaths => ({
			extensions: [
				{
					path: join(packageRoot, "extensions", "tool-a.ts"),
					enabled: true,
					metadata: { source: "npm:pi-tools", scope: "user", origin: "package", baseDir: packageRoot },
				},
			],
			skills: [],
			prompts: [],
			themes: [],
		});
		const settingsManager = SettingsManager.fromStorage(new InMemorySettingsStorage(), { projectTrusted: true });
		const selector = new ConfigSelectorComponent(
			{ global: makeResolvedPaths(), project: makeResolvedPaths() },
			settingsManager,
			tempDir,
			join(tempDir, "agent"),
			() => {},
			() => {},
			() => {},
		);
		const list = selector.getResourceList();
		const row = () =>
			stripAnsi(list.render(120).join("\n"))
				.split("\n")
				.find((line) => line.includes("tool-a.ts"));

		expect(row()).toContain("[x]");
		// Disable in global scope
		list.handleInput(" ");
		expect(row()).toContain("[ ]");

		// Switch to project scope via Tab (tui.input.tab -> onSwitchMode)
		list.handleInput("\t");
		expect(row()).toContain("[ ]");

		// Toggling an inherited-disabled item in project scope must cycle to [+] (project load), not [-] (project skip)
		list.handleInput(" ");
		expect(row()).toContain("[+]");
	});
});
