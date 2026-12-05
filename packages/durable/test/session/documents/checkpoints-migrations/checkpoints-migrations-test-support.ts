// Document definitions shared by the Session document checkpoint and migration tests of this directory.

import type { StorageWrite } from "@nycode/durable";

export function documentWrites(writes: readonly StorageWrite[]): readonly StorageWrite[] {
	return writes.filter(
		(write) =>
			write.type === "document.create" || write.type === "document.change" || write.type === "document.retire",
	);
}
