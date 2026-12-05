import { isAbsolute, relative, resolve, sep } from "node:path";

/** Reads a decimal integer id from the environment: positive, or non-negative with `allowZero`. */
export function parseId(name: string, options?: { allowZero?: boolean; env?: NodeJS.ProcessEnv }): number {
	const raw = (options?.env ?? process.env)[name];
	const allowZero = options?.allowZero ?? false;
	const min = allowZero ? 0 : 1;
	const expected = allowZero ? "non-negative" : "positive";
	if (raw === undefined || !/^\d+$/.test(raw)) {
		throw new Error(`${name} must be a ${expected} integer.`);
	}
	const value = Number(raw);
	if (!Number.isSafeInteger(value) || value < min) {
		throw new Error(`${name} must be a ${expected} integer.`);
	}
	return value;
}

/** `path` relative to `root`, or undefined when it resolves outside `root` (parent, or another volume). */
export function relativeInside(root: string, path: string): string | undefined {
	const relativePath = relative(root, resolve(root, path));
	if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) return undefined;
	return relativePath;
}
