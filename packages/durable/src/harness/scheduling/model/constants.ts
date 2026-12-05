/** Constants shared by the scheduler modules. */
import type { ReportInfo } from "../../../types.ts";

export const SCAN_PAGE_SIZE = 256;
export const NO_KEYS: readonly string[] = [];
export const LIVE_STATUSES = ["pending", "running", "waiting", "sleeping", "completing"] as const;

export const REGISTRY: ReportInfo = { kind: "host_error", callback: "registry" };
export const SETTINGS: ReportInfo = { kind: "host_error", callback: "settings" };
export const ON_WAKE: ReportInfo = { kind: "host_error", callback: "onWake" };
export const TELEMETRY: ReportInfo = { kind: "host_error", callback: "telemetry" };
