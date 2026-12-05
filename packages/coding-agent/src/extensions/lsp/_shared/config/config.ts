import fs from "node:fs/promises";
import path from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "../../../../config.ts";
import type { ExtensionContext } from "../../../../core/extensions/types.ts";
import { findUp } from "../paths.ts";
import type { ConfigLayer, LoadedConfig, LspServerConfig, MatchableConfig } from "../types.ts";
import { askProjectConfigTrust, isHashTrusted, sha256 } from "./trust.ts";

function asObject(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function cleanStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.filter((item): item is string => typeof item === "string");
}

function cleanStringRecord(value: unknown): Record<string, string> | undefined {
	const object = asObject(value);
	if (!object) return undefined;
	const out: Record<string, string> = {};
	for (const [key, recordValue] of Object.entries(object)) {
		if (key === "__proto__") continue;
		if (typeof recordValue === "string") out[key] = recordValue;
	}
	return out;
}

function cleanNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cleanBoolean(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function cleanMatchableFields(object: Record<string, unknown>): MatchableConfig | undefined {
	if (typeof object.id !== "string" || object.id.trim() === "") return undefined;
	const enabled = cleanBoolean(object.enabled);
	const include = cleanStringArray(object.include);
	const exclude = cleanStringArray(object.exclude);
	const rootMarkers = cleanStringArray(object.rootMarkers);
	const maxFileSizeBytes = cleanNumber(object.maxFileSizeBytes);
	return {
		id: object.id,
		...(enabled !== undefined ? { enabled } : {}),
		...(include !== undefined ? { include } : {}),
		...(exclude !== undefined ? { exclude } : {}),
		...(rootMarkers !== undefined ? { rootMarkers } : {}),
		...(maxFileSizeBytes !== undefined ? { maxFileSizeBytes } : {}),
	};
}

function parseLspItems(parsed: unknown): LspServerConfig[] {
	const root = asObject(parsed);
	const servers = Array.isArray(root?.servers) ? root.servers : [];
	const out: LspServerConfig[] = [];

	for (const item of servers) {
		const object = asObject(item);
		if (!object) continue;
		const bin = typeof object.bin === "string" ? object.bin : "";
		if (object.enabled !== false && bin.trim() === "") continue;

		const base = cleanMatchableFields(object);
		if (!base) continue;
		const args = cleanStringArray(object.args);
		const cwd = typeof object.cwd === "string" ? object.cwd : undefined;
		const env = cleanStringRecord(object.env);
		const config = typeof object.config === "string" ? object.config : undefined;
		const languageIdByExtension = cleanStringRecord(object.languageIdByExtension);
		const startupTimeoutMs = cleanNumber(object.startupTimeoutMs);
		const diagnosticsWaitMs = cleanNumber(object.diagnosticsWaitMs);
		out.push({
			...base,
			bin,
			...(args !== undefined ? { args } : {}),
			...(cwd !== undefined ? { cwd } : {}),
			...(env !== undefined ? { env } : {}),
			...(config !== undefined ? { config } : {}),
			...(languageIdByExtension !== undefined ? { languageIdByExtension } : {}),
			...(startupTimeoutMs !== undefined ? { startupTimeoutMs } : {}),
			...(diagnosticsWaitMs !== undefined ? { diagnosticsWaitMs } : {}),
			...(object.initializationOptions !== undefined ? { initializationOptions: object.initializationOptions } : {}),
			...(object.settings !== undefined ? { settings: object.settings } : {}),
		});
	}

	return out;
}

async function readJsonLayer<TItem extends MatchableConfig>(options: {
	scope: "global" | "project";
	filePath: string;
	parseItems: (parsed: unknown) => TItem[];
}): Promise<ConfigLayer<TItem> | undefined> {
	let raw: string;
	try {
		raw = await fs.readFile(options.filePath, "utf8");
	} catch (error) {
		if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
		throw error;
	}

	const parsed = JSON.parse(raw) as unknown;
	return {
		scope: options.scope,
		path: options.filePath,
		dir: path.dirname(options.filePath),
		raw,
		hash: sha256(raw),
		items: options.parseItems(parsed),
	};
}

function mergeLayers<TItem extends MatchableConfig>(layers: ConfigLayer<TItem>[]): TItem[] {
	const byId = new Map<string, TItem>();
	for (const layer of layers) {
		for (const item of layer.items) {
			if (item.enabled === false) {
				byId.delete(item.id);
				continue;
			}
			byId.set(item.id, item);
		}
	}
	return [...byId.values()];
}

function binariesForLsp(items: LspServerConfig[]): string[] {
	return items.map((item) => item.bin).filter(Boolean);
}

export async function loadLspConfig(ctx: ExtensionContext): Promise<LoadedConfig<LspServerConfig>> {
	const warnings: string[] = [];
	const layers: ConfigLayer<LspServerConfig>[] = [];
	const globalPath = path.join(getAgentDir(), "lsp.json");

	try {
		const globalLayer = await readJsonLayer({ scope: "global", filePath: globalPath, parseItems: parseLspItems });
		if (globalLayer) layers.push(globalLayer);
	} catch (error) {
		warnings.push(`Failed to load global lsp config: ${error instanceof Error ? error.message : String(error)}`);
	}

	const projectPath = findUp(ctx.cwd, path.join(CONFIG_DIR_NAME, "lsp.json"));
	if (projectPath) {
		try {
			const projectLayer = await readJsonLayer({
				scope: "project",
				filePath: projectPath,
				parseItems: parseLspItems,
			});
			if (projectLayer) {
				const decision = await askProjectConfigTrust({
					ctx,
					kind: "lsp",
					configPath: projectLayer.path,
					hash: projectLayer.hash,
					binaries: binariesForLsp(projectLayer.items),
				});
				if (decision.trusted) layers.push(projectLayer);
				else warnings.push(`${projectLayer.path}: ${decision.reason ?? "project-local config rejected"}`);
			}
		} catch (error) {
			warnings.push(`Failed to load project lsp config: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	return { items: mergeLayers(layers), layers, warnings };
}

/**
 * Checks whether at least one enabled LSP server is configured globally or in the project,
 * without prompting for project config trust (never blocks startup).
 */
export async function hasConfiguredLspServers(cwd: string): Promise<boolean> {
	const globalPath = path.join(getAgentDir(), "lsp.json");
	let globalLayer: ConfigLayer<LspServerConfig> | undefined;
	try {
		globalLayer = await readJsonLayer({ scope: "global", filePath: globalPath, parseItems: parseLspItems });
	} catch {
		globalLayer = undefined;
	}

	const projectPath = findUp(cwd, path.join(CONFIG_DIR_NAME, "lsp.json"));
	let projectLayer: ConfigLayer<LspServerConfig> | undefined;
	if (projectPath) {
		try {
			projectLayer = await readJsonLayer({ scope: "project", filePath: projectPath, parseItems: parseLspItems });
		} catch {
			projectLayer = undefined;
		}
	}

	if (projectLayer) {
		let trusted = false;
		try {
			trusted = await isHashTrusted("lsp", projectLayer.hash);
		} catch {
			trusted = false;
		}
		if (trusted) {
			const layers = globalLayer ? [globalLayer, projectLayer] : [projectLayer];
			return mergeLayers(layers).length > 0;
		}
		if (globalLayer && mergeLayers([globalLayer]).length > 0) return true;
		return projectLayer.items.some((item) => item.enabled !== false && item.bin.trim() !== "");
	}

	return globalLayer ? mergeLayers([globalLayer]).length > 0 : false;
}
