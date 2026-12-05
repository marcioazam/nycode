// A private TMPDIR for each subagent child: the child makes `<base>/nycode-scratch/<pid>-<id>/` (0700) with a manifest
// of its pid and process start token, points TMPDIR there so its tools write their temporary files inside, and
// removes it on exit. Each child owns its own directory because a background child may outlive its parent. A sweep
// removes the directory of a dead owner and never one it cannot prove dead: the pid is gone (ESRCH), or it now
// belongs to another process (a different start token, PID reuse).
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** The directory a process owns and the identity that proves it is still the owner. */
export interface ScratchLease {
	readonly dir: string;
	readonly pid: number;
	readonly processStartToken: string;
}

type Env = Record<string, string | undefined>;

const SCRATCH = "nycode-scratch";
const MANIFEST = "manifest.json";
/** Keeps every descendant's scratch under the first base: a child's TMPDIR is already a scratch directory. */
const BASE_ENV = "NYCODE_SCRATCH_BASE";

/** Gives this child process its scratch TMPDIR (the main session keeps the system one); the lease, or undefined.
 * The directory is deleted when the child exits, so a parent must not ask the child to leave files there. */
export function enterScratch(env: Env = process.env): ScratchLease | undefined {
	if (env.NYCODE_SUBAGENT !== "1" || env.NYCODE_SUBAGENT_SCRATCH === "0") return undefined;
	const base = env[BASE_ENV] || os.tmpdir();
	sweepScratch(base);
	const lease = createScratch(base, process.pid);
	env[BASE_ENV] = base;
	env.TMPDIR = lease.dir;
	process.once("exit", () => {
		try {
			fs.rmSync(lease.dir, { recursive: true, force: true });
		} catch {
			// Best-effort cleanup on process exit
		}
	});
	return lease;
}

/** Makes `<base>/nycode-scratch/<pid>-<id>` (0700) with the owner's manifest. */
export function createScratch(base: string, pid: number): ScratchLease {
	const root = path.join(base, SCRATCH);
	const existingRoot = fs.lstatSync(root, { throwIfNoEntry: false });
	if (existingRoot) {
		if (existingRoot.isSymbolicLink() || !existingRoot.isDirectory()) {
			throw new Error(`Refusing scratch root "${root}": must be a real directory`);
		}
		if (process.platform !== "win32") {
			const uid = process.getuid?.();
			if (uid !== undefined && existingRoot.uid !== uid) {
				throw new Error(`Refusing scratch root "${root}": not owned by uid ${uid}`);
			}
		}
	} else {
		fs.mkdirSync(root, { recursive: true, mode: 0o700 });
	}
	const dir = path.join(root, `${pid}-${randomUUID().slice(0, 8)}`);
	fs.mkdirSync(dir, { mode: 0o700 });
	const lease: ScratchLease = { dir, pid, processStartToken: processStartToken(pid) ?? "" };
	fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({ pid, processStartToken: lease.processStartToken }), {
		mode: 0o600,
	});
	return lease;
}

/** Whether the owner of a manifest is still running (true when that cannot be disproved). */
export type Liveness = (pid: number, token: string) => boolean;

/** Removes the scratch directories under `base` whose owner is proven gone; returns the ones removed. */
export function sweepScratch(base: string, alive: Liveness = ownerAlive): string[] {
	const root = path.join(base, SCRATCH);
	const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
	if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(root, { withFileTypes: true });
	} catch {
		return []; // no scratch root yet
	}
	const removed: string[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const dir = path.join(root, entry.name);
		const owner = readManifest(dir);
		if (owner === undefined || owner.pid === process.pid || alive(owner.pid, owner.token)) continue;
		fs.rmSync(dir, { recursive: true, force: true });
		removed.push(dir);
	}
	return removed;
}

/** The owner recorded in `dir`, or undefined when the manifest is missing or unreadable (the directory is kept). */
function readManifest(dir: string): { pid: number; token: string } | undefined {
	try {
		const manifestPath = path.join(dir, MANIFEST);
		const st = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
		if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
		const raw: unknown = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
		if (typeof raw !== "object" || raw === null) return undefined;
		const { pid, processStartToken: token } = raw as { pid?: unknown; processStartToken?: unknown };
		return Number.isInteger(pid) && typeof token === "string" ? { pid: pid as number, token } : undefined;
	} catch {
		return undefined;
	}
}

/** Alive unless the pid is gone (ESRCH) or both start tokens are known and differ (the pid was reused). */
export function ownerAlive(pid: number, token: string): boolean {
	try {
		process.kill(pid, 0);
	} catch (error) {
		// EPERM: the pid runs under another user, so it exists
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
	const now = processStartToken(pid);
	return token === "" || now === undefined || now === token;
}

/**
 * When `pid` started, as text that changes when the pid is reused: Linux's boot id plus the start time in clock ticks
 * (`/proc/<pid>/stat` field 22); elsewhere `ps -o lstart=`. Undefined when neither can be read.
 */
export function processStartToken(pid: number): string | undefined {
	try {
		const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
		// the command name (field 2) may hold spaces and parentheses: count fields after its closing parenthesis
		const closeParen = stat.lastIndexOf(")");
		if (closeParen !== -1) {
			const fields = stat.slice(closeParen + 2).split(" ");
			const startTicks = fields[19];
			if (startTicks !== undefined && startTicks.length > 0) {
				const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
				return `${boot}:${startTicks}`;
			}
		}
	} catch {
		// not Linux, or the pid is gone
	}
	try {
		const out = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", timeout: 2000 }).trim();
		return out === "" ? undefined : out;
	} catch {
		return undefined;
	}
}
