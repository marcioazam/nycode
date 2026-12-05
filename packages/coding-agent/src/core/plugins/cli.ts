/**
 * CLI handler for `nycode plugin <install|uninstall|update|validate|list|details|prune|configure>`.
 * Designed to be dispatched from `src/main.ts` and invoked in-session from `/plugin`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "../../config.ts";
import type { ManagedExtensionPolicy } from "../extensions/types.ts";
import {
	configurePluginSecret,
	getPluginDetails,
	installPluginFromMarketplace,
	listInstalledPlugins,
	pruneOrphanedPlugins,
	uninstallPlugin,
} from "./installer.ts";
import { validatePluginDirectory } from "./validator.ts";

export interface PluginCliOptions {
	agentDir?: string;
	cwd?: string;
	policy?: ManagedExtensionPolicy;
	fetchImpl?: typeof fetch;
	skipNpmInstall?: boolean;
}

export interface PluginCliResult {
	exitCode: number;
	output: string;
	error?: string;
}

const USAGE = [
	"Usage: nycode plugin <subcommand>",
	"  install <name> --marketplace <dir>   Install a plugin from a marketplace",
	"  uninstall <id>                       Uninstall an installed plugin",
	"  update <name> --marketplace <dir>    Update an installed plugin",
	"  validate <dir>                       Run static AST/source security check",
	"  list                                 List installed plugins",
	"  details <id>                         Show plugin metadata, hooks, tools, and token estimate",
	"  prune                                Remove orphaned cached plugin versions",
	"  configure <id> <key>=<value>         Store a 0600 secret (CLAUDE_PLUGIN_OPTION_<KEY>)",
].join("\n");

function parseFlag(args: readonly string[], flag: string): { value?: string; rest: string[] } {
	const rest: string[] = [];
	let value: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) continue;
		if (arg === flag && i + 1 < args.length) {
			const next = args[++i];
			if (next !== undefined) value = next;
		} else if (arg.startsWith(`${flag}=`)) {
			value = arg.slice(flag.length + 1);
		} else {
			rest.push(arg);
		}
	}
	return value === undefined ? { rest } : { value, rest };
}

export async function runPluginCli(argv: readonly string[], options: PluginCliOptions = {}): Promise<PluginCliResult> {
	const agentDir = options.agentDir ?? getAgentDir();
	const cwd = options.cwd ?? process.cwd();
	const [sub = "list", ...rawArgs] = argv;

	try {
		switch (sub) {
			case "help":
			case "--help":
			case "-h":
				return { exitCode: 0, output: USAGE };

			case "list": {
				const records = listInstalledPlugins(agentDir);
				if (records.length === 0) {
					return { exitCode: 0, output: "No plugins installed." };
				}
				const lines = records.map((r) => `  ${r.id}  v${r.version}  (${r.installPath})`);
				return { exitCode: 0, output: `Installed plugins (${records.length}):\n${lines.join("\n")}` };
			}

			case "install":
			case "update": {
				const { value: marketplaceFlag, rest } = parseFlag(rawArgs, "--marketplace");
				const target = rest[0];
				if (!target) {
					return { exitCode: 1, output: "", error: `Missing plugin name. ${USAGE}` };
				}
				const atIdx = target.indexOf("@");
				const pluginName = atIdx >= 0 ? target.slice(0, atIdx) : target;
				const inlineMarketplace = atIdx >= 0 ? target.slice(atIdx + 1) : undefined;
				if (pluginName.trim().length === 0) {
					return { exitCode: 1, output: "", error: `Missing plugin name. ${USAGE}` };
				}
				const marketplaceRoot = marketplaceFlag
					? path.resolve(cwd, marketplaceFlag)
					: inlineMarketplace
						? path.resolve(cwd, inlineMarketplace)
						: undefined;
				if (!marketplaceRoot) {
					return {
						exitCode: 1,
						output: "",
						error: `Missing --marketplace <dir> for ${sub} "${pluginName}"`,
					};
				}
				const installed = await installPluginFromMarketplace({
					marketplaceRoot,
					pluginName,
					agentDir,
					...(options.policy !== undefined ? { policy: options.policy } : {}),
					...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
					...(options.skipNpmInstall !== undefined ? { skipNpmInstall: options.skipNpmInstall } : {}),
				});
				const renameNote = installed.renamedFrom ? ` (renamed from ${installed.renamedFrom})` : "";
				return {
					exitCode: 0,
					output: `${sub === "update" ? "Updated" : "Installed"} ${installed.record.id}@${installed.record.version}${renameNote} -> ${installed.record.installPath}`,
				};
			}

			case "uninstall": {
				const id = rawArgs[0];
				if (!id) return { exitCode: 1, output: "", error: "Missing plugin id for uninstall" };
				const removed = uninstallPlugin(id, agentDir);
				if (!removed) return { exitCode: 1, output: "", error: `Plugin "${id}" is not installed` };
				return { exitCode: 0, output: `Uninstalled ${id}` };
			}

			case "validate": {
				const targetDir = rawArgs[0] ? path.resolve(cwd, rawArgs[0]) : cwd;
				if (!fs.existsSync(targetDir)) {
					return { exitCode: 1, output: "", error: `Path does not exist: ${targetDir}` };
				}
				const report = validatePluginDirectory(targetDir);
				const lines = [
					`files: ${report.filesScanned}`,
					`hooks: ${report.hooks.length > 0 ? report.hooks.join(", ") : "(none)"}`,
					`tools: ${report.tools.length > 0 ? report.tools.join(", ") : "(none)"}`,
					`commands: ${report.commands.length > 0 ? report.commands.join(", ") : "(none)"}`,
					`calls: ${report.calls.length > 0 ? report.calls.join(", ") : "(none)"}`,
				];
				if (!report.ok) {
					for (const issue of report.issues) {
						lines.push(`error [${issue.rule}] ${issue.file}: ${issue.message}`);
					}
					return {
						exitCode: 1,
						output: lines.join("\n"),
						error: `Validation failed with ${report.issues.length} issue(s)`,
					};
				}
				return { exitCode: 0, output: `${lines.join("\n")}\nstatus: ok` };
			}

			case "details": {
				const id = rawArgs[0];
				if (!id) return { exitCode: 1, output: "", error: "Missing plugin id for details" };
				const details = getPluginDetails(id, agentDir);
				if (!details) return { exitCode: 1, output: "", error: `Plugin "${id}" is not installed` };
				const lines = [
					`id: ${details.record.id}`,
					`version: ${details.record.version}`,
					`path: ${details.record.installPath}`,
					`hooks: ${details.validation.hooks.join(", ") || "(none)"}`,
					`tools: ${details.validation.tools.join(", ") || "(none)"}`,
					`estimated_tokens: ~${details.estimatedTokens}`,
					`configured_options: ${details.configuredSecretKeys.join(", ") || "(none)"}`,
				];
				return { exitCode: 0, output: lines.join("\n") };
			}

			case "prune": {
				const pruned = pruneOrphanedPlugins(agentDir);
				return {
					exitCode: 0,
					output: pruned.length > 0 ? `Pruned ${pruned.length} orphaned version(s).` : "Nothing to prune.",
				};
			}

			case "configure": {
				const id = rawArgs[0];
				const assignment = rawArgs[1];
				if (!id || !assignment || !assignment.includes("=")) {
					return { exitCode: 1, output: "", error: "Usage: nycode plugin configure <id> <KEY>=<VALUE>" };
				}
				const eq = assignment.indexOf("=");
				const key = assignment.slice(0, eq);
				const value = assignment.slice(eq + 1);
				const envName = configurePluginSecret(id, key, value, agentDir);
				return { exitCode: 0, output: `Stored secret for ${id} as ${envName} (mode 0600)` };
			}

			default:
				return { exitCode: 1, output: "", error: `Unknown plugin subcommand "${sub}".\n${USAGE}` };
		}
	} catch (err) {
		return {
			exitCode: 1,
			output: "",
			error: err instanceof Error ? err.message : String(err),
		};
	}
}
