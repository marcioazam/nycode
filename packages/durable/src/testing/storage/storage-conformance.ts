// The storage conformance suite: runner-independent cases every `Storage` must pass, grouped by concern in
// `conformance/`.

import type { StorageConformanceCase, StorageConformanceOptions } from "../types.ts";
import { addressesCases } from "./conformance/addresses.ts";
import { batchesCases } from "./conformance/batches.ts";
import { commitsCases } from "./conformance/commits.ts";
import { documentsCases } from "./conformance/documents.ts";
import { assertionFacade } from "./conformance/helpers.ts";
import { scansCases } from "./conformance/scans.ts";

/** Creates runner-independent cases. `withStorage` must call and await its callback exactly once per case. */
export function createStorageConformance(options: StorageConformanceOptions): readonly StorageConformanceCase[] {
	const expect = assertionFacade(options.assertions);
	return [
		...commitsCases(options, expect),
		...scansCases(options, expect),
		...documentsCases(options, expect),
		...addressesCases(options, expect),
		...batchesCases(options, expect),
	];
}
