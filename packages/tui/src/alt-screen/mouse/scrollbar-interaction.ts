import {
	getScrollbarGeometry,
	getScrollViewBox,
	getScrollViewsAt,
	type LayoutFrame,
	type ScrollbarGeometry,
} from "../../layout/layout.ts";
import type { ScrollView } from "../../layout/scroll-view.ts";
import { isPrimaryPress, type SgrMouseEvent } from "./sgr-mouse.ts";

interface ScrollbarTarget {
	scrollView: ScrollView;
	geometry: ScrollbarGeometry;
}

export interface ScrollbarHost {
	getLayout(): LayoutFrame | undefined;
	hasOverlay(): boolean;
}

function scrollToPointer(
	scrollView: ScrollView,
	geometry: ScrollbarGeometry,
	pointerY: number,
	grabOffset: number,
): void {
	const maxThumbOffset = geometry.trackHeight - geometry.thumbHeight;
	const thumbOffset = Math.max(0, Math.min(maxThumbOffset, pointerY - geometry.trackTop - grabOffset));
	const scrollTop = maxThumbOffset === 0 ? 0 : Math.round((thumbOffset / maxThumbOffset) * geometry.maxScrollTop);
	scrollView.scrollTo(scrollTop);
}

/** Scrollbar hover highlight and thumb or track dragging in the alternate screen. */
export class ScrollbarInteraction {
	private readonly host: ScrollbarHost;
	private drag: { scrollView: ScrollView; grabOffset: number } | undefined;
	private hover: ScrollView | undefined;

	constructor(host: ScrollbarHost) {
		this.host = host;
	}

	get dragging(): boolean {
		return this.drag !== undefined;
	}

	private getTargetAt(x: number, y: number, includeHiddenAuto = false): ScrollbarTarget | undefined {
		const layout = this.host.getLayout();
		if (this.host.hasOverlay() || !layout) return undefined;
		for (const scrollView of getScrollViewsAt(layout, x, y)) {
			const box = getScrollViewBox(layout, scrollView);
			const geometry = box ? getScrollbarGeometry(box, includeHiddenAuto) : undefined;
			if (
				geometry &&
				x === geometry.column &&
				y >= geometry.trackTop &&
				y < geometry.trackTop + geometry.trackHeight
			) {
				return { scrollView, geometry };
			}
		}
		return undefined;
	}

	private setHover(scrollView: ScrollView | undefined): void {
		if (scrollView === this.hover) return;
		this.hover?.setScrollbarActive(false);
		this.hover = scrollView;
		this.hover?.setScrollbarActive(true);
	}

	updateHover(x: number, y: number): void {
		this.setHover(this.getTargetAt(x, y, true)?.scrollView);
	}

	stopHover(): void {
		this.setHover(undefined);
	}

	stopDrag(): void {
		this.drag = undefined;
	}

	/** True when the event belongs to the scrollbar. `onGrab` runs when a press starts a drag. */
	handleMouseEvent(event: SgrMouseEvent, onGrab: () => void): boolean {
		if (this.drag) {
			if (event.release) {
				this.stopDrag();
				return true;
			}
			const layout = this.host.getLayout();
			const box = layout ? getScrollViewBox(layout, this.drag.scrollView) : undefined;
			const geometry = box ? getScrollbarGeometry(box) : undefined;
			if (geometry) scrollToPointer(this.drag.scrollView, geometry, event.y, this.drag.grabOffset);
			return true;
		}

		if (!isPrimaryPress(event)) return false;
		const target = this.getTargetAt(event.x, event.y);
		if (!target) return false;
		onGrab();
		this.setHover(target.scrollView);
		const { geometry } = target;
		const onThumb = event.y >= geometry.thumbTop && event.y < geometry.thumbTop + geometry.thumbHeight;
		const grabOffset = onThumb ? event.y - geometry.thumbTop : Math.floor(geometry.thumbHeight / 2);
		if (!onThumb) scrollToPointer(target.scrollView, geometry, event.y, grabOffset);
		this.drag = { scrollView: target.scrollView, grabOffset };
		return true;
	}
}
