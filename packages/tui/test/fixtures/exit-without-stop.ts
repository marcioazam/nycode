import { TuiAltScreen } from "../../src/alt-screen/tui-alt-screen.ts";
import { ProcessTerminal } from "../../src/terminal/terminal.ts";

const tui = new TuiAltScreen(new ProcessTerminal(), false, undefined, { mouse: true });
tui.start();
if (process.argv[2] === "stop") tui.stop({ preserveScreen: true });
process.exit(0);
