import { join } from "node:path";
import type { registerEnvConformance } from "@nycode/durable/testing";

const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");

/**
 * How Durable's env conformance suite runs on this machine. On Windows string commands go through Git Bash, whose
 * `ln -s` copies instead of linking unless native symlinks are enabled.
 */
export const conformanceOptions: Parameters<typeof registerEnvConformance>[3] =
	process.platform === "win32" ? { shell: [gitBash, "-c"], symlinks: false, listFiles: true } : { listFiles: true };
