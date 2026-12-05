import type { MarkdownTransformContext, MarkdownTransformer } from "../../../../core/extensions/types.ts";

/** Applies extension Markdown transformers. `isStreaming` is read per transform, so a reused component sees a stream end. */
export function createMarkdownTransform(
	messageType: MarkdownTransformContext["messageType"],
	isStreaming: () => boolean,
	transformers: readonly MarkdownTransformer[],
	messageId?: string,
	timestamp?: string,
): (markdown: string, availableWidth: number) => string {
	return (markdown, availableWidth) =>
		applyMarkdownTransformers(
			markdown,
			{
				messageType,
				isStreaming: isStreaming(),
				availableWidth,
				// MarkdownTransformContext is extension API: an absent id is no key, not `messageId: undefined`.
				...(messageId === undefined ? {} : { messageId }),
				...(timestamp === undefined ? {} : { timestamp }),
			},
			transformers,
		);
}

function applyMarkdownTransformers(
	markdown: string,
	context: MarkdownTransformContext,
	transformers: readonly MarkdownTransformer[],
): string {
	let transformedMarkdown = markdown;
	for (const transformer of transformers) {
		try {
			const transformed = transformer(transformedMarkdown, context);
			if (typeof transformed === "string") {
				transformedMarkdown = transformed;
			}
		} catch {
			// A failing extension transformer must not break the transcript, which renders on every frame: keep the
			// current Markdown and go on with the next transformer.
		}
	}
	return transformedMarkdown;
}
