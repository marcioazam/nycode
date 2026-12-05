import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { setCwdTransaction } from "../../../src/core/cwd-switch/transaction.ts";
import { SessionManager } from "../../../src/core/session/session-manager.ts";

const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});

test("sessão ainda sem arquivo: undo após append preserva entrada e reverte cabeçalho para o cwd anterior", () => {
	const root = mkdtempSync(join(tmpdir(), "session-cwd-undo-"));
	roots.push(root);
	const a = join(root, "proj-ã é");
	const b = join(root, "novo dir");
	mkdirSync(a);
	mkdirSync(b);
	const dir = join(root, "sessions");
	mkdirSync(dir);
	const sm = SessionManager.create(a, dir);
	const file = sm.getSessionFile();
	assert.ok(file);
	assert.ok(!existsSync(file));

	const tx = setCwdTransaction(sm as unknown as Parameters<typeof setCwdTransaction>[0], b);
	assert.equal(JSON.parse(readFileSync(file, "utf8").split("\n")[0]).cwd, b);
	const appended = JSON.stringify({
		type: "message",
		id: "m1",
		parentId: null,
		timestamp: "t",
		message: { role: "user", content: "depois", timestamp: 2 },
	});
	appendFileSync(file, `${appended}\n`);
	tx.undo();
	assert.ok(existsSync(file));
	assert.equal(JSON.parse(readFileSync(file, "utf8").split("\n")[0]).cwd, a);
	assert.match(readFileSync(file, "utf8"), /"id":"m1"/);
	assert.equal(sm.getCwd(), a);
	const reopened = SessionManager.open(file);
	assert.equal(reopened.getCwd(), a);
	// Open sessions hold `<file>.lock` by design; once both close, nothing but the session file may remain.
	reopened.dispose();
	sm.dispose();
	assert.deepEqual(
		readdirSync(dir).filter((n) => !n.endsWith(".jsonl")),
		[],
	);
});
