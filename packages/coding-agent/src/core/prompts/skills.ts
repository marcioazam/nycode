import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "fs";
import ignore from "ignore";
import { basename, dirname, join, relative, resolve } from "path";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { isPathWithin, resolvePath } from "../../fs/paths.ts";
import { parseFrontmatter } from "../../text/frontmatter.ts";
import { addIgnoreRules, type IgnoreMatcher, toPosixPath } from "../resources/discovery/ignore-rules.ts";
import type { ResourceDiagnostic } from "../resources/resource-diagnostics.ts";
import { createSyntheticSourceInfo, getResourcePathKey, type SourceInfo } from "../resources/source-info.ts";

/** Max name length per spec */
const MAX_NAME_LENGTH = 64;

/** Max description length per spec */
const MAX_DESCRIPTION_LENGTH = 1024;

/** Max optional compatibility field length per Agent Skills spec */
const MAX_COMPATIBILITY_LENGTH = 500;

/** Zero-width and bidi control characters stripped from skill metadata. */
const BIDI_OR_ZW_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const MAX_SKILL_SCAN_DEPTH = 8;
const SKIPPED_SKILL_DIRS = new Set(["node_modules", "dist", "build", ".venv", "__pycache__", "target"]);

export interface SkillFrontmatter {
	name?: string;
	description?: string;
	"disable-model-invocation"?: boolean | string | number;
	"user-invocable"?: boolean | string | number;
	when_to_use?: string;
	"argument-hint"?: string | string[];
	"allowed-tools"?: string | string[];
	"disallowed-tools"?: string | string[];
	model?: string | number;
	effort?: string;
	context?: string;
	agent?: string;
	paths?: string | string[];
	license?: string;
	compatibility?: string;
	metadata?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface Skill {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	sourceInfo: SourceInfo;
	disableModelInvocation: boolean;
	userInvocable?: boolean;
	whenToUse?: string;
	argumentHint?: string;
	allowedTools?: string[];
	disallowedTools?: string[];
	model?: string;
	effort?: string;
	context?: "inline" | "fork";
	agent?: string;
	paths?: string[];
}

export type SkillOverrideMode = "on" | "name-only" | "user-invocable-only" | "off";

export interface FormatSkillsOptions {
	fileReadTool?: "read" | "bash" | "indirect" | "skill";
	contextWindowTokens?: number;
	budgetFraction?: number;
	/** Explicit total character budget for the rendered skills block (WP-05). */
	budgetChars?: number;
	maxDescChars?: number;
	/** Alias for `maxDescChars` (WP-05). */
	maxDescriptionChars?: number;
	skillOverrides?: Record<string, SkillOverrideMode | string>;
	useSkillTool?: boolean;
	activatedPathsSkills?: ReadonlySet<string>;
}

export interface LoadSkillsResult {
	skills: Skill[];
	diagnostics: ResourceDiagnostic[];
}

/**
 * Validate skill name per Agent Skills spec (Unicode lowercase alphanumeric + hyphens, NFKC).
 * Returns array of validation error messages (empty if valid).
 */
function validateName(name: string): string[] {
	const errors: string[] = [];
	const normalized = name.normalize("NFKC");

	if ([...normalized].length > MAX_NAME_LENGTH) {
		errors.push(`name exceeds ${MAX_NAME_LENGTH} characters (${[...normalized].length})`);
	}

	if (normalized.length === 0 || normalized !== normalized.toLowerCase() || !/^[\p{L}\p{N}-]+$/u.test(normalized)) {
		errors.push(`name contains invalid characters (must be lowercase alphanumeric and hyphens only)`);
	}

	if (normalized.startsWith("-") || normalized.endsWith("-")) {
		errors.push(`name must not start or end with a hyphen`);
	}

	if (normalized.includes("--")) {
		errors.push(`name must not contain consecutive hyphens`);
	}

	return errors;
}

/**
 * Validate description per Agent Skills spec.
 */
function validateDescription(description: unknown): string[] {
	const errors: string[] = [];

	if (typeof description !== "string" || description.trim() === "") {
		errors.push("description is required");
	} else if (description.length > MAX_DESCRIPTION_LENGTH) {
		errors.push(`description exceeds ${MAX_DESCRIPTION_LENGTH} characters (${description.length})`);
	}

	return errors;
}

/** Validate optional Agent Skills spec metadata fields (warnings only, lenient loading). */
function validateOptionalFrontmatter(frontmatter: SkillFrontmatter): string[] {
	const errors: string[] = [];
	if (frontmatter.compatibility !== undefined) {
		if (typeof frontmatter.compatibility !== "string" || frontmatter.compatibility.trim() === "") {
			errors.push("compatibility must be a non-empty string");
		} else if (frontmatter.compatibility.length > MAX_COMPATIBILITY_LENGTH) {
			errors.push(
				`compatibility exceeds ${MAX_COMPATIBILITY_LENGTH} characters (${frontmatter.compatibility.length})`,
			);
		}
	}
	if (frontmatter.license !== undefined && typeof frontmatter.license !== "string") {
		errors.push("license must be a string");
	}
	if (frontmatter.metadata !== undefined) {
		const meta = frontmatter.metadata;
		if (typeof meta !== "object" || meta === null || Array.isArray(meta)) {
			errors.push("metadata must be a YAML mapping");
		} else {
			for (const [k, v] of Object.entries(meta)) {
				if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") {
					errors.push(`metadata.${k} must be a scalar value`);
				}
			}
		}
	}
	return errors;
}

export interface LoadSkillsFromDirOptions {
	/** Directory to scan for skills */
	dir: string;
	/** Source identifier for these skills */
	source: string;
}

function createSkillSourceInfo(filePath: string, baseDir: string, source: string): SourceInfo {
	switch (source) {
		case "user":
			return createSyntheticSourceInfo(filePath, {
				source: "local",
				scope: "user",
				baseDir,
			});
		case "project":
			return createSyntheticSourceInfo(filePath, {
				source: "local",
				scope: "project",
				baseDir,
			});
		case "path":
			return createSyntheticSourceInfo(filePath, {
				source: "local",
				baseDir,
			});
		default:
			return createSyntheticSourceInfo(filePath, { source, baseDir });
	}
}

/**
 * Load skills from a directory.
 *
 * Discovery rules:
 * - if a directory contains SKILL.md, treat it as a skill root and do not recurse further
 * - otherwise, load direct .md children in the root
 * - recurse into subdirectories to find SKILL.md
 */
export function loadSkillsFromDir(options: LoadSkillsFromDirOptions): LoadSkillsResult {
	const { dir, source } = options;
	return loadSkillsFromDirInternal(dir, source, true);
}

function loadSkillsFromDirInternal(
	dir: string,
	source: string,
	includeRootFiles: boolean,
	ignoreMatcher?: IgnoreMatcher,
	rootDir?: string,
	depth = 0,
	visitedRealpaths = new Set<string>(),
): LoadSkillsResult {
	const skills: Skill[] = [];
	const diagnostics: ResourceDiagnostic[] = [];

	if (depth > MAX_SKILL_SCAN_DEPTH || !existsSync(dir)) {
		return { skills, diagnostics };
	}

	// A symlinked directory pointing back at an ancestor would otherwise be walked again on every level.
	try {
		const canonicalDir = realpathSync(dir);
		if (visitedRealpaths.has(canonicalDir)) {
			return { skills, diagnostics };
		}
		visitedRealpaths.add(canonicalDir);
	} catch {
		return { skills, diagnostics };
	}

	const root = rootDir ?? dir;
	const ig = ignoreMatcher ?? ignore();
	addIgnoreRules(ig, dir, root);

	try {
		const entries = readdirSync(dir, { withFileTypes: true });

		for (const entry of entries) {
			if (entry.name !== "SKILL.md") {
				continue;
			}

			const fullPath = join(dir, entry.name);

			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				try {
					isFile = statSync(fullPath).isFile();
				} catch {
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			if (!isFile || ig.ignores(relPath)) {
				continue;
			}

			const result = loadSkillFromFile(fullPath, source);
			if (result.skill) {
				skills.push(result.skill);
			}
			diagnostics.push(...result.diagnostics);
			return { skills, diagnostics };
		}

		for (const entry of entries) {
			if (entry.name.startsWith(".")) {
				continue;
			}

			// Skip heavy dependency/build directories
			if (SKIPPED_SKILL_DIRS.has(entry.name)) {
				continue;
			}

			const fullPath = join(dir, entry.name);

			// For symlinks, check if they point to a directory and follow them
			let isDirectory = entry.isDirectory();
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				try {
					const stats = statSync(fullPath);
					isDirectory = stats.isDirectory();
					isFile = stats.isFile();
				} catch {
					// Broken symlink, skip it
					continue;
				}
			}

			const relPath = toPosixPath(relative(root, fullPath));
			const ignorePath = isDirectory ? `${relPath}/` : relPath;
			if (ig.ignores(ignorePath)) {
				continue;
			}

			if (isDirectory) {
				const subResult = loadSkillsFromDirInternal(fullPath, source, false, ig, root, depth + 1, visitedRealpaths);
				skills.push(...subResult.skills);
				diagnostics.push(...subResult.diagnostics);
				continue;
			}

			if (!isFile || !includeRootFiles || !entry.name.endsWith(".md")) {
				continue;
			}

			const result = loadSkillFromFile(fullPath, source);
			if (result.skill) {
				skills.push(result.skill);
			}
			diagnostics.push(...result.diagnostics);
		}
	} catch (error) {
		// An unreadable directory keeps the skills found before the failure and reports itself.
		const message = error instanceof Error ? error.message : "failed to read skill directory";
		diagnostics.push({ type: "warning", message, path: dir });
	}

	return { skills, diagnostics };
}

const SKILL_YAML_TRUE = new Set(["true", "yes", "on", "y", "1"]);
const SKILL_YAML_FALSE = new Set(["false", "no", "off", "n", "0"]);

function parseScalarText(value: unknown): string | undefined {
	if (typeof value === "string") return value.trim() || undefined;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return undefined;
}

function parseToolList(raw: unknown): string[] | undefined {
	if (Array.isArray(raw)) {
		const list = raw
			.filter((item): item is string => typeof item === "string")
			.map((s) => s.trim())
			.filter(Boolean);
		return list.length > 0 ? list : undefined;
	}
	if (typeof raw !== "string") return undefined;
	const entries: string[] = [];
	let current = "";
	let depth = 0;
	for (const ch of raw) {
		if (ch === "(") depth++;
		else if (ch === ")") depth = Math.max(0, depth - 1);
		if ((ch === "," || ch === " " || ch === "\t") && depth === 0) {
			if (current.trim()) entries.push(current.trim());
			current = "";
		} else {
			current += ch;
		}
	}
	if (current.trim()) entries.push(current.trim());
	return entries.length > 0 ? entries : undefined;
}

function parsePathsList(raw: unknown): string[] | undefined {
	if (Array.isArray(raw)) {
		const list = raw
			.filter((item): item is string => typeof item === "string")
			.map((s) => s.trim())
			.filter(Boolean);
		return list.length > 0 ? list : undefined;
	}
	if (typeof raw === "string") {
		const list = raw
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		return list.length > 0 ? list : undefined;
	}
	return undefined;
}

function parseBoolFlag(raw: unknown, defaultValue: boolean): boolean {
	if (typeof raw === "boolean") return raw;
	const text = parseScalarText(raw)?.toLowerCase();
	if (!text) return defaultValue;
	if (SKILL_YAML_TRUE.has(text)) return true;
	if (SKILL_YAML_FALSE.has(text)) return false;
	return defaultValue;
}

/**
 * The frontmatter of a SKILL.md whose YAML failed to parse, read as one `key: value` per line, as Codex does for
 * the common `description: Deploy AWS: ECS` mistake. Undefined unless every line is such a plain pair, one value holds
 * `: `, and `name` and `description` are present.
 */
function parseFlatFrontmatter(content: string): SkillFrontmatter | undefined {
	const normalized = content.replace(/\r\n?/g, "\n");
	if (!normalized.startsWith("---\n")) return undefined;
	const end = normalized.indexOf("\n---", 3);
	if (end === -1) return undefined;
	const fields: Record<string, string> = {};
	for (const line of normalized.slice(4, end).split("\n")) {
		if (line.trim() === "") continue;
		const match = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line);
		if (!match?.[1]) return undefined;
		const value = (match[2] ?? "").trim();
		// A value opening a YAML flow, quote, block or tag is genuinely malformed, not the colon mistake.
		if (/^[[{"'|>&*!%@`]/.test(value)) return undefined;
		fields[match[1]] = value;
	}
	const colonMistake = Object.values(fields).some((value) => value.includes(": "));
	return colonMistake && fields.name && fields.description ? (fields as SkillFrontmatter) : undefined;
}

function loadSkillFromFile(
	filePath: string,
	source: string,
): { skill: Skill | null; diagnostics: ResourceDiagnostic[] } {
	const diagnostics: ResourceDiagnostic[] = [];
	const isDeclaredSkill = basename(filePath) === "SKILL.md";

	let rawContent: string;
	try {
		rawContent = readFileSync(filePath, "utf-8");
	} catch (error) {
		const message = error instanceof Error ? error.message : "failed to read skill file";
		diagnostics.push({ type: "warning", message, path: filePath });
		return { skill: null, diagnostics };
	}

	let frontmatter: SkillFrontmatter;
	try {
		({ frontmatter } = parseFrontmatter<SkillFrontmatter>(rawContent));
	} catch (error) {
		const repaired = parseFlatFrontmatter(rawContent);
		if (!repaired) {
			if (isDeclaredSkill) {
				const message = error instanceof Error ? error.message : "failed to parse skill file";
				diagnostics.push({ type: "warning", message, path: filePath });
			}
			return { skill: null, diagnostics };
		}
		frontmatter = repaired;
		diagnostics.push({
			type: "warning",
			message: "frontmatter is not valid YAML (quote values containing ': '); repaired as one key per line",
			path: filePath,
		});
	}

	if (typeof frontmatter !== "object" || frontmatter === null || Array.isArray(frontmatter)) {
		if (isDeclaredSkill) {
			diagnostics.push({ type: "warning", message: "frontmatter must be a YAML mapping", path: filePath });
		}
		return { skill: null, diagnostics };
	}

	const rawDescription = frontmatter.description;
	const description = typeof rawDescription === "string" ? rawDescription.replace(BIDI_OR_ZW_RE, "") : rawDescription;
	if (typeof rawDescription === "string" && description !== rawDescription) {
		diagnostics.push({
			type: "warning",
			message: "description contained invisible zero-width or bidi control characters (stripped)",
			path: filePath,
		});
	}
	const hasDescription = typeof description === "string" && description.trim() !== "";
	if (!isDeclaredSkill && !hasDescription) {
		return { skill: null, diagnostics };
	}

	const skillDir = dirname(filePath);
	const parentDirName = basename(skillDir).trim().normalize("NFKC");

	// Validate description
	const descErrors = validateDescription(description);
	for (const error of descErrors) {
		diagnostics.push({ type: "warning", message: error, path: filePath });
	}

	// Use trimmed NFKC-normalized name from frontmatter, or fall back to parent directory name
	const rawName = typeof frontmatter.name === "string" ? frontmatter.name : undefined;
	const cleanedName = rawName?.replace(BIDI_OR_ZW_RE, "").trim().normalize("NFKC");
	if (rawName !== undefined && rawName.replace(BIDI_OR_ZW_RE, "") !== rawName) {
		diagnostics.push({
			type: "warning",
			message: "name contained invisible zero-width or bidi control characters (stripped)",
			path: filePath,
		});
	}
	const name = cleanedName && cleanedName.length > 0 ? cleanedName : parentDirName;

	// Validate name and optional Agent Skills spec metadata
	const nameErrors = validateName(name);
	for (const error of nameErrors) {
		diagnostics.push({ type: "warning", message: error, path: filePath });
	}
	for (const error of validateOptionalFrontmatter(frontmatter)) {
		diagnostics.push({ type: "warning", message: error, path: filePath });
	}

	// Still load the skill even with warnings, unless description is missing or empty.
	if (!hasDescription) {
		return { skill: null, diagnostics };
	}

	const rawContext = parseScalarText(frontmatter.context)?.toLowerCase();
	const context: "inline" | "fork" | undefined =
		rawContext === "fork" ? "fork" : rawContext === "inline" ? "inline" : undefined;
	const rawHint = frontmatter["argument-hint"];
	const argumentHint = Array.isArray(rawHint) ? `[${rawHint.map(String).join(", ")}]` : parseScalarText(rawHint);
	const whenToUse = parseScalarText(frontmatter.when_to_use);
	const allowedTools = parseToolList(frontmatter["allowed-tools"]);
	const disallowedTools = parseToolList(frontmatter["disallowed-tools"]);
	const model = parseScalarText(frontmatter.model);
	const effort = parseScalarText(frontmatter.effort)?.toLowerCase();
	const agent = parseScalarText(frontmatter.agent);
	const paths = parsePathsList(frontmatter.paths);

	return {
		skill: {
			name: copyString(name),
			description: copyString(description),
			filePath,
			baseDir: skillDir,
			sourceInfo: createSkillSourceInfo(filePath, skillDir, source),
			disableModelInvocation: parseBoolFlag(frontmatter["disable-model-invocation"], false),
			userInvocable: parseBoolFlag(frontmatter["user-invocable"], true),
			...(whenToUse ? { whenToUse } : {}),
			...(argumentHint ? { argumentHint } : {}),
			...(allowedTools ? { allowedTools } : {}),
			...(disallowedTools ? { disallowedTools } : {}),
			...(model ? { model } : {}),
			...(effort ? { effort } : {}),
			...(context ? { context } : {}),
			...(agent ? { agent } : {}),
			...(paths ? { paths } : {}),
		},
		diagnostics,
	};
}

// V8 keeps long substrings as slices of their parent, so a parsed name or description would keep the
// whole SKILL.md alive for as long as the skill lives (#12649). Slicing a concatenation forces a flat copy.
function copyString(value: string): string {
	return ` ${value}`.slice(1);
}

export { formatSkillsForPrompt } from "./skills-prompt.ts";

export interface LoadSkillsOptions {
	/** Working directory for project-local skills. */
	cwd: string;
	/** Agent config directory for global skills. */
	agentDir: string;
	/** Explicit skill paths (files or directories) */
	skillPaths: string[];
	/** Include default skills directories. */
	includeDefaults: boolean;
}

/**
 * Load skills from all configured locations.
 * Returns skills and any validation diagnostics.
 */
export function loadSkills(options: LoadSkillsOptions): LoadSkillsResult {
	const { agentDir, skillPaths, includeDefaults } = options;

	const resolvedCwd = resolvePath(options.cwd);
	const resolvedAgentDir = resolvePath(agentDir);

	const skillMap = new Map<string, Skill>();
	const realPathSet = new Set<string>();
	const allDiagnostics: ResourceDiagnostic[] = [];
	const collisionDiagnostics: ResourceDiagnostic[] = [];

	function addSkills(result: LoadSkillsResult) {
		allDiagnostics.push(...result.diagnostics);
		for (const skill of result.skills) {
			// Resolve symlinks to detect duplicate files
			const realPath = getResourcePathKey(skill.filePath);

			// Skip silently if we've already loaded this exact file (via symlink)
			if (realPathSet.has(realPath)) {
				continue;
			}

			const nameKey = skill.name.normalize("NFKC");
			const existing = skillMap.get(nameKey);
			if (existing) {
				collisionDiagnostics.push({
					type: "collision",
					message: `name "${skill.name}" collision`,
					path: skill.filePath,
					collision: {
						resourceType: "skill",
						name: skill.name,
						winnerPath: existing.filePath,
						loserPath: skill.filePath,
					},
				});
			} else {
				skillMap.set(nameKey, skill);
				realPathSet.add(realPath);
			}
		}
	}

	if (includeDefaults) {
		addSkills(loadSkillsFromDirInternal(join(resolvedAgentDir, "skills"), "user", true));
		addSkills(loadSkillsFromDirInternal(resolve(resolvedCwd, CONFIG_DIR_NAME, "skills"), "project", true));
	}

	const userSkillsDir = join(resolvedAgentDir, "skills");
	const projectSkillsDir = resolve(resolvedCwd, CONFIG_DIR_NAME, "skills");

	const getSource = (resolvedPath: string): "user" | "project" | "path" => {
		if (!includeDefaults) {
			if (isPathWithin(userSkillsDir, resolvedPath)) return "user";
			if (isPathWithin(projectSkillsDir, resolvedPath)) return "project";
		}
		return "path";
	};

	for (const rawPath of skillPaths) {
		const resolvedPath = resolvePath(rawPath, resolvedCwd, { trim: true });
		if (!existsSync(resolvedPath)) {
			allDiagnostics.push({ type: "warning", message: "skill path does not exist", path: resolvedPath });
			continue;
		}

		try {
			const stats = statSync(resolvedPath);
			const source = getSource(resolvedPath);
			if (stats.isDirectory()) {
				addSkills(loadSkillsFromDirInternal(resolvedPath, source, true));
			} else if (stats.isFile() && resolvedPath.endsWith(".md")) {
				const result = loadSkillFromFile(resolvedPath, source);
				if (result.skill) {
					addSkills({ skills: [result.skill], diagnostics: result.diagnostics });
				} else {
					allDiagnostics.push(...result.diagnostics);
				}
			} else {
				allDiagnostics.push({ type: "warning", message: "skill path is not a markdown file", path: resolvedPath });
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : "failed to read skill path";
			allDiagnostics.push({ type: "warning", message, path: resolvedPath });
		}
	}

	return {
		skills: Array.from(skillMap.values()),
		diagnostics: [...allDiagnostics, ...collisionDiagnostics],
	};
}
