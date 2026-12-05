import { type SpawnSyncReturns, spawnSync } from "child_process";
import { createHash } from "crypto";
import {
	accessSync,
	chmodSync,
	constants,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
} from "fs";
import { arch, platform } from "os";
import { join } from "path";
import { pipeline } from "stream/promises";
import { getBinDir, VERSION } from "../config.ts";
import { findExecutableOnPath } from "../process/shell.ts";
import { fetchWithRetry } from "./fetch-with-retry.ts";
import { getNycodeUserAgent } from "./nycode-user-agent.ts";
import { isOfflineModeEnabled } from "./offline-mode.ts";

const NETWORK_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
// Extracting a few-MiB archive takes well under a second; a hung tar, unzip or PowerShell must not block startup.
const EXTRACTION_TIMEOUT_MS = 60_000;
/**
 * Hard cap on a tool archive download. The pinned fd and ripgrep archives are a few MiB; the cap is far above
 * that yet bounds disk use when NYCODE_TOOLS_BASE_URL or a mirror serves an endless body (the SHA-256 check
 * only runs after the whole file is on disk).
 */
export const MAX_TOOL_DOWNLOAD_BYTES = 64 * 1024 * 1024;

interface ToolConfig {
	name: string;
	repo: string; // GitHub repo (e.g., "sharkdp/fd")
	binaryName: string; // Name of the binary inside the archive
	systemBinaryNames?: string[]; // Alternative system command names to try before downloading
	tagPrefix: string; // Prefix for tags (e.g., "v" for v1.0.0, "" for 1.0.0)
	pinnedVersion: string;
	sha256ByTarget: Readonly<Record<string, string>>;
	getAssetName: (version: string, target: string) => string;
}

// Map Node's platform/arch to the release target suffix shared by fd and ripgrep.
// Only x64 and arm64 are mapped. Other architectures (e.g. ARM32 `arm`, `ia32`)
// must not fall back to x86-64 binaries (#11209).
function getReleaseTarget(plat: string, architecture: string): string | undefined {
	const archStr = architecture === "arm64" ? "aarch64" : architecture === "x64" ? "x86_64" : undefined;
	if (!archStr) return undefined;
	if (plat === "darwin") return `${archStr}-apple-darwin.tar.gz`;
	if (plat === "linux") return `${archStr}-unknown-linux-musl.tar.gz`;
	if (plat === "win32") return `${archStr}-pc-windows-msvc.zip`;
	return undefined;
}

export const PINNED_TOOL_SHA256 = {
	fd: {
		version: "10.3.0",
		targets: {
			"aarch64-apple-darwin.tar.gz": "0570263812089120bc2a5d84f9e65cd0c25e4a4d724c80075c357239c74ae904",
			"x86_64-apple-darwin.tar.gz": "50d30f13fe3d5914b14c4fff5abcbd4d0cdab4b855970a6956f4f006c17117a3",
			"aarch64-unknown-linux-musl.tar.gz": "996b9b1366433b211cb3bbedba91c9dbce2431842144d925428ead0adf32020b",
			"x86_64-unknown-linux-musl.tar.gz": "2b6bfaae8c48f12050813c2ffe1884c61ea26e750d803df9c9114550a314cd14",
			"aarch64-pc-windows-msvc.zip": "bf9b1e31bcac71c1e95d49c56f0d872f525b95d03854e94b1d4dd6786f825cc5",
			"x86_64-pc-windows-msvc.zip": "318aa2a6fa664325933e81fda60d523fff29444129e91ebf0726b5b3bcd8b059",
		},
	},
	rg: {
		version: "15.2.0",
		targets: {
			"aarch64-apple-darwin.tar.gz": "3750b2e93f37e0c692657da574d7019a101c0084da05a790c83fd335bad973e4",
			"x86_64-apple-darwin.tar.gz": "af7825fcc69a2afc7a7aea55fc9af90e26421d8f20fe59df32e233c0b8a231c1",
			"aarch64-unknown-linux-musl.tar.gz": "800b1e7206afe799dfb5a6901f23147cfaabe0e52210538100f61e86e1740915",
			"x86_64-unknown-linux-musl.tar.gz": "33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c",
			"aarch64-pc-windows-msvc.zip": "e4abca10c3a64ebea742667dd7009449d49403db5460dd6873e389fa2945360f",
			"x86_64-pc-windows-msvc.zip": "71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5",
		},
	},
} as const;

export function verifyArchiveSha256(archivePath: string, expectedSha256: string, assetName: string): void {
	const normalizedExpected = expectedSha256.trim().toLowerCase();
	if (!/^[0-9a-f]{64}$/.test(normalizedExpected)) {
		throw new Error(`Invalid expected SHA-256 digest for ${assetName}`);
	}
	const actualSha256 = createHash("sha256").update(readFileSync(archivePath)).digest("hex");
	if (actualSha256 !== normalizedExpected) {
		throw new Error(`SHA-256 mismatch for ${assetName}: expected ${normalizedExpected}, got ${actualSha256}`);
	}
}

const TOOLS: Record<string, ToolConfig> = {
	fd: {
		name: "fd",
		repo: "sharkdp/fd",
		binaryName: "fd",
		systemBinaryNames: ["fd", "fdfind"],
		tagPrefix: "v",
		pinnedVersion: PINNED_TOOL_SHA256.fd.version,
		sha256ByTarget: PINNED_TOOL_SHA256.fd.targets,
		getAssetName: (version, target) => `fd-v${version}-${target}`,
	},
	rg: {
		name: "ripgrep",
		repo: "BurntSushi/ripgrep",
		binaryName: "rg",
		tagPrefix: "",
		pinnedVersion: PINNED_TOOL_SHA256.rg.version,
		sha256ByTarget: PINNED_TOOL_SHA256.rg.targets,
		getAssetName: (version, target) => `ripgrep-${version}-${target}`,
	},
};

// Resolution of system binaries is memoized per process: PATH does not change mid-process, and the
// lookup itself (one access per PATH entry) is what every grep/find call would otherwise pay.
const resolvedBinaryCache = new Map<string, string | null>();

/** Drop the memoized binary resolutions. For tests; PATH is fixed for the life of a real process. */
export function resetResolvedBinaryCache(): void {
	resolvedBinaryCache.clear();
}

/**
 * Resolve a binary name to an absolute executable on PATH, memoized per process. The lookup skips
 * empty, relative and inside-cwd PATH entries (findExecutableOnPath), so a binary planted in the
 * repository cannot hijack it — on Windows the bare name would otherwise win over PATH (libuv
 * searches the cwd first). A memoized path that no longer exists is re-resolved (ENOENT invalidates).
 */
function resolveSystemBinary(name: string): string | null {
	const cached = resolvedBinaryCache.get(name);
	if (cached !== undefined) {
		if (cached === null) return null;
		try {
			accessSync(cached, constants.X_OK);
			return cached;
		} catch {
			resolvedBinaryCache.delete(name);
		}
	}
	const found = findExecutableOnPath(name);
	resolvedBinaryCache.set(name, found);
	return found;
}

/**
 * The git executable for internal read-only queries: absolute and outside the cwd when resolvable,
 * the bare name otherwise (every caller fails open when git is missing, as before).
 */
export function gitCommand(): string {
	return resolveSystemBinary("git") ?? "git";
}

// Get the path to a tool (system-wide or in our tools dir).
// Reads the agent dir: do not call it while modules load, before main() has applied --agent-dir.
export function getToolPath(tool: "fd" | "rg"): string | null {
	const config = TOOLS[tool];
	if (!config) return null;

	// Check our tools directory first
	// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- getBinDir() is the app bin dir and config.binaryName is a fixed literal from TOOLS ("fd" | "rg")
	const localPath = join(getBinDir(), config.binaryName + (platform() === "win32" ? ".exe" : ""));
	if (existsSync(localPath)) {
		return localPath;
	}

	// Resolve system binaries to absolute paths instead of returning the bare name: a bare name
	// is re-searched per spawn, and on Windows the cwd wins over PATH, so a repository could plant
	// rg.exe/fd.exe where the search runs.
	const systemBinaryNames = config.systemBinaryNames ?? [config.binaryName];
	for (const systemBinaryName of systemBinaryNames) {
		const resolved = resolveSystemBinary(systemBinaryName);
		if (resolved) {
			return resolved;
		}
	}

	return null;
}

// Resolve the latest release version from the release page redirect.
// The api.github.com releases endpoint counts against the anonymous API
// quota (60 requests/hour per IP), which is permanently exhausted behind
// shared egress IPs such as corporate proxies and CI runners. The web
// endpoint answers with a redirect to the tagged release at no quota cost
// and lives on the same origin as the binary download itself.
export async function getLatestVersion(repo: string): Promise<string> {
	const response = await fetchWithRetry(
		`https://github.com/${repo}/releases/latest`,
		{
			headers: { "User-Agent": getNycodeUserAgent(VERSION) },
			redirect: "manual",
		},
		{ timeoutMs: NETWORK_TIMEOUT_MS },
	);

	// Only the status and headers matter here. Discard the body so the
	// connection can be reused.
	try {
		await response.body?.cancel();
	} catch {
		// Discarding the body is best-effort.
	}

	const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
	if (!location) {
		throw new Error(`Failed to resolve latest ${repo} release: HTTP ${response.status} without redirect`);
	}

	const tag = new URL(location, "https://github.com").pathname.split("/").pop();
	if (!tag || !location.includes("/releases/tag/")) {
		throw new Error(`Failed to resolve latest ${repo} release: unexpected redirect to ${location}`);
	}
	const version = decodeURIComponent(tag).replace(/^v/, "");
	if (!/^[0-9A-Za-z._-]+$/.test(version) || version.includes("..")) {
		throw new Error(`Failed to resolve latest ${repo} release: unsafe version tag ${version}`);
	}
	return version;
}

// Download a file from URL
async function downloadFile(url: string, dest: string): Promise<void> {
	const response = await fetchWithRetry(url, undefined, { timeoutMs: DOWNLOAD_TIMEOUT_MS });

	if (!response.ok) {
		throw new Error(`Download failed with HTTP ${response.status}: ${url}`);
	}

	if (!response.body) {
		throw new Error("No response body");
	}

	let received = 0;
	const limiter = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			received += chunk.byteLength;
			if (received > MAX_TOOL_DOWNLOAD_BYTES) {
				throw new Error(`Download exceeds the ${MAX_TOOL_DOWNLOAD_BYTES}-byte limit: ${url}`);
			}
			controller.enqueue(chunk);
		},
	});
	await pipeline(response.body.pipeThrough(limiter), createWriteStream(dest));
}

function findBinaryRecursively(rootDir: string, binaryFileName: string): string | null {
	const stack: string[] = [rootDir];

	while (stack.length > 0) {
		const currentDir = stack.pop();
		if (!currentDir) continue;

		const entries = readdirSync(currentDir, { withFileTypes: true });
		for (const entry of entries) {
			const fullPath = join(currentDir, entry.name);
			if (entry.isFile() && entry.name === binaryFileName) {
				return fullPath;
			}
			if (entry.isDirectory()) {
				stack.push(fullPath);
			}
		}
	}

	return null;
}

function formatSpawnFailure(result: SpawnSyncReturns<Buffer>): string {
	if (result.error?.message) {
		return result.error.message;
	}
	const stderr = result.stderr?.toString().trim();
	if (stderr) {
		return stderr;
	}
	const stdout = result.stdout?.toString().trim();
	if (stdout) {
		return stdout;
	}
	return `exit status ${result.status ?? "unknown"}`;
}

function runExtractionCommand(command: string, args: string[]): string | null {
	const result = spawnSync(command, args, { stdio: "pipe", timeout: EXTRACTION_TIMEOUT_MS, killSignal: "SIGKILL" });
	if (!result.error && result.status === 0) {
		return null;
	}
	return `${command}: ${formatSpawnFailure(result)}`;
}

function extractTarGzArchive(archivePath: string, extractDir: string, assetName: string): void {
	const failure = runExtractionCommand("tar", ["xzf", archivePath, "-C", extractDir]);
	if (failure) {
		throw new Error(`Failed to extract ${assetName}: ${failure}`);
	}
}

function getWindowsTarCommand(): string {
	const systemRoot = process.env.SystemRoot;
	if (systemRoot) {
		const systemTar = join(systemRoot, "System32", "tar.exe");
		if (existsSync(systemTar)) {
			return systemTar;
		}
	}
	return "tar.exe";
}

function extractZipArchive(archivePath: string, extractDir: string, assetName: string): void {
	const failures: string[] = [];

	if (platform() === "win32") {
		// Windows ships bsdtar as tar.exe, which supports zip files. Prefer the
		// System32 binary over Git Bash's GNU tar, which does not handle zip archives.
		const tarFailure = runExtractionCommand(getWindowsTarCommand(), ["xf", archivePath, "-C", extractDir]);
		if (!tarFailure) return;
		failures.push(tarFailure);

		const script =
			"& { param($archive, $destination) $ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force }";
		const powershellFailure = runExtractionCommand("powershell.exe", [
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-Command",
			script,
			archivePath,
			extractDir,
		]);
		if (!powershellFailure) return;
		failures.push(powershellFailure);
	} else {
		const unzipFailure = runExtractionCommand("unzip", ["-q", archivePath, "-d", extractDir]);
		if (!unzipFailure) return;
		failures.push(unzipFailure);

		const tarFailure = runExtractionCommand("tar", ["xf", archivePath, "-C", extractDir]);
		if (!tarFailure) return;
		failures.push(tarFailure);
	}

	throw new Error(`Failed to extract ${assetName}: ${failures.join("; ")}`);
}

const inFlightInstalls = new Map<"fd" | "rg", Promise<string>>();

// Download and install a tool
async function downloadTool(tool: "fd" | "rg"): Promise<string> {
	const config = TOOLS[tool];
	if (!config) throw new Error(`Unknown tool: ${tool}`);

	const plat = platform();
	const architecture = arch();
	const target = getReleaseTarget(plat, architecture);
	if (!target) {
		throw new Error(`Unsupported platform: ${plat}/${architecture}`);
	}

	const version = config.pinnedVersion;
	const expectedSha256 = config.sha256ByTarget[target];
	if (!expectedSha256) {
		throw new Error(`No pinned SHA-256 digest configured for ${config.name} target ${target}`);
	}
	const assetName = config.getAssetName(version, target);

	const toolsDir = getBinDir();
	mkdirSync(toolsDir, { recursive: true });

	const baseUrl = (process.env.NYCODE_TOOLS_BASE_URL ?? "https://github.com").replace(/\/+$/, "");
	const downloadUrl = `${baseUrl}/${config.repo}/releases/download/${config.tagPrefix}${version}/${assetName}`;
	const uniqueId = `${config.binaryName}_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
	// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- toolsDir is the app bin dir, uniqueId is alphanumeric, and assetName is built from a validated version tag and fixed target suffix
	const archivePath = join(toolsDir, `download_tmp_${uniqueId}_${assetName}`);
	// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- toolsDir is the app bin dir and uniqueId is alphanumeric
	const extractDir = join(toolsDir, `extract_tmp_${uniqueId}`);
	const binaryExt = plat === "win32" ? ".exe" : "";
	// nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- toolsDir is the app bin dir and config.binaryName is a fixed literal from TOOLS ("fd" | "rg")
	const binaryPath = join(toolsDir, config.binaryName + binaryExt);

	try {
		// Download into a unique temporary path so concurrent processes never overwrite
		// or delete each other's archive, then verify the pinned SHA-256 before extraction.
		await downloadFile(downloadUrl, archivePath);
		verifyArchiveSha256(archivePath, expectedSha256, assetName);
		mkdirSync(extractDir, { recursive: true });

		if (assetName.endsWith(".tar.gz")) {
			extractTarGzArchive(archivePath, extractDir, assetName);
		} else if (assetName.endsWith(".zip")) {
			extractZipArchive(archivePath, extractDir, assetName);
		} else {
			throw new Error(`Unsupported archive format: ${assetName}`);
		}

		// Find the binary in extracted files. Some archives contain files directly
		// at root, others nest under a versioned subdirectory.
		const binaryFileName = config.binaryName + binaryExt;
		const extractedDir = join(extractDir, assetName.replace(/\.(tar\.gz|zip)$/, ""));
		const extractedBinaryCandidates = [join(extractedDir, binaryFileName), join(extractDir, binaryFileName)];
		let extractedBinary = extractedBinaryCandidates.find((candidate) => existsSync(candidate));

		if (!extractedBinary) {
			extractedBinary = findBinaryRecursively(extractDir, binaryFileName) ?? undefined;
		}

		if (!extractedBinary) {
			throw new Error(`Binary not found in archive: expected ${binaryFileName} under ${extractDir}`);
		}

		// Make executable before renaming into place (Unix only).
		if (plat !== "win32") {
			chmodSync(extractedBinary, 0o755);
		}

		try {
			renameSync(extractedBinary, binaryPath);
		} catch (error) {
			// Another process may have finished installing the same binary concurrently.
			if (!existsSync(binaryPath)) throw error;
		}
	} finally {
		// Resilient cleanup (Windows antivirus handles can briefly fail unlink with EPERM/EBUSY).
		try {
			rmSync(archivePath, { force: true, maxRetries: 5, retryDelay: 100 });
		} catch {
			// Best-effort cleanup: a leftover archive in the temp dir must not fail an installed binary.
		}
		try {
			rmSync(extractDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		} catch {
			// Best-effort cleanup: a leftover extract dir must not fail an installed binary.
		}
	}

	return binaryPath;
}

// Termux package names for tools
const TERMUX_PACKAGES: Record<string, string> = {
	fd: "fd",
	rg: "ripgrep",
};

export interface ToolStatus {
	type: "info" | "warning";
	message: string;
}

/**
 * Ensure a tool is available, downloading if necessary.
 * Reports progress through `onStatus`; status messages are otherwise silent.
 * Returns the tool path, or undefined if unavailable.
 * Reads the agent dir: do not call it while modules load, before main() has applied --agent-dir.
 */
export async function ensureTool(
	tool: "fd" | "rg",
	onStatus?: (status: ToolStatus) => void,
): Promise<string | undefined> {
	const existingPath = getToolPath(tool);
	if (existingPath) {
		return existingPath;
	}

	const config = TOOLS[tool];
	if (!config) return undefined;

	if (isOfflineModeEnabled()) {
		onStatus?.({ type: "warning", message: `${config.name} not found. Offline mode enabled, skipping download.` });
		return undefined;
	}

	// On Android/Termux, Linux binaries don't work due to Bionic libc incompatibility.
	// Users must install via pkg.
	if (platform() === "android") {
		const pkgName = TERMUX_PACKAGES[tool] ?? tool;
		onStatus?.({ type: "warning", message: `${config.name} not found. Install with: pkg install ${pkgName}` });
		return undefined;
	}

	// Prebuilt downloads only exist for the targets mapped in getReleaseTarget.
	if (!getReleaseTarget(platform(), arch())) {
		onStatus?.({
			type: "warning",
			message: `${config.name} not found. Automatic download is not supported on ${platform()}/${arch()}. Install ${config.name} with your system package manager.`,
		});
		return undefined;
	}

	// Tool not found - serialize concurrent in-process installs per tool.
	let installPromise = inFlightInstalls.get(tool);
	const initiatedDownload = installPromise === undefined;
	if (!installPromise) {
		onStatus?.({ type: "info", message: `${config.name} not found. Downloading...` });
		installPromise = downloadTool(tool).finally(() => {
			inFlightInstalls.delete(tool);
		});
		inFlightInstalls.set(tool, installPromise);
	}

	try {
		const path = await installPromise;
		if (initiatedDownload) {
			onStatus?.({ type: "info", message: `${config.name} installed to ${path}` });
		}
		return path;
	} catch (e) {
		// Include the error cause chain: fetch failures surface as a bare
		// "fetch failed" TypeError with the actionable detail (DNS, TLS,
		// timeout) hidden in the cause. Depth-capped to guard against
		// circular cause chains.
		const messages: string[] = [];
		for (
			let current: unknown = e, depth = 0;
			current instanceof Error && depth < 5;
			current = current.cause, depth++
		) {
			if (!messages.includes(current.message)) messages.push(current.message);
		}
		onStatus?.({
			type: "warning",
			message: `Failed to download ${config.name}: ${messages.length > 0 ? messages.join(": ") : String(e)}`,
		});
		return undefined;
	}
}
