import type { ImageContent, ModelImageResizeOptions, TextContent } from "@nycode/ai";
import { processImage } from "./image-process.ts";

export type ToolResultContent = TextContent | ImageContent;

export interface NormalizeToolResultImagesOptions {
	/** Whether oversized images are resized to inline provider limits. Default: true */
	autoResizeImages?: boolean;
	/** Model-specific resize profile. Uses the conservative built-in defaults when omitted. */
	resizeOptions?: ModelImageResizeOptions;
}

/** Split a `data:image/...;base64,` URI into its payload and type; plain base64 passes through. */
function stripImageDataUri(data: string, fallbackMimeType: string): { data: string; mimeType: string } {
	const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?;base64,([\s\S]*)$/i.exec(data.trim());
	if (!match) return { data, mimeType: fallbackMimeType };
	const declaredMime = match[1]?.toLowerCase();
	return {
		data: match[2] ?? "", // `([\s\S]*)` always takes part in a match, empty at worst
		mimeType: declaredMime?.startsWith("image/") ? declaredMime : fallbackMimeType,
	};
}

/**
 * Normalize image blocks returned by tool results.
 *
 * The `read` tool and `@file` CLI attachments run their images through `processImage`, but tools
 * that produce images themselves (extensions, MCP bridges, screenshot tools) hand back arbitrary
 * base64 payloads that go straight into session history and every subsequent provider request.
 * Oversized images make the provider reject the whole conversation, not just the offending turn,
 * so normalize them once as they enter history.
 *
 * Returns the original array when nothing changed so callers can skip rewriting the result.
 */
export async function normalizeToolResultImages(
	content: ToolResultContent[],
	options?: NormalizeToolResultImagesOptions,
): Promise<ToolResultContent[]> {
	if (!content.some((block) => block.type === "image")) {
		return content;
	}

	const autoResizeImages = options?.autoResizeImages ?? true;
	const normalized: ToolResultContent[] = [];
	let changed = false;

	for (const block of content) {
		if (block.type !== "image") {
			normalized.push(block);
			continue;
		}

		const stripped = stripImageDataUri(block.data, block.mimeType);
		const strippedChanged = stripped.data !== block.data || stripped.mimeType !== block.mimeType;
		const processed = await processImage(Buffer.from(stripped.data, "base64"), stripped.mimeType, {
			autoResizeImages,
			...(options?.resizeOptions === undefined ? {} : { resizeOptions: options.resizeOptions }),
		});
		if (!processed.ok && processed.reason === "pixel-limit") {
			// A decompression bomb is never passed on: providers would decode it too.
			normalized.push({ type: "text", text: processed.message });
			changed = true;
			continue;
		}
		if (!processed.ok) {
			// Unlike `read`, keep the original block (with any data: URI prefix stripped so base64 stays valid).
			if (strippedChanged) {
				normalized.push({ type: "image", data: stripped.data, mimeType: stripped.mimeType });
				changed = true;
			} else {
				normalized.push(block);
			}
			continue;
		}

		if (
			!strippedChanged &&
			processed.data === block.data &&
			processed.mimeType === block.mimeType &&
			processed.hints.length === 0
		) {
			normalized.push(block);
			continue;
		}

		normalized.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
		if (processed.hints.length > 0) {
			normalized.push({ type: "text", text: processed.hints.join("\n") });
		}
		changed = true;
	}

	return changed ? normalized : content;
}
