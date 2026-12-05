// The temporary agent dir, settings and DefaultPackageManager (set before and removed after each test) shared by the DefaultPackageManager tests of this directory.

import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, vi } from "vitest";
import type { ResolvedResource } from "../../../../../src/core/resources/package-manager/types.ts";
import { DefaultPackageManager } from "../../../../../src/core/resources/package-manager.ts";
import { SettingsManager } from "../../../../../src/core/settings/settings-manager.ts";

function normalizeForMatch(value: string): string {
	return value.replace(/\\/g, "/");
}

export function pathEndsWith(actualPath: string, suffix: string): boolean {
	return normalizeForMatch(actualPath).endsWith(normalizeForMatch(suffix));
}

export class MockSpawnedProcess extends EventEmitter {
	stdout = new PassThrough();
	stderr = new PassThrough();

	kill(): boolean {
		this.emit("close", null, "SIGTERM");
		return true;
	}
}

// Helper to check if a resource is enabled
export const isEnabled = (r: ResolvedResource, pathMatch: string, matchFn: "endsWith" | "includes" = "endsWith") => {
	const normalizedPath = normalizeForMatch(r.path);
	const normalizedMatch = normalizeForMatch(pathMatch);
	return matchFn === "endsWith"
		? normalizedPath.endsWith(normalizedMatch) && r.enabled
		: normalizedPath.includes(normalizedMatch) && r.enabled;
};

export const isDisabled = (r: ResolvedResource, pathMatch: string, matchFn: "endsWith" | "includes" = "endsWith") => {
	const normalizedPath = normalizeForMatch(r.path);
	const normalizedMatch = normalizeForMatch(pathMatch);
	return matchFn === "endsWith"
		? normalizedPath.endsWith(normalizedMatch) && !r.enabled
		: normalizedPath.includes(normalizedMatch) && !r.enabled;
};

export let tempDir: string;

export let agentDir: string;

export let settingsManager: SettingsManager;

/** Replaces `settingsManager` for the rest of the test (a module importing it cannot assign it). */
export function setSettingsManager(value: SettingsManager): void {
	settingsManager = value;
}

export let packageManager: DefaultPackageManager;

/** Replaces `packageManager` for the rest of the test (a module importing it cannot assign it). */
export function setPackageManager(value: DefaultPackageManager): void {
	packageManager = value;
}

let previousOfflineEnv: string | undefined;

beforeEach(() => {
	previousOfflineEnv = process.env.NYCODE_OFFLINE;
	delete process.env.NYCODE_OFFLINE;
	tempDir = join(tmpdir(), `pm-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });
	agentDir = join(tempDir, "agent");
	mkdirSync(agentDir, { recursive: true });

	settingsManager = SettingsManager.inMemory();
	packageManager = new DefaultPackageManager({
		cwd: tempDir,
		agentDir,
		settingsManager,
	});
});

afterEach(() => {
	if (previousOfflineEnv === undefined) {
		delete process.env.NYCODE_OFFLINE;
	} else {
		process.env.NYCODE_OFFLINE = previousOfflineEnv;
	}
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(tempDir, { recursive: true, force: true });
});

/** A fake `runCommand` for tests that never run npm: an `install` leaves each requested package in the project, as npm does. */
export function fakeNpmInstall(version = "1.0.0") {
	// The spied runCommand is typed `(...args: unknown[])`; the second argument is npm's argv.
	return async (...call: unknown[]): Promise<void> => {
		const rawArgs = call[1];
		if (!Array.isArray(rawArgs)) return;
		const args = rawArgs.filter((arg): arg is string => typeof arg === "string");
		const at = args.indexOf("install");
		const flag = args.findIndex((arg) => arg === "--prefix" || arg === "--cwd");
		if (at < 0 || flag < 0) return;
		const root = args[flag + 1];
		if (!root) return;
		for (const spec of args.slice(at + 1)) {
			if (spec.startsWith("-")) break;
			const name = spec.replace(/(?<=.)@[^@/]*$/, "");
			const dir = join(root, "node_modules", name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
		}
	};
}
