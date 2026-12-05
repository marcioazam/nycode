import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectTrustStore } from "../../../src/core/trust/trust-manager.ts";

describe("ProjectTrustStore integrity", () => {
	let tempDir: string;
	let agentDir: string;
	let project: string;

	beforeEach(() => {
		tempDir = realpathSync(mkdtempSync(join(tmpdir(), "trust-integrity-")));
		agentDir = join(tempDir, "agent");
		project = join(tempDir, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(join(project, ".nycode"), { recursive: true });
		writeFileSync(join(project, ".nycode", "settings.json"), "{}");
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it.skipIf(process.platform === "win32")("tightens a trust store left world-readable by an older version", () => {
		const trustFile = join(agentDir, "trust.json");
		writeFileSync(trustFile, "{}\n");
		chmodSync(trustFile, 0o666);

		new ProjectTrustStore(agentDir).set(project, true);

		expect(statSync(trustFile).mode & 0o777).toBe(0o600);
		expect(statSync(join(agentDir, "trust-digests.json")).mode & 0o777).toBe(0o600);
	});

	it("refuses a corrupt digest store instead of re-binding trust to the current configuration", () => {
		const store = new ProjectTrustStore(agentDir);
		store.set(project, true);
		const digestFile = join(agentDir, "trust-digests.json");
		writeFileSync(digestFile, "{not json");

		expect(() => store.get(project)).toThrow(/Failed to read trust digest store/);
		expect(readFileSync(digestFile, "utf-8")).toBe("{not json");
	});

	it("refuses a digest store with a non-string digest", () => {
		const store = new ProjectTrustStore(agentDir);
		store.set(project, true);
		writeFileSync(join(agentDir, "trust-digests.json"), JSON.stringify({ [project]: 7 }));

		expect(() => store.get(project)).toThrow(/must be a string/);
	});

	it("invalidates a saved trust when project configuration changes", () => {
		const store = new ProjectTrustStore(agentDir);
		store.set(project, true);
		expect(store.get(project)).toBe(true);

		writeFileSync(join(project, ".nycode", "settings.json"), '{"changed":true}');

		expect(store.get(project)).toBeNull();
		expect(store.isDigestStale(project)).toBe(true);
	});

	it.skipIf(process.platform === "win32")("binds a decision to the real path behind a symlink", () => {
		const link = join(tempDir, "link");
		symlinkSync(project, link);
		const store = new ProjectTrustStore(agentDir);

		store.set(link, true);

		expect(Object.keys(JSON.parse(readFileSync(join(agentDir, "trust.json"), "utf-8")))).toEqual([project]);
		expect(store.get(project)).toBe(true);

		// Repointing the link elsewhere does not carry the decision along.
		const other = join(tempDir, "other");
		mkdirSync(other);
		rmSync(link);
		symlinkSync(other, link);
		expect(store.get(link)).toBeNull();
	});
});
