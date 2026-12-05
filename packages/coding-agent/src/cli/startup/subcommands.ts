// Subcommands main() runs before parsing the session flags: `auth`, packages, `config`, `mcp`, governance,
// `plugin`, `auto-mode`, and the background-session commands.

import { join } from "node:path";
import chalk from "chalk";
import { APP_NAME, getAgentDir } from "../../config.ts";
import { AuthStorage, ReadOnlyAuthStorage } from "../../core/auth/auth-storage.ts";
import { type BgCliSubcommand, runBgCliCommand } from "../../core/background-sessions/client.ts";
import type { InlineExtension } from "../../core/extensions/types.ts";
import { applyHttpProxySettings, configureHttpDispatcher } from "../../core/http/http-dispatcher.ts";
import { ModelRuntime } from "../../core/models/model-runtime.ts";
import { runAutoModeCommand } from "../../core/permissions/auto-classifier/cli.ts";
import { runPluginCli } from "../../core/plugins/cli.ts";
import { SettingsManager } from "../../core/settings/settings-manager.ts";
import { loadMcpCommand } from "../../extensions/mcp/cli/cli.lazy.ts";
import { handleConfigCommand, handlePackageCommand } from "../../package-manager-cli.ts";
import { parseArgs } from "../args/args.ts";
import {
	type AuthCheckResult,
	checkProviderAuth,
	createAuthCheckModelRuntime,
	getProviderCredential,
} from "../auth/auth-check.ts";
import {
	type AuthCommand,
	AuthCommandError,
	getAuthCommandName,
	getAuthCommandUsage,
	isAuthCommandHelp,
	parseAuthCommand,
	printAuthCommandHelp,
	validateAuthCommandArgs,
} from "../auth/auth-command.ts";
import { runAuthLogin } from "../auth/auth-login.ts";
import { runAuthLogout } from "../auth/auth-logout.ts";
import { createProcessLoginTerminal } from "../auth/auth-terminal.ts";
import { resolveCredentialForPrint } from "../auth/credential-print.ts";
import { handleGovernanceCommand } from "../governance-commands.ts";

const BG_SUBCOMMANDS: readonly BgCliSubcommand[] = ["agents", "attach", "logs", "stop", "kill", "rm", "respawn"];

function isBgCliSubcommand(value: string | undefined): value is BgCliSubcommand {
	return value !== undefined && (BG_SUBCOMMANDS as readonly string[]).includes(value);
}

async function runAuthLoginCommand(args: string[]): Promise<number> {
	const cwd = process.cwd();
	const agentDir = getAgentDir();
	const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
	configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
	const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false, signal: AbortSignal.timeout(15_000) });

	const controller = new AbortController();
	const interrupt = () => controller.abort();
	process.on("SIGINT", interrupt);
	try {
		return await runAuthLogin(args, {
			modelRuntime,
			terminal: createProcessLoginTerminal(interrupt),
			agentDir,
			cwd,
			getDeviceId: () => settingsManager.getOrCreateDeviceId(),
			signal: controller.signal,
		});
	} finally {
		process.off("SIGINT", interrupt);
	}
}

async function runAuthLogoutCommand(args: string[]): Promise<number> {
	const signal = AbortSignal.timeout(15_000);
	const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false, signal });
	return runAuthLogout(args, {
		modelRuntime,
		terminal: { write: (line) => console.log(line), error: (line) => console.error(line) },
		signal,
	});
}

export async function runAuthCommand(args: string[]): Promise<boolean> {
	if (isAuthCommandHelp(args)) {
		printAuthCommandHelp();
		return true;
	}
	if (args[0] === "auth" && args[1] === "login") {
		// main() already applied --offline.
		process.exitCode = await runAuthLoginCommand(args.slice(2).filter((arg) => arg !== "--offline"));
		return true;
	}
	if (args[0] === "auth" && args[1] === "logout") {
		process.exitCode = await runAuthLogoutCommand(args.slice(2).filter((arg) => arg !== "--offline"));
		return true;
	}

	let command: AuthCommand | undefined;
	try {
		command = parseAuthCommand(args);
	} catch (error) {
		const message = error instanceof AuthCommandError ? error.message : "Failed to parse auth command";
		console.error(chalk.red(`Error: ${message}`));
		process.exitCode = 1;
		return true;
	}
	if (!command) return false;

	const parsed = parseArgs(command.args);
	if (parsed.unknownFlags.size > 0) {
		const option = parsed.unknownFlags.keys().next().value;
		console.error(chalk.red(`Unknown option --${option} for "${getAuthCommandName(command.kind)}".`));
		console.error(chalk.dim(`Use "${APP_NAME} --help" or "${getAuthCommandUsage(command.kind)}".`));
		process.exitCode = 1;
		return true;
	}
	try {
		if (parsed.diagnostics.length > 0) {
			throw new AuthCommandError(parsed.diagnostics.map((diagnostic) => diagnostic.message).join("\n"));
		}
		if (command.kind !== "check") {
			const signal = AbortSignal.timeout(15_000);
			const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false, signal });
			const credential = await resolveCredentialForPrint(
				parsed,
				modelRuntime,
				command.kind,
				command.minExpiryMs,
				signal,
			);
			process.stdout.write(`${credential}\n`);
			return true;
		}

		const requestedAuth = validateAuthCommandArgs(parsed, command.kind);
		let result: AuthCheckResult;
		let credential: string | undefined;
		try {
			const credentials = command.noRefresh ? new ReadOnlyAuthStorage() : AuthStorage.create();
			const modelRuntime = await createAuthCheckModelRuntime(credentials);
			result = await checkProviderAuth(parsed, modelRuntime, { refresh: !command.noRefresh });
			if (command.credentials && result.status === "ready") {
				credential = await getProviderCredential(result.provider, modelRuntime, credentials, {
					refresh: !command.noRefresh,
				});
				if (!credential) {
					result = { status: "not_ready", provider: result.provider, reason: "credential_not_available" };
				}
			}
		} catch {
			result = {
				status: "invalid",
				provider: requestedAuth.provider ?? requestedAuth.model!,
				reason: "invalid_state",
			};
		}
		const output = command.json
			? JSON.stringify({ ...result, ...(credential ? { credentials: credential } : {}) })
			: (credential ?? result.status);
		process.stdout.write(`${output}\n`);
		process.exitCode = result.status === "ready" ? 0 : result.status === "not_ready" ? 1 : 2;
	} catch (error) {
		const message = error instanceof AuthCommandError ? error.message : "Failed to resolve credential";
		console.error(chalk.red(`Error: ${message}`));
		process.exitCode = command.kind === "check" ? 2 : 1;
	}
	return true;
}

/**
 * The tool subcommands (packages, `config`, `mcp`, governance, `plugin`, `auto-mode`, background sessions): true once
 * one ran.
 */
export async function runToolCommand(
	args: string[],
	context: { cwd: string; agentDir: string; extensionFactories: InlineExtension[] },
): Promise<boolean> {
	const { cwd, agentDir, extensionFactories } = context;
	if (await handlePackageCommand(args, { extensionFactories })) {
		const exitCode = process.exitCode ?? 0;
		if (process.platform === "win32" && exitCode === 0 && args[0] === "update") {
			// We normally prefer process.exit(0) for package commands so bad extensions cannot keep
			// one-shot commands alive. On Windows, Node can assert after fetch() if process.exit(0)
			// runs during teardown; let successful `nycode update` drain naturally instead.
			// https://github.com/nodejs/node/issues/56645
			return true;
		}
		process.exit(exitCode);
		// Unreachable in production; reached when tests mock process.exit. Without this return main()
		// would continue into the interactive session.
		return true;
	}

	if (await handleConfigCommand(args, { extensionFactories })) {
		return true;
	}

	if (args[0] === "mcp") {
		const { runMcpCommand } = await loadMcpCommand();
		process.exitCode = await runMcpCommand(args.slice(1), { cwd, agentDir });
		return true;
	}

	if (await handleGovernanceCommand(args, { cwd, agentDir })) {
		return true;
	}

	if (args[0] === "plugin") {
		const res = await runPluginCli(args.slice(1), { cwd, agentDir });
		if (res.output) console.log(res.output);
		if (res.error) console.error(chalk.red(`Error: ${res.error}`));
		process.exitCode = res.exitCode;
		return true;
	}

	if (args[0] === "auto-mode") {
		process.exitCode = await runAutoModeCommand(args.slice(1), {
			cwd,
			settingsFile: join(agentDir, "settings.json"),
		});
		return true;
	}

	if (isBgCliSubcommand(args[0])) {
		process.exitCode = await runBgCliCommand(args[0], args.slice(1), { agentDir });
		return true;
	}
	return false;
}
