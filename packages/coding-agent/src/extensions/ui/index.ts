/** UI do nycode: editor (nome, ?, vim), acessibilidade, título/foco, /diff, /btw e /handoff. Painel de subagentes: fleet-ui do subagent. */

import type { ExtensionAPI } from "../../core/extensions/types.ts";
import a11y from "../_shared/ui/a11y.ts";
import diff from "./diff.ts";
import editor from "./editor.ts";
import handoff from "./handoff/index.ts";
import btw from "./side-question/index.ts";
import terminal from "./terminal.ts";

export default function (nycode: ExtensionAPI) {
	for (const part of [editor, a11y, terminal, diff, btw, handoff]) part(nycode);
}
