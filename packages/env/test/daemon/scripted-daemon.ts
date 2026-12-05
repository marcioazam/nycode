/**
 * A stand-in for the daemon, started as `node scripted-daemon.ts --behavior <name> serve --token <hex>`. It writes the
 * sync line, speaks the framing, answers the first request (`hello`) and then does what `--behavior` names:
 *
 * - `pre-features`: a daemon released before `hello.features`: it refuses every other operation as an unknown one, as
 *   such a daemon refuses `listFiles`.
 * - `silent-after-hello`: answers nothing more and does not exit, like a daemon behind a connection that died unnoticed.
 * - `refuse-hello`: answers `hello` with an error.
 * - `exit-after-hello`: the next request makes it exit while a process it started keeps stdout and stderr open for a
 *   few seconds.
 * - `corrupt-after-hello`: the next request gets a frame whose length is below the header's, and it keeps running.
 *
 * `--hello <json>` replaces fields of its `hello` answer, to test how the client takes a malformed one.
 */
import { spawn } from "node:child_process";

function argument(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
}

const behavior = argument("--behavior");
process.stdout.write(`PI-ENV ${argument("--token")}\n`);

function send(type: number, id: number, json: Record<string, unknown>): void {
	const body = Buffer.from(JSON.stringify(json), "utf8");
	const header = Buffer.alloc(13);
	header.writeUInt32BE(9 + body.length, 0);
	header.writeUInt8(type, 4);
	header.writeUInt32BE(id, 5);
	header.writeUInt32BE(body.length, 9);
	process.stdout.write(Buffer.concat([header, body]));
}

const info = {
	protocol: 1,
	version: "1.1.0",
	os: "linux",
	arch: "x86_64",
	home: "/",
	separator: "/",
	tmpdir: "/tmp",
	cwd: "/",
	driveCwds: {},
	pid: process.pid,
	...(JSON.parse(argument("--hello") ?? "{}") as Record<string, unknown>),
};

let buffered = Buffer.alloc(0);
let requests = 0;
process.stdin.on("data", (chunk: Buffer) => {
	buffered = Buffer.concat([buffered, chunk]);
	while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32BE(0)) {
		const length = buffered.readUInt32BE(0);
		const type = buffered.readUInt8(4);
		const id = buffered.readUInt32BE(5);
		const jsonLength = buffered.readUInt32BE(9);
		const json = JSON.parse(buffered.subarray(13, 13 + jsonLength).toString("utf8")) as { op?: string };
		buffered = buffered.subarray(4 + length);
		if (type !== 1) continue;
		requests++;
		if (requests === 1) {
			if (behavior === "refuse-hello") {
				send(3, id, { code: "EINVAL", message: "hello refused", path: "/daemon", extra: 1 });
			} else send(2, id, info);
		} else if (behavior === "pre-features") {
			send(3, id, { code: "EINVAL", message: `unknown operation ${json.op}` });
		} else if (behavior === "corrupt-after-hello") {
			const corrupt = Buffer.alloc(13);
			corrupt.writeUInt32BE(5, 0);
			process.stdout.write(corrupt);
		} else if (behavior === "exit-after-hello") {
			spawn(process.execPath, ["-e", "setTimeout(() => {}, 3000)"], {
				stdio: ["ignore", "inherit", "inherit"],
			}).unref();
			process.exit(0);
		}
	}
});
process.stdin.on("end", () => process.exit(0));
