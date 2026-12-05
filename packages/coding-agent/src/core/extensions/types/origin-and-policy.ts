// Extension tiers, host-stamped origin and the managed isolation policy.

// ============================================================================
// Extension Tiers, Origin & Isolation Policy
// ============================================================================

/** Tiers ordered from outermost (highest authority) to innermost. */
export const EXTENSION_TIERS = ["prepend", "user", "append", "builtin", "core"] as const;

export type ExtensionTier = (typeof EXTENSION_TIERS)[number];

export type ExtensionOriginSource = "builtin" | "managed" | "user" | "project" | "marketplace";

/** Host-stamped identity of an extension; never supplied by the extension itself. */
export interface ExtensionOrigin {
	readonly extensionId: string;
	readonly tier: ExtensionTier;
	readonly source: ExtensionOriginSource;
	readonly isolated: boolean;
}

/** Middleware control passed as an optional third argument to tiered event handlers. */
export interface ExtensionMiddlewareControl<TEvent, TResult> {
	(event?: TEvent): Promise<TResult>;
	/** Jump directly to targetTier (permitted only for prepend/builtin/core tiers). */
	to(targetTier: ExtensionTier, event?: TEvent): Promise<TResult>;
	readonly origin: ExtensionOrigin;
	readonly budgetMs: number;
}

/** Matcher for marketplace governance rules (`strictKnownMarketplaces` / `blockedMarketplaces`). */
export type MarketplaceMatcher =
	| { kind: "name"; name: string }
	| { kind: "host"; host: string }
	| { kind: "prefix"; prefix: string }
	| { kind: "repo"; repo: string };

/** Enterprise governance policy read from `managed-settings.json`. */
export interface ManagedExtensionPolicy {
	allowManagedModsOnly?: boolean;
	forceHotReloadPrompt?: boolean;
	strictKnownMarketplaces?: MarketplaceMatcher[];
	blockedMarketplaces?: MarketplaceMatcher[];
	extensionsIsolation?: "worker" | "in-process";
}
