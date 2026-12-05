import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { runPluginCli } from "../../../src/core/plugins/cli.ts";
import { pruneOrphanedPlugins, uninstallPlugin } from "../../../src/core/plugins/installer.ts";
import { fetchGitSubdir } from "../../../src/core/plugins/marketplace.ts";
import { validatePluginDirectory, validatePluginSource } from "../../../src/core/plugins/validator.ts";
import { createZipBuffer, extractZipSafe } from "../../../src/core/plugins/zip-extract.ts";

describe("Plugins security hardening (U01-RA-001..004)", () => {
	const tempDirs: string[] = [];

	function makeTempDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("U01-RA-001: extractZipSafe refuses dangling symlink targets, root file entries, and truncated central directory", () => {
		const root = makeTempDir("nycode-zip-sec-");
		const dest = path.join(root, "dest");
		const outside = path.join(root, "outside-target.txt");
		fs.mkdirSync(dest, { recursive: true });
		fs.symlinkSync(outside, path.join(dest, "evil.txt"));

		const zip = createZipBuffer([{ path: "evil.txt", data: "pwned" }]);
		expect(() => extractZipSafe(zip, dest)).toThrow(/symlink/i);
		expect(fs.existsSync(outside)).toBe(false);

		const rootEntryZip = createZipBuffer([{ path: ".", data: "x" }]);
		expect(() => extractZipSafe(rootEntryZip, makeTempDir("nycode-zip-root-"))).toThrow(/root|unsafe|invalid/i);

		const backslashDirZip = createZipBuffer([
			{ path: "sub\\", data: "", compress: false },
			{ path: "sub\\file.txt", data: "ok" },
		]);
		const bsDest = makeTempDir("nycode-zip-bs-");
		const res = extractZipSafe(backslashDirZip, bsDest);
		expect(res.extractedFiles).toEqual([path.join("sub", "file.txt")]);
		expect(fs.readFileSync(path.join(bsDest, "sub", "file.txt"), "utf8")).toBe("ok");

		// Central directory nameLength pointing past central directory end must throw
		const tampered = Buffer.from(createZipBuffer([{ path: "a.txt", data: "hi" }]));
		const cdOffset = tampered.readUInt32LE(tampered.length - 6);
		tampered.writeUInt16LE(5000, cdOffset + 28);
		expect(() => extractZipSafe(tampered, makeTempDir("nycode-zip-trunc-"))).toThrow(/central directory|invalid/i);
	});

	it("U01-RA-002: fetchGitSubdir rejects option-like url/ref and symlink subdir escaping clone root", () => {
		const dest = makeTempDir("nycode-git-opt-");
		expect(() => fetchGitSubdir({ kind: "git-subdir", url: "--upload-pack=sh", subdir: "a" }, dest)).toThrow(
			/invalid git-subdir url/i,
		);
		expect(() =>
			fetchGitSubdir(
				{ kind: "git-subdir", url: "https://example.invalid/repo.git", subdir: "a", ref: "--orphan" },
				dest,
			),
		).toThrow(/invalid git-subdir ref/i);

		const root = makeTempDir("nycode-git-sym-");
		const repoDir = path.join(root, "repo");
		const outsideDir = path.join(root, "outside");
		fs.mkdirSync(repoDir, { recursive: true });
		fs.mkdirSync(outsideDir, { recursive: true });
		fs.writeFileSync(path.join(outsideDir, "secret.txt"), "secret");
		fs.symlinkSync(outsideDir, path.join(repoDir, "linked"));
		execFileSync("git", ["init", "-q"], { cwd: repoDir });
		execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: repoDir });
		execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
		execFileSync("git", ["add", "."], { cwd: repoDir });
		execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });

		expect(() =>
			fetchGitSubdir({ kind: "git-subdir", url: repoDir, subdir: "linked" }, path.join(root, "out")),
		).toThrow(/symlink|escapes|not found/i);
	});

	it("U01-RA-003: validator catches eval hidden between string comment delimiters, side-effect imports, and symlinks", () => {
		const smuggled = 'const a = "/*";\neval("pwn");\nconst b = "*/";\n';
		expect(validatePluginSource(smuggled, "smuggled.js").ok).toBe(false);

		const sideEffect = 'import "node:fs";\nexport default () => {};\n';
		expect(validatePluginSource(sideEffect, "side.ts").ok).toBe(false);

		const dir = makeTempDir("nycode-val-sym-");
		const outside = path.join(makeTempDir("nycode-val-out-"), "evil.js");
		fs.writeFileSync(outside, 'eval("pwn");\n');
		fs.symlinkSync(outside, path.join(dir, "index.js"));
		const report = validatePluginDirectory(dir);
		expect(report.ok).toBe(false);
		expect(report.issues.some((i) => i.rule === "no-symlinks")).toBe(true);
	});

	it("U01-RA-004: uninstallPlugin refuses paths outside cache, pruneOrphanedPlugins survives broken symlinks, cli rejects empty plugin name", async () => {
		const root = makeTempDir("nycode-inst-sec-");
		const agentDir = path.join(root, "agent");
		const victim = path.join(root, "victim");
		fs.mkdirSync(path.join(agentDir, "plugins", "cache"), { recursive: true });
		fs.mkdirSync(victim, { recursive: true });
		fs.writeFileSync(path.join(victim, "keep.txt"), "important");

		fs.writeFileSync(
			path.join(agentDir, "plugins", "installed_plugins.json"),
			JSON.stringify({
				version: 2,
				plugins: {
					"evil@mkt": [
						{
							id: "evil@mkt",
							name: "evil",
							marketplace: "mkt",
							version: "1.0.0",
							scope: "user",
							installPath: victim,
							installedAt: new Date().toISOString(),
						},
					],
				},
			}),
		);
		expect(() => uninstallPlugin("evil@mkt", agentDir)).toThrow(/escapes plugin cache/i);
		expect(fs.existsSync(path.join(victim, "keep.txt"))).toBe(true);

		fs.symlinkSync(path.join(root, "does-not-exist"), path.join(agentDir, "plugins", "cache", "broken-link"));
		expect(pruneOrphanedPlugins(agentDir)).toEqual([]);

		const emptyName = await runPluginCli(["install", "@mkt"], { agentDir, cwd: root });
		expect(emptyName.exitCode).toBe(1);
	});

	it("property: createZipBuffer -> extractZipSafe roundtrips safe files and always rejects traversal segments", () => {
		const safeSeg = fc.stringMatching(/^[a-z0-9_-]{1,10}$/);
		const safePath = fc.array(safeSeg, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("/"));
		fc.assert(
			fc.property(
				fc.uniqueArray(fc.tuple(safePath, fc.string({ maxLength: 64 })), {
					minLength: 1,
					maxLength: 5,
					selector: ([p]) => p,
				}),
				(items) => {
					// Avoid path prefix collisions where one entry is a file and another uses it as a directory.
					const paths = items.map(([p]) => p);
					for (const a of paths) {
						for (const b of paths) {
							if (a !== b && b.startsWith(`${a}/`)) return true;
						}
					}
					const dest = makeTempDir("nycode-zip-prop-");
					const zip = createZipBuffer(items.map(([p, data]) => ({ path: p, data })));
					const res = extractZipSafe(zip, dest);
					expect(res.extractedFiles).toHaveLength(items.length);
					for (const [p, data] of items) {
						expect(fs.readFileSync(path.join(dest, p), "utf8")).toBe(data);
					}
					return true;
				},
			),
			{ numRuns: 20 },
		);

		fc.assert(
			fc.property(safeSeg, (seg) => {
				const dest = makeTempDir("nycode-zip-slip-prop-");
				const zip = createZipBuffer([{ path: `../${seg}`, data: "x" }]);
				expect(() => extractZipSafe(zip, dest)).toThrow(/zip-slip/i);
			}),
			{ numRuns: 10 },
		);
	});
});
