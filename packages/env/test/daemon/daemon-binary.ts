import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The daemon the tests run: `NYCODE_ENV_DAEMON` (for example a release build), else the one `cargo build` built in
 * ../../daemon.
 */
export const daemon =
	process.env.NYCODE_ENV_DAEMON ??
	resolve(import.meta.dirname, `../../daemon/target/debug/nycode-env${process.platform === "win32" ? ".exe" : ""}`);
if (!existsSync(daemon)) {
	throw new Error(`Build the daemon first: npm run build:daemon in packages/env (missing ${daemon})`);
}
