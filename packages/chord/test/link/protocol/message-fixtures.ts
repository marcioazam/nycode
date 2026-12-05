// Shared declarations of the `message` tests (split for the 800-line limit).

import type { Message } from "../../../src/link/internal.ts";
import type { Part } from "../../../src/link/protocol/part.ts";

/** A part as JSON text: a received part's bytes decoded (a deflated part stays as it is). */
export function partText(part: Part): Part {
	return part instanceof Uint8Array ? new TextDecoder().decode(part) : part;
}

export const incarnation = "0190f5a2-7c3e-7d4a-9b1c-2d3e4f5a6b7c";

/** The address a hold names: `Server()` on the wire. */
export const server = { kind: "server", params: {} };

export const error = { kind: "chord", error: { code: "released", message: "gone" } } as const;

/** A decoded message with every part as its text, to compare with one built from text parts. */
export function plain(message: Message): Message {
	switch (message.kind) {
		case "hold":
			return { ...message, params: partText(message.params) };
		case "call":
			return message.args === undefined ? message : { ...message, args: partText(message.args) };
		case "result":
			return message.value === undefined ? message : { ...message, value: partText(message.value) };
		case "bound":
			return {
				...message,
				holds: message.holds.map((entry) => ({
					...entry,
					members: entry.members.map(({ member, value }) => ({ member, value: partText(value) })),
				})),
			};
		case "state":
			return {
				...message,
				holds: message.holds.map((entry) => ({
					...entry,
					members: entry.members.map(({ member, ops }) => ({ member, ops: partText(ops) })),
				})),
			};
		case "event":
			return { ...message, events: message.events.map((entry) => ({ ...entry, value: partText(entry.value) })) };
		default:
			return message;
	}
}
