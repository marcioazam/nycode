// Servers, configs and clients shared by the MCP extension tests of this directory.

// Config values are resolved at connect time, so the literal reference must survive loading.
// biome-ignore lint/suspicious/noTemplateCurlyInString: literal config value reference
export const TOKEN_HEADER = "Bearer ${TOKEN}";
