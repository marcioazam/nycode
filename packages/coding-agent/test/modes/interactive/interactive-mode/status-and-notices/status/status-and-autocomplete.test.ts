// InteractiveMode: status lines, managed tool status, expanded tools, pending bash output, extension UI context, custom components, autocomplete providers.

import { type AutocompleteProvider, CombinedAutocompleteProvider } from "@nycode/tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { Component } from "../../../../../../../tui/src/tui/component.ts";
import { Container } from "../../../../../../../tui/src/tui/container.ts";
import type { OverlayHandle } from "../../../../../../../tui/src/tui/overlay/overlay-types.ts";
import type { TUI } from "../../../../../../../tui/src/tui/tui.ts";
import { TuiMainScreen } from "../../../../../../../tui/src/tui/tui-main-screen.ts";
import { VirtualTerminal } from "../../../../../../../tui/test/virtual-terminal.ts";
import type { AutocompleteProviderFactory, ExtensionUIContext } from "../../../../../../src/core/extensions/types.ts";
import type { AuthSelectorProvider } from "../../../../../../src/modes/interactive/components/login/oauth-selector.ts";
import { InteractiveMode } from "../../../../../../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../../../../../../src/modes/interactive/theme/theme.ts";
import { interactiveModeMethod } from "./interactive-mode-method.ts";
import {
	flushTui,
	normalizeRenderedOutput,
	renderAll,
	renderLastLine,
	TestFocusableComponent,
} from "./status-test-support.ts";

describe("InteractiveMode.showStatus", () => {
	beforeAll(() => {
		// showStatus uses the global theme instance
		initTheme("dark");
	});

	const createStatusHost = () => ({
		chatContainer: new Container(),
		ui: { requestRender: vi.fn() },
		lastStatusSpacer: undefined,
		lastStatusText: undefined,
		lastStatusMessage: "",
		showTrustedStatus: interactiveModeMethod("showTrustedStatus"),
	});

	test("coalesces immediately-sequential status messages", () => {
		const fakeThis = createStatusHost();

		interactiveModeMethod("showStatus").call(fakeThis, "STATUS_ONE");
		expect(fakeThis.chatContainer.children).toHaveLength(2);
		expect(renderLastLine(fakeThis.chatContainer)).toContain("STATUS_ONE");

		interactiveModeMethod("showStatus").call(fakeThis, "STATUS_TWO");
		// second status updates the previous line instead of appending
		expect(fakeThis.chatContainer.children).toHaveLength(2);
		expect(renderLastLine(fakeThis.chatContainer)).toContain("STATUS_TWO");
		expect(renderLastLine(fakeThis.chatContainer)).not.toContain("STATUS_ONE");
	});

	test("appends a new status line if something else was added in between", () => {
		const fakeThis = createStatusHost();

		interactiveModeMethod("showStatus").call(fakeThis, "STATUS_ONE");
		expect(fakeThis.chatContainer.children).toHaveLength(2);

		// Something else gets added to the chat in between status updates
		fakeThis.chatContainer.addChild({ render: () => ["OTHER"], invalidate: () => {} });
		expect(fakeThis.chatContainer.children).toHaveLength(3);

		interactiveModeMethod("showStatus").call(fakeThis, "STATUS_TWO");
		// adds spacer + text
		expect(fakeThis.chatContainer.children).toHaveLength(5);
		expect(renderLastLine(fakeThis.chatContainer)).toContain("STATUS_TWO");
	});
});

describe("InteractiveMode.showManagedToolStatus", () => {
	beforeAll(() => initTheme("dark"));

	test("renders tool updates as one contiguous group", () => {
		const fakeThis = {
			chatContainer: new Container(),
			ui: { requestRender: vi.fn() },
			managedToolStatusStarted: false,
			lastStatusSpacer: undefined,
			lastStatusText: undefined,
		};
		const showManagedToolStatus = interactiveModeMethod("showManagedToolStatus");

		showManagedToolStatus.call(fakeThis, { type: "info", message: "fd downloading" });
		showManagedToolStatus.call(fakeThis, { type: "info", message: "rg downloading" });
		showManagedToolStatus.call(fakeThis, { type: "warning", message: "rg failed" });

		expect(fakeThis.chatContainer.children).toHaveLength(4);
		expect(normalizeRenderedOutput(fakeThis.chatContainer)).toBe(
			"fd downloading\n rg downloading\n Warning: rg failed",
		);
	});
});

describe("InteractiveMode.setToolsExpanded", () => {
	test("applies expansion state to the active header and chat entries", () => {
		const header = { setExpanded: vi.fn() };
		const loadedResourcesChild = { setExpanded: vi.fn() };
		const chatChild = { setExpanded: vi.fn() };
		const fakeThis = {
			toolOutputExpanded: false,
			customHeader: undefined,
			builtInHeader: header,
			loadedResourcesContainer: { children: [loadedResourcesChild] },
			chatContainer: { children: [chatChild] },
			pendingMessagesContainer: { children: [] },
			ui: { requestRender: vi.fn() },
			showStatus: vi.fn(),
		};

		interactiveModeMethod("setToolsExpanded").call(fakeThis, true);

		expect(fakeThis.toolOutputExpanded).toBe(true);
		expect(header.setExpanded).toHaveBeenCalledWith(true);
		expect(loadedResourcesChild.setExpanded).toHaveBeenCalledWith(true);
		expect(chatChild.setExpanded).toHaveBeenCalledWith(true);
		expect(fakeThis.showStatus).toHaveBeenCalledWith("Tool output: expanded");
	});
});

// Regression tests for https://github.com/earendil-works/pi/issues/11875
describe("InteractiveMode pending user bash output", () => {
	function createPendingBashComponent() {
		return { render: () => [], invalidate: () => {}, setExpanded: vi.fn() };
	}

	function createContext(pendingBashComponents: ReturnType<typeof createPendingBashComponent>[]) {
		const pendingMessagesContainer = new Container();
		for (const component of pendingBashComponents) pendingMessagesContainer.addChild(component);
		const host = {
			isInitialized: true,
			toolOutputExpanded: false,
			loadedResourcesContainer: new Container(),
			chatContainer: new Container(),
			pendingMessagesContainer,
			pendingBashComponents,
			compactionQueuedMessages: [],
			session: { getSteeringMessages: () => ["steer"], getFollowUpMessages: () => [] },
			footer: { invalidate: vi.fn() },
			programStatus: { handleEvent: vi.fn() },
			ui: { requestRender: vi.fn() },
			showStatus: vi.fn(),
			checkShutdownRequested: vi.fn(async () => {}),
			getAppKeyDisplay: () => "alt+up",
		};
		return Object.assign(host, {
			setToolsExpanded: interactiveModeMethod("setToolsExpanded").bind(host),
			updatePendingMessagesDisplay: interactiveModeMethod("updatePendingMessagesDisplay").bind(host),
			getAllQueuedMessages: interactiveModeMethod("getAllQueuedMessages").bind(host),
			flushPendingBashComponents: interactiveModeMethod("flushPendingBashComponents").bind(host),
			handleEvent: interactiveModeMethod("handleEvent").bind(host),
		});
	}

	beforeAll(() => {
		initTheme("dark");
	});

	test("ctrl+o expands user bash output in the pending area", () => {
		const component = createPendingBashComponent();
		const fakeThis = createContext([component]);

		fakeThis.setToolsExpanded(true);

		expect(component.setExpanded).toHaveBeenCalledWith(true);
	});

	test("queued message updates keep user bash output in the pending area", () => {
		const component = createPendingBashComponent();
		const fakeThis = createContext([component]);

		fakeThis.updatePendingMessagesDisplay();
		fakeThis.setToolsExpanded(true);

		expect(fakeThis.pendingMessagesContainer.children).toContain(component);
		expect(renderAll(fakeThis.pendingMessagesContainer)).toContain("Steering: steer");
		expect(component.setExpanded).toHaveBeenCalledWith(true);
	});

	test("settling the agent run moves user bash output to the chat", async () => {
		const component = createPendingBashComponent();
		const fakeThis = createContext([component]);

		await fakeThis.handleEvent({ type: "agent_settled", aborted: false });

		expect(fakeThis.pendingMessagesContainer.children).not.toContain(component);
		expect(fakeThis.chatContainer.children).toEqual([component]);
		expect(fakeThis.pendingBashComponents).toEqual([]);
	});
});

// Regression test for https://github.com/earendil-works/pi/issues/12426
describe("InteractiveMode rebuilt user bash output", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	test.each([true, false])("follows ctrl+o state %s when rebuilt from the session", (expanded) => {
		const fakeThis = {
			toolOutputExpanded: expanded,
			chatContainer: new Container(),
			ui: { requestRender: vi.fn() },
			outputPad: 1,
		};
		const output = Array.from({ length: 40 }, (_, i) => `line-${i + 1}`).join("\n");

		interactiveModeMethod("addMessageToChat").call(fakeThis, {
			role: "bashExecution",
			command: "seq 1 40",
			output,
			exitCode: 0,
			cancelled: false,
			truncated: false,
			timestamp: Date.now(),
		});

		const rendered = normalizeRenderedOutput(fakeThis.chatContainer);
		expect(rendered).toContain("line-40");
		expect(rendered.includes("line-1\n")).toBe(expanded);
		expect(rendered.includes("to expand")).toBe(!expanded);
	});
});

describe("InteractiveMode.createExtensionUIContext setTheme", () => {
	test("persists theme changes to settings manager", () => {
		initTheme("dark");

		let currentTheme = "dark";
		const settingsManager = {
			getTheme: vi.fn(() => currentTheme),
			setTheme: vi.fn((theme: string) => {
				currentTheme = theme;
			}),
		};
		const ui = { requestRender: vi.fn() };
		const fakeThis = {
			session: { settingsManager },
			settingsManager,
			themeController: {
				setThemeInstance: vi.fn(() => ({ success: true })),
				setThemeName: vi.fn(() => {
					ui.requestRender();
					return { success: true };
				}),
			},
			ui,
		};

		const uiContext = interactiveModeMethod<ExtensionUIContext>("createExtensionUIContext").call(fakeThis);
		const result = uiContext.setTheme("light");

		expect(result.success).toBe(true);
		expect(fakeThis.themeController.setThemeName).toHaveBeenCalledWith("light");
		expect(settingsManager.setTheme).toHaveBeenCalledWith("light");
		expect(currentTheme).toBe("light");
		expect(fakeThis.ui.requestRender).toHaveBeenCalledTimes(1);
	});

	test("does not persist invalid theme names", () => {
		initTheme("dark");

		const settingsManager = {
			getTheme: vi.fn(() => "dark"),
			setTheme: vi.fn(),
		};
		const fakeThis = {
			session: { settingsManager },
			settingsManager,
			themeController: {
				setThemeInstance: vi.fn(() => ({ success: true })),
				setThemeName: vi.fn(() => ({ success: false, error: "Theme not found" })),
			},
			ui: { requestRender: vi.fn() },
		};

		const uiContext = interactiveModeMethod<ExtensionUIContext>("createExtensionUIContext").call(fakeThis);
		const result = uiContext.setTheme("__missing_theme__");

		expect(result.success).toBe(false);
		expect(fakeThis.themeController.setThemeName).toHaveBeenCalledWith("__missing_theme__");
		expect(settingsManager.setTheme).not.toHaveBeenCalled();
		expect(fakeThis.ui.requestRender).not.toHaveBeenCalled();
	});
});

describe("InteractiveMode.showExtensionCustom", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	// Inline custom components go through the extension dialog stack.
	const extensionDialogState = () => ({
		extensionDialogs: [],
		extensionUIGeneration: 0,
		extensionOverlays: new Map(),
		programStatus: { setBlocked: vi.fn() },
		pushExtensionDialog: interactiveModeMethod("pushExtensionDialog"),
		removeExtensionDialog: interactiveModeMethod("removeExtensionDialog"),
		showTopExtensionDialog: interactiveModeMethod("showTopExtensionDialog"),
	});

	test("overlay custom UI reclaims input after non-overlay custom UI closes", async () => {
		const terminal = new VirtualTerminal(80, 24);
		const ui: TUI = new TuiMainScreen(terminal);
		const editorContainer = new Container();
		const editor = new TestFocusableComponent("EDITOR");
		const palette = new TestFocusableComponent("PALETTE");
		const overlay = new TestFocusableComponent("OVERLAY");
		const replacement = new TestFocusableComponent("REPLACEMENT");
		let closeOverlay: (value: string) => void = () => {
			throw new Error("closeOverlay was not initialized");
		};
		let closeReplacement: (value: string) => void = () => {
			throw new Error("closeReplacement was not initialized");
		};
		const fakeThis = {
			editor,
			editorContainer,
			keybindings: {},
			ui,
			disposeActiveSelector: vi.fn(),
			...extensionDialogState(),
		};
		const showExtensionCustom = <T>(
			factory: (tui: TUI, theme: unknown, keybindings: unknown, done: (result: T) => void) => Component,
			options?: { overlay?: boolean },
		): Promise<T> => interactiveModeMethod("showExtensionCustom").call(fakeThis, factory, options) as Promise<T>;

		editorContainer.addChild(editor);
		ui.addChild(editorContainer);
		ui.addChild(palette);
		ui.setFocus(palette);
		ui.start();
		try {
			const overlayPromise = showExtensionCustom<string>(
				(_tui, _theme, _keybindings, done) => {
					closeOverlay = done;
					return overlay;
				},
				{ overlay: true },
			);
			await flushTui(ui, terminal);
			expect(overlay.focused).toBe(true);

			const replacementPromise = showExtensionCustom<string>((_tui, _theme, _keybindings, done) => {
				closeReplacement = done;
				return replacement;
			});
			await flushTui(ui, terminal);
			expect(replacement.focused).toBe(true);

			closeReplacement("done");
			await replacementPromise;
			await flushTui(ui, terminal);
			terminal.sendInput("x");
			await flushTui(ui, terminal);

			expect(overlay.inputs).toEqual(["x"]);
			expect(editor.inputs).toEqual([]);
			expect(overlay.focused).toBe(true);

			closeOverlay("closed");
			await overlayPromise;
		} finally {
			ui.stop();
		}
	});

	// Regression test for #10648: closing a lower overlay removed the topmost overlay instead.
	test.each([
		{ lowerKind: "capturing", nonCapturing: false },
		{ lowerKind: "non-capturing", nonCapturing: true },
	])("closing a lower $lowerKind overlay custom UI removes its own overlay, not the topmost one", async ({
		nonCapturing,
	}) => {
		const terminal = new VirtualTerminal(80, 24);
		const ui: TUI = new TuiMainScreen(terminal);
		const editorContainer = new Container();
		const editor = new TestFocusableComponent("EDITOR");
		const lower = new TestFocusableComponent("LOWER");
		const upper = new TestFocusableComponent("UPPER");
		let closeLower: (value: string) => void = () => {
			throw new Error("closeLower was not initialized");
		};
		let closeUpper: (value: string) => void = () => {
			throw new Error("closeUpper was not initialized");
		};
		const fakeThis = {
			editor,
			editorContainer,
			keybindings: {},
			ui,
			disposeActiveSelector: vi.fn(),
			...extensionDialogState(),
		};
		const showExtensionCustom = <T>(
			factory: (tui: TUI, theme: unknown, keybindings: unknown, done: (result: T) => void) => Component,
			options?: { overlay?: boolean; overlayOptions?: { nonCapturing?: boolean } },
		): Promise<T> => interactiveModeMethod("showExtensionCustom").call(fakeThis, factory, options) as Promise<T>;

		editorContainer.addChild(editor);
		ui.addChild(editorContainer);
		ui.setFocus(editor);
		ui.start();
		try {
			const lowerPromise = showExtensionCustom<string>(
				(_tui, _theme, _keybindings, done) => {
					closeLower = done;
					return lower;
				},
				{ overlay: true, overlayOptions: { nonCapturing } },
			);
			await flushTui(ui, terminal);
			const upperPromise = showExtensionCustom<string>(
				(_tui, _theme, _keybindings, done) => {
					closeUpper = done;
					return upper;
				},
				{ overlay: true },
			);
			await flushTui(ui, terminal);
			expect(upper.focused).toBe(true);

			closeLower("lower closed");
			await expect(lowerPromise).resolves.toBe("lower closed");
			await flushTui(ui, terminal);

			const viewport = terminal.getViewport().join("\n");
			expect(viewport).toContain("UPPER");
			expect(viewport).not.toContain("LOWER");
			terminal.sendInput("x");
			await flushTui(ui, terminal);
			expect(upper.inputs).toEqual(["x"]);
			expect(lower.inputs).toEqual([]);

			closeUpper("upper closed");
			await expect(upperPromise).resolves.toBe("upper closed");
			await flushTui(ui, terminal);
			expect(ui.hasOverlay()).toBe(false);
			expect(editor.focused).toBe(true);
		} finally {
			ui.stop();
		}
	});

	// Regression: reset hid only the topmost overlay, so lower extension overlays stayed and kept input.
	test("resetExtensionUI removes every extension overlay but keeps Nycode's own overlays", async () => {
		const terminal = new VirtualTerminal(80, 24);
		const ui: TUI = new TuiMainScreen(terminal);
		const editorContainer = new Container();
		const editor = new TestFocusableComponent("EDITOR");
		const internal = new TestFocusableComponent("INTERNAL");
		const lower = Object.assign(new TestFocusableComponent("LOWER"), { dispose: vi.fn() });
		const hidden = Object.assign(new TestFocusableComponent("HIDDEN"), { dispose: vi.fn() });
		const upper = Object.assign(new TestFocusableComponent("UPPER"), { dispose: vi.fn() });
		const fakeThis = {
			editor,
			editorContainer,
			keybindings: {},
			ui,
			disposeActiveSelector: vi.fn(),
			...extensionDialogState(),
			// The rest of resetExtensionUI is not under test here.
			clearExtensionTerminalInputListeners: vi.fn(),
			addExtensionTerminalInputListener: vi.fn(() => () => {}),
			setExtensionFooter: vi.fn(),
			setExtensionHeader: vi.fn(),
			clearExtensionWidgets: vi.fn(),
			footerDataProvider: { clearExtensionStatuses: vi.fn() },
			footer: { invalidate: vi.fn() },
			setCustomEditorComponent: vi.fn(),
			setupAutocompleteProvider: vi.fn(),
			defaultEditor: {},
			updateTerminalTitle: vi.fn(),
			setWorkingIndicator: vi.fn(),
			setHiddenThinkingLabel: vi.fn(),
		};
		const showOverlay = (component: Component, onHandle?: (handle: OverlayHandle) => void): Promise<unknown> =>
			interactiveModeMethod("showExtensionCustom").call(fakeThis, () => component, {
				overlay: true,
				onHandle,
			}) as Promise<unknown>;

		editorContainer.addChild(editor);
		ui.addChild(editorContainer);
		ui.setFocus(editor);
		ui.start();
		try {
			// A nycode-internal overlay (for example the header easter egg) opened below the extension overlays.
			ui.showOverlay(internal);
			void showOverlay(lower);
			void showOverlay(hidden, (handle) => handle.setHidden(true));
			void showOverlay(upper);
			await flushTui(ui, terminal);
			expect(upper.focused).toBe(true);

			interactiveModeMethod("resetExtensionUI").call(fakeThis);
			await flushTui(ui, terminal);

			const viewport = terminal.getViewport().join("\n");
			expect(viewport).toContain("INTERNAL");
			expect(viewport).not.toContain("LOWER");
			expect(viewport).not.toContain("UPPER");
			expect(lower.dispose).toHaveBeenCalledOnce();
			expect(hidden.dispose).toHaveBeenCalledOnce();
			expect(upper.dispose).toHaveBeenCalledOnce();
			terminal.sendInput("x");
			await flushTui(ui, terminal);
			expect(internal.inputs).toEqual(["x"]);
			expect(lower.inputs).toEqual([]);

			ui.hideOverlay();
			expect(ui.hasOverlay()).toBe(false);
			expect(editor.focused).toBe(true);
		} finally {
			ui.stop();
		}
	});
});

describe("InteractiveMode.createExtensionUIContext addAutocompleteProvider", () => {
	test("stores wrapper factories and rebuilds autocomplete immediately", () => {
		const wrapper: AutocompleteProviderFactory = (current) => current;
		const fakeThis = {
			autocompleteProviderWrappers: [] as AutocompleteProviderFactory[],
			setupAutocompleteProvider: vi.fn(),
		};

		const uiContext = interactiveModeMethod<ExtensionUIContext>("createExtensionUIContext").call(fakeThis);
		uiContext.addAutocompleteProvider(wrapper);

		expect(fakeThis.autocompleteProviderWrappers).toEqual([wrapper]);
		expect(fakeThis.setupAutocompleteProvider).toHaveBeenCalledTimes(1);
	});
});

describe("InteractiveMode.setupAutocompleteProvider", () => {
	test("stacks wrapper factories over a fresh base provider", () => {
		const defaultEditor = { setAutocompleteProvider: vi.fn() };
		const customEditor = { setAutocompleteProvider: vi.fn() };
		const calls: string[] = [];

		const wrap1: AutocompleteProviderFactory = (current): AutocompleteProvider => ({
			async getSuggestions(lines, cursorLine, cursorCol, options) {
				calls.push("getSuggestions:wrap1");
				return current.getSuggestions(lines, cursorLine, cursorCol, options);
			},
			applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
				calls.push("applyCompletion:wrap1");
				return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
			},
			shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
				calls.push("shouldTrigger:wrap1");
				return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
			},
		});
		const wrap2: AutocompleteProviderFactory = (current): AutocompleteProvider => ({
			async getSuggestions(lines, cursorLine, cursorCol, options) {
				calls.push("getSuggestions:wrap2");
				return current.getSuggestions(lines, cursorLine, cursorCol, options);
			},
			applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
				calls.push("applyCompletion:wrap2");
				return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
			},
			shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
				calls.push("shouldTrigger:wrap2");
				return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
			},
		});

		const fakeThis = {
			createBaseAutocompleteProvider: () => new CombinedAutocompleteProvider([], "/tmp/project", undefined),
			defaultEditor,
			editor: customEditor,
			autocompleteProviderWrappers: [wrap1, wrap2],
		};

		interactiveModeMethod("setupAutocompleteProvider").call(fakeThis);

		expect(defaultEditor.setAutocompleteProvider).toHaveBeenCalledTimes(1);
		expect(customEditor.setAutocompleteProvider).toHaveBeenCalledTimes(1);
		const provider = defaultEditor.setAutocompleteProvider.mock.calls[0]?.[0] as AutocompleteProvider;
		expect(provider).toBe(customEditor.setAutocompleteProvider.mock.calls[0]?.[0]);
		expect(provider.shouldTriggerFileCompletion?.(["foo"], 0, 3)).toBe(true);
		expect(calls).toEqual(["shouldTrigger:wrap2", "shouldTrigger:wrap1"]);
	});

	test("merges triggerCharacters from wrapper factories", () => {
		const defaultEditor = { setAutocompleteProvider: vi.fn() };
		const customEditor = { setAutocompleteProvider: vi.fn() };
		const passThrough =
			(triggerCharacters: string[]): AutocompleteProviderFactory =>
			(current) => ({
				triggerCharacters,
				getSuggestions: (lines, cursorLine, cursorCol, options) =>
					current.getSuggestions(lines, cursorLine, cursorCol, options),
				applyCompletion: (lines, cursorLine, cursorCol, item, prefix) =>
					current.applyCompletion(lines, cursorLine, cursorCol, item, prefix),
			});

		const fakeThis = {
			createBaseAutocompleteProvider: () => new CombinedAutocompleteProvider([], "/tmp/project", undefined),
			defaultEditor,
			editor: customEditor,
			autocompleteProviderWrappers: [passThrough(["$"]), passThrough(["!"])],
		};

		(
			InteractiveMode as unknown as {
				prototype: { setupAutocompleteProvider: (this: typeof fakeThis) => void };
			}
		).prototype.setupAutocompleteProvider.call(fakeThis);

		const provider = defaultEditor.setAutocompleteProvider.mock.calls[0]?.[0] as AutocompleteProvider;
		expect(provider.triggerCharacters).toEqual(["$", "!"]);
	});
});

describe("InteractiveMode.createBaseAutocompleteProvider", () => {
	test("matches model command arguments across provider/model order", async () => {
		type TestModel = { id: string; provider: string; name: string };
		type FakeInteractiveMode = {
			session: {
				scopedModels: Array<{ model: TestModel }>;
				modelRuntime: { getAvailableSnapshot: () => TestModel[] };
				promptTemplates: [];
				extensionRunner: { getRegisteredCommands: () => [] };
				resourceLoader: { getSkills: () => { skills: [] } };
			};
			settingsManager: { getEnableSkillCommands: () => boolean };
			skillCommands: Map<string, string>;
			sessionManager: { getCwd: () => string };
			fdPath: null;
		};

		const createBaseAutocompleteProvider = (
			InteractiveMode as unknown as {
				prototype: { createBaseAutocompleteProvider(this: FakeInteractiveMode): AutocompleteProvider };
			}
		).prototype.createBaseAutocompleteProvider;
		const models = [
			{ id: "gpt-5.2-codex", provider: "github-copilot", name: "GPT-5.2 Codex" },
			{ id: "gpt-5.5", provider: "openai-codex", name: "GPT-5.5" },
		];
		const fakeThis: FakeInteractiveMode = {
			session: {
				scopedModels: [],
				modelRuntime: { getAvailableSnapshot: () => models },
				promptTemplates: [],
				extensionRunner: { getRegisteredCommands: () => [] },
				resourceLoader: { getSkills: () => ({ skills: [] }) },
			},
			settingsManager: { getEnableSkillCommands: () => false },
			skillCommands: new Map(),
			sessionManager: { getCwd: () => "/tmp" },
			fdPath: null,
		};

		const provider = createBaseAutocompleteProvider.call(fakeThis);
		const line = "/model codexgpt";
		const suggestions = await provider.getSuggestions([line], 0, line.length, {
			signal: new AbortController().signal,
		});

		expect(suggestions?.items.map((item) => item.value)).toEqual([
			"openai-codex/gpt-5.5",
			"github-copilot/gpt-5.2-codex",
		]);
	});

	test("matches login command arguments by provider id and name", async () => {
		type FakeInteractiveMode = {
			session: {
				scopedModels: [];
				modelRuntime: { getAvailableSnapshot: () => [] };
				promptTemplates: [];
				extensionRunner: { getRegisteredCommands: () => [] };
				resourceLoader: { getSkills: () => { skills: [] } };
			};
			settingsManager: { getEnableSkillCommands: () => boolean };
			skillCommands: Map<string, string>;
			sessionManager: { getCwd: () => string };
			fdPath: null;
			getLoginProviderOptions: () => AuthSelectorProvider[];
		};

		const createBaseAutocompleteProvider = (
			InteractiveMode as unknown as {
				prototype: { createBaseAutocompleteProvider(this: FakeInteractiveMode): AutocompleteProvider };
			}
		).prototype.createBaseAutocompleteProvider;
		const fakeThis: FakeInteractiveMode = {
			session: {
				scopedModels: [],
				modelRuntime: { getAvailableSnapshot: () => [] },
				promptTemplates: [],
				extensionRunner: { getRegisteredCommands: () => [] },
				resourceLoader: { getSkills: () => ({ skills: [] }) },
			},
			settingsManager: { getEnableSkillCommands: () => false },
			skillCommands: new Map(),
			sessionManager: { getCwd: () => "/tmp" },
			fdPath: null,
			getLoginProviderOptions: () => [
				{ id: "anthropic", name: "Anthropic", authType: "oauth", subscription: true },
				{ id: "anthropic", name: "Anthropic", authType: "api_key", subscription: true },
				{ id: "openai", name: "OpenAI", authType: "api_key" },
				{ id: "radius", name: "Radius", authType: "oauth", subscription: false },
			],
		};

		const provider = createBaseAutocompleteProvider.call(fakeThis);
		const line = "/login subscription anthrop";
		const suggestions = await provider.getSuggestions([line], 0, line.length, {
			signal: new AbortController().signal,
		});

		expect(suggestions?.items).toEqual([
			{
				value: "anthropic",
				label: "anthropic",
				description: "Anthropic · subscription/API key",
			},
		]);

		// OAuth sign-in without a subscription, such as Radius, is an account.
		const radiusLine = "/login radius";
		const radiusSuggestions = await provider.getSuggestions([radiusLine], 0, radiusLine.length, {
			signal: new AbortController().signal,
		});
		expect(radiusSuggestions?.items).toEqual([{ value: "radius", label: "radius", description: "Radius · account" }]);
	});
});
