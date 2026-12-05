// Runs the CLI in this process: the former body of cli.ts, loaded lazily by core/lifecycle/launch.ts.
import { registerCodingAgentVirtualModule } from "../core/extensions/module-loading/virtual-modules.ts";
import * as codingAgentNamespace from "../index.ts";
import { main } from "../main.ts";
import { setupCli } from "./setup.ts";

// Extensions importing `@nycode/coding-agent` get the host's own module instance. Registered here
// and not in the extension loader: importing the package index from inside its own graph is an
// import cycle, while this module is only ever reached from the process entry.
registerCodingAgentVirtualModule(codingAgentNamespace);

/** Sets the process up and starts the CLI with the arguments after the script. */
export function runCli(args: string[]): void {
	setupCli();
	void main(args);
}
