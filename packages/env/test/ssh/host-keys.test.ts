import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acceptHostKey } from "../../src/ssh/host-keys.ts";
import type { SshTarget } from "../../src/ssh/ssh-command.ts";

const KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIOZ0bmF0ZXN0a2V5Zm9ydGhlbnljb2RlZW52dGVzdHM";
const EVIL = "AAAAC3NzaC1lZDI1NTE5AAAAIEV2aWxrZXlmb3Jhbm90aGVyZW52aXJvbm1lbnQxMjM0";

describe("acceptHostKey with hostile lines", () => {
	let directory: string;
	let target: SshTarget;
	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), "nycode-env-host-keys-"));
		target = { host: "box", hostKeyAlias: "nycode-env-a", knownHostsFile: join(directory, "known_hosts") };
	});
	afterEach(() => rmSync(directory, { recursive: true }));

	// The known-hosts file is shared by every environment of a directory: a line break inside an accepted line would
	// add a trusted key for another environment's alias.
	it("refuses a line that carries a second known-hosts line", async () => {
		for (const separator of ["\n", "\r", "\r\n", "\u0000", "\u000b", "\u000c"]) {
			const line = `nycode-env-a ssh-ed25519 ${KEY}${separator}nycode-env-b ssh-ed25519 ${EVIL}`;
			await expect(acceptHostKey(target, [line])).rejects.toThrow(/Not a host key line/);
		}
		expect(() => readFileSync(target.knownHostsFile, "utf8")).toThrow();
	});

	it("refuses markers, hashed names, other aliases and malformed keys", async () => {
		for (const line of [
			`@revoked nycode-env-a ssh-ed25519 ${KEY}`,
			`|1|c2FsdA==|aGFzaA== ssh-ed25519 ${KEY}`,
			`nycode-env-a,nycode-env-b ssh-ed25519 ${KEY}`,
			`nycode-env-b ssh-ed25519 ${KEY}`,
			`nycode-env-a not-a-type ${KEY}`,
			"nycode-env-a ssh-ed25519 not*base64",
			"nycode-env-a ssh-ed25519",
			"",
		]) {
			await expect(acceptHostKey(target, [line])).rejects.toThrow(/Not a host key line/);
		}
	});

	it("stores a plain line with a comment and tabs as given", async () => {
		await acceptHostKey(target, [`  nycode-env-a\tssh-ed25519 ${KEY} owner@laptop  `]);
		expect(readFileSync(target.knownHostsFile, "utf8")).toBe(`nycode-env-a\tssh-ed25519 ${KEY} owner@laptop\n`);
	});
});
