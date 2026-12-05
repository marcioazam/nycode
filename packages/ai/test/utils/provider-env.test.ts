import { describe, expect, it } from "vitest";
import { isOfflineEnvValue } from "../../src/utils/provider-env.ts";

describe("isOfflineEnvValue", () => {
	it("reads 1, true and yes in any case as offline", () => {
		for (const value of ["1", "true", "True", "YES"]) expect(isOfflineEnvValue(value), value).toBe(true);
	});

	it("reads anything else, unset included, as online", () => {
		for (const value of [undefined, "", "0", "false", "no", "offline"]) {
			expect(isOfflineEnvValue(value), String(value)).toBe(false);
		}
	});
});
