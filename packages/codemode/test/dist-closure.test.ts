import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const WORKSPACE_DIST: Record<string, string> = {
	"@nycode/ai": "packages/ai/dist",
	"@nycode/codemode": "packages/codemode/dist",
	"@nycode/schema": "packages/schema/dist",
	"@nycode/telemetry": "packages/telemetry/dist",
};

const ESM_SPEC_RE = /(?:^|\n)\s*(?:import|export)\s+(?:[^;]*?\sfrom\s*)?["']([^"']+)["']/g;

type ClosureResult = {
	files: string[];
	builtins: Set<string>;
	bare: Set<string>;
};

function resolveEsmTarget(specifier: string, fromFile: string): string | null {
	if (specifier.startsWith(".")) {
		const candidate = resolve(dirname(fromFile), specifier);
		return existsSync(candidate) ? candidate : null;
	}
	for (const [pkg, distDir] of Object.entries(WORKSPACE_DIST)) {
		if (specifier === pkg) {
			const rootEntry = resolve(REPO_ROOT, distDir, "index.js");
			return existsSync(rootEntry) ? rootEntry : null;
		}
		if (specifier.startsWith(`${pkg}/`)) {
			const sub = specifier.slice(pkg.length + 1);
			for (const rel of [sub, `${sub}.js`, `${sub}/index.js`]) {
				const candidate = resolve(REPO_ROOT, distDir, rel);
				if (existsSync(candidate)) return candidate;
			}
		}
	}
	return null;
}

function walkDistClosure(entryRel: string): ClosureResult {
	const entry = resolve(REPO_ROOT, entryRel);
	const visited = new Set<string>();
	const builtins = new Set<string>();
	const bare = new Set<string>();
	const queue = [entry];

	for (let current = queue.pop(); current !== undefined; current = queue.pop()) {
		if (visited.has(current) || !existsSync(current)) continue;
		visited.add(current);
		const text = readFileSync(current, "utf8");
		for (const match of text.matchAll(ESM_SPEC_RE)) {
			const spec = match[1];
			if (spec === undefined) continue;
			if (spec.startsWith("node:") || spec === "cloudflare:workers") {
				builtins.add(spec);
				continue;
			}
			const resolved = resolveEsmTarget(spec, current);
			if (resolved) {
				queue.push(resolved);
			} else if (!spec.startsWith(".")) {
				bare.add(spec);
			}
		}
	}

	return {
		files: [...visited].map((fp) => relative(REPO_ROOT, fp).split(sep).join("/")).sort(),
		builtins,
		bare,
	};
}

describe("compiled dist/ ESM closure invariants", () => {
	const distBuilt = existsSync(resolve(REPO_ROOT, "packages/codemode/dist/portable.js"));

	it.skipIf(!distBuilt)("keeps @nycode/codemode/portable free of Node built-ins and wasm host", () => {
		const portable = walkDistClosure("packages/codemode/dist/portable.js");
		expect(portable.files.length).toBeGreaterThan(0);
		expect([...portable.builtins]).toEqual([]);
		expect(
			portable.files.some((f) => f.endsWith("/wasm.js") || f.endsWith("/host.js") || f.endsWith("/worker.js")),
		).toBe(false);

		// Negative control: the Node root entry must reach wasm.js/host.js with the exact same walker.
		const nodeEntry = walkDistClosure("packages/codemode/dist/index.js");
		expect(nodeEntry.files.some((f) => f.endsWith("/wasm.js") || f.endsWith("/host.js"))).toBe(true);
		expect(nodeEntry.builtins.size).toBeGreaterThan(0);
	});

	it.skipIf(!distBuilt)("keeps @nycode/schema root free of vendored format validators and Node fs", () => {
		const schemaRoot = walkDistClosure("packages/schema/dist/index.js");
		expect(schemaRoot.files.length).toBeGreaterThan(0);
		expect(schemaRoot.files.some((f) => f.includes("packages/schema/dist/formats/"))).toBe(false);
		expect(schemaRoot.builtins.has("node:fs")).toBe(false);

		// Negative control: ./formats entry must reach formats/.
		const schemaFormats = walkDistClosure("packages/schema/dist/formats/index.js");
		expect(schemaFormats.files.some((f) => f.includes("packages/schema/dist/formats/"))).toBe(true);
	});

	it.skipIf(!distBuilt)("keeps @nycode/ai/models isolated from provider SDK barrels", () => {
		const aiModels = walkDistClosure("packages/ai/dist/models/models.js");
		expect(aiModels.files.length).toBeGreaterThan(0);
		expect(aiModels.files.some((f) => f.includes("packages/ai/dist/providers/"))).toBe(false);
		expect(aiModels.files.some((f) => f.endsWith("packages/ai/dist/models.generated.js"))).toBe(false);
	});
});
