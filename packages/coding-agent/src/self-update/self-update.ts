// Self-update through the package manager that installed Nycode, or a configured command: the plan (latest
// release against this version) and running it.

import { tmpdir } from "node:os";
import { delimiter, isAbsolute } from "node:path";
import chalk from "chalk";
import {
	APP_NAME,
	detectInstallChange,
	getPackageDir,
	getSelfUpdateUnavailableInstruction,
	makeConfiguredSelfUpdateCommand,
	PACKAGE_NAME,
	type SelfUpdateCommand,
	type SelfUpdatePackageTarget,
	VERSION,
} from "../config.ts";
import {
	formatVersionCheckError,
	getLatestNycodeRelease,
	isNewerPackageVersion,
} from "../management-http/version-check.ts";
import { spawnProcess, spawnProcessSync } from "../process/child-process.ts";
import { cleanupWindowsSelfUpdateQuarantine, quarantineWindowsNativeDependencies } from "./windows-self-update.ts";

export function printSelfUpdateUnavailable(
	npmCommand?: string[],
	updatePackageTarget: SelfUpdatePackageTarget = PACKAGE_NAME,
): void {
	console.error(`error: ${APP_NAME} cannot self-update this installation.`);
	console.error(getSelfUpdateUnavailableInstruction(PACKAGE_NAME, npmCommand, updatePackageTarget));
	console.error(
		`To make \`${APP_NAME} update\` run your own update command, set NYCODE_SELF_UPDATE_COMMAND or the selfUpdateCommand setting.`,
	);

	const entrypoint = process.argv[1];
	if (entrypoint) {
		console.error("");
		console.error(`Location of ${APP_NAME} executable: ${entrypoint}`);
	}
}

export function printSelfUpdateFallback(command: SelfUpdateCommand): void {
	console.error(chalk.dim(`If this keeps failing, run this command yourself: ${command.display}`));
}

export function printPnpmSelfUpdateMetadataHint(): void {
	console.error(chalk.yellow("If pnpm reports missing package versions, its cached registry metadata may be stale."));
	console.error(chalk.yellow(`Run \`pnpm store prune\` and retry \`${APP_NAME} update --self\`.`));
}

interface SelfUpdatePlan {
	packageName: string;
	installSpec: string;
	version: string;
	shouldRun: boolean;
}

export async function getSelfUpdatePlan(force: boolean): Promise<SelfUpdatePlan> {
	let latestRelease: Awaited<ReturnType<typeof getLatestNycodeRelease>>;
	try {
		latestRelease = await getLatestNycodeRelease(VERSION, { retry: true });
	} catch (error: unknown) {
		throw new Error(`Could not determine latest ${APP_NAME} version: ${formatVersionCheckError(error)}`, {
			cause: error,
		});
	}
	if (!latestRelease) {
		throw new Error(`Could not determine latest ${APP_NAME} version.`);
	}

	const packageName = PACKAGE_NAME;
	const installSpec = `${packageName}@${latestRelease.version}`;
	if (force || isNewerPackageVersion(latestRelease.version, VERSION)) {
		return { packageName, installSpec, version: latestRelease.version, shouldRun: true };
	}

	console.log(chalk.green(`${APP_NAME} is already up to date (v${VERSION})`));
	return { packageName, installSpec, version: latestRelease.version, shouldRun: false };
}

/** `PATH` without empty or relative entries, which resolve against whatever directory a command starts in. */
function absolutePathEntries(path: string | undefined): string | undefined {
	return path
		?.split(delimiter)
		.filter((entry) => isAbsolute(entry))
		.join(delimiter);
}

export async function runSelfUpdate(command: SelfUpdateCommand): Promise<void> {
	console.log(chalk.dim(`Updating ${APP_NAME} with ${command.display}...`));
	for (const step of command.steps ?? [command]) {
		await new Promise<void>((resolve, reject) => {
			// Run outside the current project so its .npmrc, node_modules/.bin and relative PATH entries
			// cannot redirect the install.
			const child = spawnProcess(step.command, step.args, {
				stdio: "inherit",
				cwd: tmpdir(),
				env: { ...process.env, PATH: absolutePathEntries(process.env.PATH) },
			});
			child.on("error", (error) => {
				reject(error);
			});
			child.on("close", (code, signal) => {
				if (code === 0) {
					resolve();
				} else if (signal) {
					reject(new Error(`${step.display} terminated by signal ${signal}`));
				} else {
					reject(new Error(`${step.display} exited with code ${code ?? "unknown"}`));
				}
			});
		});
	}
}

/** Run the user-configured self-update command, then report the version installed on disk. */
export async function runConfiguredSelfUpdate(argv: string[], plan: SelfUpdatePlan): Promise<void> {
	const command = makeConfiguredSelfUpdateCommand(argv, plan);
	try {
		await runSelfUpdate(command);
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : "Unknown self-update command error";
		console.error(chalk.red(`Error: ${message}`));
		process.exitCode = 1;
		return;
	}
	// Exit code 0 does not prove an update. Wrappers such as mise or Nix install each version into a
	// new directory and leave this installation untouched, so fall back to the Nycode on PATH.
	const change = detectInstallChange();
	const installedVersion =
		change?.kind === "updated" && change.version === plan.version ? change.version : readVersionOnPath();
	if (installedVersion === plan.version) {
		console.log(chalk.green(`Updated ${APP_NAME} from ${VERSION} to ${plan.version}`));
		return;
	}
	console.log(
		chalk.yellow(
			`Ran ${command.display}, but \`${APP_NAME} --version\` reports ${installedVersion ?? "no version"}, not ${plan.version}.`,
		),
	);
}

/** Version printed by `nycode --version` as resolved from PATH, the Nycode the user runs next. */
function readVersionOnPath(): string | undefined {
	// NYCODE_PACKAGE_DIR points at this installation and would make the new Nycode report the old version.
	const { NYCODE_PACKAGE_DIR: _, ...env } = process.env;
	const result = spawnProcessSync(APP_NAME, ["--version"], {
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "pipe"],
		env,
	});
	return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

export function prepareWindowsNpmSelfUpdate(): void {
	if (process.platform !== "win32") {
		return;
	}

	const packageDir = getPackageDir();
	cleanupWindowsSelfUpdateQuarantine(packageDir);
	quarantineWindowsNativeDependencies(packageDir);
}
