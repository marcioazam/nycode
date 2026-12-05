import { afterEach, describe, expect, it } from "vitest";
import {
	createSourceInfo,
	createSyntheticSourceInfo,
	getResourcePathKey,
	getSyntheticPathSource,
} from "../../../src/core/resources/source-info.ts";

describe("getResourcePathKey", () => {
	const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

	afterEach(() => {
		if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
	});

	// Regression test for https://github.com/earendil-works/pi/issues/10488
	it("folds file path casing on Windows but keeps synthetic identifiers unchanged", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		expect(getResourcePathKey("C:\\Users\\Me\\ext.ts")).toBe(getResourcePathKey("c:\\users\\me\\ext.ts"));
		expect(getResourcePathKey("builtin:MCP")).toBe("builtin:MCP");
		expect(getResourcePathKey("builtin:MCP")).not.toBe(getResourcePathKey("builtin:mcp"));
		expect(getResourcePathKey("<inline:Name>")).toBe("<inline:Name>");
	});
});

describe("source info construction", () => {
	it("leaves baseDir out when the metadata has none (the key is absent, not undefined)", () => {
		const info = createSourceInfo("/p/a.ts", { source: "cli", scope: "temporary", origin: "top-level" });
		expect(Object.keys(info)).toEqual(["path", "source", "scope", "origin"]);
		expect(Object.keys(createSyntheticSourceInfo("<sdk:x>", { source: "sdk" }))).toEqual([
			"path",
			"source",
			"scope",
			"origin",
		]);
	});

	it("keeps baseDir and changelogPath when present", () => {
		const info = createSourceInfo("/p/a.ts", {
			source: "npm:x",
			scope: "user",
			origin: "package",
			baseDir: "/p",
			changelogPath: "/p/CHANGELOG.md",
		});
		expect(info).toEqual({
			path: "/p/a.ts",
			source: "npm:x",
			scope: "user",
			origin: "package",
			baseDir: "/p",
			changelogPath: "/p/CHANGELOG.md",
		});
		expect(createSyntheticSourceInfo("/p/a.ts", { source: "local", baseDir: "/p" }).baseDir).toBe("/p");
	});

	it("names the source of synthetic paths and none for file paths", () => {
		expect(getSyntheticPathSource("builtin:mcp")).toBe("builtin");
		expect(getSyntheticPathSource("<inline:name>")).toBe("inline");
		expect(getSyntheticPathSource("<>")).toBe("temporary");
		expect(getSyntheticPathSource("/real/file.ts")).toBeUndefined();
	});
});
