// RpcControlPlane.setPermissionMode without a permission controller: the mode name is wire input.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODE_ENV } from "../../../src/extensions/claude-compat/permissions/modes.ts";
import { RpcControlPlane } from "../../../src/modes/rpc/rpc-control.ts";

vi.mock("../../../src/modes/interactive/theme/theme.js", () => ({ theme: {} }));

let savedMode: string | undefined;

beforeEach(() => {
	savedMode = process.env[MODE_ENV];
	delete process.env[MODE_ENV];
});

afterEach(() => {
	if (savedMode === undefined) delete process.env[MODE_ENV];
	else process.env[MODE_ENV] = savedMode;
});

describe("RpcControlPlane.setPermissionMode fallback", () => {
	it("resolves a known name case-insensitively and applies it", () => {
		const plane = new RpcControlPlane(() => {});

		expect(plane.setPermissionMode(" AcceptEdits ").mode).toBe("acceptEdits");
		expect(process.env[MODE_ENV]).toBe("acceptEdits");
	});

	// Names inherited from Object must not pass as modes: the lookup table is a plain object.
	it.each(["constructor", "__proto__", "toString", "hasOwnProperty"])("rejects the inherited name %s", (name) => {
		const plane = new RpcControlPlane(() => {});

		expect(() => plane.setPermissionMode(name)).toThrow(/Unknown permission mode/);
		expect(process.env[MODE_ENV]).toBeUndefined();
	});
});
