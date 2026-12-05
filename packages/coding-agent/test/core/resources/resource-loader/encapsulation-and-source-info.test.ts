import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDefaultSourceInfoForPath } from "../../../../src/core/resources/resource-loader/source-resolution.ts";
import { DefaultResourceLoader } from "../../../../src/core/resources/resource-loader.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";

describe("DefaultResourceLoader encapsulation and sourceInfo fallback", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `nycode-rl-encap-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("keeps all internal state in private fields with zero enumerable properties and exact public prototype (ADR-0038)", () => {
		const loader = new DefaultResourceLoader({
			cwd: tempDir,
			agentDir,
			settingsManager: SettingsManager.inMemory(),
		});

		expect(Object.keys(loader)).toEqual([]);
		expect(Object.getOwnPropertyNames(loader)).toEqual([]);

		const protoMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(loader))
			.filter((name) => name !== "constructor")
			.sort();
		expect(protoMethods).toEqual([
			"extendResources",
			"getAgentsFiles",
			"getAppendSystemPrompt",
			"getAppendSystemPromptSources",
			"getExtensions",
			"getPrompts",
			"getSkills",
			"getSystemPrompt",
			"getSystemPromptSource",
			"getThemes",
			"loadProjectTrustExtensions",
			"reload",
		]);
	});

	// Regression for U01-RES-006: getDefaultSourceInfoForPath called statSync without try/catch.
	it("does not throw ENOENT when computing default sourceInfo for a nonexistent path", () => {
		const missingSkillPath = join(tempDir, "nonexistent", "phantom", "SKILL.md");

		expect(getDefaultSourceInfoForPath(tempDir, agentDir, missingSkillPath)).toEqual({
			path: missingSkillPath,
			source: "local",
			scope: "temporary",
			origin: "top-level",
			baseDir: resolve(missingSkillPath, ".."),
		});
	});
});
