// Tool instances and output readers shared by the built-in tool tests of this directory.

import type { ExtensionToolContext } from "../../../../src/core/extensions/types.ts";
import { createBashTool } from "../../../../src/core/tools/shell/bash.ts";
import {
	createEditTool,
	createFindTool,
	createGrepTool,
	createLsTool,
	createReadTool,
	createWriteTool,
} from "../../../../src/index.ts";

export const readTool = createReadTool(process.cwd());
export const writeTool = createWriteTool(process.cwd());
export const editTool = createEditTool(process.cwd());
export const bashTool = createBashTool(process.cwd());
export const grepTool = createGrepTool(process.cwd());
export const findTool = createFindTool(process.cwd());
export const lsTool = createLsTool(process.cwd());

// Helper to extract text from content blocks
export function getTextOutput(result: {
	content?: ReadonlyArray<{ type: string; text?: string | undefined }>;
}): string {
	return (
		result.content
			?.filter((c) => c.type === "text")
			.map((c) => c.text)
			.join("\n") || ""
	);
}

export function createTinyBmp1x1Red24bpp(): Buffer {
	const buffer = Buffer.alloc(58);
	buffer.write("BM", 0, "ascii");
	buffer.writeUInt32LE(buffer.length, 2);
	buffer.writeUInt32LE(54, 10);
	buffer.writeUInt32LE(40, 14);
	buffer.writeInt32LE(1, 18);
	buffer.writeInt32LE(1, 22);
	buffer.writeUInt16LE(1, 26);
	buffer.writeUInt16LE(24, 28);
	buffer.writeUInt32LE(0, 30);
	buffer.writeUInt32LE(4, 34);
	buffer[56] = 0xff;
	return buffer;
}

export function fakeCtx(cwd: string): ExtensionToolContext {
	return { cwd } as ExtensionToolContext;
}
