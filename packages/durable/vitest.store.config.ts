// The harness test files that take a SQLite storage, run on Durable's storage on Chord's store (`StoreStorage`, slice
// 6b): the opener `src/storage/sqlite/node.ts` is replaced by `test/storage/store/store-storage-node.ts`, whatever the
// depth of the test file importing it; the files are unchanged.
// Four tests edit or read `SqliteStorage`'s own tables with raw SQL (`tasks`, `durable_metadata`) and are left out.

import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";

const storeOpener = fileURLToPath(new URL("./test/storage/store/store-storage-node.ts", import.meta.url));

export default mergeConfig(
	base,
	defineConfig({
		test: {
			testNamePattern:
				/^(?!.*(resumes a retry backoff after reopen|sleeps again for a retry stored as a running phase|polls a checkpoint stored without a thinking level|refuses to create the root of an empty storage))/,
			include: [
				"test/harness/conversation-view/view.test.ts",
				"test/harness/conversations.test.ts",
				"test/harness/failure-recovery/blocked.test.ts",
				"test/harness/failure-recovery/generation-recovery.test.ts",
				"test/harness/failure-recovery/nested-tools-restart.test.ts",
				"test/harness/failure-recovery/restart-failure.test.ts",
				"test/harness/failure-recovery/tasks-recovery/*.test.ts",
				"test/harness/failure-recovery/tools-recovery.test.ts",
				"test/harness/lifecycle.test.ts",
				"test/harness/model-requests/compaction/*.test.ts",
				"test/harness/read-only.test.ts",
				"test/harness/run-control/after-run/*.test.ts",
				"test/harness/run-control/continue.test.ts",
				"test/harness/run-control/turn-limit.test.ts",
				"test/harness/scheduling/scheduler-indexes.test.ts",
				"test/harness/scheduling/scheduler-retention.test.ts",
				"test/harness/scheduling/task-graph.test.ts",
				"test/harness/submissions/inbox/*.test.ts",
				"test/harness/submissions/input-entries.test.ts",
				"test/harness/submissions/submissions.test.ts",
				"test/harness/tasks/ownership/*.test.ts",
				"test/harness/tasks/sleep.test.ts",
				"test/harness/tasks/structured-concurrency/*.test.ts",
				"test/harness/tool-calls/nested-tools/*.test.ts",
				"test/harness/tool-calls/tool-hooks/*.test.ts",
			],
		},
		resolve: { alias: [{ find: /^(\.\.\/)+src\/storage\/sqlite\/node\.ts$/, replacement: storeOpener }] },
	}),
);
