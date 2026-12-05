import * as fs from "node:fs";
import * as path from "node:path";
import { readNycodeManifest } from "../../resources/nycode-manifest.ts";

function isExtensionFile(name: string): boolean {
	return name.endsWith(".ts") || name.endsWith(".js");
}

/**
 * Resolve extension entry points from a directory.
 *
 * Checks for:
 * 1. package.json with "nycode.extensions" field -> returns declared paths
 * 2. index.ts or index.js -> returns the index file
 *
 * Returns resolved paths or null if no entry points found.
 */
export function resolveExtensionEntries(dir: string): string[] | null {
	// Check for package.json with "nycode" field first
	const packageJsonPath = path.join(dir, "package.json");
	if (fs.existsSync(packageJsonPath)) {
		const manifest = readNycodeManifest(packageJsonPath);
		if (manifest?.extensions?.length) {
			const entries: string[] = [];
			for (const extPath of manifest.extensions) {
				const resolvedExtPath = path.resolve(dir, extPath);
				if (fs.existsSync(resolvedExtPath)) {
					entries.push(resolvedExtPath);
				}
			}
			if (entries.length > 0) {
				return entries;
			}
		}
	}

	// Check for index.ts or index.js
	const indexTs = path.join(dir, "index.ts");
	const indexJs = path.join(dir, "index.js");
	if (fs.existsSync(indexTs)) {
		return [indexTs];
	}
	if (fs.existsSync(indexJs)) {
		return [indexJs];
	}

	return null;
}

/**
 * Discover extensions in a directory.
 *
 * Discovery rules:
 * 1. Direct files: `extensions/*.ts` or `*.js` → load
 * 2. Subdirectory with index: `extensions/* /index.ts` or `index.js` → load
 * 3. Subdirectory with package.json: `extensions/* /package.json` with "nycode" field → load what it declares
 *
 * No recursion beyond one level. Complex packages must use package.json manifest.
 */
export function discoverExtensionsInDir(dir: string, warnings: Array<{ path: string; warning: string }>): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch (error) {
		// An unreadable directory hides every extension in it; say so instead of loading none silently.
		warnings.push({
			path: dir,
			warning: `Could not read extensions directory: ${error instanceof Error ? error.message : String(error)}`,
		});
		return [];
	}

	const discovered: string[] = [];
	for (const entry of entries) {
		const entryPath = path.join(dir, entry.name);

		// 1. Direct files: *.ts or *.js
		if ((entry.isFile() || entry.isSymbolicLink()) && isExtensionFile(entry.name)) {
			discovered.push(entryPath);
			continue;
		}

		// 2 & 3. Subdirectories
		if (entry.isDirectory() || entry.isSymbolicLink()) {
			const entryExtensions = resolveExtensionEntries(entryPath);
			if (entryExtensions) {
				discovered.push(...entryExtensions);
			}
		}
	}

	return discovered;
}
