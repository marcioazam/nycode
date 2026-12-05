// Package commands: untrusted projects, install help, update --models, config modes, friendly errors.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ModelsError } from "@nycode/ai";
import { describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "../../../src/core/models/model-runtime.ts";
import { DefaultPackageManager } from "../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../src/core/settings/settings-manager.ts";
import { InMemorySettingsStorage } from "../../../src/core/settings/storage/settings-storage.ts";
import { main } from "../../../src/main.ts";
import { ConfigSelectorComponent } from "../../../src/modes/interactive/components/settings/config-selector.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";
import {
	agentDir,
	extensionPaths,
	packageDir,
	projectDir,
	runPackageCommandDirectly,
	tempDir,
} from "./package-commands-test-support.ts";

describe("package commands", () => {
	it("blocks local package changes when project is untrusted", async () => {
		mkdirSync(join(projectDir, ".nycode"), { recursive: true });
		writeFileSync(join(projectDir, ".nycode", "settings.json"), "{}");
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(main(["install", "-l", "./local-package"])).resolves.toBeUndefined();

			const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(stderr).toContain("Project is not trusted. Use --approve to modify local package config.");
			expect(process.exitCode).toBe(1);
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("allows local package install to initialize fresh project settings", async () => {
		await main(["install", "-l", packageDir]);

		const settingsPath = join(projectDir, ".nycode", "settings.json");
		const settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as { packages?: string[] };
		expect(settings.packages?.length).toBe(1);
		const stored = settings.packages?.[0] ?? "";
		expect(realpathSync(join(projectDir, ".nycode", stored))).toBe(realpathSync(packageDir));
		expect(process.exitCode).toBeUndefined();
	});

	it("shows install subcommand help", async () => {
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(main(["install", "--help"])).resolves.toBeUndefined();

			const stdout = logSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(stdout).toContain("Usage:");
			expect(stdout).toContain("nycode install <source> [-l]");
			expect(errorSpy).not.toHaveBeenCalled();
			expect(process.exitCode).toBeUndefined();
		} finally {
			logSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it("refreshes only model catalogs with update --models", async () => {
		const refresh = vi.fn(async () => ({ aborted: false, errors: new Map<string, Error>() }));
		const create = vi.spyOn(ModelRuntime, "create").mockResolvedValue({ refresh } as unknown as ModelRuntime);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--models"])).resolves.toBeUndefined();

		expect(create).toHaveBeenCalledWith({
			authPath: join(agentDir, "auth.json"),
			modelsPath: join(agentDir, "models.json"),
			allowModelNetwork: false,
			signal: expect.any(AbortSignal),
		});
		expect(refresh).toHaveBeenCalledWith({
			allowNetwork: true,
			force: true,
			signal: expect.any(AbortSignal),
		});
		expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain("Model catalogs refreshed");
		expect(errorSpy).not.toHaveBeenCalled();
		expect(process.exitCode).toBeUndefined();
	});

	it("warns about a stale provider login during update --models and keeps the refresh successful", async () => {
		const errors = new Map<string, Error>([
			["radius", new ModelsError("oauth", "OAuth refresh failed for radius", { cause: new Error("invalid_grant") })],
		]);
		const refresh = vi.fn(async () => ({ aborted: false, errors }));
		vi.spyOn(ModelRuntime, "create").mockResolvedValue({ refresh } as unknown as ModelRuntime);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--models"])).resolves.toBeUndefined();

		const warnings = warnSpy.mock.calls.map(([message]) => String(message)).join("\n");
		expect(warnings).toContain("skipped model catalog for radius: OAuth refresh failed for radius: invalid_grant");
		expect(warnings).toContain("nycode auth login radius");
		expect(logSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain("Model catalogs refreshed");
		expect(errorSpy).not.toHaveBeenCalled();
		expect(process.exitCode).toBeUndefined();
	});

	it("fails update --models when a catalog refresh fails for a reason other than a stale login", async () => {
		const errors = new Map<string, Error>([
			["radius", new ModelsError("oauth", "OAuth refresh failed for radius")],
			["openrouter", new Error("OpenRouter model list request failed: 500")],
		]);
		const refresh = vi.fn(async () => ({ aborted: false, errors }));
		vi.spyOn(ModelRuntime, "create").mockResolvedValue({ refresh } as unknown as ModelRuntime);
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--models"])).resolves.toBeUndefined();

		const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
		expect(stderr).toContain(
			"Could not refresh model catalogs: openrouter: OpenRouter model list request failed: 500",
		);
		expect(stderr).not.toContain("radius");
		expect(process.exitCode).toBe(1);
	});

	it("rejects update --models combined with another update target", async () => {
		const create = vi.spyOn(ModelRuntime, "create");
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPackageCommandDirectly(["update", "--models", "--self"])).resolves.toBeUndefined();

		expect(create).not.toHaveBeenCalled();
		expect(errorSpy.mock.calls.map(([message]) => String(message)).join("\n")).toContain(
			"--models cannot be combined with --self",
		);
		expect(process.exitCode).toBe(1);
	});

	it("cycles project package overrides in config local mode", async () => {
		const storage = new InMemorySettingsStorage();
		storage.withLock("global", () => JSON.stringify({ packages: ["npm:pi-tools"] }));
		const settingsManager = SettingsManager.fromStorage(storage, { projectTrusted: true });
		const resolvedPaths = extensionPaths(join(tempDir, "pkg"), "npm:pi-tools", "user", ["bar.ts"]);
		const selector = new ConfigSelectorComponent(
			{ global: resolvedPaths, project: resolvedPaths },
			settingsManager,
			projectDir,
			agentDir,
			() => {},
			() => {},
			() => {},
			24,
			"project",
		);

		selector.getResourceList().handleInput(" ");
		expect(settingsManager.getProjectSettings().packages).toEqual([
			{ source: "npm:pi-tools", autoload: false, extensions: ["-extensions/bar.ts"] },
		]);

		selector.getResourceList().handleInput(" ");
		expect(settingsManager.getProjectSettings().packages).toEqual([
			{ source: "npm:pi-tools", autoload: false, extensions: ["+extensions/bar.ts"] },
		]);

		selector.getResourceList().handleInput(" ");
		expect(settingsManager.getProjectSettings().packages).toEqual([]);
	});

	it("toggles built-in extensions in config global mode", async () => {
		const settingsManager = SettingsManager.fromStorage(new InMemorySettingsStorage(), { projectTrusted: true });
		const resolvedPaths = await new DefaultPackageManager({
			cwd: projectDir,
			agentDir,
			settingsManager,
			builtinExtensions: ["llama.cpp", "mcp"],
		}).resolve();
		const selector = new ConfigSelectorComponent(
			{ global: resolvedPaths, project: resolvedPaths },
			settingsManager,
			projectDir,
			agentDir,
			() => {},
			() => {},
			() => {},
			24,
			"global",
		);

		const list = selector.getResourceList();
		initTheme("dark");
		expect(list.render(80).join("\n")).toContain("Built-in");
		expect(list.render(80).join("\n")).toContain("llama.cpp");
		list.handleInput(" ");
		expect(settingsManager.getGlobalSettings().extensions).toEqual(["-builtin:llama.cpp"]);
		list.handleInput(" ");
		expect(settingsManager.getGlobalSettings().extensions).toEqual(["+builtin:llama.cpp"]);
	});

	it("cycles project built-in extension overrides in config local mode", async () => {
		const storage = new InMemorySettingsStorage();
		storage.withLock("global", () => JSON.stringify({ extensions: ["-builtin:mcp"] }));
		const settingsManager = SettingsManager.fromStorage(storage, { projectTrusted: true });
		const resolvedPaths = await new DefaultPackageManager({
			cwd: projectDir,
			agentDir,
			settingsManager,
			builtinExtensions: ["mcp"],
		}).resolve();
		const selector = new ConfigSelectorComponent(
			{ global: resolvedPaths, project: resolvedPaths },
			settingsManager,
			projectDir,
			agentDir,
			() => {},
			() => {},
			() => {},
			24,
			"project",
		);

		const list = selector.getResourceList();
		list.handleInput(" ");
		expect(settingsManager.getProjectSettings().extensions).toEqual(["+builtin:mcp"]);
		list.handleInput(" ");
		expect(settingsManager.getProjectSettings().extensions).toEqual(["-builtin:mcp"]);
		list.handleInput(" ");
		expect(settingsManager.getProjectSettings().extensions).toEqual([]);
	});

	it("shows a friendly error for unknown install options", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(main(["install", "--unknown"])).resolves.toBeUndefined();

			const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(stderr).toContain('Unknown option --unknown for "install".');
			expect(stderr).toContain(
				'Use "nycode --help" or "nycode install <source> [-l] [--allow-scripts] [--approve|--no-approve]".',
			);
			expect(process.exitCode).toBe(1);
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("shows a friendly error for missing install source", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			await expect(main(["install"])).resolves.toBeUndefined();

			const stderr = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(stderr).toContain("Missing install source.");
			expect(stderr).toContain("Usage: nycode install <source> [-l]");
			expect(stderr).not.toContain("at ");
			expect(process.exitCode).toBe(1);
		} finally {
			errorSpy.mockRestore();
		}
	});
});
