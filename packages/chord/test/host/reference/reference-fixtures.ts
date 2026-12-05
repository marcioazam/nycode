// The counter contract shared by the `reference` tests (split for the 800-line limit).

import { int, local, method, obj } from "../../../src/contracts/index.ts";

export const Counter = local("app.counter", {
	version: 1,
	params: {},
	members: { doc: obj({ n: int() }), bump: method() },
});
