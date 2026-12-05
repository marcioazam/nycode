// Answers the callbacks the agent sends to its host: extension UI requests and control requests.
import type {
	RpcControlRequest,
	RpcControlResponse,
	RpcControlResponsePayload,
	RpcExtensionUIRequest,
} from "../rpc-types.ts";
import type { RpcClientOptions } from "./client-types.ts";

const DIALOG_UI_METHODS = new Set<RpcExtensionUIRequest["method"]>(["select", "confirm", "input", "editor"]);

export class CallbackDispatcher {
	private readonly inFlightUi = new Map<string, AbortController>();
	private readonly inFlightControl = new Map<string, AbortController>();
	private readonly handlers: Pick<RpcClientOptions, "uiHandler" | "controlHandler">;
	private readonly write: (payload: object) => void;

	constructor(handlers: Pick<RpcClientOptions, "uiHandler" | "controlHandler">, write: (payload: object) => void) {
		this.handlers = handlers;
		this.write = write;
	}

	/** Runs the UI handler; a dialog is answered (cancelled when there is no handler, it fails or returns nothing). */
	async dispatchUi(request: RpcExtensionUIRequest): Promise<void> {
		const isDialog = DIALOG_UI_METHODS.has(request.method);
		const controller = new AbortController();
		if (isDialog) {
			this.inFlightUi.set(request.id, controller);
		}
		try {
			if (!this.handlers.uiHandler) {
				if (isDialog) {
					this.write({ type: "extension_ui_response", id: request.id, cancelled: true });
				}
				return;
			}
			const result = await this.handlers.uiHandler(request, controller.signal);
			if (!isDialog || controller.signal.aborted) return;
			this.write(result ?? { type: "extension_ui_response", id: request.id, cancelled: true });
		} catch {
			if (isDialog && !controller.signal.aborted) {
				this.write({ type: "extension_ui_response", id: request.id, cancelled: true });
			}
		} finally {
			if (isDialog) {
				this.inFlightUi.delete(request.id);
			}
		}
	}

	/** Runs the control handler and replies; without a handler or when it throws, `can_use_tool` is denied (fail-closed). */
	async dispatchControl(envelope: RpcControlRequest): Promise<void> {
		const controller = new AbortController();
		this.inFlightControl.set(envelope.request_id, controller);
		try {
			let response: RpcControlResponsePayload;
			if (!this.handlers.controlHandler) {
				response =
					envelope.request.kind === "can_use_tool"
						? { kind: "deny", message: "No can_use_tool handler" }
						: { kind: "error", error: "No hook_callback handler" };
			} else {
				try {
					response = await this.handlers.controlHandler(envelope.request, controller.signal);
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					response =
						envelope.request.kind === "can_use_tool"
							? { kind: "deny", message: `can_use_tool handler error: ${message}` }
							: { kind: "error", error: message };
				}
			}
			if (controller.signal.aborted) return;
			const reply: RpcControlResponse = {
				type: "control_response",
				request_id: envelope.request_id,
				response,
			};
			this.write(reply);
		} finally {
			this.inFlightControl.delete(envelope.request_id);
		}
	}

	/** The agent cancelled a request: its handler's signal aborts and no answer is sent. */
	cancel(requestId: string): void {
		this.inFlightControl.get(requestId)?.abort();
		this.inFlightUi.get(requestId)?.abort();
	}

	/** The agent is gone: no answer is owed to anyone. */
	abortAll(): void {
		for (const controller of [...this.inFlightUi.values()]) controller.abort();
		for (const controller of [...this.inFlightControl.values()]) controller.abort();
		this.inFlightUi.clear();
		this.inFlightControl.clear();
	}
}
