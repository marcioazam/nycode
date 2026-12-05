import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getExportTemplateDir } from "../../config.ts";

export const EXPORT_TEMPLATE_CSS_PARTS = ["styles/layout-and-sidebar.css", "styles/messages-and-content.css"] as const;

export const EXPORT_TEMPLATE_JS_PARTS = [
	"scripts/01-data-and-tree.js",
	"scripts/02-filters-and-format.js",
	"scripts/03-rendering.js",
	"scripts/04-navigation-and-init.js",
] as const;

export function loadExportTemplateCss(templateDir: string = getExportTemplateDir()): string {
	return EXPORT_TEMPLATE_CSS_PARTS.map((part) => readFileSync(join(templateDir, part), "utf-8")).join("");
}

export function loadExportTemplateJs(templateDir: string = getExportTemplateDir()): string {
	const body = EXPORT_TEMPLATE_JS_PARTS.map((part) => readFileSync(join(templateDir, part), "utf-8")).join("");
	return `    (function() {\n      'use strict';\n${body}    })();\n`;
}
