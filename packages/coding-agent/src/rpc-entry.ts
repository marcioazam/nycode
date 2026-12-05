#!/usr/bin/env node
import { APP_NAME } from "./config.ts";
import { registerCodingAgentVirtualModule } from "./core/extensions/module-loading/virtual-modules.ts";
import { configureHttpDispatcher } from "./core/http/http-dispatcher.ts";
import * as codingAgentNamespace from "./index.ts";
import { main } from "./main.ts";

// Same registration as cli/run.ts (see the comment there): this entry bypasses the CLI launcher.
registerCodingAgentVirtualModule(codingAgentNamespace);

process.title = `${APP_NAME}-rpc`;
process.env.NYCODE_CODING_AGENT = "true";
process.env.AI_AGENT = "nycode";
process.emitWarning = (() => {}) as typeof process.emitWarning;

configureHttpDispatcher();

void main(["--mode", "rpc", ...process.argv.slice(2)]);
