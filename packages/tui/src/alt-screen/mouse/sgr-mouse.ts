import type { TuiMouseButton, TuiMouseEvent } from "../../tui/mouse-events.ts";

/** One SGR (1006) mouse report with 0-based cell coordinates. */
export interface SgrMouseEvent {
	button: number;
	x: number;
	y: number;
	release: boolean;
}

export interface WheelEvent {
	direction: -1 | 1;
	x: number;
	y: number;
	button: number;
}

const SGR_MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/;

/** Whether the input is any mouse report (SGR or legacy X10), handled or not. */
export function isMouseSequence(data: string): boolean {
	return SGR_MOUSE.test(data) || (data.length === 6 && data.startsWith("\x1b[M"));
}

export function parseSgrMouseEvent(data: string): SgrMouseEvent | undefined {
	const [, button, x, y, final] = SGR_MOUSE.exec(data) ?? [];
	if (button === undefined || x === undefined || y === undefined) return undefined;
	return {
		button: Number.parseInt(button, 10),
		x: Number.parseInt(x, 10) - 1,
		y: Number.parseInt(y, 10) - 1,
		release: final === "m",
	};
}

function toWheelEvent(button: number, x: number, y: number): WheelEvent | undefined {
	if ((button & 64) === 0) return undefined;
	const direction = button & 3;
	if (direction !== 0 && direction !== 1) return undefined;
	return { direction: direction === 0 ? -1 : 1, x, y, button };
}

/** A wheel report in SGR or legacy X10 encoding. */
export function parseWheelEvent(data: string): WheelEvent | undefined {
	const sgr = parseSgrMouseEvent(data);
	if (sgr) return toWheelEvent(sgr.button, sgr.x, sgr.y);
	if (data.length === 6 && data.startsWith("\x1b[M")) {
		return toWheelEvent(data.charCodeAt(3) - 32, data.charCodeAt(4) - 33, data.charCodeAt(5) - 33);
	}
	return undefined;
}

/** A primary-button press without motion. */
export function isPrimaryPress(event: SgrMouseEvent): boolean {
	return !event.release && (event.button & 32) === 0 && (event.button & 3) === 0;
}

export function decodeMouseButton(button: number): TuiMouseButton {
	switch (button & 3) {
		case 0:
			return "left";
		case 1:
			return "middle";
		case 2:
			return "right";
		default:
			return "none";
	}
}

/** The type a non-wheel SGR report dispatches as. */
export function getMouseEventType(event: SgrMouseEvent): TuiMouseEvent["type"] {
	if (event.release) return "release";
	if ((event.button & 32) === 0) return "press";
	return decodeMouseButton(event.button) === "none" ? "move" : "drag";
}

export function createMouseEvent(
	type: TuiMouseEvent["type"],
	button: number,
	x: number,
	y: number,
	screen: { columns: number; rows: number },
	extra: Partial<Pick<TuiMouseEvent, "wheelDelta" | "clickCount">> = {},
): TuiMouseEvent {
	return {
		type,
		button: type === "wheel" ? "none" : decodeMouseButton(button),
		x,
		y,
		screenX: x,
		screenY: y,
		width: Math.max(1, screen.columns),
		height: Math.max(1, screen.rows),
		shift: (button & 4) !== 0,
		alt: (button & 8) !== 0,
		ctrl: (button & 16) !== 0,
		...(extra.wheelDelta === undefined ? {} : { wheelDelta: extra.wheelDelta }),
		...(extra.clickCount === undefined ? {} : { clickCount: extra.clickCount }),
	};
}
