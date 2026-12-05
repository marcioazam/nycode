import type * as ChildProcess from "node:child_process";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openBrowser } from "../../src/browser/open-browser.ts";

const child = vi.hoisted(() => {
	const handlers = new Map<string, (error: Error) => void>();
	const fake = {
		on: vi.fn((event: string, handler: (error: Error) => void) => {
			handlers.set(event, handler);
			return fake;
		}),
		unref: vi.fn(),
	};
	return { fake, handlers };
});

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof ChildProcess>();
	return { ...actual, spawn: vi.fn(() => child.fake) };
});

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(value: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value });
}

afterEach(() => {
	if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
	child.handlers.clear();
	vi.clearAllMocks();
});

describe("openBrowser", () => {
	// A hostile URL: on Windows `cmd /c start` would run `calc` after the `&`.
	const target = "https://example.com/?a=1&b=2|calc";

	it.each([
		["darwin", "open", [target]],
		["win32", "rundll32", ["url.dll,FileProtocolHandler", target]],
		["linux", "xdg-open", [target]],
		["freebsd", "xdg-open", [target]],
	] as const)("launches the %s handler with the target as one argument and no shell", (platform, command, args) => {
		setPlatform(platform);

		openBrowser(target);

		expect(spawn).toHaveBeenCalledTimes(1);
		expect(spawn).toHaveBeenCalledWith(command, args, { stdio: "ignore", detached: true, cwd: "/" });
		expect(child.fake.unref).toHaveBeenCalledTimes(1);
	});

	it("swallows a launcher failure such as a missing xdg-open instead of crashing the process", () => {
		setPlatform("linux");

		openBrowser(target);

		const onError = child.handlers.get("error");
		expect(onError).toBeDefined();
		expect(() => onError?.(new Error("spawn xdg-open ENOENT"))).not.toThrow();
	});
});
