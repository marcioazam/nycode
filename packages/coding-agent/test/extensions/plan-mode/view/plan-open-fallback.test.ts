// Regression tests for S02B0-004: plan fallback must write to a private mkdtemp (0700) dir with 0600 exclusive create.
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ManageModule from "../../../../src/extensions/plan-mode/manage.ts";

const openedFiles: string[] = [];

vi.mock("../../../../src/extensions/plan-mode/manage.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof ManageModule>();
	return {
		...actual,
		openPlanFile: vi.fn(async (file: string) => {
			openedFiles.push(file);
			return true;
		}),
	};
});

import { fakeCtx, fakeNycode, fakeUi, type Loose } from "../fake-nycode-api.ts";

const theme = { fg: (_c: string, s: string) => s, bg: (_c: string, s: string) => s, bold: (s: string) => s };

describe("S02B0-004: plan fallback temp file creation", () => {
	let scratchDir: string;
	let predictablePath: string;
	let victimFile: string;

	beforeEach(() => {
		openedFiles.length = 0;
		scratchDir = mkdtempSync(join(tmpdir(), "nycode-s02b0-004-"));
		victimFile = join(scratchDir, "victim.txt");
		writeFileSync(victimFile, "do-not-overwrite\n");
		predictablePath = join(tmpdir(), `nycode-plan-${process.pid}.md`);
		rmSync(predictablePath, { force: true });
		symlinkSync(victimFile, predictablePath);
	});

	afterEach(() => {
		rmSync(predictablePath, { force: true });
		rmSync(scratchDir, { recursive: true, force: true });
		for (const file of openedFiles) {
			if (file !== predictablePath) {
				rmSync(dirname(file), { recursive: true, force: true });
			}
		}
		openedFiles.length = 0;
	});

	it("does not follow a predictable tmp symlink and writes unique 0600 files in 0700 private dirs", async () => {
		const fake = fakeNycode();
		const tui: Loose = { terminal: { rows: 40 }, requestRender() {}, setFocus() {} };
		let section: Loose;
		const modals: Loose[] = [];
		const ui: Loose = fakeUi({
			theme,
			setWidget: (_k: string, content: Loose) => {
				if (content) section = content(tui, theme);
			},
			custom: (factory: Loose) => {
				modals.push(factory(tui, theme, {}, () => {}));
				return Promise.resolve();
			},
		});
		const ctx: Loose = fakeCtx({ ui });

		// Start a session with no planFile and populate todo-only items.
		for (const handler of fake.handlers.session_start) await handler({}, ctx);
		fake.nycode.events.emit("nycode:todos", [{ id: 1, text: "Check fallback security", status: "in_progress" }]);

		expect(section).toBeDefined();
		section.handleInput("o");
		expect(modals).toHaveLength(1);

		modals[0].handleInput("e");
		modals[0].handleInput("e");
		await vi.waitFor(() => expect(openedFiles).toHaveLength(2));

		// Precreated symlink target must remain untouched.
		expect(readFileSync(victimFile, "utf8")).toBe("do-not-overwrite\n");

		const [first, second] = openedFiles;
		expect(first).not.toBe(predictablePath);
		expect(second).not.toBe(predictablePath);
		expect(first).not.toBe(second);

		for (const file of [first, second]) {
			expect(readFileSync(file, "utf8")).toContain("Check fallback security");
			if (process.platform !== "win32") {
				expect(statSync(file).mode & 0o777).toBe(0o600);
				expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
			}
		}
	});
});
