import { sliceByColumn, visibleWidth } from "../ansi-text/ansi-text.ts";
import {
	getCapabilities,
	type ImageProtocol,
	isImageLine,
	setCapabilities,
	type TerminalCapabilities,
} from "../image/terminal-image.ts";
import { getKeybindings, type Keybinding } from "../keyboard/keybindings.ts";
import { isKeyRelease } from "../keyboard/protocol/kitty-protocol.ts";
import {
	getLayoutBoxesAt,
	getScrollViewBox,
	getScrollViewsAt,
	type LayoutFrame,
	renderLayoutFrame,
} from "../layout/layout.ts";
import { getLayoutNode } from "../layout/layout-node.ts";
import { ScrollView } from "../layout/scroll-view.ts";
import type { Terminal } from "../terminal/terminal.ts";
import { type Component, CURSOR_MARKER, OSC133_ZONE_PREFIX } from "../tui/component.ts";
import { Container } from "../tui/container.ts";
import {
	dispatchMouseEvent,
	retargetMouseEvent,
	type TuiMouseDispatchResult,
	type TuiMouseDispatchTarget,
	type TuiMouseEvent,
} from "../tui/mouse-events.ts";
import type { OverlayHandle, OverlayOptions } from "../tui/overlay/overlay-types.ts";
import { type TuiStopOptions, VIEWPORT_TUI, type ViewportTUI } from "../tui/tui.ts";
import { TuiBase } from "../tui/tui-base.ts";
import { AltScreenFlashContainer, describeError, ERROR_FLASH_DURATION_MS } from "./alt-screen-flash.ts";
import {
	BEGIN_SYNCHRONIZED_OUTPUT,
	deleteProtocolImages,
	END_SYNCHRONIZED_OUTPUT,
	KittyImageCache,
	renderFrameUpdate,
} from "./alt-screen-frame.ts";
import { AltScreenSearchSession } from "./alt-screen-search.ts";
import { ScrollbarInteraction } from "./mouse/scrollbar-interaction.ts";
import {
	createMouseEvent,
	getMouseEventType,
	isMouseSequence,
	parseSgrMouseEvent,
	parseWheelEvent,
	type SgrMouseEvent,
	type WheelEvent,
} from "./mouse/sgr-mouse.ts";
import type { PrimaryScrollSnapshot } from "./public-hooks.ts";
import {
	compositeScrollToEndIndicator,
	hitsScrollToEndIndicator,
	type ScrollToEndIndicatorRect,
} from "./scroll-to-end-indicator.ts";
import { type CopySelection, copyTextToClipboard } from "./selection/clipboard-copy.ts";
import { DOUBLE_CLICK_INTERVAL_MS, TextSelection } from "./selection/text-selection.ts";
import { WheelScrollAccelerator, type WheelScrollLines } from "./wheel-scroll.ts";

const ENTER_ALT_SCREEN = "\x1b[?1049h";
const EXIT_ALT_SCREEN = "\x1b[?1049l";
const DISABLE_AUTOWRAP = "\x1b[?7l";
const ENABLE_AUTOWRAP = "\x1b[?7h";
const ENABLE_BUTTON_MOTION_MOUSE = "\x1b[?1000h\x1b[?1002h\x1b[?1004h\x1b[?1006h";
const ENABLE_ALL_MOTION_MOUSE = "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1004h\x1b[?1006h";
const DISABLE_MOUSE = "\x1b[?1006l\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";
const OSC133_PROMPT_START = /^\x1b\]133;A(?:\x07|\x1b\\)/;
const PAGE_SCROLL_OVERLAP = 4;
const ALT_WHEEL_SCROLL_MULTIPLIER = 5;

export interface TuiAltScreenOptions {
	/**
	 * Logical lines moved for each mouse-wheel event (default: 1). `"auto"` accelerates fast wheel
	 * spins on terminals that send one event per notch. Alt+wheel moves five times as far.
	 */
	wheelScrollLines?: WheelScrollLines;
	/** Capture mouse events for viewport scrolling and application-owned text selection. */
	mouse?: boolean;
	/** Style a non-current transcript search match. */
	searchMatchStyle?: (text: string) => string;
	/** Style the current transcript search match. */
	searchCurrentMatchStyle?: (text: string) => string;
	/** Style a transcript search navigation button. */
	searchNavigationButtonStyle?: (text: string, hovered: boolean) => string;
	/**
	 * Render a clickable jump-to-end label. It is centered on the last row of a follow-end
	 * primary scroll view while that view is scrolled away from its end.
	 */
	scrollToEndIndicator?: () => string;
	/** Open an OSC 8 hyperlink activated with a primary-button click. */
	openUrl?: (url: string) => void;
	/** Handle an unmodified secondary-button press for clipboard paste. Currently enabled on Windows only. */
	onRightClickPaste?: () => void;
	/** Automatically copy selected text to the clipboard on mouse release (default: true). */
	copyOnSelect?: boolean;
	/**
	 * Copy selected text to the system clipboard. Return `true` on success, an error message to
	 * display on failure, or `false` for a generic error. When omitted, the selection is copied
	 * via an OSC 52 write.
	 */
	copySelection?: CopySelection;
}

// Terminals that forward the right-click to mouse-tracking apps and also paste
// the clipboard themselves. nycode's synthetic paste would duplicate their paste.
const RIGHT_CLICK_PASTING_TERMINALS = new Set(["vscode", "tabby"]);

function terminalPastesOnRightClick(): boolean {
	const termProgram = process.env.TERM_PROGRAM?.toLowerCase();
	return termProgram !== undefined && RIGHT_CLICK_PASTING_TERMINALS.has(termProgram);
}

/** Alternate-screen TUI with a scrollable, application-owned viewport. */
export class TuiAltScreen extends TuiBase implements ViewportTUI {
	readonly mode = "fullscreen" as const;
	readonly [VIEWPORT_TUI] = true as const;
	private previousScreen: string[] = [];
	private previousCursor = "";
	private previousScreenWidth = 0;
	private previousScreenHeight = 0;
	private layoutRoot: Component | undefined;
	private currentLayout: LayoutFrame | undefined;
	private readonly implicitDocument: Component;
	private readonly implicitScrollView: ScrollView;
	private readonly flashes: AltScreenFlashContainer;
	private altScreenActive = false;
	private imageProtocol: ImageProtocol = null;
	private savedCapabilities: TerminalCapabilities | undefined;
	private readonly kittyImages = new KittyImageCache();
	private readonly selection: TextSelection;
	private readonly scrollbar: ScrollbarInteraction;
	private readonly search: AltScreenSearchSession;
	private scrollToEndIndicatorRect: ScrollToEndIndicatorRect | undefined;
	private mouseCapture: TuiMouseDispatchTarget | undefined;
	private mousePressTarget: TuiMouseDispatchTarget | undefined;
	private mousePressPoint: { x: number; y: number } | undefined;
	private mousePressMoved = false;
	private lastComponentClick:
		| { timestamp: number; count: number; component: Component; x: number; y: number }
		| undefined;
	private readonly wheelScroll: WheelScrollAccelerator;
	private readonly mouseEnabled: boolean;
	private scrollToEndIndicator: (() => string) | undefined;
	private readonly onRightClickPaste: (() => void) | undefined;
	private copyOnSelect: boolean;
	private readonly copySelection: CopySelection | undefined;

	constructor(
		terminal: Terminal,
		showHardwareCursor?: boolean,
		logDirectory?: string,
		options: TuiAltScreenOptions = {},
	) {
		super(terminal, showHardwareCursor, logDirectory);
		this.implicitDocument = {
			render: (width) => super.render(width),
			handleMouse: (event) => super.handleMouse(event),
			invalidate: () => {
				for (const child of this.children) child.invalidate();
			},
		};
		this.implicitScrollView = new ScrollView(this.implicitDocument, { follow: "end", primary: true });
		this.flashes = new AltScreenFlashContainer(() => this.requestRender());
		this.wheelScroll = new WheelScrollAccelerator(options.wheelScrollLines ?? 1);
		this.mouseEnabled = options.mouse ?? true;
		this.search = new AltScreenSearchSession(
			{
				showOverlay: (component, overlayOptions) => this.showOverlay(component, overlayOptions),
				requestRender: () => this.requestRender(),
				getAnchorRow: () => this.getPrimaryScrollView().scrollTop,
			},
			{
				match: options.searchMatchStyle ?? ((text) => `\x1b[4m${text}\x1b[24m`),
				current: options.searchCurrentMatchStyle ?? ((text) => `\x1b[1;7m${text}\x1b[22;27m`),
				navigationButton: options.searchNavigationButtonStyle ?? ((text) => text),
			},
		);
		this.scrollToEndIndicator = options.scrollToEndIndicator;
		const openUrl = options.openUrl;
		this.onRightClickPaste = options.onRightClickPaste;
		this.copyOnSelect = options.copyOnSelect ?? true;
		this.copySelection = options.copySelection;
		const getLayout = (): LayoutFrame | undefined => this.currentLayout;
		const hasOverlay = (): boolean => this.hasOverlay();
		this.scrollbar = new ScrollbarInteraction({ getLayout, hasOverlay });
		this.selection = new TextSelection({
			terminal,
			getLayout,
			hasOverlay,
			getScreen: () => this.previousScreen,
			requestRender: () => this.requestRender(),
			requestViewRender: () => this.requestViewRender(),
			openLink: openUrl
				? (url) => {
						try {
							openUrl(url);
						} catch (error) {
							this.flash(`Open link failed: ${describeError(error)}`, ERROR_FLASH_DURATION_MS);
						}
					}
				: undefined,
			dispatchClick: (event, clickCount) => this.dispatchSelectionClick(event, clickCount),
			onSelectionReleased: () => {
				if (this.copyOnSelect) void this.copyActiveSelectionToClipboard();
			},
		});
		this.addInputListener((data) => this.handleViewportInput(data));
	}

	get viewportTop(): number {
		return this.getPrimaryScrollView().scrollTop;
	}

	get isFollowingOutput(): boolean {
		return this.getPrimaryScrollView().isFollowingEnd;
	}

	setWheelScrollLines(lines: WheelScrollLines): void {
		this.wheelScroll.setLines(lines);
	}

	getCopyOnSelect(): boolean {
		return this.copyOnSelect;
	}

	setCopyOnSelect(enabled: boolean): void {
		this.copyOnSelect = enabled;
	}

	/** Whether the fullscreen viewport has a non-empty active text selection. */
	hasActiveSelection(): boolean {
		return this.selection.getText() !== undefined;
	}

	/** Copy the active fullscreen text selection, if any, using the configured selection clipboard path. */
	async copyActiveSelectionToClipboard(): Promise<boolean> {
		const text = this.selection.getText();
		if (!text) return false;
		return copyTextToClipboard(text, this.copySelection, this.terminal, (message, durationMs) =>
			this.flash(message, durationMs),
		);
	}

	/** Drop the text selection and multi-click history, e.g. before the host replaces the transcript. */
	resetTextSelection(): void {
		this.selection.reset();
	}

	/** The lines of the last rendered frame, one per terminal row, as written to the terminal. */
	getScreenLines(): string[] {
		return [...this.previousScreen];
	}

	setLayoutRoot(component: Component | undefined): void {
		if (this.layoutRoot === component) return;
		this.layoutRoot = component;
		this.currentLayout = undefined;
		this.requestRender();
	}

	override render(width: number): readonly string[] {
		return this.layoutRoot?.render(width) ?? super.render(width);
	}

	override showOverlay(component: Component, options?: OverlayOptions): OverlayHandle {
		// Fullscreen layouts are fixed to terminal height; clamp unclamped overlays so compositing never shifts base rows.
		const fullscreenOptions: OverlayOptions =
			options?.maxHeight !== undefined ? options : { ...options, maxHeight: "100%" };
		return super.showOverlay(component, fullscreenOptions);
	}

	protected override getMountedRoots(): readonly Component[] {
		return this.layoutRoot ? [this.layoutRoot] : this.children;
	}

	// nycode: K10 read access to the primary scroll area for built-in extensions (public-hooks.ts)
	getPrimaryScrollSnapshot(): PrimaryScrollSnapshot | undefined {
		if (!this.currentLayout) return undefined;
		const scrollView = this.getPrimaryScrollView();
		const box = getScrollViewBox(this.currentLayout, scrollView);
		if (!box?.scrollContentLines) return undefined;
		return {
			scrollTop: scrollView.scrollTop,
			isFollowingEnd: scrollView.isFollowingEnd,
			contentLines: box.scrollContentLines,
			rect: box.rect,
			scrollTo: (row, options) => scrollView.scrollTo(row, options),
		};
	}

	// nycode: K10 swap of the jump-to-end label for built-in extensions (public-hooks.ts)
	getScrollToEndIndicator(): (() => string) | undefined {
		return this.scrollToEndIndicator;
	}

	setScrollToEndIndicator(indicator: (() => string) | undefined): void {
		this.scrollToEndIndicator = indicator;
	}

	// nycode: K10 selection state for built-in extensions (public-hooks.ts)
	isSelectionPressActive(): boolean {
		return this.selection.isPressActive;
	}

	private getPrimaryScrollView(): ScrollView {
		return this.currentLayout?.primaryScrollView ?? this.implicitScrollView;
	}

	protected override beforeTerminalStart(): void {
		this.selection.reset();
		this.scrollbar.stopHover();
		this.scrollbar.stopDrag();
		this.flashes.dispose();
		this.altScreenActive = true;
		const capabilities = getCapabilities();
		this.imageProtocol = capabilities.images;
		this.kittyImages.clear();
		if (capabilities.images === "iterm2") {
			this.savedCapabilities = capabilities;
			setCapabilities({ ...capabilities, images: null });
			this.invalidate();
		}
		this.clearComponentMouseGesture();
		this.lastComponentClick = undefined;
		this.resetRenderState();
		const term = process.env.TERM?.toLowerCase() ?? "";
		// Multiplexers can lag when every pointer movement is forwarded. Button-motion
		// tracking preserves clicks, wheel events, selections, and scrollbar dragging.
		const mouseSequence =
			process.env.TMUX !== undefined ||
			process.env.ZELLIJ !== undefined ||
			process.env.STY !== undefined ||
			term.startsWith("tmux") ||
			term.startsWith("screen")
				? ENABLE_BUTTON_MOTION_MOUSE
				: ENABLE_ALL_MOTION_MOUSE;
		this.terminal.write(
			`${ENTER_ALT_SCREEN}${DISABLE_AUTOWRAP}${this.mouseEnabled ? mouseSequence : ""}\x1b[2J\x1b[H\x1b[?25l`,
		);
	}

	protected override beforeTerminalStop(_options: TuiStopOptions): void {
		this.search.close();
		this.selection.endPress();
		this.scrollbar.stopHover();
		this.scrollbar.stopDrag();
		this.clearComponentMouseGesture();
		this.flashes.dispose();
		if (!this.altScreenActive) return;
		this.terminal.write(
			`${BEGIN_SYNCHRONIZED_OUTPUT}${deleteProtocolImages(this.imageProtocol)}${this.mouseEnabled ? DISABLE_MOUSE : ""}${ENABLE_AUTOWRAP}${END_SYNCHRONIZED_OUTPUT}`,
		);
		this.kittyImages.clear();
	}

	protected override afterTerminalStop(options: TuiStopOptions): void {
		if (!this.altScreenActive) return;
		this.altScreenActive = false;
		const leaveAltScreen = `${BEGIN_SYNCHRONIZED_OUTPUT}${EXIT_ALT_SCREEN}\x1b[?25h${END_SYNCHRONIZED_OUTPUT}`;
		let buffer: string;
		try {
			buffer = options.preserveScreen ? leaveAltScreen : this.renderMainScreenDocument();
		} catch (error) {
			// A component that throws in the final render must not leave the terminal on the alternate screen.
			this.terminal.write(leaveAltScreen);
			throw error;
		} finally {
			if (this.savedCapabilities) {
				setCapabilities(this.savedCapabilities);
				this.savedCapabilities = undefined;
			}
		}
		this.terminal.write(buffer);
	}

	/** The output that leaves the alternate screen and reprints the document into main-screen scrollback. */
	private renderMainScreenDocument(): string {
		const width = Math.max(1, this.terminal.columns);
		const documentLines = this.resolveFakeCursors(this.render(width)).map((line) =>
			line.replace(OSC133_ZONE_PREFIX, ""),
		);
		const documentRows = this.applyLineResets(documentLines.map((line) => line.replaceAll(CURSOR_MARKER, ""))).map(
			(line) => (isImageLine(line) || visibleWidth(line) <= width ? line : sliceByColumn(line, 0, width, true)),
		);
		let buffer = `${BEGIN_SYNCHRONIZED_OUTPUT}${EXIT_ALT_SCREEN}${DISABLE_AUTOWRAP}`;
		documentRows.forEach((line, row) => {
			if (row > 0) buffer += "\r\n";
			buffer += `\r\x1b[2K${line}`;
		});
		return `${buffer}\x1b[0m${ENABLE_AUTOWRAP}\r\n\x1b[?25h${END_SYNCHRONIZED_OUTPUT}`;
	}

	protected override getExitRestorePrefix(): string {
		const prefix = super.getExitRestorePrefix();
		if (!this.altScreenActive) return prefix;
		return `${END_SYNCHRONIZED_OUTPUT}${this.mouseEnabled ? DISABLE_MOUSE : ""}${ENABLE_AUTOWRAP}${prefix}`;
	}

	protected override getExitRestoreSuffix(): string {
		// Kitty keyboard flags are per screen, so the terminal pops them before the alternate screen is left.
		return `${super.getExitRestoreSuffix()}${this.altScreenActive ? `${EXIT_ALT_SCREEN}\x1b[?25h` : ""}`;
	}

	protected override resetRenderState(): void {
		this.previousScreen = [];
		this.previousScreenWidth = 0;
		this.previousScreenHeight = 0;
		this.currentLayout = undefined;
	}

	scrollBy(lines: number): void {
		this.getPrimaryScrollView().scrollBy(lines);
		this.requestViewRender();
	}

	scrollToTop(): void {
		this.getPrimaryScrollView().scrollToStart();
		this.requestViewRender();
	}

	scrollToBottom(): void {
		this.getPrimaryScrollView().scrollToEnd();
		this.requestViewRender();
	}

	private scrollToPrompt(direction: -1 | 1): void {
		if (!this.currentLayout) return;
		const scrollView = this.getPrimaryScrollView();
		const lines = getScrollViewBox(this.currentLayout, scrollView)?.scrollContentLines;
		if (!lines) return;

		for (let row = scrollView.scrollTop + direction; row >= 0 && row < lines.length; row += direction) {
			if (!OSC133_PROMPT_START.test(lines[row] ?? "")) continue;
			scrollView.scrollTo(row);
			this.requestViewRender();
			return;
		}
	}

	/** Show a transient message in the alternate-screen flash stack. */
	flash(message: string, durationMs?: number): void {
		this.flashes.flash(message, durationMs);
	}

	/** Focused overlays and components that capture viewport input receive viewport keys instead of the transcript. */
	private shouldDeferViewportInput(): boolean {
		if (this.getFocusedComponent()?.capturesViewportInput) return true;
		return this.isOverlayFocused() && !this.search.isFocused;
	}

	private clearComponentMouseGesture(): void {
		this.mouseCapture = undefined;
		this.mousePressTarget = undefined;
		this.mousePressPoint = undefined;
		this.mousePressMoved = false;
	}

	/** Viewport keys in match order; each scrolls the primary scroll view. */
	private getViewportKeyActions(): ReadonlyArray<readonly [Keybinding, () => void]> {
		const viewportHeight = (): number => this.getPrimaryScrollView().viewportHeight;
		const page = (): number => Math.max(1, viewportHeight() - PAGE_SCROLL_OVERLAP);
		const halfPage = (): number => Math.max(1, Math.floor(viewportHeight() / 2));
		return [
			["tui.altScreen.pageUp", () => this.scrollBy(-page())],
			["tui.altScreen.pageDown", () => this.scrollBy(page())],
			["tui.altScreen.halfPageUp", () => this.scrollBy(-halfPage())],
			["tui.altScreen.halfPageDown", () => this.scrollBy(halfPage())],
			["tui.altScreen.lineUp", () => this.scrollBy(-1)],
			["tui.altScreen.lineDown", () => this.scrollBy(1)],
			["tui.altScreen.previousPrompt", () => this.scrollToPrompt(-1)],
			["tui.altScreen.nextPrompt", () => this.scrollToPrompt(1)],
			["tui.altScreen.top", () => this.scrollToTop()],
			["tui.altScreen.bottom", () => this.scrollToBottom()],
		];
	}

	private handleViewportInput(data: string): { consume?: boolean } | undefined {
		if (data === FOCUS_OUT) {
			const droppedSelection = this.selection.cancelOnFocusOut();
			this.scrollbar.stopHover();
			if (this.search.clearHover()) this.requestRender();
			this.scrollbar.stopDrag();
			this.clearComponentMouseGesture();
			this.lastComponentClick = undefined;
			if (droppedSelection) this.requestRender();
			return { consume: true };
		}
		if (data === FOCUS_IN) return { consume: true };

		const wheelEvent = parseWheelEvent(data);
		if (wheelEvent) {
			this.handleWheelEvent(wheelEvent);
			return { consume: true };
		}
		const mouseEvent = parseSgrMouseEvent(data);
		if (mouseEvent) {
			this.handleMouseEvent(mouseEvent);
			return { consume: true };
		}
		if (isMouseSequence(data)) return { consume: true };

		const keybindings = getKeybindings();
		const isRelease = isKeyRelease(data);
		const searchActions: ReadonlyArray<readonly [Keybinding, () => void]> = [
			["tui.altScreen.searchNext", () => this.search.navigate(1)],
			["tui.altScreen.searchPrevious", () => this.search.navigate(-1)],
			["tui.altScreen.searchClose", () => this.search.close()],
		];
		const actions = [
			["tui.altScreen.search", () => this.search.toggle()] as const,
			...(this.search.isFocused ? searchActions : []),
			...(this.shouldDeferViewportInput() ? [] : this.getViewportKeyActions()),
		];
		for (const [keybinding, action] of actions) {
			if (!keybindings.matches(data, keybinding)) continue;
			if (!isRelease) action();
			return { consume: true };
		}
		return undefined;
	}

	private createMouseEvent(
		type: TuiMouseEvent["type"],
		button: number,
		x: number,
		y: number,
		extra: Partial<Pick<TuiMouseEvent, "wheelDelta" | "clickCount">> = {},
	): TuiMouseEvent {
		return createMouseEvent(type, button, x, y, this.terminal, extra);
	}

	private dispatchMouseToLayout(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		if (!this.currentLayout) return undefined;
		const visited = new Set<Component>();
		const boxes = getLayoutBoxesAt(this.currentLayout, event.screenX, event.screenY);
		for (const box of boxes) {
			if (visited.has(box.component)) continue;
			if (getLayoutNode(box.component) && box.component.handleMouse === Container.prototype.handleMouse) continue;
			visited.add(box.component);
			const result = dispatchMouseEvent(box.component, {
				...event,
				x: event.screenX - box.rect.x,
				y: event.screenY - box.rect.y,
				width: box.rect.width,
				height: box.rect.height,
			});
			if (result) return result;
		}
		return undefined;
	}

	/** Overlays first, then the layout under the pointer unless an overlay covers it. */
	private dispatchMouseToComponents(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		const overlay = this.dispatchMouseToOverlay(event);
		return overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(event));
	}

	private applyMouseDispatchResult(event: TuiMouseEvent, result: TuiMouseDispatchResult): boolean {
		const focusTarget = this.resolveMouseFocusTarget(result.focusTarget ?? result.target.component);
		const focusChanged = result.focus === true && this.getFocusedComponent() !== focusTarget;
		if (result.focus) this.setFocus(focusTarget);
		if (result.capture) this.mouseCapture = result.target;
		return (
			result.render ??
			(focusChanged ||
				event.type === "press" ||
				event.type === "click" ||
				event.type === "drag" ||
				event.type === "wheel")
		);
	}

	/** A click that ended a selection gesture: undefined when no component took it, else whether to render. */
	private dispatchSelectionClick(event: SgrMouseEvent, clickCount: number): boolean | undefined {
		const clickEvent = this.createMouseEvent("click", event.button, event.x, event.y, { clickCount });
		const result = this.dispatchMouseToComponents(clickEvent);
		return result ? this.applyMouseDispatchResult(clickEvent, result) : undefined;
	}

	private getComponentClickCount(target: TuiMouseDispatchTarget, x: number, y: number): number {
		const now = Date.now();
		const previous = this.lastComponentClick;
		const count =
			previous &&
			now - previous.timestamp <= DOUBLE_CLICK_INTERVAL_MS &&
			previous.component === target.component &&
			previous.x === x &&
			previous.y === y
				? (previous.count % 3) + 1
				: 1;
		this.lastComponentClick = { timestamp: now, count, component: target.component, x, y };
		return count;
	}

	private handleWheelEvent(wheelEvent: WheelEvent): void {
		const lines = this.wheelScroll.next(wheelEvent.direction, performance.now());
		// SGR mouse button codes use bit 3 (value 8) for the Alt modifier.
		const wheelDelta =
			wheelEvent.direction * ((wheelEvent.button & 8) !== 0 ? lines * ALT_WHEEL_SCROLL_MULTIPLIER : lines);
		const event = this.createMouseEvent("wheel", wheelEvent.button, wheelEvent.x, wheelEvent.y, { wheelDelta });
		const result = this.dispatchMouseToComponents(event);
		if (result) {
			if (this.applyMouseDispatchResult(event, result)) this.requestRender();
			return;
		}
		this.routeWheel(wheelEvent, wheelDelta);
	}

	private handleMouseEvent(raw: SgrMouseEvent): void {
		const type = getMouseEventType(raw);
		const event = this.createMouseEvent(type, raw.button, raw.x, raw.y);

		const target = this.mouseCapture ?? this.mousePressTarget;
		if (target) {
			this.handleCapturedMouseEvent(raw, event, target);
			return;
		}

		if (this.scrollbar.dragging) {
			this.scrollbar.handleMouseEvent(raw, () => this.selection.reset());
			if (!this.scrollbar.dragging) this.scrollbar.updateHover(raw.x, raw.y);
			return;
		}

		if (this.search.handleMouseEvent(raw)) return;

		const overlay = this.dispatchMouseToOverlay(event);
		if (!overlay.hit) {
			if (hitsScrollToEndIndicator(this.scrollToEndIndicatorRect, raw)) {
				this.scrollToBottom();
				return;
			}
			const scrollbarHandled = this.scrollbar.handleMouseEvent(raw, () => this.selection.reset());
			if (!this.scrollbar.dragging) this.scrollbar.updateHover(raw.x, raw.y);
			if (scrollbarHandled) return;
		} else {
			this.scrollbar.stopHover();
		}

		const result = overlay.result ?? (overlay.hit ? undefined : this.dispatchMouseToLayout(event));
		if (result) {
			const render = this.applyMouseDispatchResult(event, result);
			if (type === "press") {
				this.selection.clear();
				this.mousePressTarget = result.target;
				this.mousePressPoint = { x: raw.x, y: raw.y };
				this.mousePressMoved = false;
			}
			if (render) this.requestRender();
			return;
		}

		if (this.handleRightClickPaste(raw)) return;
		this.selection.handleMouseEvent(raw);
	}

	/** Routes a report to the component that captured the pointer or took the press, and synthesizes its click. */
	private handleCapturedMouseEvent(raw: SgrMouseEvent, event: TuiMouseEvent, target: TuiMouseDispatchTarget): void {
		if (this.mousePressPoint && (raw.x !== this.mousePressPoint.x || raw.y !== this.mousePressPoint.y)) {
			this.mousePressMoved = true;
			this.lastComponentClick = undefined;
		}
		let render = false;
		const targetResult = dispatchMouseEvent(target.component, retargetMouseEvent(event, target));
		if (targetResult) render = this.applyMouseDispatchResult(event, targetResult);
		if (raw.release) {
			if (!this.mousePressMoved && this.mousePressPoint?.x === raw.x && this.mousePressPoint.y === raw.y) {
				const clickEvent = this.createMouseEvent("click", raw.button, raw.x, raw.y, {
					clickCount: this.getComponentClickCount(target, raw.x, raw.y),
				});
				const clickResult = dispatchMouseEvent(target.component, retargetMouseEvent(clickEvent, target));
				if (clickResult) render = this.applyMouseDispatchResult(clickEvent, clickResult) || render;
			}
			this.clearComponentMouseGesture();
		}
		if (render) this.requestRender();
	}

	private routeWheel(event: WheelEvent, delta: number): void {
		let remaining = delta;
		const seen = new Set<ScrollView>();
		for (const scrollView of this.currentLayout ? getScrollViewsAt(this.currentLayout, event.x, event.y) : []) {
			seen.add(scrollView);
			remaining = scrollView.scrollBy(remaining);
			if (remaining === 0 || scrollView.overscroll === "contain") break;
		}
		const primary = this.getPrimaryScrollView();
		if (remaining !== 0 && !seen.has(primary)) primary.scrollBy(remaining);
		this.scrollbar.updateHover(event.x, event.y);
		// Scrolling moves the viewport only. Reusing the previous component output keeps a wheel
		// frame O(viewport); re-rendering a long transcript on every wheel event saturated a core.
		this.requestViewRender();
	}

	private handleRightClickPaste(event: SgrMouseEvent): boolean {
		if (
			!this.onRightClickPaste ||
			process.platform !== "win32" ||
			terminalPastesOnRightClick() ||
			event.release ||
			event.button !== 2
		) {
			return false;
		}
		try {
			this.onRightClickPaste();
		} catch (error) {
			this.flash(`Paste failed: ${describeError(error)}`, ERROR_FLASH_DURATION_MS);
		}
		return true;
	}

	protected override doRender(): void {
		if (this.stopped || !this.altScreenActive) return;
		const width = Math.max(1, this.terminal.columns);
		const height = Math.max(1, this.terminal.rows);
		const root = this.layoutRoot ?? this.implicitScrollView;
		const requestViewRender = () => this.requestViewRender();
		const reusableOutput = this.contentChanged ? undefined : this.currentLayout?.renderCache;
		this.contentChanged = false;
		let nextLayout = renderLayoutFrame(root, width, height, requestViewRender, reusableOutput);
		const primaryScrollView = (): ScrollView => nextLayout.primaryScrollView ?? this.implicitScrollView;
		if (this.search.refresh(getScrollViewBox(nextLayout, primaryScrollView()), primaryScrollView())) {
			nextLayout = renderLayoutFrame(root, width, height, requestViewRender, nextLayout.renderCache);
		}
		// Resolve fake cursors before highlighting and compositing, which only track SGR codes
		let screen = this.resolveFakeCursors(nextLayout.lines.map((line) => line.replace(OSC133_ZONE_PREFIX, "")));
		const scrollView = primaryScrollView();
		screen = this.search.applyHighlights(
			screen,
			getScrollViewBox(nextLayout, scrollView),
			scrollView,
			this.terminal.columns,
		);
		const indicator = compositeScrollToEndIndicator(screen, nextLayout, scrollView, this.scrollToEndIndicator, width);
		screen = indicator.screen;
		this.scrollToEndIndicatorRect = indicator.rect;
		screen = this.compositeOverlays(screen, width, height);
		if (screen.length > height) screen = screen.slice(0, height);
		screen = this.selection.apply(screen, nextLayout);
		screen = this.flashes.composite(screen, width, height);

		const cursorPos = this.extractCursorPosition(screen, height);
		screen = this.applyLineResets(screen).map((line) => {
			if (isImageLine(line) || visibleWidth(line) <= width) return line;
			return sliceByColumn(line, 0, width, true);
		});

		const fullRedraw =
			this.previousScreen.length === 0 || this.previousScreenWidth !== width || this.previousScreenHeight !== height;
		if (fullRedraw) this.fullRedrawCount += 1;
		const update = renderFrameUpdate({
			screen,
			previousScreen: this.previousScreen,
			height,
			fullRedraw,
			imageProtocol: this.imageProtocol,
			kittyImages: this.kittyImages,
		});

		const cursor = cursorPos
			? `\x1b[${cursorPos.row + 1};${Math.min(width, cursorPos.col) + 1}H${this.getShowHardwareCursor() ? "\x1b[?25h" : "\x1b[?25l"}`
			: "\x1b[?25l";
		// Nothing drawn and the cursor where the last frame left it: no write. A poll that asks for a frame every
		// second would otherwise wake the terminal and restart its cursor blink forever.
		if (update !== "" || cursor !== this.previousCursor) {
			this.terminal.write(`${BEGIN_SYNCHRONIZED_OUTPUT}${update}${cursor}${END_SYNCHRONIZED_OUTPUT}`);
		}
		this.previousCursor = cursor;

		this.previousScreen = screen;
		this.previousScreenWidth = width;
		this.previousScreenHeight = height;
		this.currentLayout = nextLayout;
	}
}
