import { Container, setKeybindings, type TUI } from "@nycode/tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { BashResult } from "../../../../../src/core/exec/bash-executor.ts";
import { KeybindingsManager } from "../../../../../src/core/keybindings/keybindings.ts";
import { InteractiveMode } from "../../../../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";

describe("InteractiveMode.handleBashCommand concurrency", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("keeps streaming chunks and completion scoped to each overlapping bash execution component", async () => {
		const chatContainer = new Container();
		const pendingMessagesContainer = new Container();
		const ui = { requestRender: vi.fn() } as unknown as TUI;

		const executions: Array<{
			command: string;
			onData: (chunk: string) => void;
			resolve: (result: BashResult) => void;
		}> = [];

		const host = {
			chatContainer,
			pendingMessagesContainer,
			pendingBashComponents: [] as unknown[],
			bashComponent: undefined as unknown,
			ui,
			outputPad: 1,
			toolOutputExpanded: true,
			showError: vi.fn(),
			sessionManager: { getCwd: () => "/tmp" },
			session: {
				isStreaming: false,
				extensionRunner: {
					emitUserBash: vi.fn(async () => undefined),
				},
				gateUserBashCall: vi.fn(async () => undefined),
				executeBash: vi.fn(
					(command: string, onData: (chunk: string) => void) =>
						new Promise<BashResult>((resolve) => {
							executions.push({ command, onData, resolve });
						}),
				),
				recordBashResult: vi.fn(),
			},
		};

		const handleBashCommand = Reflect.get(InteractiveMode.prototype, "handleBashCommand") as (
			this: typeof host,
			command: string,
			excludeFromContext?: boolean,
		) => Promise<void>;

		const firstRun = handleBashCommand.call(host, "echo first");
		const secondRun = handleBashCommand.call(host, "echo second");

		await vi.waitFor(() => expect(executions).toHaveLength(2));
		expect(chatContainer.children).toHaveLength(2);

		const [firstExec, secondExec] = executions;
		firstExec.onData("FIRST-CHUNK\n");
		secondExec.onData("SECOND-CHUNK\n");

		firstExec.resolve({ output: "FIRST-CHUNK\n", exitCode: 0, cancelled: false, truncated: false });
		await firstRun;

		// Second command emits after the first finished and then completes.
		secondExec.onData("SECOND-LATE\n");
		secondExec.resolve({ output: "SECOND-CHUNK\nSECOND-LATE\n", exitCode: 0, cancelled: false, truncated: false });
		await secondRun;

		const firstRendered = stripAnsi(chatContainer.children[0].render(100).join("\n"));
		const secondRendered = stripAnsi(chatContainer.children[1].render(100).join("\n"));

		expect(firstRendered).toContain("$ echo first");
		expect(firstRendered).toContain("FIRST-CHUNK");
		expect(firstRendered).not.toContain("SECOND-CHUNK");
		expect(firstRendered).not.toContain("SECOND-LATE");
		expect(firstRendered).not.toContain("Running...");

		expect(secondRendered).toContain("$ echo second");
		expect(secondRendered).toContain("SECOND-CHUNK");
		expect(secondRendered).toContain("SECOND-LATE");
		expect(secondRendered).not.toContain("FIRST-CHUNK");
		expect(secondRendered).not.toContain("Running...");

		expect(host.bashComponent).toBeUndefined();
	});
});
