// UI plumbing shared by the /share and /bug flows: put a component in the editor slot, give the editor back, name an error.

import type { Container, EditorComponent, TUI } from "@nycode/tui";

export interface OverlayContext {
	ui: TUI;
	editorContainer: Container;
	editor: EditorComponent;
}

export type Overlay = Container & { dispose?: () => void };

/** Replaces the editor with `component` and focuses it. */
export function showOverlay(context: OverlayContext, component: Overlay): void {
	context.editorContainer.clear();
	context.editorContainer.addChild(component);
	context.ui.setFocus(component);
	context.ui.requestRender();
}

/** Disposes `component` and puts the editor back with focus. */
export function restoreEditor(context: OverlayContext, component: Overlay): void {
	component.dispose?.();
	context.editorContainer.clear();
	context.editorContainer.addChild(context.editor);
	context.ui.setFocus(context.editor);
	context.ui.requestRender();
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : "Unknown error";
}
