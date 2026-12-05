// The global theme instance, shared across module loaders (node + jiti in dev mode) through globalThis.

import type { Theme } from "../theme.ts";

const THEME_KEY = Symbol.for("@nycode/coding-agent:theme");

// Export theme as a getter that reads from globalThis
// This ensures all module instances (node, jiti) see the same theme
export const theme: Theme = new Proxy({} as Theme, {
	get(_target, prop) {
		const t = getGlobalTheme();
		if (!t) throw new Error("Theme not initialized. Call initTheme() first.");
		return Reflect.get(t, prop);
	},
});

/** The theme instance behind the `theme` proxy, whose own identity never changes. */
export function getGlobalTheme(): Theme | undefined {
	return (globalThis as Record<symbol, Theme | undefined>)[THEME_KEY];
}

export function setGlobalTheme(t: Theme): void {
	(globalThis as Record<symbol, Theme>)[THEME_KEY] = t;
}
