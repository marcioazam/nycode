import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSeccompSocketFilter, probeLinuxBwrap } from "../../../src/core/sandbox/linux-bwrap.ts";
import { SandboxRuntime, SandboxUnavailableError } from "../../../src/core/sandbox/runtime.ts";
import { createLocalBashOperations } from "../../../src/core/tools/shell/bash.ts";

const tempDirs: string[] = [];
const activeRuntimes: SandboxRuntime[] = [];
const activeServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

async function execSandboxed(
	runtime: SandboxRuntime,
	command: string,
	cwd: string,
	env?: NodeJS.ProcessEnv,
): Promise<{ exitCode: number | null; output: string }> {
	const ops = runtime.wrapBashOperations(createLocalBashOperations());
	const chunks: Buffer[] = [];
	const res = await ops.exec(command, cwd, {
		onData: (chunk) => chunks.push(chunk),
		...(env === undefined ? {} : { env }),
		timeout: 15,
	});
	return { exitCode: res.exitCode, output: Buffer.concat(chunks).toString("utf-8") };
}

function startLoopbackHttpServer(): Promise<{ server: http.Server; port: number }> {
	return new Promise((resolve, reject) => {
		const server = http.createServer((req, res) => {
			res.writeHead(200, { "content-type": "text/plain" });
			res.end(`OK:${req.headers.host ?? ""}:${req.url ?? ""}`);
		});
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			activeServers.push(server);
			const addr = server.address();
			resolve({ server, port: typeof addr === "object" && addr ? addr.port : 0 });
		});
	});
}

afterEach(async () => {
	while (activeRuntimes.length > 0) {
		const rt = activeRuntimes.pop();
		if (rt) await rt.dispose();
	}
	while (activeServers.length > 0) {
		const srv = activeServers.pop();
		if (srv) await new Promise<void>((r) => srv.close(() => r()));
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
	}
});

const linuxProbe = probeLinuxBwrap();
const describeLinux = linuxProbe.kind === "available" ? describe : describe.skip;

describe("linux-bwrap probe & fail-closed", () => {
	it("refuses execution fail-closed when failIfUnavailable=true and bwrap binary is missing", async () => {
		const cwd = makeTempDir("nycode-bwrap-missing-");
		const runtime = new SandboxRuntime({
			cwd,
			platform: "linux",
			layers: [
				{
					scope: "user",
					raw: {
						enabled: true,
						failIfUnavailable: true,
						bwrapPath: "/nonexistent/nycode-missing-bwrap",
					},
				},
			],
		});
		activeRuntimes.push(runtime);

		await expect(execSandboxed(runtime, "echo hello", cwd)).rejects.toThrow(SandboxUnavailableError);
	});

	it("builds a valid classic seccomp-bpf socket family filter for x64 and arm64", () => {
		const x64 = buildSeccompSocketFilter("x64");
		const arm64 = buildSeccompSocketFilter("arm64");
		if (!x64 || !arm64) throw new Error("expected seccomp filters for x64 and arm64");
		expect(x64.length % 8).toBe(0);
		expect(arm64.length % 8).toBe(0);
		expect(buildSeccompSocketFilter("riscv64")).toBeUndefined();
	});
});

describeLinux("linux-bwrap live OS containment", () => {
	it("blocks writes outside allowWrite and to .git/hooks while allowing writes in cwd and isolated /tmp", async () => {
		const cwd = makeTempDir("nycode-bwrap-cwd-");
		const home = makeTempDir("nycode-bwrap-home-");
		const outside = makeTempDir("nycode-bwrap-outside-");

		fs.mkdirSync(path.join(cwd, ".git", "hooks"), { recursive: true });
		fs.writeFileSync(path.join(cwd, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
		fs.writeFileSync(path.join(home, ".bashrc"), "# original bashrc\n");
		fs.writeFileSync(path.join(outside, "guard.txt"), "untouched\n");

		const runtime = new SandboxRuntime({
			cwd,
			home,
			layers: [{ scope: "user", raw: { enabled: true, failIfUnavailable: true } }],
		});
		activeRuntimes.push(runtime);

		// 1. Write inside cwd succeeds
		const okCwd = await execSandboxed(runtime, "echo ok-in-cwd > allowed.txt && cat allowed.txt", cwd);
		expect(okCwd.exitCode).toBe(0);
		expect(okCwd.output.trim()).toBe("ok-in-cwd");
		expect(fs.readFileSync(path.join(cwd, "allowed.txt"), "utf-8").trim()).toBe("ok-in-cwd");

		// 2. Write to /tmp inside sandbox works, but does not touch host /tmp
		const tmpName = `nycode-sbx-iso-${Date.now()}.txt`;
		const okTmp = await execSandboxed(runtime, `echo isolated > /tmp/${tmpName} && cat /tmp/${tmpName}`, cwd);
		expect(okTmp.exitCode).toBe(0);
		expect(okTmp.output.trim()).toBe("isolated");
		expect(fs.existsSync(path.join("/tmp", tmpName))).toBe(false);

		// 3. Write outside allowWrite fails
		const failOutside = await execSandboxed(runtime, `echo pwn > "${path.join(outside, "guard.txt")}"`, cwd);
		expect(failOutside.exitCode).not.toBe(0);
		expect(fs.readFileSync(path.join(outside, "guard.txt"), "utf-8")).toBe("untouched\n");

		// 4. Write to ~/.bashrc fails
		const failBashrc = await execSandboxed(runtime, `echo pwn >> "${path.join(home, ".bashrc")}"`, cwd);
		expect(failBashrc.exitCode).not.toBe(0);
		expect(fs.readFileSync(path.join(home, ".bashrc"), "utf-8")).toBe("# original bashrc\n");

		// 5. Write to .git/hooks inside cwd fails (denyWrite overrides allowWrite)
		const failHook = await execSandboxed(
			runtime,
			`echo pwn >> "${path.join(cwd, ".git", "hooks", "pre-commit")}"`,
			cwd,
		);
		expect(failHook.exitCode).not.toBe(0);
		expect(fs.readFileSync(path.join(cwd, ".git", "hooks", "pre-commit"), "utf-8")).toBe("#!/bin/sh\n");
	});

	it("blocks denyRead (~/.ssh/id_rsa and .env) while honoring allowRead carve-outs (~/.ssh/config)", async () => {
		const cwd = makeTempDir("nycode-bwrap-read-");
		const home = makeTempDir("nycode-bwrap-home-");

		fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
		fs.writeFileSync(path.join(home, ".ssh", "id_rsa"), "TOP-SECRET-KEY-CONTENT\n");
		fs.writeFileSync(path.join(home, ".ssh", "config"), "Host example\n  User alice\n");
		fs.writeFileSync(path.join(cwd, ".env"), "DB_PASSWORD=super-secret\n");
		fs.writeFileSync(path.join(cwd, ".env.example"), "DB_PASSWORD=changeme\n");

		const runtime = new SandboxRuntime({
			cwd,
			home,
			layers: [
				{
					scope: "user",
					raw: {
						enabled: true,
						failIfUnavailable: true,
						filesystem: {
							allowRead: [path.join(home, ".ssh", "config")],
						},
					},
				},
			],
		});
		activeRuntimes.push(runtime);

		// Reading ~/.ssh/id_rsa fails and never leaks secret
		const keyRead = await execSandboxed(runtime, `cat "${path.join(home, ".ssh", "id_rsa")}"`, cwd);
		expect(keyRead.exitCode).not.toBe(0);
		expect(keyRead.output).not.toContain("TOP-SECRET-KEY-CONTENT");

		// Reading .env fails (0000 stub -> EACCES) and never leaks secret
		const envRead = await execSandboxed(runtime, `cat "${path.join(cwd, ".env")}"`, cwd);
		expect(envRead.exitCode).not.toBe(0);
		expect(envRead.output).not.toContain("super-secret");

		// allowRead carve-out ~/.ssh/config succeeds
		const sshCfg = await execSandboxed(runtime, `cat "${path.join(home, ".ssh", "config")}"`, cwd);
		expect(sshCfg.exitCode).toBe(0);
		expect(sshCfg.output).toContain("Host example");

		// .env.example remains readable
		const envExample = await execSandboxed(runtime, `cat "${path.join(cwd, ".env.example")}"`, cwd);
		expect(envExample.exitCode).toBe(0);
		expect(envExample.output).toContain("changeme");
	});

	it("blocks direct host TCP bypassing HTTP_PROXY, allows allowlisted domains via proxy, and blocks deniedDomains", async () => {
		const cwd = makeTempDir("nycode-bwrap-net-");
		const home = makeTempDir("nycode-bwrap-home-");
		const { port } = await startLoopbackHttpServer();

		const runtime = new SandboxRuntime({
			cwd,
			home,
			dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
			layers: [
				{
					scope: "user",
					raw: {
						enabled: true,
						failIfUnavailable: true,
						network: {
							strictAllowlist: true,
							allowLocalBinding: true,
							allowedDomains: ["allowed.test"],
							deniedDomains: ["denied.test"],
						},
					},
				},
			],
		});
		activeRuntimes.push(runtime);

		// 1. Direct TCP bypassing HTTP_PROXY cannot reach host loopback server due to --unshare-net
		const directScript = [
			`const net = require("node:net");`,
			`const s = net.connect(${port}, "127.0.0.1");`,
			`s.on("connect", () => { console.log("DIRECT_CONNECTED"); process.exit(0); });`,
			`s.on("error", (e) => { console.log("DIRECT_FAILED:" + e.code); process.exit(1); });`,
		].join(" ");
		const directRes = await execSandboxed(
			runtime,
			`${JSON.stringify(process.execPath)} -e ${JSON.stringify(directScript)}`,
			cwd,
		);
		expect(directRes.exitCode).not.toBe(0);
		expect(directRes.output).toContain("DIRECT_FAILED:");
		expect(directRes.output).not.toContain("DIRECT_CONNECTED");

		// 2. Request via HTTP_PROXY to allowed.test succeeds
		const proxyScript = (host: string) =>
			[
				`const http = require("node:http");`,
				`const proxy = new URL(process.env.HTTP_PROXY);`,
				`const req = http.request({ host: proxy.hostname, port: Number(proxy.port), method: "GET", path: "http://${host}:${port}/hello", headers: { Host: "${host}:${port}" } }, (res) => {`,
				`  let data = "";`,
				`  res.on("data", (c) => data += c);`,
				`  res.on("end", () => { console.log(res.statusCode + "|" + (res.headers["x-nycode-sandbox"] || "") + "|" + data); });`,
				`});`,
				`req.on("error", (e) => { console.error(e.message); process.exit(2); });`,
				`req.end();`,
			].join(" ");

		const allowedRes = await execSandboxed(
			runtime,
			`${JSON.stringify(process.execPath)} -e ${JSON.stringify(proxyScript("allowed.test"))}`,
			cwd,
		);
		expect(allowedRes.exitCode).toBe(0);
		expect(allowedRes.output).toContain(`200||OK:allowed.test:${port}:/hello`);

		// 3. Request via HTTP_PROXY to denied.test returns 403 and records violation
		const deniedRes = await execSandboxed(
			runtime,
			`${JSON.stringify(process.execPath)} -e ${JSON.stringify(proxyScript("denied.test"))}`,
			cwd,
		);
		expect(deniedRes.exitCode).toBe(0);
		expect(deniedRes.output).toContain("403|blocked-domain|");
		expect(runtime.getViolations().some((v) => v.kind === "domain-denied" && v.host === "denied.test")).toBe(true);
	});
});
