// Bash commands that write a path the Edit tool protects: git's own metadata (`.git/hooks`, `.git/config`, refs, HEAD),
// the user-only STANDING.md of the memory store, and the fixed credential and control places (`~/.ssh`, the agent's
// settings.json, managed policy). `echo x > .git/hooks/pre-commit` is denied as
// `Write .git/hooks/pre-commit` is.
import type { Finding } from "../lex/tokens.ts";
import { abspath, expanduser, isabs, join, realpath } from "../py-path.ts";
import { gitMetadataFinding, protectedPlaceFinding, standingFinding } from "../rules/edit.ts";
import { QUOTED_PUNCT } from "../shlex.ts";
import { stripRedirects, targetDirs } from "./commands.ts";

const WRITE_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>", "<>"]);
/** Commands whose every operand is a path they write, create or remove. */
const EVERY_OPERAND = new Set(["rm", "unlink", "tee", "touch", "truncate", "chmod", "shred"]);
/** Commands whose last operand (or `-t DIR`) is the destination. */
const LAST_OPERAND = new Set(["cp", "mv", "install", "ln"]);

/** Findings of `name args` (and the redirections of `argv`) that write a protected path. */
export function protectedWriteFindings(name: string, argv: string[], args: string[], cwd: string): Finding[] {
	const targets: string[] = [];
	for (const [i, t] of argv.entries()) {
		const next = argv[i + 1];
		if (WRITE_REDIRECTS.has(t) && next !== undefined) targets.push(next);
	}
	const operands = stripRedirects(args).filter((a) => !a.startsWith("-"));
	if (EVERY_OPERAND.has(name)) targets.push(...operands);
	if (LAST_OPERAND.has(name)) {
		const dirs = targetDirs(args);
		targets.push(...(dirs.length > 0 ? dirs : operands.slice(-1)));
	}
	// `chmod` changes a mode, not content: `chmod 600 ~/.ssh/config` stays allowed (git metadata still is not).
	const modeOnly = new Set(name === "chmod" ? operands : []);
	const found: Finding[] = [];
	for (const rawTarget of targets) {
		const target = rawTarget.startsWith(QUOTED_PUNCT) ? rawTarget.slice(QUOTED_PUNCT.length) : rawTarget;
		if (target === "" || target.includes("\0")) continue;
		const raw = expanduser(target);
		const p = abspath(isabs(raw) ? raw : join(cwd || process.cwd(), raw));
		// The real path too: a symlink to the credentials folder is the same write.
		for (const form of new Set([p, realpath(p)])) {
			const hit =
				gitMetadataFinding(form) ??
				standingFinding(form) ??
				(modeOnly.has(rawTarget) ? undefined : protectedPlaceFinding(form));
			if (hit) {
				found.push(hit);
				break;
			}
		}
	}
	return found;
}
