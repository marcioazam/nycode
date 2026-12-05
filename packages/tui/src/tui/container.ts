import type { Component } from "./component.ts";
import { dispatchMouseEvent, type TuiMouseDispatchResult, type TuiMouseEvent } from "./mouse-events.ts";

/** Concatenated child output of a container, kept across frames. */
export interface ChildLines {
	readonly width: number;
	readonly children: readonly Component[];
	/** Refreshed in place with each frame's content-equal child output, so the next frame compares references. */
	readonly parts: (readonly string[])[];
	readonly lines: string[];
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index++) {
		if (a[index] !== b[index]) return false;
	}
	return true;
}

/**
 * Render children and concatenate their lines.
 *
 * Returns `previous` unchanged when the children and their lines are unchanged. Unchanged subtrees
 * then keep array identity, so every ancestor container skips its copy too. Without this, each
 * frame of a long fullscreen transcript copied every rendered line once per nesting level.
 * Callers must treat the returned lines as read-only, like any component's cached render output.
 */
export function renderChildLines(
	children: readonly Component[],
	width: number,
	previous: ChildLines | undefined,
): ChildLines {
	const reusable = previous?.width === width && previous.children.length === children.length ? previous : undefined;
	// Allocated only from the first changed child: an unchanged container (most of a transcript, every frame of an
	// animation) renders its children without building a parts array.
	let parts: (readonly string[])[] | undefined;
	for (let index = 0; index < children.length; index++) {
		const child = children[index]!;
		const part = child.render(width);
		if (parts) {
			parts.push(part);
		} else if (reusable && child === reusable.children[index] && sameLines(part, reusable.parts[index]!)) {
			reusable.parts[index] = part;
		} else {
			parts = reusable ? reusable.parts.slice(0, index) : [];
			parts.push(part);
		}
	}
	if (!parts) {
		if (reusable) return reusable;
		parts = [];
	}
	const lines: string[] = [];
	for (const part of parts) {
		for (const line of part) lines.push(line);
	}
	return { width, children: [...children], parts, lines };
}

/** Dispatch a mouse event to the child of a vertical child layout that covers its row. */
export function dispatchMouseToChildLines(
	layout: ChildLines,
	event: TuiMouseEvent,
): TuiMouseDispatchResult | undefined {
	let childY = 0;
	for (let index = 0; index < layout.children.length; index++) {
		const childHeight = layout.parts[index]!.length;
		if (event.y >= childY && event.y < childY + childHeight) {
			return dispatchMouseEvent(layout.children[index]!, { ...event, y: event.y - childY, height: childHeight });
		}
		childY += childHeight;
	}
	return undefined;
}

/**
 * Container - a component that contains other components
 */
export class Container implements Component {
	children: Component[] = [];
	private childLines?: ChildLines;

	addChild(component: Component): void {
		this.children.push(component);
	}

	removeChild(component: Component): void {
		const index = this.children.indexOf(component);
		if (index !== -1) {
			this.children.splice(index, 1);
		}
	}

	clear(): void {
		this.children = [];
	}

	invalidate(): void {
		for (const child of this.children) {
			child.invalidate?.();
		}
	}

	handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		if (event.y < 0 || event.y >= event.height) return undefined;
		const layout =
			this.childLines?.width === event.width
				? this.childLines
				: renderChildLines(this.children, event.width, undefined);
		const result = dispatchMouseToChildLines(layout, event);
		if (result?.focus && (this as Component).handleInput) return { ...result, focusTarget: this };
		return result;
	}

	render(width: number): readonly string[] {
		this.childLines = renderChildLines(this.children, width, this.childLines);
		return this.childLines.lines;
	}
}
