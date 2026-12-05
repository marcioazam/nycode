import { describe, expect, it } from "vitest";
import { GroupNav, type NavGroup } from "../../../../src/extensions/subagent/section-nav/nav.ts";

function makeGroup(id: NavGroup["id"], activeRef: { value: boolean }, changedCount: { value: number }): NavGroup {
	return {
		id,
		active: () => activeRef.value,
		hasBody: id !== "status",
		label: () => id,
		changed: () => {
			changedCount.value++;
		},
		enter: () => true,
	};
}

describe("section-nav/nav.ts hardening (U02-EXT35-013)", () => {
	it("ignores clicks on stale tab bands after unregister or deactivation", () => {
		const nav = new GroupNav();
		const statusActive = { value: true };
		const planActive = { value: true };
		const changed = { value: 0 };

		nav.register(makeGroup("status", statusActive, changed));
		nav.register(makeGroup("plan", planActive, changed));
		nav.drew(
			[
				{ id: "status", from: 0, to: 6 },
				{ id: "plan", from: 9, to: 13 },
			],
			13,
		);

		// Deactivating plan makes clicks on its stale band a no-op.
		planActive.value = false;
		expect(nav.clickBar(10, 1)).toBe(false);
		expect(nav.shown()).toBe("status");
		expect(changed.value).toBe(0);

		// Re-activate, open plan, then unregister plan: stale band is purged and barDetail resets.
		planActive.value = true;
		expect(nav.clickBar(10, 1)).toBe(true);
		expect(nav.shown()).toBe("plan");
		nav.unregister("plan");
		expect(nav.clickBar(10, 1)).toBe(false);
		expect(nav.shown()).toBe("status");
	});
});
