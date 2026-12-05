// Command-line flags of the benchmark scripts.

/** The value after `flag` in the process arguments, or undefined without the flag. Throws when the value is missing. */
export function flagValue(flag: string): string | undefined {
	const index = process.argv.indexOf(flag);
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (value === undefined) throw new Error(`${flag} needs a value`);
	return value;
}
