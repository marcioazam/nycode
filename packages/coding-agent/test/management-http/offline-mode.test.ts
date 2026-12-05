import { describe, expect, it } from "vitest";
import { isOfflineModeEnabled } from "../../src/management-http/offline-mode.ts";

describe("isOfflineModeEnabled", () => {
	it("is on for 1, true and yes in any case", () => {
		for (const value of ["1", "true", "TRUE", "yes", "Yes"]) {
			expect(isOfflineModeEnabled({ NYCODE_OFFLINE: value })).toBe(true);
		}
	});

	it("is off when unset, empty, 0, false or anything else", () => {
		expect(isOfflineModeEnabled({})).toBe(false);
		for (const value of ["", "0", "false", "no", "on", "2"]) {
			expect(isOfflineModeEnabled({ NYCODE_OFFLINE: value })).toBe(false);
		}
	});
});
