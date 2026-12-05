import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DIR_NAME } from "../../../src/config.ts";
import { discoverAndLoadExtensions } from "../../../src/core/extensions/loader.ts";

describe("extension discovery warnings", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nycode-discovery-warning-"));
	});

	afterEach(() => fs.rmSync(tempDir, { recursive: true, force: true }));

	// U01-EXT-005
	it("warns when an extensions directory cannot be read instead of loading none silently", async () => {
		const cwd = path.join(tempDir, "project");
		const agentDir = path.join(tempDir, "agent");
		fs.mkdirSync(path.join(cwd, CONFIG_DIR_NAME), { recursive: true });
		fs.mkdirSync(agentDir);
		// A file where the directory should be: it exists, but readdir fails with ENOTDIR.
		fs.writeFileSync(path.join(cwd, CONFIG_DIR_NAME, "extensions"), "not a directory");

		const result = await discoverAndLoadExtensions([], cwd, agentDir, undefined, { policy: {} });

		expect(result.extensions).toEqual([]);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings?.[0]?.path.endsWith(path.join(CONFIG_DIR_NAME, "extensions"))).toBe(true);
		expect(result.warnings?.[0]?.warning).toContain("Could not read extensions directory");
	});

	it("stays silent for a missing extensions directory", async () => {
		const cwd = path.join(tempDir, "project");
		const agentDir = path.join(tempDir, "agent");
		fs.mkdirSync(cwd);
		fs.mkdirSync(agentDir);

		const result = await discoverAndLoadExtensions([], cwd, agentDir, undefined, { policy: {} });

		expect(result.warnings).toEqual([]);
	});
});
