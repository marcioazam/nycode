import { describe, expect, it } from "vitest";
import { stripDataUriImagePrefix, toLlmContent } from "../../src/protocol/content.ts";
import { normalizeMcpInputSchema, projectInputJsonSchema } from "../../src/tool-presentation/input-schema.ts";

describe("MCP input schema projection and data URI stripping", () => {
	it("removes properties with explicit defaults from required recursively", () => {
		const rawSchema = {
			type: "object",
			properties: {
				query: { type: "string" },
				limit: { type: "number", default: 20 },
				options: {
					type: "object",
					properties: {
						strict: { type: "boolean", default: false },
						tag: { type: "string" },
					},
					required: ["strict", "tag"],
				},
			},
			required: ["query", "limit", "options"],
		};

		const normalized = normalizeMcpInputSchema(rawSchema);
		expect(normalized.required).toEqual(["query", "options"]);
		const nested = (normalized.properties as Record<string, Record<string, unknown>>).options;
		expect(nested?.required).toEqual(["tag"]);

		const allDefaulted = projectInputJsonSchema({
			type: "object",
			properties: { timeout: { type: "number", default: 5000 } },
			required: ["timeout"],
		});
		expect("required" in allDefaulted).toBe(false);
	});

	it("strips data:<mime>;base64, prefixes from image and embedded resource blocks", () => {
		const stripped = stripDataUriImagePrefix("data:image/webp;base64,UklGRg==", "image/png");
		expect(stripped).toEqual({ data: "UklGRg==", mimeType: "image/webp" });

		const llmBlocks = toLlmContent({
			content: [
				{ type: "image", data: "data:image/png;base64,iVBORw0KGgo=", mimeType: "application/octet-stream" },
				{
					type: "resource",
					resource: {
						uri: "file:///shot.jpg",
						mimeType: "image/jpeg",
						blob: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
					},
				},
			],
		});
		expect(llmBlocks).toEqual([
			{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
			{ type: "image", data: "/9j/4AAQSkZJRg==", mimeType: "image/jpeg" },
		]);
	});
});
