/**
 * `--help` text. The flag list mirrors the parser in ./args.ts: a flag added there is documented here.
 */

import chalk from "chalk";
import { APP_NAME, CONFIG_DIR_NAME, ENV_AGENT_DIR, ENV_SESSION_DIR } from "../../config.ts";
import type { ExtensionFlag } from "../../core/extensions/types.ts";

export function printHelp(extensionFlags?: ExtensionFlag[]): void {
	const extensionFlagsText =
		extensionFlags && extensionFlags.length > 0
			? `\n${chalk.bold("Extension CLI Flags:")}\n${extensionFlags
					.map((flag) => {
						const value = flag.type === "string" ? " <value>" : "";
						const description = flag.description ?? `Registered by ${flag.extensionPath}`;
						return `  --${flag.name}${value}`.padEnd(30) + description;
					})
					.join("\n")}\n`
			: "";
	console.log(`${chalk.bold(APP_NAME)} - AI coding assistant with read, bash, edit, write tools

${chalk.bold("Usage:")}
  ${APP_NAME} [options] [--] [@files...] [messages...]

${chalk.bold("Commands:")}
  ${APP_NAME} install <source> [-l]     Install extension source and add to settings
  ${APP_NAME} remove <source> [-l]      Remove extension source from settings
  ${APP_NAME} uninstall <source> [-l]   Alias for remove
  ${APP_NAME} update [source|self|nycode]   Update Nycode, extensions, or model catalogs
  ${APP_NAME} list                      List installed extensions from settings
  ${APP_NAME} config [-l]               Open TUI to enable/disable package resources (Tab switches scope)
  ${APP_NAME} auth <command>            Log in or out, print credentials, or check provider readiness
  ${APP_NAME} mcp <command>             Manage MCP servers
  ${APP_NAME} plugin <command>          Manage plugins (install/uninstall/update/validate/list/details/prune/configure)
  ${APP_NAME} auto-mode <command>       Inspect or audit opt-in auto mode (defaults/config/critique/reset)
  ${APP_NAME} agents [--running|--json] List detached background sessions started with --bg
  ${APP_NAME} attach <id|name>          Attach terminal to a running background session
  ${APP_NAME} logs <id|name> [-f] [-n]  Show or follow background session logs
  ${APP_NAME} stop|kill <id|name>       Stop or force-kill a background session (preserves transcript)
  ${APP_NAME} rm <id|name> [--force]    Remove a background session and its worktree
  ${APP_NAME} respawn [<id>|--all]      Restart background session(s) on the current binary
  ${APP_NAME} doctor [--json]           Run passive read-only installation and configuration checks
  ${APP_NAME} purge [path] [options]    Remove local sessions and orphan checkpoints (--older-than, --all, --dry-run, --yes|-y)
  ${APP_NAME} <command> --help          Show help for install/remove/uninstall/update/list/config/auth/mcp/doctor/purge

${chalk.bold("Options:")}
  --provider <name>              Provider to search for --model (requires --model)
  --model <pattern>              Model pattern or ID (supports "provider/id" and optional ":<thinking>")
  --fallback-model <pattern>     Fallback model pattern for overload and refusal recovery
  --api-key <key>                API key (defaults to env vars)
  --system-prompt <text>         System prompt (default: coding assistant prompt)
  --append-system-prompt <text>  Append text or file contents to the system prompt (can be used multiple times)
  --exclude-dynamic-system-prompt-sections
                                 Move dynamic prompt sections out of the system prompt onto the first user turn
  --mode <mode>                  Output mode: text (default), json, rpc, or acp (Agent Client Protocol on stdio)
  --output-format <format>       Headless output format: text, json (single JSON result), or stream-json (JSONL stream)
  --json-schema <schema|@file>   Require structured headless output matching the JSON Schema (exit 2 on retry exhaustion)
  --forward-subagent-text        Emit subagent_message_delta events in stream-json output
  --include-hook-events          Emit hook_started and hook_response events in stream-json output
  --verbatim-prompts             Send prompts verbatim without @file, /command, /skill, or template expansion
  --prompt-file <path>           Read initial prompt text from a UTF-8 file
  --fork-from-snapshot <path>    Start from a cache-preserving fork snapshot manifest
  --managed-only                 Load only managed instruction files (ignore project/user CLAUDE.md and AGENTS.md)
  --print, -p                    Non-interactive mode: process prompt and exit
  --output-schema <file>         JSON Schema file the final answer must follow (print and json modes)
  --output-last-message, -o <file>  Write the final answer to a file (print and json modes; refuses symlinks)
  --continue, -c                 Continue the most recent session for the current directory
  --resume, -r                   Pick a session to resume
  --session <path|id>            Open a session by file path or full/partial ID
  --session-id <id>              Use the current directory's existing session with the ID, creating it otherwise
  --fork <path|id>               Fork a session by file path or full/partial ID into the current directory
  --session-dir <dir>            Directory for session storage and lookup (overrides ${ENV_SESSION_DIR} and the sessionDir setting)
  --agent-dir <dir>              Config directory for settings, auth, and resources (overrides ${ENV_AGENT_DIR})
  --no-session                   Don't save session (ephemeral)
  --name, -n <name>              Set session display name
  --models <patterns>            Comma-separated model patterns for Ctrl+P cycling
                                 Supports globs (anthropic/*, *sonnet*) and fuzzy matching
  --no-tools, -nt                Disable all tools by default (built-in and extension)
  --no-builtin-tools, -nbt       Disable built-in tools by default but keep extension/custom tools enabled
  --tools, -t <tools>            Comma-separated allowlist of tool names or patterns (*) to enable
                                 Keeps MCP tools unless an entry starts with mcp__
                                 Only +name/-name entries add to or remove from the defaults
  --exclude-tools, -xt <tools>   Comma-separated denylist of tool names or patterns (*) to disable
                                 Applies to all tools, MCP tools included
  --thinking <level>             Set thinking level: off, minimal, low, medium, high, xhigh, max
  --extension, -e <path>         Load an extension file or builtin:<name> (can be used multiple times)
  --no-extensions, -ne           Disable extension discovery and built-in extensions (explicit -e paths still work)
  --no-mcp                       Disable built-in MCP support: no servers connect and no MCP tools
  --skill <path>                 Load a skill file or directory (can be used multiple times)
  --no-skills, -ns               Disable skills discovery and loading
  --prompt-template <path>       Load a prompt template file or directory (can be used multiple times)
  --no-prompt-templates, -np     Disable prompt template discovery and loading
  --theme <path>                 Load a theme file or directory (can be used multiple times)
  --use-theme <name[/name]>      Set the initial interactive theme for this run
  --no-themes                    Disable theme discovery and loading
  --no-context-files, -nc        Disable AGENTS.md and CLAUDE.md discovery and loading
  --export <file> [output]       Export session file to HTML and exit
  --list-models [search]         List available models (with optional fuzzy search)
  --verbose                      Force verbose startup (overrides quietStartup setting)
  --tui-mode <mode>              TUI mode: fullscreen (default) or regular
  --approve, -a                  Trust project-local files for this run
  --no-approve, -na              Ignore project-local files for this run
  --bypass, --dangerously-skip-permissions
                                 Auto-approve permission prompts for this run (deny rules still apply)
  --safe, --no-bypass            Keep permission prompts for this run (overrides NYCODE_BYPASS_PERMISSIONS and settings)
  --max-budget-usd <amount>      Abort further turns once cumulative session spend reaches <amount> USD
  --max-turns <count>            Maximum number of assistant turns per prompt run
  --bare                         Minimal mode: skip user/project auto-discovery, auto-memory, non-managed hooks, and auth.json
  --safe-mode                    Troubleshooting mode: disable project trust and bypass permissions
  --restricted                   Hardened mode: lock bypass off, disable project trust and execution/network tools
  --permission-prompts [none|auto|host]
                                 Control interactive permission prompts ("none" auto-denies ask verdicts; "auto", "host" and the bare flag keep them)
  --no-permission-prompts        Auto-deny any tool call that would require an interactive permission prompt
  --permission-mode <mode>       Permission mode: default, acceptEdits, plan, dontAsk, bypassPermissions, auto
  --worktree, -w [name]          Create and run in an isolated git worktree
  --tmux                         Open a --worktree session inside a new tmux window
  --bg, --background             Start detached in the background (manage via agents/attach/logs/stop/rm/respawn)
  --from-pr [url|number|branch]  Resume or start a session linked to a pull request (defaults to current branch PR)
  --offline                      Disable startup network operations (same as NYCODE_OFFLINE=1)
  --                             End option parsing; treat remaining arguments as messages/files
  --help, -h                     Show this help
  --version, -v                  Show version number

--mode, --export, --list-models, --worktree and --from-pr also accept --flag=value, which passes a value the
separate form would not take (for example one that starts with a dash).

Extensions can register additional flags (e.g., --plan from plan-mode extension). They accept
--flag value or --flag=value.${extensionFlagsText}

${chalk.bold("Examples:")}
  # Print a provider API key for an external client
  ${APP_NAME} auth print-api-key --provider openai

  # Print an OAuth bearer token for an external client (refreshes if expired)
  ${APP_NAME} auth print-bearer-token --provider openai-codex

  # Interactive mode
  ${APP_NAME}

  # Interactive mode with initial prompt
  ${APP_NAME} "List all .ts files in src/"

  # Include files in initial message
  ${APP_NAME} @prompt.md @image.png "What color is the sky?"

  # Non-interactive mode (process and exit)
  ${APP_NAME} -p "List all .ts files in src/"

  # Prompt beginning with a dash
  ${APP_NAME} -p -- "- Summarize these points"

  # Multiple messages (interactive)
  ${APP_NAME} "Read package.json" "What dependencies do we have?"

  # Continue previous session
  ${APP_NAME} --continue "What did we discuss?"

  # Start a named session
  ${APP_NAME} --name "Refactor auth module"

  # Use different model
  ${APP_NAME} --provider openai --model gpt-4o-mini "Help me refactor this code"

  # Use model with provider prefix (no --provider needed)
  ${APP_NAME} --model openai/gpt-4o "Help me refactor this code"

  # Use model with thinking level shorthand
  ${APP_NAME} --model sonnet:high "Solve this complex problem"

  # Limit model cycling to specific models
  ${APP_NAME} --models claude-sonnet,claude-haiku,gpt-4o

  # Limit to a specific provider with glob pattern
  ${APP_NAME} --models "github-copilot/*"

  # Cycle models with fixed thinking levels
  ${APP_NAME} --models sonnet:high,haiku:low

  # Start with a specific thinking level
  ${APP_NAME} --thinking high "Solve this complex problem"

  # Read-only mode (no file modifications possible)
  ${APP_NAME} --tools read,grep,find,ls -p "Review the code in src/"

  # Add codemode to the default tools
  ${APP_NAME} --tools +codemode

  # Codemode with only the tools of one MCP server
  ${APP_NAME} --tools read,bash,codemode,'mcp__radius__*'

  # Disable one tool while keeping the rest available
  ${APP_NAME} --exclude-tools ask_question

  # Export a session file to HTML
  ${APP_NAME} --export ~/${CONFIG_DIR_NAME}/agent/sessions/--path--/session.jsonl
  ${APP_NAME} --export session.jsonl output.html

${chalk.bold("Environment Variables:")}
  ANTHROPIC_AUTH_TOKEN             - Anthropic bearer auth token
  ANTHROPIC_API_KEY                - Anthropic Claude API key
  ANTHROPIC_OAUTH_TOKEN            - Anthropic OAuth token (alternative to API key)
  ANT_LING_API_KEY                 - Ant Ling API key
  OPENAI_API_KEY                   - OpenAI GPT API key
  AZURE_OPENAI_API_KEY             - Azure OpenAI API key
  AZURE_OPENAI_BASE_URL            - Azure OpenAI/Cognitive Services base URL (e.g. https://{resource}.openai.azure.com)
  AZURE_OPENAI_RESOURCE_NAME       - Azure OpenAI resource name (alternative to base URL)
  AZURE_OPENAI_API_VERSION         - Azure OpenAI API version (default: v1)
  AZURE_OPENAI_DEPLOYMENT_NAME_MAP - Azure OpenAI model=deployment map (comma-separated)
  DEEPSEEK_API_KEY                 - DeepSeek API key
  NVIDIA_API_KEY                   - NVIDIA NIM API key
  GEMINI_API_KEY                   - Google Gemini API key
  GROQ_API_KEY                     - Groq API key
  CEREBRAS_API_KEY                 - Cerebras API key
  XAI_API_KEY                      - xAI Grok API key
  FIREWORKS_API_KEY                - Fireworks API key
  TOGETHER_API_KEY                 - Together AI API key
  BASETEN_API_KEY                  - Baseten API key
  OPENROUTER_API_KEY               - OpenRouter API key
  AI_GATEWAY_API_KEY               - Vercel AI Gateway API key
  ZAI_API_KEY                      - ZAI Coding Plan API key (Global)
  ZAI_CODING_CN_API_KEY            - ZAI Coding Plan API key (China)
  MISTRAL_API_KEY                  - Mistral API key
  MINIMAX_API_KEY                  - MiniMax API key
  MOONSHOT_API_KEY                 - Moonshot AI API key
  OPENCODE_API_KEY                 - OpenCode Zen/OpenCode Go API key
  KIMI_API_KEY                     - Kimi For Coding API key
  META_API_KEY                     - Meta Model API key
  CLOUDFLARE_API_KEY               - Cloudflare API token (Workers AI and AI Gateway)
  CLOUDFLARE_ACCOUNT_ID            - Cloudflare account id (required for both)
  CLOUDFLARE_GATEWAY_ID            - Cloudflare AI Gateway slug (required for AI Gateway)
  QWEN_TOKEN_PLAN_TEAM_API_KEY     - Qwen Token Plan Team API key (international region)
  QWEN_TOKEN_PLAN_TEAM_CN_API_KEY  - Qwen Token Plan Team API key (China region)
  QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY - Qwen Token Plan Individual API key (international region)
  QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY - Qwen Token Plan Individual API key (China region)
  XIAOMI_API_KEY                   - Xiaomi MiMo API key (api.xiaomimimo.com billing)
  XIAOMI_TOKEN_PLAN_CN_API_KEY     - Xiaomi MiMo Token Plan API key (China region)
  XIAOMI_TOKEN_PLAN_AMS_API_KEY    - Xiaomi MiMo Token Plan API key (Amsterdam region)
  XIAOMI_TOKEN_PLAN_SGP_API_KEY    - Xiaomi MiMo Token Plan API key (Singapore region)
  AWS_PROFILE                      - AWS profile for Amazon Bedrock
  AWS_ACCESS_KEY_ID                - AWS access key for Amazon Bedrock
  AWS_SECRET_ACCESS_KEY            - AWS secret key for Amazon Bedrock
  AWS_BEARER_TOKEN_BEDROCK         - Bedrock API key (bearer token)
  AWS_REGION                       - AWS region for Amazon Bedrock (e.g., us-east-1)
  ${ENV_AGENT_DIR.padEnd(32)} - Config directory (default: ~/${CONFIG_DIR_NAME}/agent, overridden by --agent-dir)
  ${ENV_SESSION_DIR.padEnd(32)} - Session storage directory (overridden by --session-dir)
  NYCODE_PACKAGE_DIR                   - Override package directory (for Nix/Guix store paths)
  NYCODE_OFFLINE                       - Disable startup network operations when set to 1/true/yes
  NYCODE_SELF_UPDATE_COMMAND           - Command nycode update runs to update Nycode itself ({packageName}, {version}, {installSpec})
  NYCODE_MODEL_CATALOG_URL             - Model catalog server base URL (no default: only the bundled model data is used)
  NYCODE_SHARE_VIEWER_URL              - Viewer base URL for /share (no default: without it /share prints only the gist link)

${chalk.bold("Built-in Tool Names:")}
  read       - Read file contents
  bash       - Execute bash commands
  powershell - Execute PowerShell commands on Windows
  edit       - Edit files with find/replace
  write      - Write files (creates/overwrites)
  grep       - Search file contents (read-only, off by default)
  find       - Find files by glob pattern (read-only, off by default)
  ls         - List directory contents (read-only, off by default)
`);
}
