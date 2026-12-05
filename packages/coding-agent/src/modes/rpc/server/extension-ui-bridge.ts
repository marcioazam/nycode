// The extension UI of RPC mode: dialogs and fire-and-forget requests go to the client as `extension_ui_request`
// lines, and the client answers a dialog with `extension_ui_response` (or cancels it with `control_cancel_request`).
import * as crypto from "node:crypto";
import type {
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionWidgetOptions,
	WorkingIndicatorOptions,
} from "../../../core/extensions/index.ts";
import { theme } from "../../interactive/theme/instance/theme-instance.ts";
import type { Theme } from "../../interactive/theme/theme.ts";
import type { RpcControlPlane } from "../rpc-control.ts";
import type { RpcExtensionUIRequest, RpcExtensionUIResponse } from "../rpc-types.ts";

export interface RpcExtensionUiBridge {
	/** A UI context whose dialogs are served by the client. */
	createUiContext(): ExtensionUIContext;
	/** Delivers the client's answer to the dialog it names; an unknown id is ignored. */
	resolveResponse(response: RpcExtensionUIResponse): void;
	/** Cancels an open dialog or control-plane callback by request id; false when nothing is open under it. */
	cancelRequest(requestId: string): boolean;
	/** Ends every open dialog with its default answer (the process is closing). */
	cancelAll(): void;
	/** Whether at least one UI dialog is awaiting the client's response. */
	readonly hasPendingRequests: boolean;
}

// The frozen v1 RpcExtensionUIResponse wire format distinguishes its variants by field presence, and every
// field is wire input: an answer of the wrong type reads as a cancellation, never as an approval.
function textAnswer(response: RpcExtensionUIResponse): string | undefined {
	if ("cancelled" in response && response.cancelled) return undefined;
	return "value" in response && typeof response.value === "string" ? response.value : undefined;
}

function confirmAnswer(response: RpcExtensionUIResponse): boolean {
	if ("cancelled" in response && response.cancelled) return false;
	return "confirmed" in response && response.confirmed === true;
}

export function createExtensionUiBridge(
	output: (message: object) => void,
	controlPlane: RpcControlPlane,
	onDialogOpen?: () => void,
): RpcExtensionUiBridge {
	// Dialogs waiting for the client's answer. An abort ends a dialog with its default answer.
	const pendingExtensionRequests = new Map<
		string,
		{ resolve: (value: RpcExtensionUIResponse) => void; abortController: AbortController }
	>();

	/** Helper for dialog methods with signal/timeout and `control_cancel_request` support */
	function createDialogPromise<T>(
		opts: ExtensionUIDialogOptions | undefined,
		defaultValue: T,
		request: Record<string, unknown>,
		parseResponse: (response: RpcExtensionUIResponse) => T,
	): Promise<T> {
		if (opts?.signal?.aborted) return Promise.resolve(defaultValue);

		const id = crypto.randomUUID();
		const abortController = new AbortController();
		return new Promise((resolve) => {
			let settled = false;
			let timeoutId: ReturnType<typeof setTimeout> | undefined;

			const cleanup = () => {
				if (timeoutId) clearTimeout(timeoutId);
				opts?.signal?.removeEventListener("abort", onAbort);
				abortController.signal.removeEventListener("abort", onAbort);
				pendingExtensionRequests.delete(id);
			};

			const settle = (value: T) => {
				if (settled) return;
				settled = true;
				cleanup();
				resolve(value);
			};

			const onAbort = () => settle(defaultValue);
			opts?.signal?.addEventListener("abort", onAbort, { once: true });
			abortController.signal.addEventListener("abort", onAbort, { once: true });

			if (opts?.timeout) {
				timeoutId = setTimeout(() => settle(defaultValue), opts.timeout);
			}

			pendingExtensionRequests.set(id, {
				resolve: (response: RpcExtensionUIResponse) => settle(parseResponse(response)),
				abortController,
			});
			output({ type: "extension_ui_request", id, ...request } as RpcExtensionUIRequest);
			onDialogOpen?.();
		});
	}

	/** Cancel an in-flight UI dialog or control-plane callback by request_id. */
	function cancelPendingRequest(requestId: string): boolean {
		const pendingUi = pendingExtensionRequests.get(requestId);
		if (pendingUi) {
			pendingUi.abortController.abort();
			return true;
		}
		return controlPlane.cancelControlRequest(requestId);
	}

	/** Create the extension UI context that uses the RPC protocol. */
	const createExtensionUIContext = (): ExtensionUIContext => ({
		select: (title, options, opts) =>
			createDialogPromise(opts, undefined, { method: "select", title, options, timeout: opts?.timeout }, textAnswer),

		confirm: async (title, message, opts) => {
			const routed = await controlPlane.tryHandleConfirmViaCanUseTool(message, opts?.signal);
			if (routed.handled) {
				return routed.confirmed;
			}
			return createDialogPromise(
				opts,
				false,
				{ method: "confirm", title, message, timeout: opts?.timeout },
				confirmAnswer,
			);
		},

		input: (title, placeholder, opts) =>
			createDialogPromise(
				opts,
				undefined,
				{ method: "input", title, placeholder, timeout: opts?.timeout },
				textAnswer,
			),

		notify(message: string, type?: "info" | "warning" | "error"): void {
			// Fire and forget - no response needed
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "notify",
				message,
				notifyType: type,
			} as RpcExtensionUIRequest);
		},

		onTerminalInput(): () => void {
			// Raw terminal input not supported in RPC mode
			return () => {};
		},

		setStatus(key: string, text: string | undefined): void {
			// Fire and forget - no response needed
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "setStatus",
				statusKey: key,
				statusText: text,
			} as RpcExtensionUIRequest);
		},

		setWorkingMessage(_message?: string): void {
			// Working message not supported in RPC mode - requires TUI loader access
		},

		setWorkingVisible(_visible: boolean): void {
			// Working visibility not supported in RPC mode - requires TUI loader access
		},

		setWorkingIndicator(_options?: WorkingIndicatorOptions): void {
			// Working indicator customization not supported in RPC mode - requires TUI loader access
		},

		setHiddenThinkingLabel(_label?: string): void {
			// Hidden thinking label not supported in RPC mode - requires TUI message rendering access
		},

		setWidget(key: string, content: unknown, options?: ExtensionWidgetOptions): void {
			// Only support string arrays in RPC mode - factory functions are ignored
			if (content === undefined || Array.isArray(content)) {
				output({
					type: "extension_ui_request",
					id: crypto.randomUUID(),
					method: "setWidget",
					widgetKey: key,
					widgetLines: content as string[] | undefined,
					widgetPlacement: options?.placement,
				} as RpcExtensionUIRequest);
			}
			// Component factories are not supported in RPC mode - would need TUI access
		},

		setFooter(_factory: unknown): void {
			// Custom footer not supported in RPC mode - requires TUI access
		},

		setHeader(_factory: unknown): void {
			// Custom header not supported in RPC mode - requires TUI access
		},

		setTitle(title: string): void {
			// Fire and forget - host can implement terminal title control
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "setTitle",
				title,
			} as RpcExtensionUIRequest);
		},

		async custom() {
			// Custom UI not supported in RPC mode
			return undefined as never;
		},

		pasteToEditor(text: string): void {
			// Paste handling not supported in RPC mode - falls back to setEditorText
			this.setEditorText(text);
		},

		setEditorText(text: string): void {
			// Fire and forget - host can implement editor control
			output({
				type: "extension_ui_request",
				id: crypto.randomUUID(),
				method: "set_editor_text",
				text,
			} as RpcExtensionUIRequest);
		},

		getEditorText(): string {
			// Synchronous method can't wait for RPC response
			// Host should track editor state locally if needed
			return "";
		},

		editor(title: string, prefill?: string): Promise<string | undefined> {
			return createDialogPromise(undefined, undefined, { method: "editor", title, prefill }, textAnswer);
		},

		addAutocompleteProvider(): void {
			// Autocomplete provider composition is not supported in RPC mode
		},

		setEditorComponent(): void {
			// Custom editor components not supported in RPC mode
		},

		getEditorComponent() {
			// Custom editor components not supported in RPC mode
			return undefined;
		},

		get theme() {
			return theme;
		},

		getAllThemes() {
			return [];
		},

		getTheme(_name: string) {
			return undefined;
		},

		setTheme(_theme: string | Theme) {
			// Theme switching not supported in RPC mode
			return { success: false, error: "Theme switching not supported in RPC mode" };
		},

		getToolsExpanded() {
			// Tool expansion not supported in RPC mode - no TUI
			return false;
		},

		setToolsExpanded(_expanded: boolean) {
			// Tool expansion not supported in RPC mode - no TUI
		},
	});

	return {
		createUiContext: createExtensionUIContext,
		resolveResponse(response) {
			const pending = pendingExtensionRequests.get(response.id);
			if (!pending) return;
			pendingExtensionRequests.delete(response.id);
			pending.resolve(response);
		},
		cancelRequest: cancelPendingRequest,
		cancelAll() {
			for (const [id, pending] of pendingExtensionRequests) {
				pendingExtensionRequests.delete(id);
				pending.abortController.abort();
			}
		},
		get hasPendingRequests() {
			return pendingExtensionRequests.size > 0;
		},
	};
}
