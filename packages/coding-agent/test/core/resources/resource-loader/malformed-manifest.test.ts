import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultResourceLoader } from "../../../../src/core/resources/resource-loader.ts";
import { SettingsManager } from "../../../../src/core/settings/settings-manager.ts";

describe("DefaultResourceLoader malformed package.json handling (S01B1-002)", () => {
	let tempDir: string;
	let agentDir: string;
	let cwd: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `rl-malformed-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		cwd = join(tempDir, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("does not crash reload when a local extension package has malformed package.json", async () => {
		const pkgDir = join(tempDir, "bad-pkg");
		mkdirSync(join(pkgDir, "extensions"), { recursive: true });
		writeFileSync(join(pkgDir, "package.json"), "{bad json");
		writeFileSync(join(pkgDir, "extensions", "fallback.ts"), "export default function() {}");

		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager: SettingsManager.inMemory({ packages: [pkgDir] }),
		});

		await expect(loader.reload()).resolves.toBeUndefined();

		const result = loader.getExtensions();
		expect(result.extensions).toHaveLength(1);
		expect(result.extensions[0].path).toBe(join(pkgDir, "extensions", "fallback.ts"));
		expect(result.warnings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					path: join(pkgDir, "package.json"),
					warning: expect.stringContaining("package.json"),
				}),
			]),
		);
	});

	it("does not crash reload when a local extension package has JSON null in package.json", async () => {
		const pkgDir = join(tempDir, "null-pkg");
		mkdirSync(join(pkgDir, "extensions"), { recursive: true });
		writeFileSync(join(pkgDir, "package.json"), "null");
		writeFileSync(join(pkgDir, "extensions", "ok.ts"), "export default function() {}");

		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager: SettingsManager.inMemory({ packages: [pkgDir] }),
		});

		await expect(loader.reload()).resolves.toBeUndefined();
		expect(loader.getExtensions().extensions).toHaveLength(1);
	});

	it("still loads sibling packages and reports their warnings when one package.json is malformed", async () => {
		const badPkg = join(tempDir, "bad-pkg");
		mkdirSync(join(badPkg, "extensions"), { recursive: true });
		writeFileSync(join(badPkg, "package.json"), "{not valid");
		writeFileSync(join(badPkg, "extensions", "from-bad.ts"), "export default function() {}");

		const goodPkg = join(tempDir, "good-pkg");
		mkdirSync(join(goodPkg, "extensions"), { recursive: true });
		writeFileSync(
			join(goodPkg, "package.json"),
			JSON.stringify({ dependencies: { "@nycode/coding-agent": "1.0.0" } }),
		);
		writeFileSync(join(goodPkg, "extensions", "from-good.ts"), "export default function() {}");

		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager: SettingsManager.inMemory({ packages: [badPkg, goodPkg] }),
		});

		await expect(loader.reload()).resolves.toBeUndefined();
		const result = loader.getExtensions();
		expect(result.extensions).toHaveLength(2);
		expect(result.warnings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ path: join(badPkg, "package.json") }),
				expect.objectContaining({
					path: join(goodPkg, "package.json"),
					warning: expect.stringContaining("peerDependencies"),
				}),
			]),
		);
	});
});
