#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";
import { SyntaxKind } from "typescript/unstable/ast";
import {
	isAsExpression,
	isBinaryExpression,
	isCallExpression,
	isExportDeclaration,
	isIdentifier,
	isImportDeclaration,
	isNamedExports,
	isNamedImports,
	isNamespaceImport,
	isNonNullExpression,
	isNoSubstitutionTemplateLiteral,
	isObjectBindingPattern,
	isParenthesizedExpression,
	isPropertyAccessExpression,
	isSatisfiesExpression,
	isStringLiteral,
	isVariableDeclaration,
} from "typescript/unstable/ast/is";
import { API } from "typescript/unstable/sync";
import { getPublicWorkspacePackages } from "../release/release-packages.mjs";

// Packages without tsconfig.build.json are checked against a synthetic config.
const fallbackConfigName = "tsconfig.runtime-deps-fallback.json";
const fallbackConfig = JSON.stringify({ include: ["src/**/*"] });
const failures = [];

function unwrapExpression(node) {
	let current = node;
	while (
		current &&
		(isParenthesizedExpression(current) ||
			isAsExpression(current) ||
			isSatisfiesExpression(current) ||
			isNonNullExpression(current))
	) {
		current = current.expression;
	}
	return current;
}

function checkSource(source, manifest) {
	const file = source.fileName;
	const declared = new Set([
		manifest.name,
		...Object.keys(manifest.dependencies ?? {}),
		...Object.keys(manifest.optionalDependencies ?? {}),
		...Object.keys(manifest.peerDependencies ?? {}),
	]);
	const moduleNamespaces = new Set();
	const createRequireFns = new Set();
	const requireFns = new Set(["require"]);

	function isCreateRequireCallee(node) {
		const expr = unwrapExpression(node);
		if (!expr) return false;
		if (isIdentifier(expr)) return createRequireFns.has(expr.text);
		if (isPropertyAccessExpression(expr) && expr.name.text === "createRequire") {
			const target = unwrapExpression(expr.expression);
			return Boolean(target && isIdentifier(target) && moduleNamespaces.has(target.text));
		}
		return false;
	}

	function isRequireExpr(node) {
		const expr = unwrapExpression(node);
		if (!expr) return false;
		if (isIdentifier(expr)) return requireFns.has(expr.text);
		return isCallExpression(expr) && isCreateRequireCallee(expr.expression);
	}

	function recordModuleImport(node) {
		const clause = node.importClause;
		if (!clause || clause.phaseModifier === SyntaxKind.TypeKeyword) return;
		if (!isStringLiteral(node.moduleSpecifier)) return;
		if (node.moduleSpecifier.text !== "node:module" && node.moduleSpecifier.text !== "module") return;
		if (clause.name) moduleNamespaces.add(clause.name.text);
		const bindings = clause.namedBindings;
		if (!bindings) return;
		if (isNamespaceImport(bindings)) {
			moduleNamespaces.add(bindings.name.text);
		} else if (isNamedImports(bindings)) {
			for (const element of bindings.elements) {
				if (element.isTypeOnly) continue;
				const imported = element.propertyName ?? element.name;
				if (imported.text === "createRequire") createRequireFns.add(element.name.text);
			}
		}
	}

	function collectBindings(node) {
		if (isImportDeclaration(node)) {
			recordModuleImport(node);
		} else if (isVariableDeclaration(node) && node.initializer) {
			if (isIdentifier(node.name)) {
				if (isCreateRequireCallee(node.initializer)) createRequireFns.add(node.name.text);
				else if (isRequireExpr(node.initializer)) requireFns.add(node.name.text);
			} else if (isObjectBindingPattern(node.name)) {
				const init = unwrapExpression(node.initializer);
				if (init && isIdentifier(init) && moduleNamespaces.has(init.text)) {
					for (const element of node.name.elements) {
						const prop = element.propertyName ?? element.name;
						if (isIdentifier(prop) && prop.text === "createRequire" && isIdentifier(element.name)) {
							createRequireFns.add(element.name.text);
						}
					}
				}
			}
		} else if (
			isBinaryExpression(node) &&
			node.operatorToken.kind === SyntaxKind.EqualsToken &&
			isIdentifier(node.left)
		) {
			if (isCreateRequireCallee(node.right)) createRequireFns.add(node.left.text);
			else if (isRequireExpr(node.right)) requireFns.add(node.left.text);
		}
		node.forEachChild(collectBindings);
	}

	function checkSpecifier(node) {
		if (!node || !(isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node))) return;
		const specifier = node.text;
		// `cloudflare:` modules are built into the Workers runtime, like `node:` modules are into Node.
		if (
			specifier.startsWith(".") ||
			specifier.startsWith("/") ||
			specifier.startsWith("cloudflare:") ||
			isBuiltin(specifier)
		) {
			return;
		}
		const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
		if (declared.has(name)) return;
		const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
		failures.push(`${file}:${line + 1}: ${specifier} is not declared in ${manifest.name}'s runtime dependencies`);
	}

	function visit(node) {
		if (isImportDeclaration(node)) {
			const clause = node.importClause;
			const bindings = clause?.namedBindings;
			if (
				!clause ||
				(clause.phaseModifier !== SyntaxKind.TypeKeyword &&
					(clause.name ||
						!bindings ||
						!isNamedImports(bindings) ||
						bindings.elements.length === 0 ||
						bindings.elements.some((element) => !element.isTypeOnly)))
			) {
				checkSpecifier(node.moduleSpecifier);
			}
		} else if (isExportDeclaration(node) && !node.isTypeOnly) {
			const clause = node.exportClause;
			if (
				!clause ||
				!isNamedExports(clause) ||
				clause.elements.length === 0 ||
				clause.elements.some((element) => !element.isTypeOnly)
			) {
				checkSpecifier(node.moduleSpecifier);
			}
		} else if (isCallExpression(node)) {
			const callee = unwrapExpression(node.expression);
			if (
				callee &&
				(callee.kind === SyntaxKind.ImportKeyword ||
					isRequireExpr(callee) ||
					(isPropertyAccessExpression(callee) &&
						callee.name.text === "resolve" &&
						isRequireExpr(callee.expression)))
			) {
				checkSpecifier(node.arguments[0]);
			}
		}
		node.forEachChild(visit);
	}
	collectBindings(source);
	visit(source);
}

const packages = getPublicWorkspacePackages()
	.map(({ directory }) => ({ directory, sourceDirectory: resolve(directory, "src") }))
	.filter(({ sourceDirectory }) => existsSync(sourceDirectory))
	.map(({ directory, sourceDirectory }) => {
		const configPath = resolve(directory, "tsconfig.build.json");
		return {
			sourceDirectory,
			manifest: JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
			configPath: existsSync(configPath) ? configPath : resolve(directory, fallbackConfigName),
		};
	});

const fallbackConfigs = new Set(
	packages.map(({ configPath }) => configPath).filter((path) => path.endsWith(fallbackConfigName)),
);
const api = new API({
	cwd: process.cwd(),
	fs: {
		fileExists: (fileName) => (fallbackConfigs.has(resolve(fileName)) ? true : undefined),
		readFile: (fileName) => (fallbackConfigs.has(resolve(fileName)) ? fallbackConfig : undefined),
	},
});
try {
	const snapshot = api.updateSnapshot({ openProjects: packages.map(({ configPath }) => configPath) });
	for (const { sourceDirectory, manifest, configPath } of packages) {
		const project = snapshot.getProject(configPath);
		const diagnostics = project.program.getConfigFileParsingDiagnostics();
		if (diagnostics.length > 0) throw new Error(diagnostics.map((diagnostic) => diagnostic.text).join("\n"));
		const roots = new Set(project.rootFiles.map((file) => resolve(file)));
		for (const fileName of project.program.getSourceFileNames()) {
			if (fileName.endsWith(".d.ts") || fileName.endsWith(".json")) continue;
			const path = relative(sourceDirectory, resolve(fileName));
			if (path.startsWith("..") || isAbsolute(path)) continue;
			// TypeScript's exclude only filters roots: imports can pull excluded files
			// back into the build. Reject that too, including type-only imports.
			if (!roots.has(resolve(fileName))) {
				failures.push(`${fileName} is excluded from ${manifest.name}'s build but imported by it`);
			}
			checkSource(project.program.getSourceFile(fileName), manifest);
		}
	}
} finally {
	api.close();
}

if (failures.length > 0) {
	console.error("Undeclared runtime imports in public packages:");
	for (const failure of failures) console.error(`  ${failure}`);
	process.exit(1);
}
console.log("Public package runtime imports have declared dependencies.");
