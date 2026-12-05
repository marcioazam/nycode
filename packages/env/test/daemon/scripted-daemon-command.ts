import { join } from "node:path";

/** What the stand-in daemon of scripted-daemon.ts does once it has answered `hello`; see that file. */
export type ScriptedBehavior =
	| "pre-features"
	| "silent-after-hello"
	| "refuse-hello"
	| "exit-after-hello"
	| "corrupt-after-hello";

/**
 * The command of a `Connection` to the stand-in daemon; the connection adds `serve --token <hex>`. `hello` replaces
 * fields of its `hello` answer.
 */
export function scriptedDaemon(behavior: ScriptedBehavior, hello?: Record<string, unknown>): string[] {
	const script = join(import.meta.dirname, "scripted-daemon.ts");
	return [process.execPath, script, "--behavior", behavior, ...(hello ? ["--hello", JSON.stringify(hello)] : [])];
}
