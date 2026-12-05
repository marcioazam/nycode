import type { Json } from "./wire-frame.ts";

/** A failure reported by the daemon, with its Node-style code. */
export class RemoteError extends Error {
	readonly code: string;
	readonly path?: string;
	readonly fields: Json;

	constructor(fields: Json) {
		super(typeof fields.message === "string" ? fields.message : "Remote operation failed");
		this.name = "RemoteError";
		this.code = typeof fields.code === "string" ? fields.code : "unknown";
		if (typeof fields.path === "string") this.path = fields.path;
		this.fields = fields;
	}
}

/** The connection failed or ended; a request may succeed once it is started again. */
export function connectionLost(message: string): RemoteError {
	return new RemoteError({ code: "unknown", message, lost: true });
}

/** Whether an error means the connection was lost, not that the daemon refused the request. */
export function isConnectionLost(error: unknown): boolean {
	return error instanceof RemoteError && error.fields.lost === true;
}

export function connectionClosed(): RemoteError {
	return new RemoteError({ code: "unknown", message: "Connection closed" });
}

export function requestAborted(): RemoteError {
	return new RemoteError({ code: "aborted", message: "aborted" });
}
