import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { getMcpToolExposure, MCP_EXPOSURES, type McpServerConfig } from "../../../src/core/mcp/mcp-servers.ts";
import { ModelConfig } from "../../../src/core/models/model-config.ts";
import { resolvePathScopedModels } from "../../../src/core/models/model-resolver.ts";
import { normalizeBearerToken } from "../../../src/core/providers/provider-composer.ts";

let tempDir: string | undefined;

afterEach(() => {
	if (tempDir) rmSync(tempDir, { recursive: true, force: true });
	tempDir = undefined;
});

describe("ModelConfig invalid JSON redaction (U01-MOD-014)", () => {
	it("reports invalid JSON without quoting literal apiKey values from models.json", async () => {
		tempDir = mkdtempSync(join(tmpdir(), "nycode-model-config-"));
		const modelsPath = join(tempDir, "models.json");
		const secret = "sk-models-json-secret-999";
		writeFileSync(modelsPath, `{ "providers": { "custom": { "apiKey": ${secret} } } }`);

		const config = await ModelConfig.load(modelsPath);
		const error = config.getError();
		expect(error).toContain("Failed to parse models.json: not valid JSON");
		expect(error).not.toContain(secret);
	});
});

describe("property tests for owned parsers and sanitizers", () => {
	it("normalizeBearerToken is idempotent, strips repeated Bearer prefixes, and emits only printable non-whitespace ASCII", () => {
		fc.assert(
			fc.property(fc.string(), fc.nat({ max: 4 }), (raw, prefixCount) => {
				const prefixed = `${"  BeArEr 	 ".repeat(prefixCount)}${raw}`;
				const normalized = normalizeBearerToken(prefixed);
				expect(normalizeBearerToken(normalized)).toBe(normalized);
				expect(normalized).toMatch(/^[\x21-\x7e]*$/);
				expect(/^bearer\s+/i.test(normalized)).toBe(false);
			}),
			{ numRuns: 200 },
		);
	});

	it("getMcpToolExposure always returns a valid McpExposure for arbitrary untrusted tool names", () => {
		const config: McpServerConfig = {
			url: "https://mcp.example.test",
			exposure: "codemode",
			toolExposure: { safe_tool: "direct" },
		};
		const valid = new Set<string>(MCP_EXPOSURES);
		const protoAndArbitrary = fc.oneof(
			fc.constantFrom("constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"),
			fc.string(),
		);
		fc.assert(
			fc.property(protoAndArbitrary, (toolName) => {
				const exposure = getMcpToolExposure(config, toolName);
				expect(valid.has(exposure)).toBe(true);
				if (toolName === "safe_tool") expect(exposure).toBe("direct");
			}),
			{ numRuns: 200 },
		);
	});

	it("resolvePathScopedModels picks the longest directory-boundary prefix regardless of rule order and rejects sibling prefixes", () => {
		const segment = fc.stringMatching(/^[a-z0-9_-]{1,10}$/);
		fc.assert(
			fc.property(segment, segment, segment, (root, child, siblingSuffix) => {
				const parentPath = `/${root}`;
				const childPath = `/${root}/${child}`;
				const siblingPath = `/${root}/${child}${siblingSuffix}`;
				const rules = [
					{ path: parentPath, models: ["parent-model"] },
					{ path: childPath, models: ["child-model"] },
				];
				expect(resolvePathScopedModels(`${childPath}/deep`, rules)).toEqual(["child-model"]);
				expect(resolvePathScopedModels(`${childPath}/deep`, [...rules].reverse())).toEqual(["child-model"]);
				expect(
					resolvePathScopedModels(siblingPath, [{ path: childPath, models: ["child-model"] }], ["fallback"]),
				).toEqual(["fallback"]);
			}),
			{ numRuns: 150 },
		);
	});
});
