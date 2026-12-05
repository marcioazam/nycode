import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { EarendilAnnouncementComponent } from "../../../../../src/modes/interactive/components/easter-eggs/earendil-announcement.ts";
import { initTheme } from "../../../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../../../src/text/ansi.ts";

describe("EarendilAnnouncementComponent", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	it("does not display upstream Earendil ownership claim or blog URL", () => {
		const component = new EarendilAnnouncementComponent();
		const rendered = stripAnsi(component.render(100).join("\n"));

		expect(rendered).not.toContain("joined Earendil");
		expect(rendered).not.toContain("mariozechner.at");

		const source = readFileSync(
			resolve(
				import.meta.dirname,
				"../../../../../src/modes/interactive/components/easter-eggs/earendil-announcement.ts",
			),
			"utf-8",
		);
		expect(source).not.toContain("joined Earendil");
		expect(source).not.toContain("mariozechner.at");
	});
});
