import { relativeInside } from "./input-validation.ts";

export type EvalCliOptions = {
	provider: string;
	model: string;
	runsPerVariant: number;
	requestedFiles: string[];
	discoveryArgs: string[];
};

const RUNNER_OPTIONS = new Set(["--provider", "--model", "--runs-per-variant"]);
const FILTER_OPTIONS = new Set(["-t", "--testNamePattern"]);

/** Parses `eval:docs` arguments; NYCODE_PROVIDER, NYCODE_MODEL and NYCODE_EVAL_RUNS_PER_VARIANT are the defaults. */
export function parseEvalCli(
	args: readonly string[],
	environment: { NYCODE_PROVIDER?: string; NYCODE_MODEL?: string; NYCODE_EVAL_RUNS_PER_VARIANT?: string },
): EvalCliOptions {
	let provider: string | undefined;
	let model: string | undefined;
	let runsText: string | undefined;
	let cliSelectedModel = false;
	const requestedFiles: string[] = [];
	const discoveryArgs: string[] = [];

	const pending = [...args];
	for (let argument = pending.shift(); argument !== undefined; argument = pending.shift()) {
		if (argument.endsWith(".docs.eval.ts")) {
			requestedFiles.push(argument);
			continue;
		}
		if (FILTER_OPTIONS.has(argument)) {
			const value = pending.shift();
			if (!value) throw new Error(`Missing value for ${argument}.`);
			discoveryArgs.push(argument, value);
			continue;
		}
		if (argument.startsWith("--testNamePattern=")) {
			if (argument.length === "--testNamePattern=".length) throw new Error("Missing value for --testNamePattern.");
			discoveryArgs.push(argument);
			continue;
		}

		const equals = argument.indexOf("=");
		const name = equals === -1 ? argument : argument.slice(0, equals);
		if (RUNNER_OPTIONS.has(name)) {
			const value = equals === -1 ? pending.shift() : argument.slice(equals + 1);
			if (!value || (equals === -1 && value.startsWith("-"))) throw new Error(`Missing value for ${name}.`);
			if (name === "--provider") provider = value;
			else if (name === "--model") model = value;
			else runsText = value;
			if (name !== "--runs-per-variant") cliSelectedModel = true;
			continue;
		}
		throw new Error(`Unsupported eval argument: ${argument}`);
	}

	provider = provider?.trim() || undefined;
	model = model?.trim() || undefined;
	if (cliSelectedModel) {
		if (!provider || !model) throw new Error("CLI model selection requires both --provider and --model.");
	} else {
		provider = environment.NYCODE_PROVIDER?.trim() || undefined;
		model = environment.NYCODE_MODEL?.trim() || undefined;
		if (Boolean(provider) !== Boolean(model))
			throw new Error("Set both NYCODE_PROVIDER and NYCODE_MODEL, or neither.");
		if (!provider || !model) throw new Error("Set NYCODE_PROVIDER and NYCODE_MODEL, or pass --provider and --model.");
	}

	const configuredRuns = (runsText ?? environment.NYCODE_EVAL_RUNS_PER_VARIANT)?.trim();
	const runsPerVariant = configuredRuns ? Number(configuredRuns) : 1;
	if (!Number.isSafeInteger(runsPerVariant) || runsPerVariant < 1) {
		throw new Error("Runs per variant must be a positive integer.");
	}

	return { provider, model, runsPerVariant, requestedFiles, discoveryArgs };
}

/** The `/`-separated path of `path` relative to `packageRoot`; rejects paths outside it. */
export function packageRelativePath(packageRoot: string, path: string): string {
	const inside = relativeInside(packageRoot, path);
	if (inside === undefined) throw new Error(`Eval file must be inside ${packageRoot}: ${path}`);
	return inside.replaceAll("\\", "/");
}
