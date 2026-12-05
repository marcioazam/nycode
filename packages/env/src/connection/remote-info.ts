import { connectionLost } from "./remote-error.ts";
import { isJsonObject, type Json } from "./wire-frame.ts";

/** What `hello` reports about the remote machine. */
export interface RemoteInfo {
	protocol: number;
	version: string;
	os: string;
	arch: string;
	home: string;
	tmpdir: string;
	/** Path separator: `/`, or `\\` on Windows. */
	separator: string;
	/** The daemon's working directory, where Node's `path.resolve` would fall back to `process.cwd()`. */
	cwd: string;
	/** Windows: per-drive working directories (`C:` → `C:\\work`) of the `=C:` variables. */
	driveCwds: Record<string, string>;
	pid: number;
	/** Operations added to protocol 1 that this daemon supports, such as `listFiles`; absent from older daemons. */
	features?: string[];
}

/**
 * Node's names for the daemon's system and architecture, which `hello` reports in Rust's spelling: `windows` is
 * `win32`, `macos` is `darwin`, `x86_64` is `x64`, `aarch64` is `arm64`, so they compare with `process.platform` and
 * `process.arch`. Other names are kept.
 */
export function nodePlatform(info: Pick<RemoteInfo, "os" | "arch">): { platform: string; arch: string } {
	const platforms: Record<string, string> = { windows: "win32", macos: "darwin" };
	const archs: Record<string, string> = { x86_64: "x64", aarch64: "arm64", x86: "ia32" };
	return { platform: platforms[info.os] ?? info.os, arch: archs[info.arch] ?? info.arch };
}

/**
 * `hello`'s answer as `RemoteInfo`. The remote machine wrote it, so a field of the wrong type fails the start (as a lost
 * connection, so the next request starts again) instead of a later path operation.
 */
export function parseRemoteInfo(json: Json): RemoteInfo {
	const invalid = (key: string) => connectionLost(`Invalid hello from nycode-env: ${key}`);
	const text = (key: string): string => {
		const value = json[key];
		if (typeof value !== "string") throw invalid(key);
		return value;
	};
	const { protocol, pid, separator, driveCwds, features } = json;
	if (typeof protocol !== "number") throw invalid("protocol");
	if (typeof pid !== "number" || !Number.isInteger(pid)) throw invalid("pid");
	if (separator !== "/" && separator !== "\\") throw invalid("separator");
	if (!isJsonObject(driveCwds)) throw invalid("driveCwds");
	const cwds: Record<string, string> = {};
	for (const [drive, cwd] of Object.entries(driveCwds)) {
		if (typeof cwd !== "string") throw invalid("driveCwds");
		cwds[drive] = cwd;
	}
	if (
		features !== undefined &&
		!(Array.isArray(features) && features.every((name): name is string => typeof name === "string"))
	) {
		throw invalid("features");
	}
	const info: RemoteInfo = {
		protocol,
		version: text("version"),
		os: text("os"),
		arch: text("arch"),
		home: text("home"),
		tmpdir: text("tmpdir"),
		separator,
		cwd: text("cwd"),
		driveCwds: cwds,
		pid,
	};
	if (features !== undefined) info.features = features;
	return info;
}
