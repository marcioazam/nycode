export type BgSessionStatus = "running" | "stopped" | "exited";

export type BgClientFrame =
	| { kind: "auth"; token: string }
	| { kind: "attach" }
	| { kind: "detach" }
	| { kind: "input"; data: string }
	| { kind: "resize"; cols: number; rows: number }
	| { kind: "logs_subscribe" }
	| { kind: "stop"; force?: boolean }
	| { kind: "status" };

export type BgServerFrame =
	| { kind: "hello"; id: string; pid: number; status: BgSessionStatus; attached: boolean }
	| { kind: "attached"; id: string; backlog: string }
	| { kind: "attach_rejected"; reason: string }
	| { kind: "output"; data: string }
	| { kind: "status"; id: string; pid: number; status: BgSessionStatus; attached: boolean; subscribers: number }
	| { kind: "stopped"; reason: string }
	| { kind: "error"; message: string };

export function encodeBgFrame(frame: BgClientFrame | BgServerFrame): string {
	return `${JSON.stringify(frame)}\n`;
}

function asRecord(raw: string): Record<string, unknown> | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
	} catch {
		return undefined;
	}
}

export function decodeBgClientFrame(line: string): BgClientFrame | undefined {
	const rec = asRecord(line);
	if (!rec || typeof rec.kind !== "string") return undefined;
	switch (rec.kind) {
		case "auth":
			return typeof rec.token === "string" ? { kind: "auth", token: rec.token } : undefined;
		case "attach":
			return { kind: "attach" };
		case "detach":
			return { kind: "detach" };
		case "input":
			return typeof rec.data === "string" ? { kind: "input", data: rec.data } : undefined;
		case "resize":
			return typeof rec.cols === "number" && typeof rec.rows === "number"
				? { kind: "resize", cols: rec.cols, rows: rec.rows }
				: undefined;
		case "logs_subscribe":
			return { kind: "logs_subscribe" };
		case "stop":
			return { kind: "stop", ...(typeof rec.force === "boolean" ? { force: rec.force } : {}) };
		case "status":
			return { kind: "status" };
		default:
			return undefined;
	}
}

function isBgStatus(value: unknown): value is BgSessionStatus {
	return value === "running" || value === "stopped" || value === "exited";
}

export function decodeBgServerFrame(line: string): BgServerFrame | undefined {
	const rec = asRecord(line);
	if (!rec || typeof rec.kind !== "string") return undefined;
	switch (rec.kind) {
		case "hello":
			return typeof rec.id === "string" &&
				typeof rec.pid === "number" &&
				isBgStatus(rec.status) &&
				typeof rec.attached === "boolean"
				? { kind: "hello", id: rec.id, pid: rec.pid, status: rec.status, attached: rec.attached }
				: undefined;
		case "attached":
			return typeof rec.id === "string" && typeof rec.backlog === "string"
				? { kind: "attached", id: rec.id, backlog: rec.backlog }
				: undefined;
		case "attach_rejected":
			return typeof rec.reason === "string" ? { kind: "attach_rejected", reason: rec.reason } : undefined;
		case "output":
			return typeof rec.data === "string" ? { kind: "output", data: rec.data } : undefined;
		case "status":
			return typeof rec.id === "string" &&
				typeof rec.pid === "number" &&
				isBgStatus(rec.status) &&
				typeof rec.attached === "boolean" &&
				typeof rec.subscribers === "number"
				? {
						kind: "status",
						id: rec.id,
						pid: rec.pid,
						status: rec.status,
						attached: rec.attached,
						subscribers: rec.subscribers,
					}
				: undefined;
		case "stopped":
			return typeof rec.reason === "string" ? { kind: "stopped", reason: rec.reason } : undefined;
		case "error":
			return typeof rec.message === "string" ? { kind: "error", message: rec.message } : undefined;
		default:
			return undefined;
	}
}
