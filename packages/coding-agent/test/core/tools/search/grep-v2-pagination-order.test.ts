// W2-U10: searchV2 pagination is defined over one deterministic ripgrep order. The fake rg below
// alternates its unsorted order per invocation, as parallel rg may; with --sort=path every page scan
// uses the same order, so the union of pages is exact.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrepTool } from "../../../../src/core/tools/search/grep.ts";
import { resetResolvedBinaryCache } from "../../../../src/management-http/tools-manager.ts";

const tempDirs: string[] = [];
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

const FAKE_RG = `#!/bin/sh
state=${"$"}{FAKE_RG_STATE:?}
count=0
if [ -f "$state" ]; then IFS= read -r count < "$state"; fi
count=$((count + 1))
printf '%s' "$count" > "$state"
sorted=no
mode=json
for arg in "$@"; do
  if [ "$arg" = "--sort=path" ]; then sorted=yes; fi
  if [ "$arg" = "--files-with-matches" ]; then mode=files; fi
  if [ "$arg" = "--count" ]; then mode=count; fi
done
emit() {
  if [ "$mode" = files ]; then
    printf '%s\\n' "$1.txt"
  elif [ "$mode" = count ]; then
    printf '%s\\n' "$1.txt:1"
  else
    printf '%s\\n' "{\\"type\\":\\"match\\",\\"data\\":{\\"path\\":{\\"text\\":\\"$1.txt\\"},\\"line_number\\":1,\\"lines\\":{\\"text\\":\\"token $1\\"}}}"
  fi
}
if [ "$sorted" = yes ] || [ $((count % 2)) -eq 0 ]; then
  emit a; emit b; emit c; emit d; emit e
else
  emit e; emit d; emit c; emit b; emit a
fi
`;

afterEach(() => {
	vi.unstubAllEnvs();
	resetResolvedBinaryCache();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("grep searchV2 deterministic pagination", () => {
	// The ordered/unordered fixture is a POSIX shell script; the production ordering logic is platform-independent.
	it.skipIf(process.platform === "win32")(
		"unions three cursor pages without duplicates or missing matches",
		async () => {
			const root = mkdtempSync(join(tmpdir(), "nycode-grep-pages-"));
			tempDirs.push(root);
			const bin = join(root, "bin");
			const search = join(root, "search");
			mkdirSync(bin, { recursive: true });
			mkdirSync(search);
			writeFileSync(join(bin, "rg"), FAKE_RG);
			chmodSync(join(bin, "rg"), 0o755);
			vi.stubEnv("PATH", bin);
			vi.stubEnv("NYCODE_CODING_AGENT_DIR", join(root, "agent"));
			vi.stubEnv("FAKE_RG_STATE", join(root, "state"));
			resetResolvedBinaryCache();

			const tool = createGrepTool(search, { searchV2: true });
			const state = join(root, "state");
			for (const outputMode of [undefined, "files_with_matches", "count"] as const) {
				writeFileSync(state, "0");
				const pages: string[] = [];
				let cursor: string | undefined;
				for (let page = 0; page < 3; page++) {
					const out = text(
						await tool.execute("g", {
							pattern: "token",
							limit: 2,
							...(outputMode === undefined ? {} : { outputMode }),
							...(cursor === undefined ? {} : { cursor }),
						}),
					);
					pages.push(out);
					cursor = /cursor="([^"]+)"/.exec(out)?.[1];
				}

				const pattern = outputMode === undefined ? /token ([a-e])/g : /^([a-e])\.txt/gm;
				const seen = pages.flatMap((page) => [...page.matchAll(pattern)].map((match) => match[1]));
				expect(seen).toEqual(["a", "b", "c", "d", "e"]);
			}
		},
	);
});
