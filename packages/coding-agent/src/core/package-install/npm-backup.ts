// Backup of the shared npm project (`<installRoot>/package.json`, `package-lock.json`, `node_modules/<name>`) taken
// before an install or update, so a failed or unusable install can put the previous state back. The backup lives next
// to the install root, never inside `node_modules`, where npm would prune it as an extraneous package.

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const PROJECT_FILES = ["package.json", "package-lock.json"] as const;

export interface NpmBackup {
	/** Put the previous project files and packages back and delete the backup. Throws, keeping the backup, if it cannot. */
	restore(): void;
	/** The install succeeded: delete the backup. */
	discard(): void;
	readonly dir: string;
}

/** npm package name grammar: optional `@scope/`, then lowercase URL-safe characters; no `.`/`..` segment can match. */
const NPM_PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;

/** `<installRoot>/node_modules/<name>`, refusing a name outside the grammar or a path that leaves node_modules. */
function packageDir(installRoot: string, name: string): string {
	const modules = resolve(installRoot, "node_modules");
	const dir = resolve(modules, name);
	const inside = relative(modules, dir);
	if (!NPM_PACKAGE_NAME.test(name) || inside === "" || inside.startsWith("..") || resolve(inside) === inside) {
		throw new Error(`refusing to back up "${name}": not a valid npm package name`);
	}
	return dir;
}

/** Copy the project files and move each live `node_modules/<name>` into a sibling backup directory. */
export function backupNpmProject(
	installRoot: string,
	names: readonly string[],
	rename: (from: string, to: string) => void = renameSync,
): NpmBackup {
	const root = resolve(installRoot);
	for (const name of names) packageDir(root, name); // validate every name before touching the disk
	const dir = `${root}.backup.${Date.now()}-${randomUUID().slice(0, 8)}`;
	const liveOf = (name: string): string => packageDir(root, name);
	const savedOf = (name: string): string => join(dir, "node_modules", name);
	const hadPackage = new Set(names.filter((name) => existsSync(liveOf(name))));

	// Only the named packages are restored: dependencies npm hoisted or changed elsewhere in node_modules are not.
	const restore = (): void => {
		for (const name of names) {
			if (existsSync(savedOf(name))) {
				rmSync(liveOf(name), { recursive: true, force: true });
				mkdirSync(dirname(liveOf(name)), { recursive: true });
				rename(savedOf(name), liveOf(name));
			} else if (!hadPackage.has(name)) {
				// Not installed before: whatever npm left is the failed install.
				rmSync(liveOf(name), { recursive: true, force: true });
			}
		}
		for (const file of PROJECT_FILES) {
			const saved = join(dir, file);
			if (existsSync(saved)) copyFileSync(saved, join(root, file));
			else rmSync(join(root, file), { force: true });
		}
		rmSync(dir, { recursive: true, force: true });
	};

	mkdirSync(dir, { recursive: true });
	try {
		for (const file of PROJECT_FILES) {
			if (existsSync(join(root, file))) copyFileSync(join(root, file), join(dir, file));
		}
		for (const name of hadPackage) {
			mkdirSync(dirname(savedOf(name)), { recursive: true });
			rename(liveOf(name), savedOf(name));
		}
	} catch (error) {
		restore();
		throw error;
	}
	return { restore, discard: () => rmSync(dir, { recursive: true, force: true }), dir };
}
