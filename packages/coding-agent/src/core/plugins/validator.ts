/**
 * Static source validator for third-party plugins (`nycode plugin validate`).
 *
 * Uses Node's built-in `stripTypeScriptTypes` (`node:module`) and
 * `@nycode/codemode/source` (`parseCodemodeSource`) — never imports `typescript`.
 * Reports registered hooks/tools/commands/calls and rejects `eval`, `new Function`,
 * dynamic `import()`, direct Node FS/process/VM imports, and obfuscated code.
 */

import * as fs from "node:fs";
// Namespace import: Bun (the standalone binary) has no `stripTypeScriptTypes`, and a named import fails at load.
import * as nodeModule from "node:module";
import * as path from "node:path";
import { parseCodemodeSource } from "@nycode/codemode/source";

export interface PluginValidationIssue {
	file: string;
	rule: string;
	message: string;
}

export interface PluginValidationReport {
	ok: boolean;
	filesScanned: number;
	hooks: string[];
	tools: string[];
	commands: string[];
	calls: string[];
	issues: PluginValidationIssue[];
}

const CODE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);

const FORBIDDEN_MODULES = [
	"node:fs",
	"node:fs/promises",
	"fs",
	"fs/promises",
	"node:child_process",
	"child_process",
	"node:vm",
	"vm",
	"node:worker_threads",
	"worker_threads",
	"node:net",
	"net",
	"node:dgram",
	"dgram",
];

const FORBIDDEN_MODULE_SET = new Set(FORBIDDEN_MODULES);

/** Remove line and block comments while preserving quoted string and template literals. */
function stripComments(code: string): string {
	let out = "";
	let i = 0;
	const n = code.length;
	const templateBraceDepths: number[] = [];

	const consumeTemplateBody = (): void => {
		while (i < n) {
			const ch = code[i];
			if (ch === "\\") {
				out += code.slice(i, i + 2);
				i += 2;
				continue;
			}
			if (ch === "`") {
				out += "`";
				i += 1;
				return;
			}
			if (ch === "$" && code[i + 1] === "{") {
				out += "${";
				i += 2;
				templateBraceDepths.push(0);
				return;
			}
			out += ch ?? "";
			i += 1;
		}
	};

	while (i < n) {
		const ch = code[i];
		const next = code[i + 1];
		if (ch === "'" || ch === '"') {
			const quote = ch;
			out += quote;
			i += 1;
			while (i < n) {
				const c = code[i];
				if (c === "\\") {
					out += code.slice(i, i + 2);
					i += 2;
					continue;
				}
				out += c ?? "";
				i += 1;
				if (c === quote || c === "\n") break;
			}
			continue;
		}
		if (ch === "`") {
			out += "`";
			i += 1;
			consumeTemplateBody();
			continue;
		}
		if (ch === "/" && next === "/") {
			i += 2;
			while (i < n && code[i] !== "\n") i += 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			out += " ";
			while (i < n && !(code[i] === "*" && code[i + 1] === "/")) {
				if (code[i] === "\n") out += "\n";
				i += 1;
			}
			if (i < n) i += 2;
			continue;
		}
		if (templateBraceDepths.length > 0) {
			if (ch === "{") {
				const top = templateBraceDepths[templateBraceDepths.length - 1];
				if (top !== undefined) templateBraceDepths[templateBraceDepths.length - 1] = top + 1;
			} else if (ch === "}") {
				const top = templateBraceDepths[templateBraceDepths.length - 1];
				if (top === 0) {
					templateBraceDepths.pop();
					out += "}";
					i += 1;
					consumeTemplateBody();
					continue;
				}
				if (top !== undefined) templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
			}
		}
		out += ch ?? "";
		i += 1;
	}
	return out;
}

function collectMatches(code: string, pattern: RegExp, target: Set<string>): void {
	for (const match of code.matchAll(pattern)) {
		if (match[1]) target.add(match[1]);
	}
}

export function validatePluginSource(source: string, fileLabel: string): Omit<PluginValidationReport, "filesScanned"> {
	const issues: PluginValidationIssue[] = [];
	const hooks = new Set<string>();
	const tools = new Set<string>();
	const commands = new Set<string>();
	const calls = new Set<string>();

	if (source.trim().length === 0) {
		return { ok: true, hooks: [], tools: [], commands: [], calls: [], issues: [] };
	}

	let stripped = source;
	const ext = path.extname(fileLabel).toLowerCase();
	if (ext === ".ts" || ext === ".mts" || ext === ".cts") {
		try {
			stripped = nodeModule.stripTypeScriptTypes(source, { mode: "strip" });
		} catch (err) {
			issues.push({
				file: fileLabel,
				rule: "syntax",
				message: `Failed to parse TypeScript syntax: ${err instanceof Error ? err.message : String(err)}`,
			});
			return { ok: false, hooks: [], tools: [], commands: [], calls: [], issues };
		}
	}

	// Validate codemode directive/source framing if present.
	try {
		parseCodemodeSource(stripped);
	} catch (err) {
		issues.push({
			file: fileLabel,
			rule: "source-format",
			message: err instanceof Error ? err.message : String(err),
		});
	}

	const clean = stripComments(stripped);

	// Inventory declared hooks, tools, commands, and mediated op calls.
	collectMatches(clean, /\.\s*on\s*\(\s*["']([^"']+)["']/g, hooks);
	collectMatches(clean, /\.\s*registerTool\s*\(\s*\{[\s\S]{0,200}?\bname\s*:\s*["']([^"']+)["']/g, tools);
	collectMatches(clean, /\.\s*registerCommand\s*\(\s*["']([^"']+)["']/g, commands);
	collectMatches(clean, /\b(?:callOp|op)\s*\(\s*["']([^"']+)["']/g, calls);
	collectMatches(clean, /\bops\s*\.\s*(fs|env|process)\s*\.\s*([A-Za-z0-9_]+)/g, calls);

	// Reject eval / new Function / indirect eval
	if (
		/\beval\s*\(/.test(clean) ||
		/\(\s*0\s*,\s*eval\s*\)/.test(clean) ||
		/\bglobalThis\s*\[\s*["']eval["']\s*\]/.test(clean)
	) {
		issues.push({ file: fileLabel, rule: "no-eval", message: "Forbidden use of eval()" });
	}
	if (/\bnew\s+Function\s*\(/.test(clean) || /(?:^|[^.\w$])Function\s*\(/.test(clean)) {
		issues.push({ file: fileLabel, rule: "no-new-function", message: "Forbidden use of Function constructor" });
	}

	// Reject dynamic import()
	if (/\bimport\s*\(/.test(clean)) {
		issues.push({ file: fileLabel, rule: "no-dynamic-import", message: "Forbidden dynamic import()" });
	}

	// Reject direct dangerous Node module imports and requires
	for (const match of clean.matchAll(/\b(?:from|import)\s*["']([^"']+)["']/g)) {
		const spec = match[1];
		if (spec && FORBIDDEN_MODULE_SET.has(spec)) {
			issues.push({
				file: fileLabel,
				rule: "forbidden-module",
				message: `Direct import of "${spec}" is forbidden in isolated plugins`,
			});
		}
	}
	for (const match of clean.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) {
		const spec = match[1];
		if (spec && FORBIDDEN_MODULE_SET.has(spec)) {
			issues.push({
				file: fileLabel,
				rule: "forbidden-module",
				message: `Direct require("${spec}") is forbidden in isolated plugins`,
			});
		}
	}
	if (/\bprocess\s*\.\s*(?:binding|dlopen|getBuiltinModule)\b/.test(clean)) {
		issues.push({
			file: fileLabel,
			rule: "forbidden-process-api",
			message: "Forbidden access to process.binding/dlopen/getBuiltinModule",
		});
	}

	// Obfuscation checks: escape storms or extreme minified single-line blobs
	const hexEscapes = (clean.match(/\\x[0-9a-fA-F]{2}/g) ?? []).length;
	const unicodeEscapes = (clean.match(/\\u[0-9a-fA-F]{4}/g) ?? []).length;
	if (hexEscapes >= 12 || unicodeEscapes >= 12) {
		issues.push({
			file: fileLabel,
			rule: "no-obfuscation",
			message: "Obfuscated escape sequence density detected",
		});
	}
	for (const line of clean.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length > 800) {
			const spaces = (trimmed.match(/\s/g) ?? []).length;
			if (spaces / trimmed.length < 0.05) {
				issues.push({
					file: fileLabel,
					rule: "no-obfuscation",
					message: `Minified or obfuscated line (${trimmed.length} chars) rejected`,
				});
				break;
			}
		}
	}

	return {
		ok: issues.length === 0,
		hooks: [...hooks].sort(),
		tools: [...tools].sort(),
		commands: [...commands].sort(),
		calls: [...calls].sort(),
		issues,
	};
}

function walkPluginFiles(rootDir: string): { files: string[]; symlinks: string[] } {
	const files: string[] = [];
	const symlinks: string[] = [];
	const stack = [rootDir];
	while (stack.length > 0) {
		const dir = stack.pop();
		if (dir === undefined) break;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (entry.name === "node_modules" || entry.name === ".git") continue;
			const full = path.join(dir, entry.name);
			if (entry.isSymbolicLink()) {
				symlinks.push(full);
				continue;
			}
			if (entry.isDirectory()) {
				stack.push(full);
			} else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
				files.push(full);
			}
		}
	}
	return { files: files.sort(), symlinks: symlinks.sort() };
}

export function validatePluginDirectory(pluginDir: string): PluginValidationReport {
	const { files, symlinks } = walkPluginFiles(pluginDir);
	const hooks = new Set<string>();
	const tools = new Set<string>();
	const commands = new Set<string>();
	const calls = new Set<string>();
	const issues: PluginValidationIssue[] = [];

	for (const sym of symlinks) {
		issues.push({
			file: path.relative(pluginDir, sym),
			rule: "no-symlinks",
			message: "Symlinks are forbidden inside plugin directories",
		});
	}

	for (const file of files) {
		const rel = path.relative(pluginDir, file);
		const source = fs.readFileSync(file, "utf-8");
		const result = validatePluginSource(source, rel);
		for (const h of result.hooks) hooks.add(h);
		for (const t of result.tools) tools.add(t);
		for (const c of result.commands) commands.add(c);
		for (const k of result.calls) calls.add(k);
		issues.push(...result.issues);
	}

	return {
		ok: issues.length === 0,
		filesScanned: files.length,
		hooks: [...hooks].sort(),
		tools: [...tools].sort(),
		commands: [...commands].sort(),
		calls: [...calls].sort(),
		issues,
	};
}
