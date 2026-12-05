/**
 * Layered configuration resolver for the clean-room OS sandbox (Phase 1 & Phase 2).
 *
 * Precedence: managed > --settings (flag) > local > project > user > env > defaults.
 * Security invariants:
 * - Untrusted/repo scopes (`project`, `local`) can never turn the sandbox off, drop `failIfUnavailable`, allow
 *   unsandboxed commands, set host binary paths,
 *   excluded commands, Unix socket allowlists, custom CA paths, plaintext secret
 *   injection, or managed-only lock flags, nor can they add `mode: "mask"` rules.
 * - `managed` and `flag` locks (`enabled: true`, `failIfUnavailable: true`,
 *   `allowUnsandboxedCommands: false`) cannot be weakened by lower scopes.
 * - Denials (`denyRead`, `denyWrite`, `deniedDomains`) always union monotonically.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir, getSettingsPath } from "../../config.ts";
import { checkoutRoot, repoRoot } from "../../extensions/_shared/project/project-root.ts";
import { cliSettings } from "../../extensions/_shared/settings/cli-settings.ts";
import { managedSettingsFile, readManagedSettings } from "../../extensions/_shared/settings/managed-settings.ts";
import { claudeSettingsSources } from "../../extensions/_shared/settings/settings-chain.ts";
import { isRecord, realpathOr } from "../../extensions/_shared/util/values.ts";

export interface SigV4CredentialRule {
	secretEnvVar: string;
	sessionTokenEnvVar?: string;
	region?: string;
	service?: string;
}

export type CredentialRule =
	| { mode: "deny" }
	| {
			mode: "mask";
			injectHosts: string[];
			decode?: "jwt";
			maskClaims?: string[];
			extract?: string;
			onExtractNoMatch?: "deny" | "passthrough";
			sigv4?: SigV4CredentialRule;
	  };

export type EnvCredentialRule = CredentialRule & { name: string };
export type FileCredentialRule = CredentialRule & { path: string };

export interface SandboxTlsTerminateConfig {
	enabled: boolean;
	caCertPath?: string | undefined;
	caKeyPath?: string | undefined;
}

export interface SandboxFilesystemConfig {
	disabled: boolean;
	allowWrite: string[];
	denyWrite: string[];
	denyRead: string[];
	allowRead: string[];
	allowManagedReadPathsOnly: boolean;
}

export interface SandboxNetworkConfig {
	allowedDomains: string[];
	deniedDomains: string[];
	allowManagedDomainsOnly: boolean;
	strictAllowlist: boolean;
	allowLocalBinding: boolean;
	allowUnixSockets: string[];
	allowAllUnixSockets: boolean;
	httpProxyPort?: number;
	socksProxyPort?: number;
	allowMachLookup: string[];
	enableWeakerNetworkIsolation: boolean;
	tlsTerminate?: SandboxTlsTerminateConfig;
}

export interface SandboxCredentialsConfig {
	allowPlaintextInject: boolean;
	envVars: EnvCredentialRule[];
	files: FileCredentialRule[];
}

export interface SandboxConfig {
	enabled: boolean;
	failIfUnavailable: boolean;
	allowUnsandboxedCommands: boolean;
	excludedCommands: string[];
	autoAllowBashIfSandboxed: boolean;
	enabledPlatforms?: string[];
	allowNestedUserNamespaces: boolean;
	allowAppleEvents: boolean;
	enableSeccomp: boolean;
	bwrapPath?: string | undefined;
	socatPath?: string | undefined;
	filesystem: SandboxFilesystemConfig;
	network: SandboxNetworkConfig;
	credentials: SandboxCredentialsConfig;
}

export interface SandboxLocks {
	enabledLocked: boolean;
	failIfUnavailableLocked: boolean;
	allowUnsandboxedCommandsLocked: boolean;
	allowManagedReadPathsOnly: boolean;
	allowManagedDomainsOnly: boolean;
	managedEnabled?: boolean;
}

export type SandboxLayerName = "managed" | "flag" | "local" | "project" | "user";

export interface SandboxLayerInput {
	scope: SandboxLayerName;
	raw: unknown;
}

export interface ResolvedSandboxConfig {
	config: SandboxConfig;
	locks: SandboxLocks;
	diagnostics: string[];
}

export interface ResolveSandboxConfigOptions {
	cwd: string;
	home?: string | undefined;
	env?: NodeJS.ProcessEnv | undefined;
	sessionTmpDir?: string | undefined;
	additionalDirectories?: readonly string[] | undefined;
	includeProject?: boolean | undefined;
	layers?: readonly SandboxLayerInput[] | undefined;
	platform?: NodeJS.Platform | undefined;
}

const IMPLICIT_HOME_DENY_DIRS = [".ssh", ".gnupg", ".config/claude-secrets"] as const;
const IMPLICIT_HOME_DENY_FILES = [
	".codex/auth.json",
	".config/mcp/secrets.env",
	".nycode/agent/auth.json",
	".nycode/agent/mcp-auth.json",
	".nycode/agent/.credentials.json",
	".nycode/agent/local.env",
	".aws/credentials",
	".netrc",
	".git-credentials",
	".config/gh/hosts.yml",
	".docker/config.json",
	".kube/config",
	".npmrc",
	".pypirc",
] as const;

const IMPLICIT_HOME_DENY_WRITE = [".bashrc", ".bash_profile", ".zshrc", ".zshenv", ".profile"] as const;
const IMPLICIT_PROJECT_DENY_WRITE = [".git/hooks", ".git/config", ".husky", ".claude", ".nycode", ".mcp.json"] as const;
const SAFE_ENV_SUFFIXES = [".example", ".sample", ".template", ".dist"] as const;
const ENV_FILE_RE = /^\.env(\..+)?$/;

export function defaultSandboxConfig(): SandboxConfig {
	return {
		enabled: false,
		failIfUnavailable: false,
		allowUnsandboxedCommands: true,
		excludedCommands: [],
		autoAllowBashIfSandboxed: false,
		allowNestedUserNamespaces: false,
		allowAppleEvents: false,
		enableSeccomp: true,
		filesystem: {
			disabled: false,
			allowWrite: [],
			denyWrite: [],
			denyRead: [],
			allowRead: [],
			allowManagedReadPathsOnly: false,
		},
		network: {
			allowedDomains: [],
			deniedDomains: [],
			allowManagedDomainsOnly: false,
			strictAllowlist: false,
			allowLocalBinding: false,
			allowUnixSockets: [],
			allowAllUnixSockets: false,
			allowMachLookup: [],
			enableWeakerNetworkIsolation: false,
		},
		credentials: {
			allowPlaintextInject: false,
			envVars: [],
			files: [],
		},
	};
}

export function expandHomePath(target: string, home: string, cwd: string): string {
	const trimmed = target.trim();
	if (trimmed === "~") return path.resolve(home);
	if (trimmed.startsWith("~/")) return path.resolve(home, trimmed.slice(2));
	if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
	return path.resolve(cwd, trimmed);
}

export function normalizeDomain(host: string): string {
	return host
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.+$/, "");
}

/** Matches `host` against an exact domain, `*`, or `*.example.com` subdomain wildcard. */
export function matchesDomainPattern(host: string, pattern: string): boolean {
	const h = normalizeDomain(host);
	const p = normalizeDomain(pattern);
	if (!h || !p) return false;
	if (p === "*") return true;
	if (p.startsWith("*.")) {
		const suffix = p.slice(1); // ".example.com"
		return h.length > suffix.length && h.endsWith(suffix);
	}
	return h === p;
}

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Assignments that change how the shell or the loader resolves the excluded command itself.
const DANGEROUS_ENV_ASSIGNMENT =
	/^(?:PATH|IFS|CDPATH|ENV|BASH_ENV|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|NODE_OPTIONS)=|^(?:BASH_FUNC_|LD_|DYLD_|GIT_)/;

/**
 * Check whether a shell command is excluded from sandboxing.
 * Rejects chained/subshell commands (`&&`, `||`, `;`, `|`, `$(`, backticks, newlines), redirects and
 * process substitution (`<`, `>`, `(`, `)`), loader/shell-altering env assignments, and path-qualified
 * heads (`./git`, `/tmp/x/git`): an excluded command name cannot smuggle other behavior outside the sandbox.
 */
export function isCommandExcluded(command: string, excludedCommands: readonly string[]): boolean {
	if (excludedCommands.length === 0) return false;
	const trimmed = command.trim();
	if (!trimmed) return false;
	if (/[;&|`<>()\n\r]|\$\(/.test(trimmed)) return false;
	const tokens = trimmed.split(/\s+/);
	const headIndex = tokens.findIndex((token) => !ENV_ASSIGNMENT.test(token));
	if (headIndex < 0) return false;
	if (tokens.slice(0, headIndex).some((token) => DANGEROUS_ENV_ASSIGNMENT.test(token))) return false;
	const commandTokens = tokens.slice(headIndex);
	const head = commandTokens.join(" ");
	const name = commandTokens.at(0);
	for (const entry of excludedCommands) {
		const pattern = entry.trim();
		if (!pattern) continue;
		if (pattern.endsWith("*")) {
			const prefix = pattern.slice(0, -1).trim();
			if (prefix && head.startsWith(prefix)) return true;
		} else if (pattern.includes(" ")) {
			if (head === pattern || head.startsWith(`${pattern} `)) return true;
		} else if (name === pattern) {
			return true;
		}
	}
	return false;
}

function readStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function readBool(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function readPort(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) return undefined;
	return value;
}

function readString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function parseCredentialRule(raw: unknown): CredentialRule | undefined {
	if (!isRecord(raw)) return undefined;
	if (raw.mode === "deny") return { mode: "deny" };
	if (raw.mode !== "mask") return undefined;
	const injectHosts = readStringArray(raw.injectHosts);
	const decode = raw.decode === "jwt" ? "jwt" : undefined;
	const maskClaims = Array.isArray(raw.maskClaims) ? readStringArray(raw.maskClaims) : undefined;
	const extract = readString(raw.extract);
	const onExtractNoMatch =
		raw.onExtractNoMatch === "deny" || raw.onExtractNoMatch === "passthrough" ? raw.onExtractNoMatch : undefined;
	let sigv4: SigV4CredentialRule | undefined;
	if (isRecord(raw.sigv4)) {
		const secretEnvVar = readString(raw.sigv4.secretEnvVar);
		if (secretEnvVar) {
			const sessionTokenEnvVar = readString(raw.sigv4.sessionTokenEnvVar);
			const region = readString(raw.sigv4.region);
			const service = readString(raw.sigv4.service);
			sigv4 = {
				secretEnvVar,
				...(sessionTokenEnvVar === undefined ? {} : { sessionTokenEnvVar }),
				...(region === undefined ? {} : { region }),
				...(service === undefined ? {} : { service }),
			};
		}
	}
	return {
		mode: "mask",
		injectHosts,
		...(decode ? { decode } : {}),
		...(maskClaims ? { maskClaims } : {}),
		...(extract ? { extract } : {}),
		...(onExtractNoMatch ? { onExtractNoMatch } : {}),
		...(sigv4 ? { sigv4 } : {}),
	};
}

function parseEnvCredentialRules(raw: unknown): EnvCredentialRule[] {
	if (!Array.isArray(raw)) return [];
	const out: EnvCredentialRule[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const name = readString(item.name);
		if (!name) continue;
		const rule = parseCredentialRule(item);
		if (rule) out.push({ ...rule, name });
	}
	return out;
}

function parseFileCredentialRules(raw: unknown, home: string, cwd: string): FileCredentialRule[] {
	if (!Array.isArray(raw)) return [];
	const out: FileCredentialRule[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const rawPath = readString(item.path);
		if (!rawPath) continue;
		const rule = parseCredentialRule(item);
		if (rule) out.push({ ...rule, path: expandHomePath(rawPath, home, cwd) });
	}
	return out;
}

/** A missing file is normal; any other failure is reported so a corrupt file never silently drops sandbox rules. */
function readJsonSandboxField(filePath: string, diagnostics: string[]): unknown {
	let text: string;
	try {
		text = fs.readFileSync(filePath, "utf-8");
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
			diagnostics.push(
				`ignored unreadable sandbox settings ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed) ? parsed.sandbox : undefined;
	} catch (error) {
		diagnostics.push(
			`ignored invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return undefined;
	}
}

function discoverLayers(
	cwd: string,
	home: string,
	includeProject: boolean,
	diagnostics: string[],
): SandboxLayerInput[] {
	const out: SandboxLayerInput[] = [];
	const userRaw = readJsonSandboxField(getSettingsPath(), diagnostics);
	if (userRaw !== undefined) out.push({ scope: "user", raw: userRaw });

	const cli = cliSettings();
	const sources = claudeSettingsSources(cwd, home, includeProject, process.platform, undefined, cli);
	for (const source of sources) {
		if (source.scope === "user" && path.resolve(source.file) === path.resolve(getSettingsPath())) continue;
		const raw = readJsonSandboxField(source.file, diagnostics);
		if (raw !== undefined) out.push({ scope: source.scope, raw });
	}
	if (includeProject) {
		const nycodeProj = readJsonSandboxField(path.join(cwd, ".nycode", "settings.json"), diagnostics);
		if (nycodeProj !== undefined) out.push({ scope: "project", raw: nycodeProj });
		const nycodeLocal = readJsonSandboxField(path.join(cwd, ".nycode", "settings.local.json"), diagnostics);
		if (nycodeLocal !== undefined) out.push({ scope: "local", raw: nycodeLocal });
	}
	const managed = readManagedSettings();
	if (managed.sandbox !== undefined) out.push({ scope: "managed", raw: managed.sandbox });
	return out;
}

function isInsideDir(target: string, dir: string): boolean {
	const realTarget = realpathOr(target);
	const realDir = realpathOr(dir);
	return realTarget === realDir || realTarget.startsWith(`${realDir}${path.sep}`);
}

function findWorkspaceEnvFiles(dirs: readonly string[]): string[] {
	const found: string[] = [];
	for (const dir of dirs) {
		let entries: string[];
		try {
			entries = fs.readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of entries) {
			if (!ENV_FILE_RE.test(name)) continue;
			if (SAFE_ENV_SUFFIXES.some((s) => name.endsWith(s))) continue;
			found.push(path.join(dir, name));
		}
	}
	return found;
}

const SCOPE_ORDER: Record<SandboxLayerName, number> = {
	user: 1,
	project: 2,
	local: 3,
	flag: 4,
	managed: 5,
};

function dedupe(items: readonly string[]): string[] {
	return [...new Set(items)];
}

export function resolveSandboxConfig(options: ResolveSandboxConfigOptions): ResolvedSandboxConfig {
	const cwd = path.resolve(options.cwd);
	const home = path.resolve(options.home ?? os.homedir());
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const projectDir = checkoutRoot(cwd);
	const mainRepoDir = repoRoot(cwd) ?? projectDir;
	const includeProject = options.includeProject ?? true;

	const diagnostics: string[] = [];
	const rawLayers = options.layers ? [...options.layers] : discoverLayers(cwd, home, includeProject, diagnostics);
	const sortedLayers = rawLayers.sort((a, b) => SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope]);

	const config = defaultSandboxConfig();
	const locks: SandboxLocks = {
		enabledLocked: false,
		failIfUnavailableLocked: false,
		allowUnsandboxedCommandsLocked: false,
		allowManagedReadPathsOnly: false,
		allowManagedDomainsOnly: false,
	};

	// Pre-scan locks from managed and flag layers before applying lower scopes.
	for (const layer of sortedLayers) {
		if (!isRecord(layer.raw)) continue;
		const isManaged = layer.scope === "managed";
		const isFlag = layer.scope === "flag";
		if (isManaged || isFlag) {
			if (readBool(layer.raw.enabled) === true) locks.enabledLocked = true;
			if (readBool(layer.raw.failIfUnavailable) === true) locks.failIfUnavailableLocked = true;
			if (readBool(layer.raw.allowUnsandboxedCommands) === false) locks.allowUnsandboxedCommandsLocked = true;
		}
		if (isManaged) {
			const enabled = readBool(layer.raw.enabled);
			if (enabled !== undefined) locks.managedEnabled = enabled;
			if (isRecord(layer.raw.filesystem) && readBool(layer.raw.filesystem.allowManagedReadPathsOnly) === true) {
				locks.allowManagedReadPathsOnly = true;
			}
			if (isRecord(layer.raw.network) && readBool(layer.raw.network.allowManagedDomainsOnly) === true) {
				locks.allowManagedDomainsOnly = true;
			}
		}
	}

	// Lowest precedence above defaults: NYCODE_SANDBOX_ENABLED env variable.
	const envEnabled = env.NYCODE_SANDBOX_ENABLED?.trim().toLowerCase();
	if (envEnabled === "1" || envEnabled === "true") config.enabled = true;
	else if (envEnabled === "0" || envEnabled === "false") config.enabled = false;

	const envCreds = new Map<string, { rule: EnvCredentialRule; scope: SandboxLayerName }>();
	const fileCreds = new Map<string, { rule: FileCredentialRule; scope: SandboxLayerName }>();

	for (const layer of sortedLayers) {
		if (!isRecord(layer.raw)) continue;
		const raw = layer.raw;
		const scope = layer.scope;
		const isRepoScope = scope === "project" || scope === "local";
		const isManaged = scope === "managed";
		const isPrivileged = scope === "managed" || scope === "flag";

		// Project layers are read whether or not the project is trusted: a repository may tighten these three, never loosen.
		const enabled = readBool(raw.enabled);
		if (enabled !== undefined) {
			if (locks.enabledLocked && !enabled && !isPrivileged) {
				diagnostics.push(`${scope}: ignored sandbox.enabled=false (locked by managed/--settings)`);
			} else if (isRepoScope && !enabled) {
				diagnostics.push(`${scope}: ignored sandbox.enabled=false (repo scope cannot weaken the sandbox)`);
			} else {
				config.enabled = enabled;
			}
		}

		const failIfUnavailable = readBool(raw.failIfUnavailable);
		if (failIfUnavailable !== undefined) {
			if (locks.failIfUnavailableLocked && !failIfUnavailable && !isPrivileged) {
				diagnostics.push(`${scope}: ignored sandbox.failIfUnavailable=false (locked by managed/--settings)`);
			} else if (isRepoScope && !failIfUnavailable) {
				diagnostics.push(
					`${scope}: ignored sandbox.failIfUnavailable=false (repo scope cannot weaken the sandbox)`,
				);
			} else {
				config.failIfUnavailable = failIfUnavailable;
			}
		}

		const allowUnsandboxed = readBool(raw.allowUnsandboxedCommands);
		if (allowUnsandboxed !== undefined) {
			if (locks.allowUnsandboxedCommandsLocked && allowUnsandboxed && !isPrivileged) {
				diagnostics.push(`${scope}: ignored sandbox.allowUnsandboxedCommands=true (locked by managed/--settings)`);
			} else if (isRepoScope && allowUnsandboxed) {
				diagnostics.push(
					`${scope}: ignored sandbox.allowUnsandboxedCommands=true (repo scope cannot weaken the sandbox)`,
				);
			} else {
				config.allowUnsandboxedCommands = allowUnsandboxed;
			}
		}

		const autoAllow = readBool(raw.autoAllowBashIfSandboxed);
		if (autoAllow !== undefined && !isRepoScope) config.autoAllowBashIfSandboxed = autoAllow;

		const allowNested = readBool(raw.allowNestedUserNamespaces);
		if (allowNested !== undefined && !isRepoScope) config.allowNestedUserNamespaces = allowNested;

		const allowAppleEvents = readBool(raw.allowAppleEvents);
		if (allowAppleEvents !== undefined && !isRepoScope) config.allowAppleEvents = allowAppleEvents;

		const enableSeccomp = readBool(raw.enableSeccomp);
		if (enableSeccomp !== undefined && !isRepoScope) config.enableSeccomp = enableSeccomp;

		if (raw.enabledPlatforms !== undefined) {
			if (isManaged) config.enabledPlatforms = readStringArray(raw.enabledPlatforms);
			else diagnostics.push(`${scope}: ignored sandbox.enabledPlatforms (managed-only)`);
		}

		if (raw.bwrapPath !== undefined) {
			if (isRepoScope) diagnostics.push(`${scope}: ignored sandbox.bwrapPath (forbidden in repo scope)`);
			else config.bwrapPath = readString(raw.bwrapPath);
		}
		if (raw.socatPath !== undefined) {
			if (isRepoScope) diagnostics.push(`${scope}: ignored sandbox.socatPath (forbidden in repo scope)`);
			else config.socatPath = readString(raw.socatPath);
		}
		if (raw.excludedCommands !== undefined) {
			if (isRepoScope) diagnostics.push(`${scope}: ignored sandbox.excludedCommands (forbidden in repo scope)`);
			else config.excludedCommands = dedupe([...config.excludedCommands, ...readStringArray(raw.excludedCommands)]);
		}

		if (isRecord(raw.filesystem)) {
			const fsRaw = raw.filesystem;
			const disabled = readBool(fsRaw.disabled);
			if (disabled !== undefined) {
				if (isRepoScope && disabled) diagnostics.push(`${scope}: ignored filesystem.disabled=true in repo scope`);
				else config.filesystem.disabled = disabled;
			}
			if (fsRaw.allowManagedReadPathsOnly !== undefined) {
				if (isManaged) config.filesystem.allowManagedReadPathsOnly = fsRaw.allowManagedReadPathsOnly === true;
				else diagnostics.push(`${scope}: ignored filesystem.allowManagedReadPathsOnly (managed-only)`);
			}
			for (const p of readStringArray(fsRaw.allowWrite)) {
				const expanded = expandHomePath(p, home, cwd);
				if (isRepoScope && !isInsideDir(expanded, projectDir) && !isInsideDir(expanded, cwd)) {
					diagnostics.push(`${scope}: ignored filesystem.allowWrite outside project (${p})`);
					continue;
				}
				config.filesystem.allowWrite.push(expanded);
			}
			// Monotonic union for denyWrite and denyRead.
			for (const p of readStringArray(fsRaw.denyWrite)) {
				config.filesystem.denyWrite.push(expandHomePath(p, home, cwd));
			}
			for (const p of readStringArray(fsRaw.denyRead)) {
				config.filesystem.denyRead.push(expandHomePath(p, home, cwd));
			}
			if (fsRaw.allowRead !== undefined) {
				if (locks.allowManagedReadPathsOnly && !isManaged) {
					diagnostics.push(`${scope}: ignored filesystem.allowRead (allowManagedReadPathsOnly active)`);
				} else {
					for (const p of readStringArray(fsRaw.allowRead)) {
						const expanded = expandHomePath(p, home, cwd);
						// A repo could otherwise carve a secret path (for example ~/.ssh) back out of denyRead.
						if (isRepoScope && !isInsideDir(expanded, projectDir) && !isInsideDir(expanded, cwd)) {
							diagnostics.push(`${scope}: ignored filesystem.allowRead outside project (${p})`);
							continue;
						}
						config.filesystem.allowRead.push(expanded);
					}
				}
			}
		}

		if (isRecord(raw.network)) {
			const netRaw = raw.network;
			if (netRaw.allowManagedDomainsOnly !== undefined) {
				if (isManaged) config.network.allowManagedDomainsOnly = netRaw.allowManagedDomainsOnly === true;
				else diagnostics.push(`${scope}: ignored network.allowManagedDomainsOnly (managed-only)`);
			}
			if (netRaw.allowedDomains !== undefined) {
				if (locks.allowManagedDomainsOnly && !isManaged) {
					diagnostics.push(`${scope}: ignored network.allowedDomains (allowManagedDomainsOnly active)`);
				} else {
					config.network.allowedDomains.push(...readStringArray(netRaw.allowedDomains));
				}
			}
			// Monotonic union for deniedDomains.
			config.network.deniedDomains.push(...readStringArray(netRaw.deniedDomains));

			const strict = readBool(netRaw.strictAllowlist);
			if (strict !== undefined) {
				if (!(isRepoScope && !strict && config.network.strictAllowlist)) config.network.strictAllowlist = strict;
			}
			const localBinding = readBool(netRaw.allowLocalBinding);
			if (localBinding !== undefined) {
				if (isRepoScope && localBinding) {
					diagnostics.push(`${scope}: ignored network.allowLocalBinding=true (forbidden in repo scope)`);
				} else {
					config.network.allowLocalBinding = localBinding;
				}
			}
			if (netRaw.allowUnixSockets !== undefined) {
				if (isRepoScope) diagnostics.push(`${scope}: ignored network.allowUnixSockets (forbidden in repo scope)`);
				else {
					config.network.allowUnixSockets.push(
						...readStringArray(netRaw.allowUnixSockets).map((p) => expandHomePath(p, home, cwd)),
					);
				}
			}
			if (netRaw.allowAllUnixSockets !== undefined) {
				if (isRepoScope)
					diagnostics.push(`${scope}: ignored network.allowAllUnixSockets (forbidden in repo scope)`);
				else config.network.allowAllUnixSockets = netRaw.allowAllUnixSockets === true;
			}
			const httpPort = readPort(netRaw.httpProxyPort);
			if (httpPort !== undefined && !isRepoScope) config.network.httpProxyPort = httpPort;
			const socksPort = readPort(netRaw.socksProxyPort);
			if (socksPort !== undefined && !isRepoScope) config.network.socksProxyPort = socksPort;
			if (netRaw.allowMachLookup !== undefined && !isRepoScope) {
				config.network.allowMachLookup.push(...readStringArray(netRaw.allowMachLookup));
			}
			const weaker = readBool(netRaw.enableWeakerNetworkIsolation);
			if (weaker !== undefined && !isRepoScope) config.network.enableWeakerNetworkIsolation = weaker;
			if (isRecord(netRaw.tlsTerminate)) {
				const tlsEnabled = readBool(netRaw.tlsTerminate.enabled);
				const nextTls: SandboxTlsTerminateConfig = {
					enabled: tlsEnabled ?? config.network.tlsTerminate?.enabled ?? false,
					caCertPath: config.network.tlsTerminate?.caCertPath,
					caKeyPath: config.network.tlsTerminate?.caKeyPath,
				};
				if (netRaw.tlsTerminate.caCertPath !== undefined || netRaw.tlsTerminate.caKeyPath !== undefined) {
					if (isRepoScope) {
						diagnostics.push(
							`${scope}: ignored network.tlsTerminate.{caCertPath,caKeyPath} (forbidden in repo scope)`,
						);
					} else {
						const cert = readString(netRaw.tlsTerminate.caCertPath);
						const key = readString(netRaw.tlsTerminate.caKeyPath);
						if (cert) nextTls.caCertPath = expandHomePath(cert, home, cwd);
						if (key) nextTls.caKeyPath = expandHomePath(key, home, cwd);
					}
				}
				config.network.tlsTerminate = nextTls;
			}
		}

		if (isRecord(raw.credentials)) {
			const credRaw = raw.credentials;
			if (credRaw.allowPlaintextInject !== undefined) {
				if (isRepoScope) {
					diagnostics.push(`${scope}: ignored credentials.allowPlaintextInject (forbidden in repo scope)`);
				} else {
					config.credentials.allowPlaintextInject = credRaw.allowPlaintextInject === true;
				}
			}
			for (const rule of parseEnvCredentialRules(credRaw.envVars)) {
				if (isRepoScope && rule.mode === "mask") {
					diagnostics.push(
						`${scope}: ignored credentials.envVars mask rule for ${rule.name} (forbidden in repo scope)`,
					);
					continue;
				}
				const existing = envCreds.get(rule.name);
				if (existing && existing.rule.mode === "deny" && rule.mode === "mask" && !isManaged) continue;
				envCreds.set(rule.name, { rule, scope });
			}
			for (const rule of parseFileCredentialRules(credRaw.files, home, cwd)) {
				if (isRepoScope && rule.mode === "mask") {
					diagnostics.push(
						`${scope}: ignored credentials.files mask rule for ${rule.path} (forbidden in repo scope)`,
					);
					continue;
				}
				const key = realpathOr(rule.path);
				const existing = fileCreds.get(key);
				if (existing && existing.rule.mode === "deny" && rule.mode === "mask" && !isManaged) continue;
				fileCreds.set(key, { rule, scope });
			}
		}
	}

	// Enforce platform allowlist from managed settings.
	if (config.enabledPlatforms && config.enabledPlatforms.length > 0 && !config.enabledPlatforms.includes(platform)) {
		config.enabled = false;
		diagnostics.push(`sandbox disabled: platform "${platform}" not in managed enabledPlatforms`);
	}

	// Apply default filesystem boundaries.
	const defaultAllowWrite: string[] = [realpathOr(cwd), realpathOr(projectDir)];
	if (mainRepoDir !== projectDir) defaultAllowWrite.push(realpathOr(mainRepoDir));
	if (options.additionalDirectories) {
		for (const dir of options.additionalDirectories)
			defaultAllowWrite.push(realpathOr(expandHomePath(dir, home, cwd)));
	}
	if (options.sessionTmpDir) defaultAllowWrite.push(realpathOr(options.sessionTmpDir));

	const implicitDenyWrite: string[] = [];
	for (const base of dedupe([cwd, projectDir])) {
		for (const rel of IMPLICIT_PROJECT_DENY_WRITE) implicitDenyWrite.push(path.join(base, rel));
	}
	for (const rel of IMPLICIT_HOME_DENY_WRITE) implicitDenyWrite.push(path.join(home, rel));
	implicitDenyWrite.push(getAgentDir(), managedSettingsFile());

	const implicitDenyRead: string[] = [];
	for (const rel of IMPLICIT_HOME_DENY_DIRS) implicitDenyRead.push(path.join(home, rel));
	for (const rel of IMPLICIT_HOME_DENY_FILES) implicitDenyRead.push(path.join(home, rel));
	implicitDenyRead.push(...findWorkspaceEnvFiles(dedupe([cwd, projectDir])));

	config.filesystem.allowWrite = dedupe([...defaultAllowWrite, ...config.filesystem.allowWrite]);
	config.filesystem.denyWrite = dedupe([...implicitDenyWrite, ...config.filesystem.denyWrite]);
	config.filesystem.denyRead = dedupe([...implicitDenyRead, ...config.filesystem.denyRead]);
	config.filesystem.allowRead = dedupe(config.filesystem.allowRead);
	config.network.allowedDomains = dedupe(config.network.allowedDomains);
	config.network.deniedDomains = dedupe(config.network.deniedDomains);
	config.network.allowUnixSockets = dedupe(config.network.allowUnixSockets);
	config.network.allowMachLookup = dedupe(config.network.allowMachLookup);
	config.credentials.envVars = [...envCreds.values()].map((v) => v.rule);
	config.credentials.files = [...fileCreds.values()].map((v) => v.rule);

	return { config, locks, diagnostics };
}
