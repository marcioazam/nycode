import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

function listedKeys(text) {
	const keys = new Set();
	for (const line of text.split("\n")) {
		const name = line.trim();
		if (name.length === 0 || name.startsWith("#")) continue;
		assert.match(name, /^[A-Z][A-Z0-9_]*$/);
		keys.add(name);
	}
	return keys;
}

function moduleEnvNames(source) {
	return new Set([...source.matchAll(/"([A-Z][A-Z0-9_]*)"/g)].map((match) => match[1]));
}

test("nycode-no-env.keys covers every environment name in env-api-keys.ts", () => {
	const keys = listedKeys(readFileSync(join(root, "nycode-no-env.keys"), "utf8"));
	const moduleNames = moduleEnvNames(readFileSync(join(root, "packages/ai/src/compat/env-api-keys.ts"), "utf8"));
	const missing = [...moduleNames].filter((name) => !keys.has(name)).sort();
	assert.deepEqual(missing, []);
});

test("launchers read nycode-no-env.keys and keep the ambient names the shell used to unset", () => {
	const sh = readFileSync(join(root, "nycode-test.sh"), "utf8");
	const ps1 = readFileSync(join(root, "nycode-test.ps1"), "utf8");
	assert.match(sh, /nycode-no-env\.keys/);
	assert.match(ps1, /nycode-no-env\.keys/);
	const keys = listedKeys(readFileSync(join(root, "nycode-no-env.keys"), "utf8"));
	for (const name of [
		"GH_TOKEN",
		"GITHUB_TOKEN",
		"AWS_SESSION_TOKEN",
		"AWS_REGION",
		"AWS_DEFAULT_REGION",
		"AZURE_OPENAI_BASE_URL",
		"AZURE_OPENAI_RESOURCE_NAME",
	]) {
		assert.equal(keys.has(name), true, name);
	}
});
