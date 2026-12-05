// folha: confirmações seguras em português, saídas /context /memory /agents /hooks em folha e /painel. Desligue com NYCODE_FOLHA=0.
import { homedir } from "node:os";
import type { ExtensionAPI } from "../../core/extensions/types.ts";
import { installConfirm } from "./confirm.ts";
import { installNotify } from "./info.ts";
import { registerPainel } from "./overview-panel.ts";

export default function (nycode: ExtensionAPI): void {
	if (process.env.NYCODE_FOLHA === "0") return;
	registerPainel(nycode);
	nycode.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		installConfirm(ctx.ui);
		installNotify(ctx.ui, homedir());
	});
}
