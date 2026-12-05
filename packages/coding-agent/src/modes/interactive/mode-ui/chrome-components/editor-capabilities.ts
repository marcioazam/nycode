import type { ThinkingLevel } from "@nycode/agent-core";
import type { EditorComponent } from "@nycode/tui";
import type { StatusIndicator } from "../../components/input-area/status-indicator.ts";
import { theme } from "../../theme/instance/theme-instance.ts";

export interface ActiveEditor extends EditorComponent {
	getCursor?(): { line: number; col: number };
}

export interface WorkingStatusEditor extends EditorComponent {
	readonly embedWorkingStatus: boolean;
	setWorkingStatusIndicator(indicator: StatusIndicator | undefined): void;
}

// Feature detection: extension editors are arbitrary EditorComponent implementations; only some embed the working status.
export function isEmbeddedStatus(editor: EditorComponent): editor is WorkingStatusEditor {
	return (
		"embedWorkingStatus" in editor &&
		editor.embedWorkingStatus === true &&
		"setWorkingStatusIndicator" in editor &&
		typeof editor.setWorkingStatusIndicator === "function"
	);
}

/** The border color an embedded working status paints with, so it follows the editor; undefined when not embedded. */
export function embeddedStatusColor(
	editor: EditorComponent,
	thinkingLevel: ThinkingLevel | undefined,
): ((text: string) => string) | undefined {
	if (!isEmbeddedStatus(editor)) return undefined;
	return (text) => (editor.borderColor ?? theme.getThinkingBorderColor(thinkingLevel || "off"))(text);
}
