// Fixtures shared by the Attempt tests of this directory.

import { arr, int, local, method, obj, str } from "../../../../src/contracts/index.ts";
import { defineDocument } from "../../../../src/documents/index.ts";
import { ChordObject } from "../../../../src/host/object/object.ts";
import { instancesOf } from "../../../support/observation.ts";

export const objects = instancesOf(ChordObject, "attempt");

export const List = defineDocument("list", {
	schema: obj({ items: arr(str()) }),
	version: 1,
	initial: () => ({ items: [] }),
});
export const Page = local("app.page", { version: 1, params: { id: int() }, members: { label: str(), slow: method() } });
