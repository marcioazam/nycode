import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { defaultSandboxConfig } from "../../../src/core/sandbox/config.ts";
import {
	buildMacosSeatbeltInvocation,
	canonicalizeMacosPaths,
	escapeSbplString,
	generateSeatbeltProfile,
	probeMacosSeatbelt,
} from "../../../src/core/sandbox/macos-seatbelt.ts";

describe("macos-seatbelt deterministic SBPL generator", () => {
	it("escapes SBPL special characters and canonicalizes /tmp, /var, /etc with /private/ aliases", () => {
		expect(escapeSbplString('/tmp/dir "quoted"\\line\n')).toBe('/tmp/dir \\"quoted\\"\\\\line\\n');

		const tmpPaths = canonicalizeMacosPaths("/tmp/nycode-work");
		expect(tmpPaths).toContain("/tmp/nycode-work");
		expect(tmpPaths).toContain("/private/tmp/nycode-work");

		const etcPaths = canonicalizeMacosPaths("/etc/hosts");
		expect(etcPaths).toContain("/etc/hosts");
		expect(etcPaths).toContain("/private/etc/hosts");
	});

	it("generates deterministic SBPL with deny > allow ordering for writes and allowRead carve-outs after denyRead", () => {
		const config = defaultSandboxConfig();
		config.enabled = true;
		config.filesystem.allowWrite = ["/tmp/project"];
		config.filesystem.denyWrite = ["/tmp/project/.git/hooks"];
		config.filesystem.denyRead = ["/Users/alice/.ssh", "/tmp/project/.env"];
		config.filesystem.allowRead = ["/Users/alice/.ssh/config"];
		config.network.allowUnixSockets = ["/var/run/custom.sock"];
		config.network.allowMachLookup = ["com.apple.SecurityServer"];
		config.network.enableWeakerNetworkIsolation = true;

		const deterministicCanonicalize = (target: string) => {
			const out = new Set([target]);
			if (target.startsWith("/tmp/")) out.add(`/private${target}`);
			if (target.startsWith("/var/")) out.add(`/private${target}`);
			return [...out].sort();
		};

		const profile1 = generateSeatbeltProfile({
			config,
			httpPort: 19080,
			socksPort: 19081,
			sessionTmpDir: "/tmp/nycode-sbx-session",
			maskedFiles: [{ realPath: "/Users/alice/.token", maskedPath: "/tmp/nycode-sbx/masked/t", mode: "mask" }],
			canonicalizePath: deterministicCanonicalize,
		});
		const profile2 = generateSeatbeltProfile({
			config,
			httpPort: 19080,
			socksPort: 19081,
			sessionTmpDir: "/tmp/nycode-sbx-session",
			maskedFiles: [{ realPath: "/Users/alice/.token", maskedPath: "/tmp/nycode-sbx/masked/t", mode: "mask" }],
			canonicalizePath: deterministicCanonicalize,
		});

		expect(profile1).toBe(profile2);
		expect(profile1).toContain("(version 1)");
		expect(profile1).toContain("(allow default)");
		expect(profile1).toContain("(deny appleevent-send)");
		expect(profile1).toContain("(deny network*)");
		expect(profile1).toContain(
			'(allow network-outbound (remote ip "localhost:19080") (remote ip "localhost:19081"))',
		);
		expect(profile1).toContain(
			'(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))',
		);
		expect(profile1).toContain(
			'(allow network-outbound (remote unix-socket (path-literal "/private/var/run/custom.sock")))',
		);
		expect(profile1).toContain('(allow mach-lookup (global-name "com.apple.SecurityServer"))');

		// Write ordering: deny file-write* -> allowWrite -> denyWrite (last match wins)
		const denyWriteAllIdx = profile1.indexOf("(deny file-write*)");
		const allowProjectIdx = profile1.indexOf('(allow file-write* (subpath "/private/tmp/project"))');
		const denyHooksIdx = profile1.indexOf('(deny file-write* (subpath "/private/tmp/project/.git/hooks"))');
		expect(denyWriteAllIdx).toBeGreaterThan(-1);
		expect(allowProjectIdx).toBeGreaterThan(denyWriteAllIdx);
		expect(denyHooksIdx).toBeGreaterThan(allowProjectIdx);

		// Read ordering: denyRead -> allowRead carve-out -> masked file literal
		const denySshIdx = profile1.indexOf('(deny file-read-data (subpath "/Users/alice/.ssh"))');
		const allowSshConfigIdx = profile1.indexOf('(allow file-read* (subpath "/Users/alice/.ssh/config"))');
		const denyTokenRealIdx = profile1.indexOf('(deny file-read-data (subpath "/Users/alice/.token"))');
		const allowMaskedIdx = profile1.indexOf('(allow file-read* (literal "/private/tmp/nycode-sbx/masked/t"))');
		expect(denySshIdx).toBeGreaterThan(-1);
		expect(allowSshConfigIdx).toBeGreaterThan(denySshIdx);
		expect(denyTokenRealIdx).toBeGreaterThan(-1);
		expect(allowMaskedIdx).toBeGreaterThan(denyTokenRealIdx);
	});

	it("builds sandbox-exec invocation with proxy env vars and omits appleevent deny when allowAppleEvents=true", () => {
		const config = defaultSandboxConfig();
		config.allowAppleEvents = true;
		config.network.allowLocalBinding = true;

		const inv = buildMacosSeatbeltInvocation({
			config,
			httpPort: 19100,
			socksPort: 19101,
			sessionTmpDir: "/tmp/sbx-tmp",
			command: "echo hi",
			cwd: "/tmp/work",
			env: { PATH: "/usr/bin:/bin" },
			caEnvVars: { SSL_CERT_FILE: "/tmp/ca.pem" },
		});

		expect(inv.file).toBe("/usr/bin/sandbox-exec");
		expect(inv.args[0]).toBe("-p");
		expect(inv.profile).not.toContain("(deny appleevent-send)");
		expect(inv.profile).toContain('(allow network-bind (local ip "localhost:*"))');
		expect(inv.env.HTTP_PROXY).toBe("http://127.0.0.1:19100");
		expect(inv.env.ALL_PROXY).toBe("socks5h://127.0.0.1:19101");
		expect(inv.env.NO_PROXY).toBe("");
		expect(inv.env.SSL_CERT_FILE).toBe("/tmp/ca.pem");
	});

	const darwinIt = process.platform === "darwin" ? it : it.skip;
	darwinIt("executes a real sandbox-exec command on macOS", () => {
		const probe = probeMacosSeatbelt();
		expect(probe.kind).toBe("available");
		if (probe.kind !== "available") return;
		const config = defaultSandboxConfig();
		config.enabled = true;
		const inv = buildMacosSeatbeltInvocation({
			config,
			sandboxExecPath: probe.sandboxExecPath,
			httpPort: 19200,
			socksPort: 19201,
			sessionTmpDir: "/tmp",
			command: "echo seatbelt-ok",
			cwd: "/tmp",
			env: process.env,
		});
		const res = spawnSync(inv.file, inv.args, { encoding: "utf-8", env: inv.env });
		expect(res.status).toBe(0);
		expect(res.stdout.trim()).toBe("seatbelt-ok");
	});
});
