import { describe, expect, it } from "vitest";
import { type SshTarget, sshArguments } from "../../src/ssh/ssh-command.ts";

const target: SshTarget = { host: "box", hostKeyAlias: "nycode-env-a", knownHostsFile: "/keys/known_hosts" };

describe("sshArguments", () => {
	it("refuses fields ssh would read as options or split", () => {
		for (const fields of [
			{ host: "-oProxyCommand=x" },
			{ host: "a b" },
			{ host: "a\nb" },
			{ host: "" },
			{ hostKeyAlias: "-x" },
			{ hostKeyAlias: "a\tb" },
			{ user: "-l" },
			{ user: "a\x7f" },
		]) {
			expect(() => sshArguments({ ...target, ...fields }), JSON.stringify(fields)).toThrow(/Invalid/);
		}
	});

	it("refuses ports outside 1..65535", () => {
		for (const port of [0, 65536, 1.5, -22]) {
			expect(() => sshArguments({ ...target, port }), String(port)).toThrow(/Invalid port/);
		}
		expect(sshArguments({ ...target, port: 65535 })).toContain("65535");
	});

	it("quotes paths and keeps % literal", () => {
		const args = sshArguments({ ...target, knownHostsFile: "/a b/100%/kh" });
		expect(args).toContain('UserKnownHostsFile="/a b/100%%/kh"');
	});

	// OpenSSH (8.4+) expands ${VAR} in UserKnownHostsFile and IdentityFile even inside quotes, with no escape:
	// `/tmp/a${FOO}b/kh` becomes `/tmp/a<value of FOO>b/kh`, and an unset variable makes ssh exit 255.
	it("refuses paths ssh would expand environment variables in", () => {
		expect(() => sshArguments(target, true, `/home/\${HOME}/kh`)).toThrow(/Invalid known hosts file/);
		expect(() => sshArguments({ ...target, identityFile: `/k/\${USER}` })).toThrow(/Invalid identity file/);
		expect(sshArguments(target, true, "/a$b/{c}/kh")).toContain('UserKnownHostsFile="/a$b/{c}/kh"');
	});
});
