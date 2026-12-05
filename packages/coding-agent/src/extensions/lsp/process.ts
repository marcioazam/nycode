import type { ChildProcess } from "node:child_process";
import { killProcessTree } from "../../process/shell.ts";

// Node sets `child.killed` once a signal is *sent*, not when the process exits; a server that
// ignores SIGTERM would never be SIGKILLed. Liveness is exit state. The timer is unref'd: while
// the child lives its stdio pipes hold the event loop, so it still fires; once dead nothing is owed.
const isAlive = (c: ChildProcess): boolean => c.exitCode === null && c.signalCode === null;

export function terminateChild(child: ChildProcess, graceMs = 2_000): void {
	if (!isAlive(child)) return;
	if (process.platform === "win32") {
		// cross-spawn starts .cmd shims through cmd.exe; killing only that shim would leave the server
		// running. Windows signals are all TerminateProcess, so the tree kill is the only stage needed.
		if (child.pid !== undefined) {
			killProcessTree(child.pid);
			return;
		}
		child.kill("SIGTERM");
		return;
	}
	child.kill("SIGTERM");
	setTimeout(() => {
		if (isAlive(child)) child.kill("SIGKILL");
	}, graceMs).unref();
}
