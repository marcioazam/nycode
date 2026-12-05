import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	HostKeyChangedError,
	HostKeyUnknownError,
	runSsh,
	SshError,
	type SshTarget,
	sshArguments,
} from "./ssh-command.ts";

/**
 * Connect once with `accept-new` against a temporary known-hosts file to capture the key the host presents, through
 * the same route (`~/.ssh/config`, jump hosts) as real connections. Returns its known-hosts lines and fingerprints.
 * Showing a fingerprint is not authentication: compare it with one obtained out of band before accepting it.
 */
export async function scanHostKey(target: SshTarget): Promise<{ lines: string[]; fingerprints: string[] }> {
	const directory = await mkdtemp(join(tmpdir(), "nycode-env-hostkey-"));
	try {
		const scanned = join(directory, "known_hosts");
		// Authentication may fail without the key; the key is recorded before authentication.
		await runSsh(target, "exit 0", { args: sshArguments(target, false, scanned) }).catch((error: unknown) => {
			if (!(error instanceof SshError) && !(error instanceof HostKeyUnknownError)) throw error;
		});
		const lines = existsSync(scanned)
			? (await readFile(scanned, "utf8")).split("\n").filter((line) => line.trim() !== "")
			: [];
		if (lines.length === 0) throw new Error(`No host key received from ${target.host}`);
		const fingerprints = await new Promise<string[]>((resolve, reject) => {
			const child = spawn("ssh-keygen", ["-lf", scanned], { stdio: ["ignore", "pipe", "pipe"] });
			let output = "";
			child.stdout.on("data", (chunk: Buffer) => {
				output += chunk.toString("utf8");
			});
			child.on("error", reject);
			child.on("close", () => resolve(output.split("\n").filter((line) => line.trim() !== "")));
		});
		return { lines, fingerprints };
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

/**
 * A known-hosts line for `alias`: `alias type key [comment]`, no markers, patterns or hashed names, and no control
 * character but tab: a line break would smuggle a second line, for another alias, into the shared file.
 */
function parseHostKeyLine(alias: string, line: string): { type: string; key: string } {
	const [host, type, key] = line.trim().split(/\s+/);
	if (
		/[\x00-\x08\x0a-\x1f\x7f]/.test(line) ||
		host !== alias ||
		type === undefined ||
		key === undefined ||
		!/^(ssh-[a-z0-9-]+|ecdsa-sha2-[a-z0-9-]+|sk-[a-z0-9@.-]+)$/.test(type) ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(key)
	) {
		throw new Error(`Not a host key line for ${alias}: ${JSON.stringify(line)}`);
	}
	return { type, key };
}

/** Known-hosts files being changed, so changes to one file happen one at a time. */
const knownHostsChanges = new Map<string, Promise<unknown>>();

/** Rewrite the known-hosts file one change at a time, atomically. */
async function changeKnownHosts(file: string, change: (lines: string[]) => string[]): Promise<void> {
	const previous = knownHostsChanges.get(file) ?? Promise.resolve();
	const next = previous
		.catch(() => {})
		.then(async () => {
			await mkdir(dirname(file), { recursive: true, mode: 0o700 });
			const existing = existsSync(file)
				? (await readFile(file, "utf8")).split("\n").filter((line) => line !== "")
				: [];
			const lines = change(existing);
			const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
			await writeFile(temporary, lines.length === 0 ? "" : `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
			await rename(temporary, file).catch(async (error: unknown) => {
				await rm(temporary, { force: true });
				throw error;
			});
		});
	knownHostsChanges.set(file, next);
	try {
		await next;
	} finally {
		if (knownHostsChanges.get(file) === next) knownHostsChanges.delete(file);
	}
}

/**
 * Trust host-key lines from `scanHostKey` by adding them to the target's known-hosts file. Only plain lines for the
 * target's alias are accepted. A key that differs from a trusted key of the same type is refused with
 * `HostKeyChangedError`; `forgetHostKey` must remove the old keys first.
 */
export async function acceptHostKey(target: SshTarget, lines: readonly string[]): Promise<void> {
	const alias = target.hostKeyAlias;
	const accepted = lines.map((line) => ({ line: line.trim(), ...parseHostKeyLine(alias, line) }));
	await changeKnownHosts(target.knownHostsFile, (existing) => {
		const trusted = new Map<string, string>();
		for (const line of existing) {
			const [host, type, key] = line.trim().split(/\s+/);
			if (host === alias && type !== undefined && key !== undefined) trusted.set(type, key);
		}
		const added: string[] = [];
		for (const { line, type, key } of accepted) {
			const known = trusted.get(type);
			if (known === key) continue;
			if (known !== undefined) {
				throw new HostKeyChangedError(`The ${type} host key of ${target.host} changed; forget the old key first`);
			}
			trusted.set(type, key);
			added.push(line);
		}
		return [...existing, ...added];
	});
}

/** Stop trusting every key stored for the target's alias, e.g. after the owner confirmed a changed host key. */
export async function forgetHostKey(target: SshTarget): Promise<void> {
	await changeKnownHosts(target.knownHostsFile, (existing) =>
		existing.filter((line) => line.trim().split(/\s+/)[0] !== target.hostKeyAlias),
	);
}
