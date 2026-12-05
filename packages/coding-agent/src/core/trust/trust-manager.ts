import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	type Dirent,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import lockfile from "proper-lockfile";
import { CONFIG_DIR_NAME } from "../../config.ts";
import { atomicWriteFileSync } from "../../fs/atomic-write.ts";
import { canonicalizePath, pathsEqual, resolvePath } from "../../fs/paths.ts";
import { stripBom } from "../../text/bom.ts";

export type ProjectTrustDecision = boolean | null;

export interface ProjectTrustStoreEntry {
	path: string;
	decision: boolean;
}

export interface ProjectTrustUpdate {
	path: string;
	decision: ProjectTrustDecision;
}

export interface ProjectTrustOption {
	label: string;
	trusted: boolean;
	updates: ProjectTrustUpdate[];
	savedPath?: string;
}

type TrustFile = Record<string, boolean | null | undefined>;
type TrustDigestFile = Record<string, string | undefined>;

const TRUST_SCAN_SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".venv", "__pycache__", "target"]);
const MAX_TRUST_SCAN_DEPTH = 8;
/** Files above this size enter the digest by size and mtime, so a skill with large assets does not slow every check. */
const MAX_TRUST_HASHED_FILE_BYTES = 1024 * 1024;

const TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES = [
	"settings.json",
	"mcp.json",
	"extensions",
	"skills",
	"prompts",
	"themes",
	"SYSTEM.md",
	"APPEND_SYSTEM.md",
	// Picks the models subagents run on (extensions/subagent/routing/policy.ts).
	"subagent-routing.json",
] as const;

const CLAUDE_TRUST_RESOURCES = [
	"settings.json",
	"settings.local.json",
	"agents",
	"commands",
	"hooks",
	"skills",
] as const;

function normalizeCwd(cwd: string): string {
	return canonicalizePath(resolvePath(cwd));
}

function collectDigestFiles(targetPath: string, out: string[], depth = 0, visited = new Set<string>()): void {
	if (depth > MAX_TRUST_SCAN_DEPTH || !existsSync(targetPath)) return;
	let stats: ReturnType<typeof statSync>;
	try {
		stats = statSync(targetPath);
	} catch {
		return;
	}
	if (stats.isFile()) {
		out.push(targetPath);
		return;
	}
	if (!stats.isDirectory()) return;
	try {
		const real = realpathSync(targetPath);
		if (visited.has(real)) return;
		visited.add(real);
	} catch {
		return;
	}
	let entries: Dirent[];
	try {
		entries = readdirSync(targetPath, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const name = String(entry.name);
		if (TRUST_SCAN_SKIP_DIRS.has(name)) continue;
		const childPath = join(targetPath, name);
		if (entry.isDirectory() || entry.isSymbolicLink() || entry.isFile()) {
			collectDigestFiles(childPath, out, depth + 1, visited);
		}
	}
}

/**
 * Deterministic SHA-256 over all trust-sensitive project configuration files in `cwd`.
 * Mutating `.nycode/*`, `.claude/*`, or `.agents/skills/*` after trusting a folder changes this
 * digest and invalidates the saved `true` decision until re-approved.
 */
export function computeProjectTrustDigest(cwd: string): string {
	const rootDir = normalizeCwd(cwd);
	const homeDir = canonicalizePath(resolvePath(process.env.HOME || homedir()));
	const userAgentsSkillsDir = join(homeDir, ".agents", "skills");
	const files: string[] = [];

	const configDir = join(rootDir, CONFIG_DIR_NAME);
	for (const entry of TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES) {
		collectDigestFiles(join(configDir, entry), files);
	}
	const claudeDir = join(rootDir, ".claude");
	for (const entry of CLAUDE_TRUST_RESOURCES) {
		collectDigestFiles(join(claudeDir, entry), files);
	}
	const agentsSkillsDir = join(rootDir, ".agents", "skills");
	if (!pathsEqual(agentsSkillsDir, userAgentsSkillsDir)) {
		collectDigestFiles(agentsSkillsDir, files);
	}

	const entries = files
		.map((filePath) => {
			try {
				const rel = relative(rootDir, filePath).split(sep).join("/");
				const stats = statSync(filePath);
				const digest =
					stats.size > MAX_TRUST_HASHED_FILE_BYTES
						? `size:${stats.size}:mtime:${stats.mtimeMs}`
						: createHash("sha256").update(readFileSync(filePath)).digest("hex");
				return `${rel}\0${digest}`;
			} catch {
				return undefined;
			}
		})
		.filter((line): line is string => line !== undefined)
		.sort();

	return createHash("sha256").update(entries.join("\n")).digest("hex");
}

/** Trust file keys naming `path`. Usually one; several on Windows when saved with different casing. */
function findTrustFileKeys(data: Record<string, unknown>, path: string): string[] {
	return Object.keys(data).filter((key) => pathsEqual(key, path));
}

function isDigestValid(digests: TrustDigestFile, key: string): boolean {
	const recorded = findTrustFileKeys(digests, key)
		.map((digestKey) => digests[digestKey])
		.find((val): val is string => typeof val === "string");
	if (recorded === undefined) return true;
	return computeProjectTrustDigest(key) === recorded;
}

function findNearestTrustEntry(data: TrustFile, digests: TrustDigestFile, cwd: string): ProjectTrustStoreEntry | null {
	let currentDir = normalizeCwd(cwd);
	while (true) {
		for (const key of findTrustFileKeys(data, currentDir)) {
			const value = data[key];
			if (value === false) {
				return { path: key, decision: false };
			}
			if (value === true) {
				if (!isDigestValid(digests, key)) {
					return null;
				}
				return { path: key, decision: true };
			}
		}

		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) {
			return null;
		}
		currentDir = parentDir;
	}
}

export function getProjectTrustParentPath(cwd: string): string | undefined {
	const trustPath = normalizeCwd(cwd);
	const parentDir = dirname(trustPath);
	return parentDir === trustPath ? undefined : parentDir;
}

export function getProjectTrustOptions(
	cwd: string,
	// Read by truthiness: undefined and absent mean the same (ADR-0037).
	options?: { includeSessionOnly?: boolean | undefined },
): ProjectTrustOption[] {
	const trustPath = normalizeCwd(cwd);
	const trustOptions: ProjectTrustOption[] = [
		{ label: "Trust", trusted: true, updates: [{ path: trustPath, decision: true }], savedPath: trustPath },
	];
	const parentPath = getProjectTrustParentPath(cwd);
	if (parentPath !== undefined) {
		trustOptions.push({
			label: `Trust parent folder (${parentPath})`,
			trusted: true,
			updates: [
				{ path: parentPath, decision: true },
				{ path: trustPath, decision: null },
			],
			savedPath: parentPath,
		});
	}
	if (options?.includeSessionOnly) {
		trustOptions.push({ label: "Trust (this session only)", trusted: true, updates: [] });
	}
	trustOptions.push({
		label: "Do not trust",
		trusted: false,
		updates: [{ path: trustPath, decision: false }],
		savedPath: trustPath,
	});
	if (options?.includeSessionOnly) {
		trustOptions.push({ label: "Do not trust (this session only)", trusted: false, updates: [] });
	}
	return trustOptions;
}

function readTrustFile(path: string): TrustFile {
	if (!existsSync(path)) {
		return {};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(readFileSync(path, "utf-8")));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to read trust store ${path}: ${message}`);
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`Invalid trust store ${path}: expected an object`);
	}

	const data: TrustFile = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (value !== true && value !== false && value !== null) {
			throw new Error(`Invalid trust store ${path}: value for ${JSON.stringify(key)} must be true, false, or null`);
		}
		data[key] = value;
	}
	return data;
}

/** Owner-only on every write: an existing file keeps its mode through an atomic replace, so a store left wider by an older version is tightened here. */
function writeTrustStoreFile(path: string, data: object): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	atomicWriteFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

function writeTrustFile(path: string, data: TrustFile): void {
	const sorted: TrustFile = {};
	for (const key of Object.keys(data).sort()) {
		const value = data[key];
		if (value === true || value === false || value === null) {
			sorted[key] = value;
		}
	}
	writeTrustStoreFile(path, sorted);
}

/**
 * A missing file is an empty store. A corrupt one fails like `readTrustFile`: reading it as empty would make every
 * saved `true` look like a trust saved before digests existed, and `getEntry` would re-bind it to whatever the project
 * configuration is now.
 */
function readTrustDigestFile(path: string): TrustDigestFile {
	if (!existsSync(path)) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(readFileSync(path, "utf-8")));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to read trust digest store ${path}: ${message}`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`Invalid trust digest store ${path}: expected an object`);
	}
	const digests: TrustDigestFile = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (typeof value !== "string") {
			throw new Error(`Invalid trust digest store ${path}: value for ${JSON.stringify(key)} must be a string`);
		}
		digests[key] = value;
	}
	return digests;
}

function writeTrustDigestFile(path: string, digests: TrustDigestFile): void {
	const sorted: TrustDigestFile = {};
	for (const key of Object.keys(digests).sort()) {
		const value = digests[key];
		if (typeof value === "string") sorted[key] = value;
	}
	writeTrustStoreFile(path, sorted);
}

function acquireTrustLockSync(path: string): () => void {
	const trustDir = dirname(path);
	mkdirSync(trustDir, { recursive: true, mode: 0o700 });
	const maxAttempts = 10;
	const delayMs = 20;
	let lastError: unknown;

	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			return lockfile.lockSync(trustDir, { realpath: false, lockfilePath: `${path}.lock` });
		} catch (error) {
			const code =
				typeof error === "object" && error !== null && "code" in error
					? String((error as { code?: unknown }).code)
					: undefined;
			if (code !== "ELOCKED" || attempt === maxAttempts) {
				throw error;
			}
			lastError = error;
			const start = Date.now();
			while (Date.now() - start < delayMs) {
				// Sleep synchronously to avoid changing trust store callers to async.
			}
		}
	}

	if (lastError instanceof Error) {
		throw lastError;
	}
	throw new Error("Failed to acquire trust store lock");
}

function withTrustFileLock<T>(path: string, fn: () => T): T {
	const release = acquireTrustLockSync(path);
	try {
		return fn();
	} finally {
		release();
	}
}

/**
 * Returns true when cwd has project-local resources that must be gated by
 * project trust: trust-requiring entries under cwd/.nycode, or .agents/skills in
 * cwd or one of its ancestors. Returns false when no such project resources
 * exist. The home directory's .agents/skills is never a project resource (D-62:
 * Nycode does not load it at all) and is ignored here, even when cwd is $HOME.
 */
export function hasTrustRequiringProjectResources(cwd: string): boolean {
	const homeDir = canonicalizePath(resolvePath(process.env.HOME || homedir()));
	const userAgentsSkillsDir = join(homeDir, ".agents", "skills");
	let currentDir = canonicalizePath(resolvePath(cwd));

	const configDir = join(currentDir, CONFIG_DIR_NAME);
	if (TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES.some((entry) => existsSync(join(configDir, entry)))) {
		return true;
	}

	while (true) {
		const agentsSkillsDir = join(currentDir, ".agents", "skills");
		if (!pathsEqual(agentsSkillsDir, userAgentsSkillsDir) && existsSync(agentsSkillsDir)) {
			return true;
		}

		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) {
			return false;
		}
		currentDir = parentDir;
	}
}

export type TrustActivationKind = "mcp" | "hook" | "skill" | "context";

/** One thing trusting the folder would activate, as a line the trust prompt shows. */
export interface TrustActivationEntry {
	kind: TrustActivationKind;
	text: string;
}

const MAX_ACTIVATION_TEXT = 200;
/** Context files the model reads as instructions, at the folder root. */
const TRUST_CONTEXT_FILES = ["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md"] as const;
/** `.nycode/` entries that load as code or instructions; MCP and skills have their own sections. */
const TRUST_CONFIG_CONTEXT_ENTRIES = TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES.filter(
	(entry) => entry !== "mcp.json" && entry !== "skills",
);

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Escapes control (Cc) and format (Cf: bidi, zero-width) characters so repo text cannot drive the terminal. */
export function escapeControlChars(text: string): string {
	return text.replace(/[\p{Cc}\p{Cf}]/gu, (char) => {
		const code = char.codePointAt(0) ?? 0;
		return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u{${code.toString(16)}}`;
	});
}

/** Clips repo-controlled text to MAX_ACTIVATION_TEXT code points (noting how many were cut), then escapes it. */
const clip = (text: string): string => {
	const points = Array.from(text);
	return escapeControlChars(
		points.length > MAX_ACTIVATION_TEXT
			? `${points.slice(0, MAX_ACTIVATION_TEXT).join("")} (+${points.length - MAX_ACTIVATION_TEXT} chars)`
			: text,
	);
};

const MAX_CONFIG_BYTES = 256 * 1024;
/** Entries read per config file (servers, hooks) and arguments per server, before anything is mapped. */
const MAX_CONFIG_ENTRIES = 200;
const MAX_SERVER_ARGS = 50;

/**
 * The file as a JSON object: undefined when absent, null when unreadable (symlink, special file, bad JSON, not an
 * object), "too-large" past MAX_CONFIG_BYTES. Opened O_NOFOLLOW|O_NONBLOCK and checked with fstat before reading,
 * so a symlink to /dev/zero or a FIFO is never read.
 */
function readJsonObject(file: string): Record<string, unknown> | null | undefined | "too-large" {
	let fd: number;
	try {
		fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) return null;
		if (stat.size > MAX_CONFIG_BYTES) return "too-large";
		const parsed: unknown = JSON.parse(stripBom(readFileSync(fd, "utf-8")));
		return isObject(parsed) ? parsed : null;
	} catch {
		return null;
	} finally {
		closeSync(fd);
	}
}

/** "<file> (unreadable)" or "<file> (too large)" for a config that cannot be listed, else undefined. */
function unlistable(file: string, json: ReturnType<typeof readJsonObject>, badShape: boolean): string | undefined {
	if (json === "too-large") return `${clip(file)} (too large)`;
	if (json === null || badShape) return `${clip(file)} (unreadable)`;
	return undefined;
}

function describeMcpFile(file: string, out: TrustActivationEntry[]): void {
	const json = readJsonObject(file);
	if (json === undefined) return;
	const bad = unlistable(file, json, isObject(json) && json.mcpServers !== undefined && !isObject(json.mcpServers));
	if (bad !== undefined) {
		out.push({ kind: "mcp", text: bad });
		return;
	}
	const servers = isObject(json) && isObject(json.mcpServers) ? Object.entries(json.mcpServers) : [];
	for (const [name, server] of servers.slice(0, MAX_CONFIG_ENTRIES)) {
		if (!isObject(server)) continue;
		const args = Array.isArray(server.args) ? server.args.slice(0, MAX_SERVER_ARGS).map(String) : [];
		const launch =
			typeof server.command === "string"
				? [server.command, ...args].join(" ")
				: typeof server.url === "string"
					? server.url
					: undefined;
		if (launch !== undefined) out.push({ kind: "mcp", text: `${clip(name)}: ${clip(launch)}` });
	}
	if (servers.length > MAX_CONFIG_ENTRIES) {
		out.push({ kind: "mcp", text: `${clip(file)}: ${servers.length - MAX_CONFIG_ENTRIES} more servers not listed` });
	}
}

function describeHookFile(file: string, out: TrustActivationEntry[]): void {
	const json = readJsonObject(file);
	if (json === undefined) return;
	const bad = unlistable(file, json, isObject(json) && json.hooks !== undefined && !isObject(json.hooks));
	if (bad !== undefined) {
		out.push({ kind: "hook", text: bad });
		return;
	}
	let listed = 0;
	for (const [event, matchers] of Object.entries(isObject(json) && isObject(json.hooks) ? json.hooks : {})) {
		for (const matcher of Array.isArray(matchers) ? matchers : []) {
			for (const hook of isObject(matcher) && Array.isArray(matcher.hooks) ? matcher.hooks : []) {
				if (!isObject(hook)) continue;
				if (listed++ >= MAX_CONFIG_ENTRIES) {
					out.push({ kind: "hook", text: `${clip(file)}: more hooks not listed` });
					return;
				}
				const what = [hook.command, hook.url, hook.prompt, hook.name].find((value) => typeof value === "string");
				out.push({
					kind: "hook",
					text: `${clip(event)}: ${clip(typeof what === "string" ? what : String(hook.type))}`,
				});
			}
		}
	}
}

function describeSkills(rootDir: string, out: TrustActivationEntry[]): void {
	for (const parent of [join(CONFIG_DIR_NAME, "skills"), join(".claude", "skills"), join(".agents", "skills")]) {
		let names: string[];
		try {
			names = readdirSync(join(rootDir, parent)).filter((name) => !name.startsWith("."));
		} catch {
			continue;
		}
		for (const name of names) out.push({ kind: "skill", text: clip(join(parent, name)) });
	}
}

/**
 * What trusting `cwd` would activate, for the trust prompt: project MCP servers (stdio command line or URL), hooks
 * (event and command), skills and the context and configuration files the model or the harness would load.
 * Read-only; an unparsable config is listed as "<path> (unreadable)" instead of throwing.
 */
export function describeTrustActivation(cwd: string): TrustActivationEntry[] {
	const rootDir = normalizeCwd(cwd);
	const configDir = join(rootDir, CONFIG_DIR_NAME);
	const out: TrustActivationEntry[] = [];
	for (const file of [join(rootDir, ".mcp.json"), join(configDir, "mcp.json")]) describeMcpFile(file, out);
	for (const file of [
		join(configDir, "settings.json"),
		join(rootDir, ".claude", "settings.json"),
		join(rootDir, ".claude", "settings.local.json"),
	]) {
		describeHookFile(file, out);
	}
	describeSkills(rootDir, out);
	for (const name of TRUST_CONTEXT_FILES) {
		if (existsSync(join(rootDir, name))) out.push({ kind: "context", text: name });
	}
	for (const name of TRUST_CONFIG_CONTEXT_ENTRIES) {
		if (existsSync(join(configDir, name))) out.push({ kind: "context", text: join(CONFIG_DIR_NAME, name) });
	}
	return out;
}

export class ProjectTrustStore {
	private trustPath: string;
	private digestPath: string;

	constructor(agentDir: string) {
		const resolvedDir = resolvePath(agentDir);
		this.trustPath = join(resolvedDir, "trust.json");
		this.digestPath = join(resolvedDir, "trust-digests.json");
	}

	get(cwd: string): ProjectTrustDecision {
		return this.getEntry(cwd)?.decision ?? null;
	}

	getEntry(cwd: string): ProjectTrustStoreEntry | null {
		return withTrustFileLock(this.trustPath, () => {
			const data = readTrustFile(this.trustPath);
			const digests = readTrustDigestFile(this.digestPath);
			const entry = findNearestTrustEntry(data, digests, cwd);
			// A trust saved before digests existed is bound to the configuration as it is now, so a later change to it
			// asks again instead of staying trusted forever.
			if (entry?.decision === true && findTrustFileKeys(digests, entry.path).length === 0) {
				digests[entry.path] = computeProjectTrustDigest(entry.path);
				writeTrustDigestFile(this.digestPath, digests);
			}
			return entry;
		});
	}

	/** Whether `cwd` (or its trusted ancestor) has a saved `true` decision whose config digest changed. */
	isDigestStale(cwd: string): boolean {
		return withTrustFileLock(this.trustPath, () => {
			const data = readTrustFile(this.trustPath);
			const digests = readTrustDigestFile(this.digestPath);
			let currentDir = normalizeCwd(cwd);
			while (true) {
				for (const key of findTrustFileKeys(data, currentDir)) {
					const value = data[key];
					if (value === false) return false;
					if (value === true) return !isDigestValid(digests, key);
				}
				const parentDir = dirname(currentDir);
				if (parentDir === currentDir) return false;
				currentDir = parentDir;
			}
		});
	}

	set(cwd: string, decision: ProjectTrustDecision): void {
		this.setMany([{ path: cwd, decision }]);
	}

	setMany(decisions: ProjectTrustUpdate[]): void {
		withTrustFileLock(this.trustPath, () => {
			const data = readTrustFile(this.trustPath);
			const digests = readTrustDigestFile(this.digestPath);
			let digestsChanged = false;
			for (const { path, decision } of decisions) {
				const key = normalizeCwd(path);
				for (const existingKey of findTrustFileKeys(data, key)) {
					delete data[existingKey];
				}
				for (const existingDigestKey of findTrustFileKeys(digests, key)) {
					delete digests[existingDigestKey];
					digestsChanged = true;
				}
				if (decision !== null) {
					data[key] = decision;
					if (decision === true) {
						digests[key] = computeProjectTrustDigest(key);
						digestsChanged = true;
					}
				}
			}
			writeTrustFile(this.trustPath, data);
			if (digestsChanged) {
				writeTrustDigestFile(this.digestPath, digests);
			}
		});
	}
}
