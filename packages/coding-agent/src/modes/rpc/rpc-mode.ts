/**
 * RPC mode: Headless operation with JSON stdin/stdout protocol.
 *
 * Used for embedding the agent in other applications.
 * Receives commands as JSON on stdin, outputs events and responses as JSON on stdout.
 *
 * Protocol:
 * - Commands: JSON objects with `type` field, optional `id` for correlation
 * - Responses: JSON objects with `type: "response"`, `command`, `success`, and optional `data`/`error`
 * - Events: AgentSessionEvent objects streamed as they occur
 * - Extension UI: Extension UI requests are emitted, client responds with extension_ui_response
 */

import type { AgentSessionRuntime } from "../../core/agent-session/agent-session-runtime.ts";
import {
	flushRawStdout,
	takeOverStdout,
	waitForRawStdoutBackpressure,
	writeRawStdout,
} from "../../core/lifecycle/output-guard.ts";
import { createProcessShutdown } from "../../core/lifecycle/process-shutdown.ts";
import { killTrackedDetachedChildren } from "../../process/shell.ts";
import { headlessCommandContextActions } from "../command-context-actions.ts";
import { writeDiagnosticsToStderr } from "../diagnostics-stderr.ts";
import { toJsonEvent } from "../json-event.ts";
import { MAX_INPUT_LINE_CHARS, serializeLimited } from "./frame-limit.ts";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.ts";
import { RpcControlPlane } from "./rpc-control.ts";
import { PromptIdStore } from "./rpc-idempotency.ts";
import type {
	RpcCommand,
	RpcControlCancelRequest,
	RpcControlResponse,
	RpcExtensionUIResponse,
	RpcResponse,
} from "./rpc-types.ts";
import { RpcWaiters } from "./rpc-wait.ts";
import { createRpcCommandHandler, rpcError, rpcSuccess } from "./server/command-handler.ts";
import { createExtensionUiBridge } from "./server/extension-ui-bridge.ts";

// Re-export types for consumers
export type {
	RpcCommand,
	RpcContextUsageBreakdown,
	RpcControlCancelRequest,
	RpcControlRequest,
	RpcControlResponse,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcInitializeData,
	RpcPromptErrorEvent,
	RpcResponse,
	RpcSessionState,
} from "./rpc-types.ts";

// Commands that replace the session; they run one at a time and later commands wait for them.
const SESSION_SWITCH_COMMANDS: ReadonlySet<string> = new Set(["new_session", "switch_session", "fork", "clone"]);
// Commands that must act at once, even while a session switch is pending.
const IMMEDIATE_COMMANDS: ReadonlySet<string> = new Set(["abort", "steer", "abort_retry", "abort_bash"]);

/**
 * Run in RPC mode.
 * Listens for JSON commands on stdin, outputs events and responses on stdout.
 */
export async function runRpcMode(runtimeHost: AgentSessionRuntime): Promise<never> {
	takeOverStdout();
	let session = runtimeHost.session;
	let unsubscribe: (() => void) | undefined;
	let unsubscribeBackpressure: (() => void) | undefined;

	const output = (obj: object) => {
		writeRawStdout(serializeJsonLine(obj));
	};
	// Event frame cap set by `set_frame_limit` (audit finding 21); undefined keeps v1's unbounded frames.
	let frameLimit: number | undefined;
	const outputEvent = (event: object) => {
		writeRawStdout(frameLimit === undefined ? serializeJsonLine(event) : serializeLimited(event, frameLimit));
	};

	const promptIds = new PromptIdStore();
	const waiters = new RpcWaiters();
	// A prompt command is running from its arrival until `session.prompt` settles, before the agent shows as busy.
	let promptsInFlight = 0;
	const isBusy = (): boolean => !session.isIdle || promptsInFlight > 0;

	const controlPlane = new RpcControlPlane((req) => {
		output(req);
		// A permission prompt waits for the host: `wait` answers so the client can respond.
		if (req.request.kind === "can_use_tool") waiters.release();
	});
	const uiBridge = createExtensionUiBridge(output, controlPlane, () => waiters.release());

	// Extension shutdown requests (ctx.shutdown()) wait until input is attached, no command is
	// being handled, and the session is idle. See checkShutdownRequested().
	let shutdownRequested = false;
	let inputReady = false;
	let activeCommands = 0;
	let shutdownSignal: NodeJS.Signals | undefined;

	runtimeHost.setRebindSession(async () => {
		await rebindSession();
		// stderr, never stdout: stdout carries the RPC protocol.
		writeDiagnosticsToStderr(runtimeHost.takeUnreportedDiagnostics());
	});

	let detachInput = () => {};

	/** Dispose the runtime within the grace timeout and exit. Runs once; later calls do nothing. */
	const shutdownController = createProcessShutdown(
		async () => {
			// Stop reading first, so no command starts against a runtime that is being disposed.
			detachInput();
			// A pending `wait` answers now instead of when its timer fires after the process is gone.
			waiters.release();
			uiBridge.cancelAll();
			controlPlane.dispose();
			unsubscribe?.();
			unsubscribeBackpressure?.();
			await runtimeHost.dispose();
			process.stdin.pause();
			if (shutdownSignal !== "SIGTERM") {
				await flushRawStdout();
			}
		},
		{
			complete: (code) => {
				// dispose() only starts killing a running `bash` command, which on Windows loses the race with
				// exit. After the last await, so it also catches a shell spawned after the abort.
				killTrackedDetachedChildren();
				process.exit(code);
			},
			forceExit: (code) => {
				killTrackedDetachedChildren();
				process.exit(code);
			},
		},
	);

	function shutdown(exitCode = 0): Promise<void> {
		return shutdownController.shutdown(exitCode);
	}

	/**
	 * Shut down if an extension requested it and nothing still needs the process: input is attached,
	 * no command (including a prompt that has not settled) is being handled, and the session is idle.
	 * Each of those ending calls this again.
	 */
	function checkShutdownRequested(): void {
		if (
			!shutdownRequested ||
			shutdownController.isShuttingDown ||
			!inputReady ||
			activeCommands > 0 ||
			!session.isIdle
		)
			return;
		void shutdown();
	}

	const rebindSession = async (): Promise<void> => {
		session = runtimeHost.session;
		controlPlane.installToolHooks(session);
		// Subscribe before binding so events emitted by session_start handlers (e.g. appended entries) reach the client.
		unsubscribe?.();
		unsubscribeBackpressure?.();
		unsubscribe = session.subscribe((event) => {
			outputEvent(toJsonEvent(event));
			if (event.type === "agent_end") waiters.release();
			if (event.type === "agent_settled") {
				checkShutdownRequested();
			}
		});
		unsubscribeBackpressure = session.agent.subscribe(async () => {
			await waitForRawStdoutBackpressure();
		});
		await session.bindExtensions({
			uiContext: uiBridge.createUiContext(),
			mode: "rpc",
			commandContextActions: headlessCommandContextActions(runtimeHost, () => session),
			shutdownHandler: () => {
				shutdownRequested = true;
				// An idle session has no command response or agent_settled left to check the flag.
				// Check on the next tick so the requesting handler finishes first.
				setImmediate(checkShutdownRequested);
			},
			onError: (err) => {
				output({ type: "extension_error", extensionPath: err.extensionPath, event: err.event, error: err.error });
			},
		});
	};

	const registerSignalHandlers = (): void => {
		const signals: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];

		for (const signal of signals) {
			const exitCode = signal === "SIGHUP" ? 129 : 143;
			// Handlers stay registered until exit: without one, a signal during shutdown would kill
			// the process before dispose() finishes (for example a pending MCP token refresh).
			process.on(signal, () => {
				killTrackedDetachedChildren();
				if (!shutdownController.isShuttingDown) {
					shutdownSignal = signal;
				}
				shutdownController.interrupt(exitCode);
			});
		}
	};

	await rebindSession();
	registerSignalHandlers();

	const handleCommand = createRpcCommandHandler({
		runtimeHost,
		getSession: () => session,
		controlPlane,
		promptIds,
		waiters,
		isBusy,
		hasPendingUiRequests: () => uiBridge.hasPendingRequests,
		output,
		setFrameLimit: (maxBytes) => {
			frameLimit = maxBytes;
		},
		holdShutdown: () => {
			activeCommands++;
			promptsInFlight++;
			return () => {
				activeCommands--;
				promptsInFlight--;
				if (!isBusy()) waiters.release();
				checkShutdownRequested();
			};
		},
	});

	// Session switches run one at a time and every later command waits for them, so a pipelined
	// `new_session` + `prompt` never runs the prompt against the session being replaced.
	let sessionSwitch: Promise<unknown> = Promise.resolve();

	const handleInputLine = async (line: string) => {
		if (shutdownController.isShuttingDown) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch (parseError: unknown) {
			output(
				rpcError(
					undefined,
					"parse",
					`Failed to parse command: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
				),
			);
			await waitForRawStdoutBackpressure();
			return;
		}

		// Handle extension UI responses, control responses, and control cancellations without blocking stdin dispatch.
		if (typeof parsed === "object" && parsed !== null && "type" in parsed) {
			if (parsed.type === "extension_ui_response") {
				uiBridge.resolveResponse(parsed as RpcExtensionUIResponse);
				return;
			}
			if (parsed.type === "control_response") {
				const response = parsed as RpcControlResponse;
				queueMicrotask(() => {
					controlPlane.handleControlResponse(response);
				});
				return;
			}
			if (parsed.type === "control_cancel_request") {
				const cancel = parsed as RpcControlCancelRequest;
				queueMicrotask(() => {
					const cancelled = uiBridge.cancelRequest(cancel.request_id);
					if (cancel.id !== undefined) {
						output(rpcSuccess(cancel.id, "control_cancel_request", { cancelled }));
					}
				});
				return;
			}
		}

		// Trust boundary: wire input. Anything but an object would crash the handlers below.
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			output(rpcError(undefined, "parse", "Command must be a JSON object"));
			await waitForRawStdoutBackpressure();
			return;
		}

		const command = parsed as RpcCommand;
		// A pending `wait` holds no work: counting it would delay an extension `ctx.shutdown()` until it answers.
		const counted = command.type !== "wait";
		if (counted) activeCommands++;
		try {
			let response: RpcResponse | undefined;
			try {
				if (IMMEDIATE_COMMANDS.has(command.type)) {
					response = await handleCommand(command);
				} else if (SESSION_SWITCH_COMMANDS.has(command.type)) {
					const run = sessionSwitch.then(() => handleCommand(command));
					sessionSwitch = run.catch(() => {});
					response = await run;
				} else {
					await sessionSwitch;
					response = await handleCommand(command);
				}
			} finally {
				if (counted) activeCommands--;
			}
			if (response) {
				output(response);
				await waitForRawStdoutBackpressure();
			}
		} catch (commandError: unknown) {
			output(
				rpcError(
					command.id,
					command.type,
					commandError instanceof Error ? commandError.message : String(commandError),
				),
			);
			await waitForRawStdoutBackpressure();
		} finally {
			checkShutdownRequested();
		}
	};

	const onInputEnd = () => {
		void shutdown();
	};
	process.stdin.on("end", onInputEnd);

	detachInput = (() => {
		const detachJsonl = attachJsonlLineReader(
			process.stdin,
			(line) => {
				void handleInputLine(line);
			},
			{
				maxLineChars: MAX_INPUT_LINE_CHARS,
				onOverflow: (limit) => {
					output(rpcError(undefined, "parse", `Command line exceeds ${limit} characters and was dropped`));
				},
			},
		);
		return () => {
			detachJsonl();
			process.stdin.off("end", onInputEnd);
		};
	})();
	inputReady = true;
	// Handle a shutdown requested during startup (e.g. from session_start).
	checkShutdownRequested();

	// Keep process alive forever
	return new Promise(() => {});
}
