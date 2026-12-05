// The Session's reads of a conversation's newest entry and head marker, from its own commits when it owns its Storage.
import type { Context } from "@nycode/chord/context";
import type { Storage } from "../../storage/types.ts";
import type { ConversationId, EntryId } from "../../types.ts";
import type { ConversationTails, HeadMarker } from "../conversation-tails.ts";
import { appendKey, conversationKey } from "../keys.ts";

const ignore = (): void => {};

/** Reads on the Session line that wait for what an unpublished commit wrote of a conversation. */
export class EntryReads {
	readonly #tails: ConversationTails | undefined;
	readonly #storage: Storage;
	readonly #touch: (key: string) => Promise<void> | undefined;

	/** `tails` is `undefined` for a read-only Session, whose Storage another process writes: every read goes to Storage. */
	constructor(
		tails: ConversationTails | undefined,
		storage: Storage,
		touch: (key: string) => Promise<void> | undefined,
	) {
		this.#tails = tails;
		this.#storage = storage;
		this.#touch = touch;
	}

	/** The newest entry ID visible from `conversationId`: known after the first read, so it costs no Storage read then. */
	latest(conversationId: ConversationId, context: Context): Promise<EntryId | undefined> {
		const gate = this.#touchEntries(conversationId);
		const latest = (): Promise<EntryId | undefined> => {
			const read = async () =>
				(await this.#storage.scanEntries({ conversationId }, 1, undefined, context)).items[0]?.id;
			return this.#tails === undefined ? read() : this.#tails.latest(conversationId, read);
		};
		return gate === undefined ? latest() : gate.then(latest);
	}

	/** The newest entry ID of `conversationId` as known right now, without reading; `undefined` when not known. */
	peek(conversationId: ConversationId): EntryId | null | undefined {
		return this.#tails?.peek(conversationId);
	}

	/** The newest visible head marker of `conversationId` at or before `atOrBefore`, any when `undefined`. */
	marker(
		conversationId: ConversationId,
		atOrBefore: EntryId | undefined,
		context: Context,
	): Promise<HeadMarker | undefined> {
		const gate = this.#touchEntries(conversationId);
		const marker = (): Promise<HeadMarker | undefined> => {
			const read = () => this.#storage.findLatestHeadMarker(conversationId, atOrBefore, context);
			return this.#tails === undefined ? read() : this.#tails.marker(conversationId, atOrBefore, read);
		};
		return gate === undefined ? marker() : gate.then(marker);
	}

	/**
	 * On the line: wait for what an unpublished commit wrote of a conversation's entries, its appends and its creation,
	 * as reading them from Storage fails for a conversation not stored yet.
	 */
	#touchEntries(conversationId: ConversationId): Promise<void> | undefined {
		const created = this.#touch(conversationKey(conversationId));
		const appended = this.#touch(appendKey(conversationId));
		if (created === undefined) return appended;
		return appended === undefined ? created : Promise.all([created, appended]).then(ignore);
	}
}
