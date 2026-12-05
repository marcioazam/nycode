import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isCatchClause } from "typescript/unstable/ast/is";
import { API } from "typescript/unstable/sync";

const IGNORED_DIRS = new Set([".git", "coverage", "dist", "import", "node_modules", "vendor"]);

function collectPackageSourceFiles(rootDir) {
	const packagesDir = join(rootDir, "packages");
	if (!existsSync(packagesDir)) return [];
	const found = [];

	function walk(dir) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (!IGNORED_DIRS.has(entry.name)) walk(join(dir, entry.name));
				continue;
			}
			if (!entry.isFile()) continue;
			if ((entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) && !entry.name.endsWith(".d.ts")) {
				found.push(join(dir, entry.name));
			}
		}
	}

	for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
		if (!pkg.isDirectory()) continue;
		const srcDir = join(packagesDir, pkg.name, "src");
		if (existsSync(srcDir)) walk(srcDir);
	}
	return found.sort();
}

export function findUncommentedEmptyCatches(rootDir = ".") {
	const resolvedRoot = resolve(rootDir);
	const files = collectPackageSourceFiles(resolvedRoot);
	if (files.length === 0) return [];

	const configPath = resolve(resolvedRoot, "tsconfig.check-empty-catch.json");
	const config = JSON.stringify({
		compilerOptions: { noResolve: true, noLib: true, types: [] },
		files: files.map((f) => resolve(f)),
	});
	const api = new API({
		cwd: resolvedRoot,
		fs: {
			fileExists: (fileName) => (resolve(fileName) === configPath ? true : undefined),
			readFile: (fileName) => (resolve(fileName) === configPath ? config : undefined),
		},
	});

	const violations = [];
	try {
		const program = api.updateSnapshot({ openProjects: [configPath] }).getProject(configPath).program;
		for (const file of files) {
			const sourceFile = program.getSourceFile(resolve(file));
			if (!sourceFile) continue;
			const relPath = relative(resolvedRoot, file).replaceAll("\\", "/");

			function visit(node) {
				if (isCatchClause(node) && node.block.statements.length === 0) {
					const blockStart = node.block.getStart(sourceFile);
					const innerText = sourceFile.text.slice(blockStart + 1, Math.max(blockStart + 1, node.block.end - 1));
					if (!innerText.includes("//") && !innerText.includes("/*")) {
						const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
						violations.push({ file: relPath, line: line + 1, column: character + 1 });
					}
				}
				node.forEachChild(visit);
			}

			visit(sourceFile);
		}
	} finally {
		api.close();
	}
	return violations;
}

export function checkEmptyCatches({
	rootDir = ".",
	baselinePath = resolve(rootDir, "scripts/checks/check-empty-catch.baseline.json"),
	writeBaseline = false,
} = {}) {
	const violations = findUncommentedEmptyCatches(rootDir);
	const countsByFile = new Map();
	for (const v of violations) {
		countsByFile.set(v.file, (countsByFile.get(v.file) ?? 0) + 1);
	}

	if (writeBaseline) {
		const sorted = Object.fromEntries([...countsByFile.entries()].sort(([a], [b]) => a.localeCompare(b)));
		writeFileSync(baselinePath, `${JSON.stringify(sorted, null, "\t")}\n`, "utf-8");
		return { ok: true, regressions: [], total: violations.length };
	}

	const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf-8")) : {};
	const regressions = [];
	for (const [file, count] of countsByFile.entries()) {
		const allowed = baseline[file] ?? 0;
		if (count > allowed) {
			const locs = violations.filter((v) => v.file === file);
			for (const loc of locs) {
				regressions.push(`${loc.file}:${loc.line}:${loc.column} (count ${count} > baseline ${allowed})`);
			}
		}
	}
	return { ok: regressions.length === 0, regressions, total: violations.length };
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? "")).href) {
	const writeBaseline = process.argv.includes("--write-baseline");
	const result = checkEmptyCatches({ writeBaseline });
	if (!result.ok) {
		console.error(
			"Uncommented empty catch blocks are not allowed in packages/*/src (explain why the error is ignored with a comment inside the catch block):",
		);
		for (const item of result.regressions) console.error(`  ${item}`);
		process.exit(1);
	}
}
