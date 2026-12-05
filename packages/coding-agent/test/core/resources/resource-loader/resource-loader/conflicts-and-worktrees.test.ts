// DefaultResourceLoader: extension conflict detection, and project context files across nested worktrees.

import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AuthStorage } from "../../../../../src/core/auth/auth-storage.ts";
import { ExtensionRunner } from "../../../../../src/core/extensions/runner.ts";
import { loadProjectContextFiles } from "../../../../../src/core/resources/resource-loader/context-files.ts";
import { DefaultResourceLoader } from "../../../../../src/core/resources/resource-loader.ts";
import { SessionManager } from "../../../../../src/core/session/session-manager.ts";
import { createModelRegistry } from "../../../../session-builders/in-memory-model-registry.ts";
import { agentDir, cwd, tempDir } from "./resource-loader-test-support.ts";

describe("DefaultResourceLoader", () => {
	describe("extension conflict detection", () => {
		it("should detect tool conflicts between extensions", async () => {
			// Create two extensions that register the same tool
			const ext1Dir = join(agentDir, "extensions", "ext1");
			const ext2Dir = join(agentDir, "extensions", "ext2");
			mkdirSync(ext1Dir, { recursive: true });
			mkdirSync(ext2Dir, { recursive: true });

			writeFileSync(
				join(ext1Dir, "index.ts"),
				`
import type { ExtensionAPI } from "@nycode/coding-agent";
import { Type } from "typebox";
export default function(nycode: ExtensionAPI) {
  nycode.registerTool({
    name: "duplicate-tool",
    description: "First",
    parameters: Type.Object({}),
    execute: async () => ({ result: "1" }),
  });
}`,
			);

			writeFileSync(
				join(ext2Dir, "index.ts"),
				`
import type { ExtensionAPI } from "@nycode/coding-agent";
import { Type } from "typebox";
export default function(nycode: ExtensionAPI) {
  nycode.registerTool({
    name: "duplicate-tool",
    description: "Second",
    parameters: Type.Object({}),
    execute: async () => ({ result: "2" }),
  });
}`,
			);

			const loader = new DefaultResourceLoader({ cwd, agentDir });
			await loader.reload();

			const { errors } = loader.getExtensions();
			expect(errors.some((e) => e.error.includes("duplicate-tool") && e.error.includes("conflicts"))).toBe(true);
		});

		it("should prefer explicit CLI extensions over discovered extensions when commands and tools conflict", async () => {
			const globalExtDir = join(agentDir, "extensions");
			mkdirSync(globalExtDir, { recursive: true });
			const explicitExtPath = join(tempDir, "explicit-extension.ts");

			writeFileSync(
				join(globalExtDir, "global.ts"),
				`
import type { ExtensionAPI } from "@nycode/coding-agent";
import { Type } from "typebox";
export default function(nycode: ExtensionAPI) {
  nycode.registerTool({
    name: "duplicate-tool",
    description: "global tool",
    parameters: Type.Object({}),
    execute: async () => ({ result: "global" }),
  });
  nycode.registerCommand("deploy", {
    description: "global command",
    handler: async () => {},
  });
}`,
			);

			writeFileSync(
				explicitExtPath,
				`
import type { ExtensionAPI } from "@nycode/coding-agent";
import { Type } from "typebox";
export default function(nycode: ExtensionAPI) {
  nycode.registerTool({
    name: "duplicate-tool",
    description: "explicit tool",
    parameters: Type.Object({}),
    execute: async () => ({ result: "explicit" }),
  });
  nycode.registerCommand("deploy", {
    description: "explicit command",
    handler: async () => {},
  });
}`,
			);

			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				additionalExtensionPaths: [explicitExtPath],
			});
			await loader.reload();

			const extensionsResult = loader.getExtensions();
			expect(extensionsResult.extensions[0]?.path).toBe(explicitExtPath);

			const sessionManager = SessionManager.inMemory();
			const authStorage = AuthStorage.create(join(tempDir, "auth-explicit.json"));
			const modelRegistry = await createModelRegistry(authStorage);
			const runner = new ExtensionRunner(
				extensionsResult.extensions,
				extensionsResult.runtime,
				cwd,
				sessionManager,
				modelRegistry,
			);

			expect(runner.getCommand("deploy:1")?.description).toBe("explicit command");
			expect(runner.getCommand("deploy:2")?.description).toBe("global command");
			expect(runner.getToolDefinition("duplicate-tool")?.description).toBe("explicit tool");
		});

		it("should leave out replaceable extensions whose names another extension registers", async () => {
			// A third-party MCP extension registering /mcp replaces the built-in one instead of both running.
			const globalExtDir = join(agentDir, "extensions");
			mkdirSync(globalExtDir, { recursive: true });
			writeFileSync(
				join(globalExtDir, "other-mcp.ts"),
				`
import type { ExtensionAPI } from "@nycode/coding-agent";
export default function(nycode: ExtensionAPI) {
  nycode.registerCommand("mcp", { description: "other mcp", handler: async () => {} });
}`,
			);

			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				extensionFactories: [
					{
						name: "mcp",
						replaceable: true,
						factory: (nycode) =>
							nycode.registerCommand("mcp", { description: "built-in mcp", handler: async () => {} }),
					},
					{
						name: "llama",
						replaceable: true,
						factory: (nycode) =>
							nycode.registerCommand("llama", { description: "built-in llama", handler: async () => {} }),
					},
				],
			});
			await loader.reload();

			const extensionsResult = loader.getExtensions();
			expect(extensionsResult.extensions.map((extension) => extension.path)).toEqual([
				join(globalExtDir, "other-mcp.ts"),
				"<inline:llama>",
			]);
			expect(extensionsResult.errors).toEqual([]);

			const runner = new ExtensionRunner(
				extensionsResult.extensions,
				extensionsResult.runtime,
				cwd,
				SessionManager.inMemory(),
				await createModelRegistry(AuthStorage.create(join(tempDir, "auth-replaceable.json"))),
			);
			expect(runner.getCommand("mcp")?.description).toBe("other mcp");
			expect(runner.getCommand("llama")?.description).toBe("built-in llama");
		});

		it("should skip built-in extensions disabled in settings", async () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: ["-builtin:mcp"] }));
			const loaded: string[] = [];
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				extensionFactories: [
					{ name: "mcp", builtin: true, factory: () => void loaded.push("mcp") },
					{ name: "llama", builtin: true, factory: () => void loaded.push("llama") },
				],
			});
			await loader.reload();

			expect(loader.getExtensions().extensions.map((extension) => extension.path)).toEqual(["builtin:llama"]);
			expect(loader.getExtensions().extensions[0].sourceInfo).toMatchObject({
				path: "builtin:llama",
				source: "builtin",
			});
			expect(loader.getExtensions().extensions[0].hidden).toBe(true);
			expect(loaded).toEqual(["llama"]);
		});

		it("should skip disabledBuiltinExtensions even when settings or -e enable them", async () => {
			mkdirSync(join(cwd, ".nycode"), { recursive: true });
			writeFileSync(join(cwd, ".nycode", "settings.json"), JSON.stringify({ extensions: ["+builtin:mcp"] }));
			const loaded: string[] = [];
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				disabledBuiltinExtensions: ["mcp"],
				additionalExtensionPaths: ["builtin:mcp"],
				extensionFactories: [
					{ name: "mcp", builtin: true, factory: () => void loaded.push("mcp") },
					{ name: "llama", builtin: true, factory: () => void loaded.push("llama") },
				],
			});
			await loader.reload({ resolveProjectTrust: async () => true });

			expect(loader.getExtensions().extensions.map((extension) => extension.path)).toEqual(["builtin:llama"]);
			expect(loader.getExtensions().errors).toEqual([]);
			expect(loaded).toEqual(["llama"]);
		});

		it("should load built-in extensions after file extensions with and without trust resolution", async () => {
			const userExtDir = join(agentDir, "extensions");
			mkdirSync(userExtDir, { recursive: true });
			writeFileSync(join(userExtDir, "user.ts"), "export default function() {}");
			mkdirSync(join(cwd, ".nycode"), { recursive: true });
			// A project override gives the built-in project scope, which must not move it ahead.
			writeFileSync(join(cwd, ".nycode", "settings.json"), JSON.stringify({ extensions: ["+builtin:mcp"] }));
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				extensionFactories: [{ name: "mcp", builtin: true, factory: () => {} }],
			});
			const expected = [join(userExtDir, "user.ts"), "builtin:mcp"];

			await loader.reload({ resolveProjectTrust: async () => true });
			expect(loader.getExtensions().extensions.map((extension) => extension.path)).toEqual(expected);
			await loader.reload();
			expect(loader.getExtensions().extensions.map((extension) => extension.path)).toEqual(expected);
		});

		it("should disable built-in extensions with noExtensions unless loaded with -e builtin:<name>", async () => {
			const loaded: string[] = [];
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				noExtensions: true,
				additionalExtensionPaths: ["builtin:mcp", "builtin:missing"],
				extensionFactories: [
					{ name: "mcp", builtin: true, factory: () => void loaded.push("mcp") },
					{ name: "llama", builtin: true, factory: () => void loaded.push("llama") },
				],
			});
			await loader.reload();

			expect(loader.getExtensions().extensions.map((extension) => extension.path)).toEqual(["builtin:mcp"]);
			expect(loader.getExtensions().errors).toEqual([
				{ path: "builtin:missing", error: "Unknown built-in extension: builtin:missing" },
			]);
			expect(loaded).toEqual(["mcp"]);
		});

		it("should apply project built-in extension overrides after trust resolves", async () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: ["-builtin:mcp"] }));
			mkdirSync(join(cwd, ".nycode"), { recursive: true });
			writeFileSync(
				join(cwd, ".nycode", "settings.json"),
				JSON.stringify({ extensions: ["+builtin:mcp", "-builtin:llama"] }),
			);
			const loaded: string[] = [];
			const loader = new DefaultResourceLoader({
				cwd,
				agentDir,
				extensionFactories: [
					{ name: "mcp", builtin: true, factory: () => void loaded.push("mcp") },
					{ name: "plain", factory: () => void loaded.push("plain") },
					{ name: "llama", builtin: true, factory: () => void loaded.push("llama") },
				],
			});
			await loader.reload({
				resolveProjectTrust: async ({ extensionsResult }) => {
					// Built-in extensions wait until project settings are known.
					expect(extensionsResult.extensions.map((extension) => extension.path)).toEqual(["<inline:plain>"]);
					return true;
				},
			});

			expect(loader.getExtensions().extensions.map((extension) => extension.path)).toEqual([
				"builtin:mcp",
				"<inline:plain>",
			]);
			expect(loaded).toEqual(["plain", "mcp"]);
		});
	});
});

describe("DefaultResourceLoader", () => {
	describe("loadProjectContextFiles - nested worktree dedup", () => {
		// Builds a linked-worktree skeleton (no git binary needed): the main repo's
		// `.git/worktrees/<name>/` holds `HEAD` plus a `commondir` pointing back at the
		// main `.git`, and the worktree's working tree carries a `.git` *file* whose
		// `gitdir:` resolves to it.
		const linkWorktree = (mainDir: string, worktreeDir: string, name: string) => {
			const gitDir = join(mainDir, ".git", "worktrees", name);
			mkdirSync(gitDir, { recursive: true });
			// The main repo's own `.git` is a real git dir with a HEAD, as git writes it.
			writeFileSync(join(mainDir, ".git", "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/feat\n");
			// commondir is relative to the worktree gitdir and points at the main .git.
			writeFileSync(join(gitDir, "commondir"), "../..");
			writeFileSync(join(worktreeDir, ".git"), `gitdir: ${gitDir}\n`);
		};

		// Main repo at <tempDir>/outer/main with a linked worktree at main/worktrees/feat.
		// Each case writes only the AGENTS.md files it needs.
		const setupNestedWorktree = () => {
			const outer = join(tempDir, "outer");
			const main = join(outer, "main");
			const worktree = join(main, "worktrees", "feat");
			const worktreeSrc = join(worktree, "src");
			mkdirSync(worktreeSrc, { recursive: true });
			linkWorktree(main, worktree, "feat");
			return { outer, main, worktree, worktreeSrc };
		};

		it("should skip the main repo's duplicate when the worktree root has its own context", () => {
			const { main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["worktree instructions"]);
		});

		// https://github.com/earendil-works/pi/issues/10681
		it("should load the worktree's context once when it symlinks to the main repo's file", () => {
			const { main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");
			symlinkSync(join(main, "AGENTS.md"), join(worktree, "AGENTS.md"));

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.path)).toEqual([join(worktree, "AGENTS.md")]);
		});

		it("should skip the main repo's duplicate when the main repo's file is a symlink", () => {
			const { outer, main, worktree, worktreeSrc } = setupNestedWorktree();
			const shared = join(outer, "shared-agents.md");
			writeFileSync(shared, "shared instructions");
			symlinkSync(shared, join(main, "AGENTS.md"));
			symlinkSync(shared, join(worktree, "AGENTS.md"));

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.path)).toEqual([join(worktree, "AGENTS.md")]);
		});

		it("should still inherit the main repo's context when the worktree root has none", () => {
			const { main, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["main repo instructions"]);
		});

		it("should only skip the same filename, not a differently named context file", () => {
			// The repo tracks CLAUDE.md; the worktree adds an AGENTS.md, which
			// loadContextFileFromDir prefers. The main repo's CLAUDE.md is nobody's
			// duplicate, so dropping it would lose its content entirely.
			const { main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(main, "CLAUDE.md"), "main repo instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["main repo instructions", "worktree instructions"]);
		});

		it("should NOT skip the container's context in a bare layout (proj/.bare + proj/main)", () => {
			// `git clone --bare proj/.bare` + `git worktree add ../main` makes commondir
			// `../..`, so dirname(commonGitDir) is `proj` - a plain directory that tracks
			// nothing. Its AGENTS.md is not a duplicate of the worktree's. Layout below
			// matches what real git writes for this setup.
			const proj = join(tempDir, "proj");
			const bare = join(proj, ".bare");
			const worktree = join(proj, "main");
			const worktreeGitDir = join(bare, "worktrees", "main");
			mkdirSync(worktreeGitDir, { recursive: true });
			mkdirSync(worktree, { recursive: true });
			writeFileSync(join(bare, "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(worktreeGitDir, "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(worktreeGitDir, "commondir"), "../..");
			writeFileSync(join(worktree, ".git"), `gitdir: ${worktreeGitDir}\n`);
			writeFileSync(join(proj, "AGENTS.md"), "container instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktree, agentDir });

			expect(files.map((f) => f.content)).toEqual(["container instructions", "worktree instructions"]);
		});

		it("should keep loading ancestors above the main repo", () => {
			const { outer, main, worktree, worktreeSrc } = setupNestedWorktree();
			writeFileSync(join(outer, "AGENTS.md"), "outer instructions");
			writeFileSync(join(main, "AGENTS.md"), "main repo instructions");
			writeFileSync(join(worktree, "AGENTS.md"), "worktree instructions");

			const files = loadProjectContextFiles({ cwd: worktreeSrc, agentDir });

			// Only the main repo root's duplicate is dropped; the unrelated dir above it stays.
			expect(files.map((f) => f.content)).toEqual(["outer instructions", "worktree instructions"]);
		});

		it("should NOT skip anything for a sibling worktree (main repo is not an ancestor)", () => {
			// git worktree add ../feat puts the worktree beside the main repo, so no
			// duplicate is ever encountered and ancestors above it are unrelated.
			const outer = join(tempDir, "outer");
			const main = join(outer, "main");
			const sib = join(outer, "sib-feat");
			const sibSrc = join(sib, "src");
			mkdirSync(sibSrc, { recursive: true });
			mkdirSync(main, { recursive: true });
			writeFileSync(join(outer, "AGENTS.md"), "outer instructions");
			writeFileSync(join(sib, "AGENTS.md"), "sibling worktree instructions");
			linkWorktree(main, sib, "sib");

			const files = loadProjectContextFiles({ cwd: sibSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["outer instructions", "sibling worktree instructions"]);
		});

		it("should NOT skip the superproject's context from inside a submodule", () => {
			// A submodule's `.git` file is also `gitdir:`-style, but its gitdir has no
			// commondir, so it resolves under `.git/modules` - never an ancestor of cwd.
			const sup = join(tempDir, "super");
			const sub = join(sup, "vendor", "lib");
			const subSrc = join(sub, "src");
			mkdirSync(subSrc, { recursive: true });
			writeFileSync(join(sup, "AGENTS.md"), "superproject instructions");
			writeFileSync(join(sub, "AGENTS.md"), "submodule instructions");
			const subGitDir = join(sup, ".git", "modules", "vendor", "lib");
			mkdirSync(subGitDir, { recursive: true });
			writeFileSync(join(subGitDir, "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(sub, ".git"), `gitdir: ${subGitDir}\n`);

			const files = loadProjectContextFiles({ cwd: subSrc, agentDir });

			expect(files.map((f) => f.content)).toEqual(["superproject instructions", "submodule instructions"]);
		});

		it("should keep climbing past an ordinary repo root", () => {
			const outer = join(tempDir, "outer");
			const repo = join(outer, "repo");
			const leaf = join(repo, "src");
			mkdirSync(leaf, { recursive: true });
			mkdirSync(join(repo, ".git"), { recursive: true });
			writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
			writeFileSync(join(outer, "AGENTS.md"), "outer instructions");
			writeFileSync(join(repo, "AGENTS.md"), "repo instructions");
			writeFileSync(join(leaf, "AGENTS.md"), "leaf instructions");

			const files = loadProjectContextFiles({ cwd: leaf, agentDir });

			expect(files.map((f) => f.content)).toEqual(["outer instructions", "repo instructions", "leaf instructions"]);
		});

		it("should climb normally when the gitdir: target does not exist", () => {
			const repo = join(tempDir, "corrupt");
			const src = join(repo, "src");
			mkdirSync(src, { recursive: true });
			writeFileSync(join(repo, ".git"), "gitdir: /nonexistent/path/worktrees/feat\n");
			writeFileSync(join(repo, "AGENTS.md"), "repo instructions");
			writeFileSync(join(src, "AGENTS.md"), "src instructions");

			const files = loadProjectContextFiles({ cwd: src, agentDir });

			expect(files.map((f) => f.content)).toEqual(["repo instructions", "src instructions"]);
		});
	});
});
