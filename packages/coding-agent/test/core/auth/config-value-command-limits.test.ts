import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	CONFIG_COMMAND_CACHE_TTL_MS,
	clearConfigValueCache,
	resolveConfigValue,
	resolveConfigValueUncached,
} from "../../../src/core/auth/resolve-config-value.ts";

describe.skipIf(process.platform === "win32")("`!cmd` config value limits", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "nycode-cmd-limits-"));
		clearConfigValueCache();
	});

	afterEach(() => {
		vi.useRealTimers();
		rmSync(dir, { recursive: true, force: true });
	});

	test("refuses command output above 64 KiB", () => {
		const big = join(dir, "big.txt");
		writeFileSync(big, "x".repeat(70 * 1024));
		expect(resolveConfigValueUncached(`!cat '${big}'`)).toBeUndefined();
		expect(resolveConfigValue(`!cat '${big}'`)).toBeUndefined();
		const ok = join(dir, "ok.txt");
		writeFileSync(ok, "y".repeat(60 * 1024));
		expect(resolveConfigValueUncached(`!cat '${ok}'`)).toHaveLength(60 * 1024);
	});

	test("re-runs a cached command after the TTL so rotated tokens are picked up", () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const token = join(dir, "token");
		writeFileSync(token, "first");
		const config = `!cat '${token}'`;
		expect(resolveConfigValue(config)).toBe("first");
		writeFileSync(token, "second");
		vi.advanceTimersByTime(CONFIG_COMMAND_CACHE_TTL_MS - 1);
		expect(resolveConfigValue(config)).toBe("first");
		vi.advanceTimersByTime(2);
		expect(resolveConfigValue(config)).toBe("second");
	});
});
