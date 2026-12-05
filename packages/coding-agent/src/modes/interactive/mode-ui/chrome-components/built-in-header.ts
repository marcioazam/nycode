import { stripTerminalSequences } from "@nycode/tui";
import { ExpandableText } from "./expandable-text.ts";

// nycode: K10 NO_COLOR (no-color.org): the header and its logo carry no color, so the extension no longer wraps it
export function noColorRequested(): boolean {
	return (process.env.NO_COLOR ?? "") !== "";
}

/**
 * The built-in header, shown when no extension sets one. Under NO_COLOR it renders without escape sequences.
 */
export class BuiltInHeader extends ExpandableText {
	/** True until the startup extensions are bound: a header an extension sets then replaces this one unseen. */
	hidden = false;

	// nycode: K10 NO_COLOR: strip colors baked into the text
	override render(width: number): readonly string[] {
		if (this.hidden) return [];
		const lines = super.render(width);
		return noColorRequested() ? lines.map(stripTerminalSequences) : lines;
	}
}
