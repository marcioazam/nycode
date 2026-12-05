import assert from "node:assert";
import { describe, it } from "node:test";
import { visibleWidth } from "../../src/ansi-text/ansi-text.ts";
import { Box } from "../../src/components/box.ts";
import { Text } from "../../src/components/text.ts";
import type { Component } from "../../src/tui/component.ts";
import type { TuiMouseEvent } from "../../src/tui/mouse-events.ts";

describe("Box", () => {
	it("keeps every line within the width when the padding leaves no content column", () => {
		const box = new Box(2, 0);
		box.addChild(new Text("x", 0, 0));
		for (const width of [1, 2, 3, 4]) {
			const lines = box.render(width);
			assert.ok(lines.length > 0);
			for (const line of lines) assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
		}
	});

	it("drops the padding for mouse routing the same way render does at a narrow width", () => {
		const events: TuiMouseEvent[] = [];
		const child: Component = {
			render: () => ["x"],
			invalidate() {},
			handleMouse(event) {
				events.push(event);
				return { handled: true };
			},
		};
		const box = new Box(2, 0);
		box.addChild(child);
		box.render(2);
		const event: TuiMouseEvent = {
			type: "press",
			button: "left",
			x: 1,
			y: 0,
			screenX: 1,
			screenY: 0,
			width: 2,
			height: 1,
			shift: false,
			alt: false,
			ctrl: false,
		};
		box.handleMouse(event);
		assert.strictEqual(events.length, 1);
		assert.strictEqual(events[0]?.x, 1);
		assert.strictEqual(events[0]?.width, 2);
	});
});
