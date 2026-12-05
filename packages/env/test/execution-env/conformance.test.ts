import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerEnvConformance } from "@nycode/durable/testing";
import { afterAll, describe, expect, it } from "vitest";
import { Connection, LocalExecutionEnv, RemoteExecutionEnv } from "../../src/index.ts";
import { daemon } from "../daemon/daemon-binary.ts";
import { conformanceOptions } from "./conformance-options.ts";

const connection = new Connection({ command: [daemon] });
afterAll(() => connection.close());

registerEnvConformance(
	{ describe, expect, it },
	"RemoteExecutionEnv over a pipe",
	async (use) => {
		const cwd = mkdtempSync(join(tmpdir(), "nycode-env-conformance-"));
		try {
			await use(new RemoteExecutionEnv({ connection, id: "nycode-env:test", cwd, watch: { pollIntervalMs: 100 } }));
		} finally {
			// On Windows a killed command's processes can hold the directory for a moment.
			rmSync(cwd, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
		}
	},
	conformanceOptions,
);

registerEnvConformance(
	{ describe, expect, it },
	"LocalExecutionEnv",
	async (use) => {
		const cwd = mkdtempSync(join(tmpdir(), "nycode-env-local-conformance-"));
		try {
			await use(new LocalExecutionEnv({ connection, cwd, watch: { pollIntervalMs: 100 } }));
		} finally {
			rmSync(cwd, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
		}
	},
	conformanceOptions,
);
