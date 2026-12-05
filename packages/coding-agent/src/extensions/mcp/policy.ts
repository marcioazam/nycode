/**
 * Enterprise MCP governance: `managed-mcp.json` exclusive server sets and
 * `managed-settings.json` allow/deny policies (`allowManagedMcpServersOnly`,
 * `allowedMcpServers`, `deniedMcpServers`).
 */

import { existsSync, readFileSync } from "node:fs";
import { mcpNamespace } from "@nycode/mcp";
import { type McpServerConfig, validateMcpServerConfig } from "../../core/mcp/mcp-servers.ts";
import { stripBom } from "../../text/bom.ts";
import { managedMcpPath } from "../_shared/settings/managed-settings.ts";
import { isRecord } from "../_shared/util/values.ts";

export interface McpServerRule {
	serverName?: string;
	serverCommand?: string[];
	serverUrl?: string;
}

export interface ManagedMcpPolicy {
	allowManagedMcpServersOnly?: boolean;
	allowedMcpServers?: McpServerRule[];
	deniedMcpServers?: McpServerRule[];
}

export interface ManagedMcpServerEntry {
	name: string;
	config: McpServerConfig;
	source: string;
	scope: "managed";
}

export interface ManagedMcpFileResult {
	/** True whenever managed-mcp.json exists on disk (even if malformed: fail-closed). */
	exclusive: boolean;
	servers: ManagedMcpServerEntry[];
	errors: string[];
}

function parseRule(raw: unknown): McpServerRule | undefined {
	if (!isRecord(raw)) return undefined;
	if (typeof raw.serverName === "string" && raw.serverName.length > 0) {
		return { serverName: raw.serverName };
	}
	if (
		Array.isArray(raw.serverCommand) &&
		raw.serverCommand.length > 0 &&
		raw.serverCommand.every((part) => typeof part === "string")
	) {
		return { serverCommand: [...raw.serverCommand] };
	}
	if (typeof raw.serverUrl === "string" && raw.serverUrl.length > 0) {
		return { serverUrl: raw.serverUrl };
	}
	return undefined;
}

function parseRuleList(raw: unknown): McpServerRule[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const rules: McpServerRule[] = [];
	for (const item of raw) {
		const parsed = parseRule(item);
		if (parsed) rules.push(parsed);
	}
	return rules;
}

export function parseManagedMcpPolicy(managed: Record<string, unknown>): ManagedMcpPolicy {
	const policy: ManagedMcpPolicy = {};
	if (managed.allowManagedMcpServersOnly === true) policy.allowManagedMcpServersOnly = true;
	const allowed = parseRuleList(managed.allowedMcpServers);
	if (allowed !== undefined) policy.allowedMcpServers = allowed;
	const denied = parseRuleList(managed.deniedMcpServers);
	if (denied !== undefined) policy.deniedMcpServers = denied;
	return policy;
}

/** Linear-time `*` glob matcher (zero RegExp, immune to backtracking ReDoS). */
function urlPatternMatches(pattern: string, url: string): boolean {
	let p = 0;
	let u = 0;
	let starIdx = -1;
	let matchIdx = 0;
	while (u < url.length) {
		if (p < pattern.length && pattern[p] === "*") {
			starIdx = p++;
			matchIdx = u;
		} else if (p < pattern.length && pattern[p] === url[u]) {
			p++;
			u++;
		} else if (starIdx !== -1) {
			p = starIdx + 1;
			u = ++matchIdx;
		} else {
			return false;
		}
	}
	while (p < pattern.length && pattern[p] === "*") p++;
	return p === pattern.length;
}

export function matchesMcpServerRule(entry: { name: string; config: McpServerConfig }, rule: McpServerRule): boolean {
	if (rule.serverName !== undefined) {
		return entry.name === rule.serverName;
	}
	if (rule.serverCommand !== undefined) {
		// Stored wire config union: stdio entries carry `command`, HTTP entries carry `url`.
		if (!("command" in entry.config)) return false;
		const argv = [entry.config.command, ...(entry.config.args ?? [])];
		return argv.length === rule.serverCommand.length && argv.every((part, idx) => part === rule.serverCommand?.[idx]);
	}
	if (rule.serverUrl !== undefined) {
		if (!("url" in entry.config)) return false;
		return urlPatternMatches(rule.serverUrl, entry.config.url);
	}
	return false;
}

export function filterMcpServersByPolicy<T extends { name: string; config: McpServerConfig; scope?: string }>(
	entries: readonly T[],
	policy: ManagedMcpPolicy,
): { allowed: T[]; blocked: Array<{ name: string; reason: string }> } {
	const allowed: T[] = [];
	const blocked: Array<{ name: string; reason: string }> = [];
	for (const entry of entries) {
		if (policy.allowManagedMcpServersOnly === true && entry.scope !== "managed") {
			blocked.push({ name: entry.name, reason: "blocked by allowManagedMcpServersOnly" });
			continue;
		}
		if (policy.deniedMcpServers?.some((rule) => matchesMcpServerRule(entry, rule))) {
			blocked.push({ name: entry.name, reason: "blocked by deniedMcpServers" });
			continue;
		}
		if (policy.allowedMcpServers !== undefined && entry.scope !== "managed") {
			const matched = policy.allowedMcpServers.some((rule) => matchesMcpServerRule(entry, rule));
			if (!matched) {
				blocked.push({ name: entry.name, reason: "not matched by allowedMcpServers" });
				continue;
			}
		}
		allowed.push(entry);
	}
	return { allowed, blocked };
}

export function isManagedMcpActive(filePath: string = managedMcpPath()): boolean {
	return existsSync(filePath);
}

/**
 * Load `managed-mcp.json` when present. If the file exists on disk, it is exclusive:
 * any parse or schema error fails closed (returns `exclusive: true, servers: []`).
 */
export function loadManagedMcpFile(filePath: string = managedMcpPath()): ManagedMcpFileResult {
	if (!existsSync(filePath)) return { exclusive: false, servers: [], errors: [] };
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(readFileSync(filePath, "utf8")));
	} catch (error) {
		return {
			exclusive: true,
			servers: [],
			errors: [`${filePath}: ${error instanceof Error ? error.message : String(error)}`],
		};
	}
	if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
		return {
			exclusive: true,
			servers: [],
			errors: [`${filePath}: expected an object with an "mcpServers" object`],
		};
	}
	const servers = new Map<string, ManagedMcpServerEntry>();
	const errors: string[] = [];
	for (const [name, value] of Object.entries(parsed.mcpServers)) {
		const config = validateMcpServerConfig(name, value);
		if (typeof config === "string") {
			errors.push(`${filePath}: ${config}`);
			continue;
		}
		const clash = [...servers.keys()].find((other) => other !== name && mcpNamespace(other) === mcpNamespace(name));
		if (clash) {
			errors.push(`${filePath}: server "${name}" conflicts with "${clash}"`);
			continue;
		}
		servers.set(name, { name, config, source: filePath, scope: "managed" });
	}
	return { exclusive: true, servers: [...servers.values()], errors };
}
