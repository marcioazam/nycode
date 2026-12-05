import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { formatToolCall } from "../../../../src/extensions/subagent/render/render.ts";

test("S02R4-8: formatToolCall só abrevia $HOME em fronteira de diretório, sem corromper diretórios irmãos", () => {
	const fakeHome = "/users/alice";
	vi.stubEnv("HOME", fakeHome);
	const fg = (_c: unknown, s: string) => s;
	try {
		assert.equal(
			formatToolCall("read", { file_path: `${fakeHome}foo/a.ts` }, fg as never),
			`read ${fakeHome}foo/a.ts`,
		);
		assert.equal(formatToolCall("read", { file_path: `${fakeHome}/proj/a.ts` }, fg as never), "read ~/proj/a.ts");
		assert.equal(formatToolCall("read", { file_path: fakeHome }, fg as never), "read ~");
	} finally {
		vi.unstubAllEnvs();
	}
});
