// Fixtures shared by the built-in provider tests of this directory.

import type { AuthContext } from "../../../../src/auth/types.ts";
import { normalizeContext } from "../../../../src/utils/transcript.ts";

export function fakeAuthContext(env: Record<string, string>, files: string[] = []): AuthContext {
	return {
		env: async (name) => env[name],
		fileExists: async (path) => files.includes(path),
	};
}

export const neverAbortedSignal = new AbortController().signal;

export const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: Date.now() }] });

export const DEFAULT_IMAGE_RESIZE = {
	maxWidth: 2000,
	maxHeight: 2000,
	maxBytes: 4.5 * 1024 * 1024,
	jpegQuality: 80,
};
