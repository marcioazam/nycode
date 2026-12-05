import { Container, Editor, getKeybindings, setKeybindings, stripTerminalSequences, TuiMainScreen } from "@nycode/tui";
import * as fc from "fast-check";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../../../tui/test/virtual-terminal.ts";
import type { AgentSession } from "../../../src/core/agent-session/agent-session.ts";
import { collectBugReportMetadata, redactJsonValue, redactUrl } from "../../../src/core/bug-report/bug-report.ts";
import { KeybindingsManager } from "../../../src/core/keybindings/keybindings.ts";
import type { ModelRuntime } from "../../../src/core/models/model-runtime.ts";
import { ExtensionEditorComponent } from "../../../src/modes/interactive/components/extension-dialogs/extension-editor.ts";
import { ExtensionSelectorComponent } from "../../../src/modes/interactive/components/extension-dialogs/extension-selector.ts";
import { reportBug } from "../../../src/modes/interactive/session-sharing/bug-report.ts";
import { getEditorTheme, initTheme } from "../../../src/modes/interactive/theme/theme.ts";

beforeAll(() => initTheme("dark"));

describe("bug report prompt", () => {
	it("preserves line breaks in pasted descriptions", async () => {
		const previousKeybindings = getKeybindings();
		const keybindings = new KeybindingsManager();
		setKeybindings(keybindings);
		try {
			const ui = new TuiMainScreen(new VirtualTerminal());
			const editorContainer = new Container();
			const editor = new Editor(ui, getEditorTheme());
			const session = {
				model: undefined,
				settingsManager: { getExternalEditorCommand: () => "nano" },
			} as unknown as AgentSession;
			const showStatus = vi.fn();

			const report = reportBug({
				session,
				ui,
				editorContainer,
				editor,
				keybindings,
				showStatus,
				showError: vi.fn(),
			});

			const descriptionEditor = editorContainer.children[0];
			expect(descriptionEditor).toBeInstanceOf(ExtensionEditorComponent);
			if (!(descriptionEditor instanceof ExtensionEditorComponent)) throw new Error("Missing description editor");
			descriptionEditor.handleInput("\x1b[200~Request failed\r\n  ↳ Nycode exiting...\r\nstack trace\x1b[201~");
			descriptionEditor.handleInput("\r");
			expect(editorContainer.children[0]).toBe(editor);

			await vi.waitFor(() => expect(editorContainer.children[0]).toBeInstanceOf(ExtensionSelectorComponent));
			const transcriptSelector = editorContainer.children[0];
			if (!(transcriptSelector instanceof ExtensionSelectorComponent))
				throw new Error("Missing transcript selector");
			expect(transcriptSelector.render(120).join("\n")).toContain("Include the session transcript?");
			transcriptSelector.handleInput("j");
			transcriptSelector.handleInput("\r");
			expect(editorContainer.children[0]).toBe(editor);

			await vi.waitFor(() => expect(editorContainer.children[0]).toBeInstanceOf(ExtensionSelectorComponent));
			const summarySelector = editorContainer.children[0];
			if (!(summarySelector instanceof ExtensionSelectorComponent)) throw new Error("Missing summary selector");
			expect(summarySelector.render(120).join("\n")).toContain("Attach a summary written by");
			summarySelector.handleInput("j");
			summarySelector.handleInput("\r");
			expect(editorContainer.children[0]).toBe(editor);

			await vi.waitFor(() => expect(editorContainer.children[0]).toBeInstanceOf(ExtensionSelectorComponent));
			const deliverySelector = editorContainer.children[0];
			if (!(deliverySelector instanceof ExtensionSelectorComponent)) throw new Error("Missing delivery selector");
			const deliveryLines = deliverySelector.render(120).map(stripTerminalSequences);
			expect(deliveryLines.some((line) => line.includes("Description: Request failed"))).toBe(true);
			expect(deliveryLines.some((line) => line.includes("↳ Nycode exiting..."))).toBe(true);
			expect(deliveryLines.some((line) => line.includes("stack trace"))).toBe(true);

			deliverySelector.handleInput("j");
			deliverySelector.handleInput("j");
			deliverySelector.handleInput("\r");
			await report;
			expect(showStatus).toHaveBeenCalledWith("Bug report cancelled");
		} finally {
			setKeybindings(previousKeybindings);
		}
	});

	it("handles malformed NYCODE_RADIUS_GATEWAY without throwing and disables upload", async () => {
		const previousKeybindings = getKeybindings();
		const keybindings = new KeybindingsManager();
		setKeybindings(keybindings);
		vi.stubEnv("NYCODE_RADIUS_GATEWAY", "http://%");
		try {
			const ui = new TuiMainScreen(new VirtualTerminal());
			const editorContainer = new Container();
			const editor = new Editor(ui, getEditorTheme());
			const session = {
				model: undefined,
				settingsManager: { getExternalEditorCommand: () => "nano" },
			} as unknown as AgentSession;
			const showStatus = vi.fn();

			const report = reportBug({
				session,
				ui,
				editorContainer,
				editor,
				keybindings,
				showStatus,
				showError: vi.fn(),
			});

			const descriptionEditor = editorContainer.children[0];
			if (!(descriptionEditor instanceof ExtensionEditorComponent)) throw new Error("Missing description editor");
			descriptionEditor.handleInput("Something broke");
			descriptionEditor.handleInput("\r");

			await vi.waitFor(() => expect(editorContainer.children[0]).toBeInstanceOf(ExtensionSelectorComponent));
			const transcriptSelector = editorContainer.children[0];
			if (!(transcriptSelector instanceof ExtensionSelectorComponent))
				throw new Error("Missing transcript selector");
			transcriptSelector.handleInput("j");
			transcriptSelector.handleInput("\r");

			await vi.waitFor(() => expect(editorContainer.children[0]).toBeInstanceOf(ExtensionSelectorComponent));
			const summarySelector = editorContainer.children[0];
			if (!(summarySelector instanceof ExtensionSelectorComponent)) throw new Error("Missing summary selector");
			summarySelector.handleInput("j");
			summarySelector.handleInput("\r");

			await vi.waitFor(() => expect(editorContainer.children[0]).toBeInstanceOf(ExtensionSelectorComponent));
			const deliverySelector = editorContainer.children[0];
			if (!(deliverySelector instanceof ExtensionSelectorComponent)) throw new Error("Missing delivery selector");
			const rendered = deliverySelector.render(120).map(stripTerminalSequences).join("\n");
			expect(rendered).not.toContain("Upload Report");
			expect(rendered).toContain("Export as Zip");
			expect(rendered).toContain("NYCODE_RADIUS_GATEWAY");

			deliverySelector.handleInput("j");
			deliverySelector.handleInput("\r");
			await report;
			expect(showStatus).toHaveBeenCalledWith("Bug report cancelled");
		} finally {
			vi.unstubAllEnvs();
			setKeybindings(previousKeybindings);
		}
	});
});

describe("bug report redaction", () => {
	it("removes URL credentials and secret query parameters", () => {
		expect(redactUrl(["https://", "user", ":", "pass", "@proxy.example.com:8080/"].join(""))).toBe(
			"https://proxy.example.com:8080/",
		);
		expect(redactUrl("git:https://pat@github.com/org/repo")).toBe("git:https://github.com/org/repo");
		expect(redactUrl("https://api.example/v1?api-key=abc&model=x")).toBe(
			"https://api.example/v1?api-key=%3Credacted%3E&model=x",
		);
	});

	it("redacts nested secret values without hiding token counts", () => {
		expect(
			redactJsonValue({
				apiKey: "sk-123",
				headers: { Authorization: "Bearer x", "X-Trace": "1" },
				compaction: { reserveTokens: 16_384, keepRecentTokens: 20_000 },
				baseUrl: ["https://", "me", ":", "secret", "@example.com/"].join(""),
			}),
		).toEqual({
			apiKey: "<redacted>",
			headers: { Authorization: "<redacted>", "X-Trace": "1" },
			compaction: { reserveTokens: 16_384, keepRecentTokens: 20_000 },
			baseUrl: "https://example.com/",
		});
	});

	it("redacts Azure SAS and cloud presigned URL signatures while preserving non-sensitive params", () => {
		const azureHost = ["account", "blob", "core", "windows", "net"].join(".");
		const azureSas = [
			`https://${azureHost}/c/item`,
			"?sp=r&sv=2022-11-02&se=2026-12-01T00:00:00Z&sr=b",
			"&sig=abc123",
		].join("");
		expect(redactUrl(azureSas)).toBe(
			`https://${azureHost}/c/item?sp=r&sv=2022-11-02&se=2026-12-01T00%3A00%3A00Z&sr=b&sig=%3Credacted%3E`,
		);

		const awsPresigned =
			"https://bucket.s3.amazonaws.com/key?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA&X-Amz-Signature=deadbeef&X-Amz-Expires=300";
		expect(redactUrl(awsPresigned)).toBe(
			"https://bucket.s3.amazonaws.com/key?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=%3Credacted%3E&X-Amz-Signature=%3Credacted%3E&X-Amz-Expires=300",
		);

		const gcsSigned = "https://storage.googleapis.com/bucket/obj?X-Goog-Signature=feedface&sas=secretval&signal=ok";
		expect(redactUrl(gcsSigned)).toBe(
			"https://storage.googleapis.com/bucket/obj?X-Goog-Signature=%3Credacted%3E&sas=%3Credacted%3E&signal=ok",
		);

		expect(redactUrl("https://example.com/x?sig=first&sig=second&design=1")).toBe(
			"https://example.com/x?sig=%3Credacted%3E&design=1",
		);
	});
});

describe("bug report metadata", () => {
	it("collects NYCODE_* environment variable names and excludes legacy PI_* names", () => {
		const prevNycodeOffline = process.env.NYCODE_OFFLINE;
		const prevNycodeCustom = process.env.NYCODE_TEST_DIAG;
		const prevPiLegacy = process.env.PI_LEGACY_TEST;
		process.env.NYCODE_OFFLINE = "1";
		process.env.NYCODE_TEST_DIAG = "secret-value";
		process.env.PI_LEGACY_TEST = "1";
		try {
			const metadata = collectBugReportMetadata({
				sessionId: "s1",
				cwd: "/tmp/project",
				includeSession: false,
				includeSummary: false,
				messageCount: 0,
				modelRuntime: {
					getProvider: () => undefined,
					getProviderAuthStatus: () => "missing",
					isUsingOAuth: () => false,
					getRegisteredProviderIds: () => [],
				} as unknown as ModelRuntime,
				thinkingLevel: "off",
				extensions: [],
				extensionErrors: [],
				globalSettings: {},
				projectSettings: {},
			});
			expect(metadata.environment.nycodeEnvironmentVariables).toContain("NYCODE_OFFLINE");
			expect(metadata.environment.nycodeEnvironmentVariables).toContain("NYCODE_TEST_DIAG");
			expect(metadata.environment.nycodeEnvironmentVariables).not.toContain("PI_LEGACY_TEST");
		} finally {
			if (prevNycodeOffline === undefined) delete process.env.NYCODE_OFFLINE;
			else process.env.NYCODE_OFFLINE = prevNycodeOffline;
			if (prevNycodeCustom === undefined) delete process.env.NYCODE_TEST_DIAG;
			else process.env.NYCODE_TEST_DIAG = prevNycodeCustom;
			if (prevPiLegacy === undefined) delete process.env.PI_LEGACY_TEST;
			else process.env.PI_LEGACY_TEST = prevPiLegacy;
		}
	});

	it("property: redactUrl strips credentials and sensitive query params and is idempotent", () => {
		const tokenArb = fc.stringMatching(/^[A-Za-z0-9]{8,24}$/);
		fc.assert(
			fc.property(tokenArb, tokenArb, tokenArb, (user, pass, secret) => {
				const raw = `https://${user}:${pass}@example.com/path?token=${secret}&sig=${secret}&safe=1`;
				const once = redactUrl(raw);
				expect(once).not.toContain(pass);
				expect(once).not.toContain(secret);
				expect(redactUrl(once)).toBe(once);
			}),
			{ numRuns: 50 },
		);
	});
});
