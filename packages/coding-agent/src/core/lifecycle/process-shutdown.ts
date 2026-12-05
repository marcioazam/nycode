export const PROCESS_SHUTDOWN_TIMEOUT_MS = 5_000;

export interface ProcessShutdownContext {
	fromInterrupt: boolean;
	code: number;
}

export interface ProcessShutdownOptions {
	timeoutMs?: number;
	forceExit?: (code: number) => void;
	complete?: (code: number) => void;
	/**
	 * When true, a first `interrupt(code)` arriving during an already-running `shutdown()`
	 * switches completion to `forceExit(code)` once `dispose()` finishes (used by modes whose
	 * normal `complete` callback returns to caller rather than exiting the process).
	 */
	exitOnInterruptDuringShutdown?: boolean;
}

export interface ProcessShutdownController {
	readonly isShuttingDown: boolean;
	readonly interruptCount: number;
	shutdown(code?: number): Promise<void>;
	interrupt(code: number): void;
	cancel(): void;
}

/**
 * Bounded process shutdown coordinator:
 * - Coalesces concurrent `shutdown()` calls into a single `dispose()` execution.
 * - Bounds `dispose()` with an unref'd `timeoutMs` timer (`5_000 ms` default) so a hung
 *   extension or transport cannot keep the CLI alive forever.
 * - Escalates immediately to `forceExit(code)` on a repeated `interrupt(code)` signal,
 *   while allowing a single signal during an already-started graceful shutdown (e.g.
 *   `stdin` EOF + `SIGTERM` sent together by a process manager) to finish cleanup within
 *   the grace timeout.
 */
export function createProcessShutdown(
	dispose: (context: ProcessShutdownContext) => Promise<void>,
	options: ProcessShutdownOptions = {},
): ProcessShutdownController {
	const timeoutMs = options.timeoutMs ?? PROCESS_SHUTDOWN_TIMEOUT_MS;
	const forceExit = options.forceExit ?? ((code: number) => process.exit(code));
	const complete = options.complete ?? ((code: number) => process.exit(code));
	const exitOnInterruptDuringShutdown = options.exitOnInterruptDuringShutdown ?? false;

	let shuttingDown = false;
	let settled = false;
	let interrupts = 0;
	let exitCode = 0;
	let exitViaInterrupt = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let inFlight: Promise<void> | undefined;

	const clearTimer = (): void => {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
	};

	const armTimer = (): void => {
		if (timer !== undefined || settled) return;
		timer = setTimeout(() => {
			timer = undefined;
			if (settled) return;
			settled = true;
			forceExit(exitCode);
		}, timeoutMs);
		timer.unref?.();
	};

	const start = (code: number, fromInterrupt: boolean): Promise<void> => {
		if (inFlight) return inFlight;
		shuttingDown = true;
		exitCode = code;
		armTimer();
		inFlight = (async () => {
			try {
				await dispose({ fromInterrupt, code });
			} catch {
				if (!settled) {
					settled = true;
					clearTimer();
					forceExit(exitCode);
				}
				return;
			}
			if (settled) return;
			settled = true;
			clearTimer();
			if (exitViaInterrupt) {
				forceExit(exitCode);
			} else {
				complete(exitCode);
			}
		})();
		return inFlight;
	};

	return {
		get isShuttingDown(): boolean {
			return shuttingDown;
		},
		get interruptCount(): number {
			return interrupts;
		},
		shutdown(code = 0): Promise<void> {
			return start(code, false);
		},
		interrupt(code: number): void {
			interrupts += 1;
			if (interrupts > 1) {
				settled = true;
				clearTimer();
				forceExit(code);
				return;
			}
			if (!shuttingDown) {
				exitViaInterrupt = true;
				void start(code, true);
				return;
			}
			if (exitOnInterruptDuringShutdown) {
				exitViaInterrupt = true;
				exitCode = code;
			}
			armTimer();
		},
		cancel(): void {
			clearTimer();
		},
	};
}
