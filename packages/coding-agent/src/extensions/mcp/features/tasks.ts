import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
	CallToolResult,
	CreateTaskOptions,
	CreateTaskResult,
	ElicitationCreateParams,
	ElicitationResult,
	McpTask,
	McpTaskStatus,
} from "@nycode/mcp";
import { atomicWriteFileSync } from "../../../fs/atomic-write.ts";
import { isRecord } from "../../_shared/util/values.ts";
import type { RunRecord, RunRegistry } from "../../run/registry.ts";

export const MIN_TASK_POLL_MS = 250;
export const MAX_TASK_POLL_MS = 30_000;
export const DEFAULT_TASK_POLL_MS = 2_000;

export interface PersistedMcpTask {
	taskId: string;
	server: string;
	tool: string;
	status: McpTaskStatus;
	pollIntervalMs: number;
	updatedAt: number;
	statusMessage?: string;
}

export interface McpTaskClient {
	createToolTask(name: string, args?: Record<string, unknown>, task?: CreateTaskOptions): Promise<CreateTaskResult>;
	getTask(taskId: string): Promise<McpTask>;
	getTaskResult(taskId: string): Promise<CallToolResult>;
	updateTask(taskId: string, data: Record<string, unknown>): Promise<McpTask>;
	cancelTask(taskId: string): Promise<McpTask>;
}

export interface McpTaskManagerOptions {
	readonly agentDir: string;
	readonly sessionId: string;
	readonly cwd: string;
	readonly runRegistry?: RunRegistry;
	readonly onElicitation?: (server: string, params: ElicitationCreateParams) => Promise<ElicitationResult>;
	readonly onComplete?: (task: PersistedMcpTask, result: CallToolResult) => void;
	readonly onStatusChange?: (task: PersistedMcpTask) => void;
	readonly now?: () => number;
}

export function clampTaskPollInterval(ms: number | undefined): number {
	if (typeof ms !== "number" || !Number.isFinite(ms)) return DEFAULT_TASK_POLL_MS;
	return Math.max(MIN_TASK_POLL_MS, Math.min(MAX_TASK_POLL_MS, Math.trunc(ms)));
}

function isMcpTaskStatus(value: unknown): value is McpTaskStatus {
	return (
		value === "working" ||
		value === "input_required" ||
		value === "completed" ||
		value === "failed" ||
		value === "cancelled"
	);
}

function isTerminalStatus(status: McpTaskStatus): boolean {
	return status === "completed" || status === "failed" || status === "cancelled";
}

function isSymlink(filePath: string): boolean {
	try {
		return lstatSync(filePath).isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * Manages asynchronous MCP Tasks (`io.modelcontextprotocol/tasks`):
 * - cooperative polling bounded to 250..30,000 ms
 * - `input_required` elicitation bridge -> `tasks/update`
 * - `0o600` persistence in `<agentDir>/mcp-tasks/<sessionId>.json` for `--resume`
 * - optional `RunRegistry` integration so `task_stop` can cancel active MCP tasks
 */
export class McpTaskManager {
	private readonly storePath: string;
	private readonly cwd: string;
	private readonly runRegistry: RunRegistry | undefined;
	private readonly onElicitation:
		| ((server: string, params: ElicitationCreateParams) => Promise<ElicitationResult>)
		| undefined;
	private readonly onComplete: ((task: PersistedMcpTask, result: CallToolResult) => void) | undefined;
	private readonly onStatusChange: ((task: PersistedMcpTask) => void) | undefined;
	private readonly now: () => number;
	private readonly tasks = new Map<string, PersistedMcpTask>();
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly runRecords = new Map<string, RunRecord>();
	private disposed = false;

	constructor(options: McpTaskManagerOptions) {
		const safeSessionId = options.sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default";
		this.storePath = join(options.agentDir, "mcp-tasks", `${safeSessionId}.json`);
		this.cwd = options.cwd;
		this.runRegistry = options.runRegistry;
		this.onElicitation = options.onElicitation;
		this.onComplete = options.onComplete;
		this.onStatusChange = options.onStatusChange;
		this.now = options.now ?? Date.now;
	}

	get path(): string {
		return this.storePath;
	}

	list(): PersistedMcpTask[] {
		return [...this.tasks.values()].map((t) => ({ ...t }));
	}

	get(taskId: string): PersistedMcpTask | undefined {
		const found = this.tasks.get(taskId);
		return found ? { ...found } : undefined;
	}

	loadPersisted(): PersistedMcpTask[] {
		if (!existsSync(this.storePath) || isSymlink(this.storePath)) return [];
		try {
			const parsed = JSON.parse(readFileSync(this.storePath, "utf8")) as unknown;
			if (!Array.isArray(parsed)) return [];
			const loaded: PersistedMcpTask[] = [];
			for (const raw of parsed) {
				if (
					isRecord(raw) &&
					typeof raw.taskId === "string" &&
					typeof raw.server === "string" &&
					typeof raw.tool === "string" &&
					isMcpTaskStatus(raw.status)
				) {
					const pollInterval = typeof raw.pollIntervalMs === "number" ? raw.pollIntervalMs : undefined;
					const snapshot: PersistedMcpTask = {
						taskId: raw.taskId,
						server: raw.server,
						tool: raw.tool,
						status: raw.status,
						pollIntervalMs: clampTaskPollInterval(pollInterval),
						updatedAt:
							typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : this.now(),
						...(typeof raw.statusMessage === "string" && raw.statusMessage
							? { statusMessage: raw.statusMessage }
							: {}),
					};
					this.tasks.set(snapshot.taskId, snapshot);
					loaded.push({ ...snapshot });
				}
			}
			return loaded;
		} catch {
			return [];
		}
	}

	private persist(): void {
		try {
			if (isSymlink(this.storePath)) return;
			const dir = dirname(this.storePath);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			chmodSync(dir, 0o700);
			atomicWriteFileSync(this.storePath, `${JSON.stringify([...this.tasks.values()], null, 2)}\n`, { mode: 0o600 });
		} catch {
			// Persisting the task list is best-effort; the in-memory list stays authoritative.
		}
	}

	private registerRunRecord(snapshot: PersistedMcpTask): void {
		if (!this.runRegistry || this.runRecords.has(snapshot.taskId)) return;
		try {
			const rec = this.runRegistry.add({
				id: `mcp-task-${snapshot.taskId}`,
				name: `${snapshot.server}/${snapshot.tool}`,
				command: `mcp task ${snapshot.server}/${snapshot.tool} (${snapshot.taskId})`,
				cwd: this.cwd,
				awaited: false,
				repeatable: false,
			});
			this.runRecords.set(snapshot.taskId, rec);
		} catch {
			// The run registry is display only; the task still runs without its record.
		}
	}

	private finishRunRecord(taskId: string, status: McpTaskStatus): void {
		const rec = this.runRecords.get(taskId);
		if (!rec || !this.runRegistry) return;
		if (status === "cancelled") {
			rec.stopRequested = true;
			this.runRegistry.finish(rec, { exitCode: 130 });
		} else if (status === "failed") {
			this.runRegistry.finish(rec, { exitCode: 1 });
		} else {
			this.runRegistry.finish(rec, { exitCode: 0 });
		}
	}

	async startTask(
		server: string,
		tool: string,
		args: Record<string, unknown>,
		client: McpTaskClient,
		options?: CreateTaskOptions,
	): Promise<PersistedMcpTask> {
		const created = await client.createToolTask(tool, args, options);
		const snapshot: PersistedMcpTask = {
			taskId: created.task.taskId,
			server,
			tool,
			status: created.task.status,
			pollIntervalMs: clampTaskPollInterval(created.task.pollIntervalMs ?? options?.pollIntervalMs),
			updatedAt: this.now(),
			...(created.task.statusMessage ? { statusMessage: created.task.statusMessage } : {}),
		};
		this.tasks.set(snapshot.taskId, snapshot);
		this.persist();
		this.registerRunRecord(snapshot);
		if (isTerminalStatus(snapshot.status)) {
			this.finishRunRecord(snapshot.taskId, snapshot.status);
		} else {
			this.schedulePoll(snapshot.taskId, () => Promise.resolve(client));
		}
		return { ...snapshot };
	}

	resumeAll(getClient: (server: string) => Promise<McpTaskClient | undefined>): PersistedMcpTask[] {
		const loaded = this.loadPersisted();
		const active: PersistedMcpTask[] = [];
		for (const snapshot of loaded) {
			if (isTerminalStatus(snapshot.status)) continue;
			this.registerRunRecord(snapshot);
			this.schedulePoll(snapshot.taskId, () => getClient(snapshot.server));
			active.push({ ...snapshot });
		}
		return active;
	}

	async pollOnce(taskId: string, client: McpTaskClient): Promise<PersistedMcpTask | undefined> {
		const current = this.tasks.get(taskId);
		if (!current) return undefined;
		let latest = await client.getTask(taskId);
		if (latest.status === "input_required" && latest.inputRequest && this.onElicitation) {
			const answer = await this.onElicitation(current.server, latest.inputRequest);
			latest = await client.updateTask(taskId, { elicitation: answer });
		}
		current.status = latest.status;
		current.pollIntervalMs = clampTaskPollInterval(latest.pollIntervalMs ?? current.pollIntervalMs);
		current.updatedAt = this.now();
		if (latest.statusMessage !== undefined) current.statusMessage = latest.statusMessage;
		else delete current.statusMessage;
		this.persist();
		this.onStatusChange?.({ ...current });

		if (latest.status === "completed") {
			this.clearTimer(taskId);
			const result = await client.getTaskResult(taskId);
			this.finishRunRecord(taskId, "completed");
			this.onComplete?.({ ...current }, result);
		} else if (latest.status === "failed" || latest.status === "cancelled") {
			this.clearTimer(taskId);
			this.finishRunRecord(taskId, latest.status);
		}
		return { ...current };
	}

	async cancel(taskId: string, client?: McpTaskClient): Promise<PersistedMcpTask | undefined> {
		this.clearTimer(taskId);
		const current = this.tasks.get(taskId);
		if (!current) return undefined;
		if (client) {
			try {
				await client.cancelTask(taskId);
			} catch {
				// The server may have finished or dropped the task already; the local state is cancelled anyway.
			}
		}
		current.status = "cancelled";
		current.updatedAt = this.now();
		this.persist();
		this.finishRunRecord(taskId, "cancelled");
		this.onStatusChange?.({ ...current });
		return { ...current };
	}

	private clearTimer(taskId: string): void {
		const timer = this.timers.get(taskId);
		if (timer !== undefined) {
			clearTimeout(timer);
			this.timers.delete(taskId);
		}
	}

	private schedulePoll(taskId: string, getClient: () => Promise<McpTaskClient | undefined>): void {
		if (this.disposed) return;
		this.clearTimer(taskId);
		const snapshot = this.tasks.get(taskId);
		if (!snapshot || isTerminalStatus(snapshot.status)) return;
		const timer = setTimeout(async () => {
			this.timers.delete(taskId);
			if (this.disposed) return;
			try {
				const client = await getClient();
				if (client) {
					const updated = await this.pollOnce(taskId, client);
					if (updated && !isTerminalStatus(updated.status)) {
						this.schedulePoll(taskId, getClient);
					}
					return;
				}
			} catch {
				// Polling stops on a transport error; the task keeps its last known state.
			}
			const remaining = this.tasks.get(taskId);
			if (!this.disposed && remaining && !isTerminalStatus(remaining.status)) {
				this.schedulePoll(taskId, getClient);
			}
		}, snapshot.pollIntervalMs);
		timer.unref?.();
		this.timers.set(taskId, timer);
	}

	dispose(): void {
		this.disposed = true;
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.timers.clear();
	}
}
