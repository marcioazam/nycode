// Documents for Chord's layers: an object's documents and slots, the handles' classes, the seal token, transactions.

export { Documents, type DocumentsOwner, type TransactionCancelled } from "./documents.ts";
export { type KeyDeclarer, Keyed, Singleton } from "./handles.ts";
export { AddressSource } from "./keyed/address-source.ts";
export { type ChangedDocument, type KeyedSlot, KeySource } from "./keyed/keyed-slot.ts";
export {
	type DocumentChange,
	type Held,
	Persistence,
	type Stored,
	type StoredChange,
	storedAfter,
} from "./persistence.ts";
export { type AnyDefinition, type DocumentSlot, type PersistedSlot, SlotDefinition } from "./slot.ts";
export { SealToken } from "./transactions/fence.ts";
export type { Staged, Transaction } from "./transactions/transaction.ts";
