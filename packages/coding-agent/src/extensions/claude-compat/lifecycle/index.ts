/** Ciclo de vida local: /restart (/update) e /terminal-setup (docs/specs/claude-code-parity/lifecycle.md). */
import { type RestartRegisterAPI, registerRestart } from "./restart.ts";
import { registerTerminalSetup, type TerminalSetupRegisterAPI } from "./terminal-setup.ts";
import { registerWatchdog, type WatchdogRegisterAPI } from "./watchdog.ts";

export type LifecycleRegisterAPI = RestartRegisterAPI & TerminalSetupRegisterAPI & WatchdogRegisterAPI;

export default function registerLifecycle(nycode: LifecycleRegisterAPI): void {
	registerRestart(nycode);
	registerWatchdog(nycode);
	registerTerminalSetup(nycode);
}
