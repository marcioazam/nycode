// Ported from zzzzzzzzzzzzzzzzzzzzzzzzzzzzz-tab-cyan/tab-cyan.test.ts (Nycode patch tests); same cases and expectations.
// System cyan (`syntaxType`) marks where focus sits. When focus is in the composer, the open tab is cyan
// (label and `━`); when a tab is focused (↓ on an empty editor, ← →), cyan moves to it and the open tab keeps Nycode's colour.
import assert from "node:assert/strict";
import { test } from "vitest";
import { tabBar } from "../../../../src/extensions/subagent/fleet-ui/style/chrome.ts";
import type { GroupId, TabSpec } from "../../../../src/extensions/subagent/section-nav/nav.ts";

const theme = { fg: (c: string, s: string) => `<${c}>${s}</${c}>`, bold: (s: string) => `<b>${s}</b>` };
// Generous width: fake theme tags count as visible text.
const tab = (id: GroupId, open: boolean, focus: boolean): TabSpec => ({ id, label: id, open, focus });

test("composer focus: the open tab is cyan (label and rule)", () => {
	const { lines } = tabBar([tab("status", true, false), tab("run", false, false)], "", theme, 200);
	const row1 = lines[1] ?? "";
	const row2 = lines[2] ?? "";
	assert.ok(row1.startsWith("<b><syntaxType>status</syntaxType></b>"), row1);
	assert.ok(row2.startsWith("<b><syntaxType>━━━━━━</syntaxType></b>"), row2);
	assert.ok(row1.includes("<dim>run</dim>"), row1);
});

test("focused tab: cyan moves to it; the open tab keeps Nycode's colour", () => {
	const { lines } = tabBar([tab("status", true, false), tab("run", false, true)], "", theme, 200);
	const row1 = lines[1] ?? "";
	const row2 = lines[2] ?? "";
	assert.ok(row1.includes("<b><syntaxType>run</syntaxType></b>"), row1);
	assert.ok(row1.startsWith("<b><text>status</text></b>"), row1);
	assert.ok(row2.includes("<b><syntaxType>━━━</syntaxType></b>"), row2);
	assert.ok(row2.startsWith("<b><text>━━━━━━</text></b>"), row2);
});

test("open and focused tab: cyan", () => {
	const { lines } = tabBar([tab("status", true, true)], "", theme, 200);
	const row1 = lines[1] ?? "";
	assert.ok(row1.startsWith("<b><syntaxType>status</syntaxType></b>"), row1);
});
