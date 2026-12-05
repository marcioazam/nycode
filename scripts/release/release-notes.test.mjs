import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const RELEASE_NOTES_SCRIPT = fileURLToPath(new URL("./release-notes.mjs", import.meta.url));

test("release-notes.mjs extract preserves existing percent-encoding without double-encoding (S09R0-7)", (t) => {
	const root = mkdtempSync(join(tmpdir(), "nycode-release-notes-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const changelogPath = join(root, "CHANGELOG.md");
	writeFileSync(
		changelogPath,
		[
			"# Changelog",
			"",
			"## [1.2.3] - 2026-11-28",
			"",
			"- See [space doc](docs/my%20file.md) for spaces.",
			"- See [literal percent](docs/my%2520file.md) for a file literally containing `%20`.",
			"- See [bare percent](docs/100%.md) for an unencoded percent sign.",
			"- See [unicode doc](docs/café.md) for non-ASCII paths.",
			"",
		].join("\n"),
	);

	const result = spawnSync(
		process.execPath,
		[
			RELEASE_NOTES_SCRIPT,
			"extract",
			"--version",
			"1.2.3",
			"--changelog",
			changelogPath,
			"--repo",
			"owner/repo",
		],
		{ encoding: "utf8" },
	);

	assert.equal(result.status, 0, result.stderr);
	assert.match(
		result.stdout,
		/\[space doc\]\(https:\/\/github\.com\/owner\/repo\/blob\/v1\.2\.3\/packages\/coding-agent\/docs\/my%20file\.md\)/,
	);
	assert.doesNotMatch(result.stdout, /\[space doc\]\([^)]*%2520/);
	assert.match(
		result.stdout,
		/\[literal percent\]\(https:\/\/github\.com\/owner\/repo\/blob\/v1\.2\.3\/packages\/coding-agent\/docs\/my%2520file\.md\)/,
	);
	assert.match(
		result.stdout,
		/\[bare percent\]\(https:\/\/github\.com\/owner\/repo\/blob\/v1\.2\.3\/packages\/coding-agent\/docs\/100%25\.md\)/,
	);
	assert.match(
		result.stdout,
		/\[unicode doc\]\(https:\/\/github\.com\/owner\/repo\/blob\/v1\.2\.3\/packages\/coding-agent\/docs\/caf%C3%A9\.md\)/,
	);
});
