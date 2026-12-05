---
name: terminal-design
description: Terminal UI design rules for Nycode's TUI (packages/tui, interactive mode, tool cards, composer, status line, themes, CLI output). Use when building, changing or reviewing anything the user sees in the terminal.
---

# Terminal design for Nycode

Evidence for every rule (ids `P-*` and `R*`) is in `docs/harness/research/terminal-design-sota-2026-11-26.md`.
Read the cited line there only when a rule is disputed.

## Where things live

- Renderer: `packages/tui/src/tui/tui.ts` with `tui/tui-main-screen.ts` (inline, native scrollback) and
  `alt-screen/tui-alt-screen.ts`.
  Both already wrap frames in synchronized output (`CSI ? 2026`) and render differentially (P-R1, P-R2). Do not write
  to stdout from components; return lines and let the renderer diff them.
- Components, under `packages/tui/src/`: `components/` (`text`, `truncated-text`, `box`, `loader`), `layout/`
  (`v-stack`, `h-stack`, `scroll-view`), `selection-lists/` (`select-list`, `settings-list`), `markdown/markdown.ts`
  and `editor/editor.ts`. Reuse one before writing a new one.
- Width: `visibleWidth`, `truncateToWidth`, `wrapTextWithAnsi`, `sliceByColumn` in `packages/tui/src/ansi-text/ansi-text.ts`.
  Never `string.length` or `padEnd` for layout: cells and grapheme clusters differ from UTF-16 units (P-U1, P-U4).
- Keys: `TUI_KEYBINDINGS` (`packages/tui/src/keyboard/keybindings.ts`) and `KEYBINDINGS`
  (`packages/coding-agent/src/core/keybindings/keybindings.ts`). A new shortcut is a default there, never a hardcoded key check.
- Color: theme tokens in `packages/coding-agent/src/modes/interactive/theme/theme-tokens.ts` (`THEME_TOKENS`); themes are
  the JSON files beside it (`tokyo-night` default, `mono` under `NO_COLOR`). Use a token, never a raw ANSI color.
- Motion: new animation goes through `movimento()` in `packages/coding-agent/src/extensions/ui/a11y.ts` (`/movimento`,
  setting `terminal.reducedMotion`, `NYCODE_REDUCED_MOTION`). Older paths check on their own: the fleet panel
  (`src/extensions/subagent/fleet-ui/style/palette.ts`, `motionEnabled`) and `Loader`
  (`packages/tui/src/components/loader.ts`), which animates unconditionally.
- Spinner (owner rule, 2026-11-20): the braille spinner belongs to the composer (`src/extensions/transcript-rendering/working.ts`);
  cards and blocks use a static mark or a color change. Existing exceptions include, not as a precedent: `Loader`,
  `BorderedLoader` and `CancellableLoader` users (the bash card, `/btw`, bug report, session share) and the terminal
  title (`src/extensions/ui/terminal.ts`). Find the current `Loader` users with `rg -n "new (Bordered|Cancellable)?Loader\(" packages/*/src`; the title glyph
  in `terminal.ts` is not a `Loader`.

## Rules

Layout
- Fit 80 columns and still work at 48: shorten hints and labels before wrapping (P-L1). Cap prose width on wide
  terminals (P-L5). Input stays visible; header and footer fixed, the transcript scrolls (P-L6).
- Say only what the user needs now; one entry per line, no table borders for data (P-L2, P-L3).

Color
- Color carries meaning and stays rare; state is never color alone, always also a word or symbol (P-C1, P-X3, R10).
- No color off a TTY, with `TERM=dumb` or non-empty `NO_COLOR`; `FORCE_COLOR` forces it (P-C2, P-C3).
- New token pairs meet 4.5:1 for text and 3:1 for UI on every shipped theme; do not trust the user's ANSI-16 palette
  for contrast (P-C5, P-C6).

Unicode
- East Asian Ambiguous counts as narrow; emoji width varies by terminal, so keep emoji out of aligned columns
  (P-U2, P-U3). Truncate on cluster boundaries; add `…` only when it fits (P-U4).

Motion and progress
- Show something within 100 ms (P-M1). Animate only on a TTY and only through the motion gate; in CI or `-p` print the
  final state (P-M2, P-M3).
- Progress moves by real steps, never an invented percentage or artificial delay (R11, R12).
- Do not redraw what did not change: every tick interrupts a screen reader (P-X4).

Agentic transcript
- A tool call is one line that changes state in place; consecutive reads and runs collapse into one summary line
  (P-A1, P-A7). Detail is collapsed by default and expandable (R4).
- Show evidence, not just "done": failing checks, exit codes, diffstat (R3).
- Approval is inline, with the diff or command visible, and separate from code review (P-A4, R2, R6).
- Queued and steering messages are visible and editable (P-A6); a large paste becomes a chip (P-A8).

Keyboard
- Show the keys that work in the current context (P-K3). Follow existing conventions before inventing a chord
  (P-K4); extended keys need a fallback for terminals without the kitty protocol (P-K1, P-K2).

Accessibility
- Every region is identifiable as text (prompt, output, error, diff, status), without box drawing or position alone
  (P-X1, R7, R9). Diffs keep `+`/`-` markers under `mono`.

## Check before you finish

1. Width: render at 80 and 48 columns; no line overflows and nothing important is cut.
2. `NO_COLOR=1` and `TERM=dumb`: meaning survives without color; no escape sequences in piped output.
3. Reduced motion (`NYCODE_REDUCED_MOTION=1`): no animation, no repeated redraw.
4. Drive the real TUI with the `interactive-testing` skill (tmux) and look at the captured pane, not only at tests.
5. Unit tests beside the code you changed (`packages/tui/test`, `packages/coding-agent/test/extensions/ui*`).
   The full UI gate is `scripts/harness/ui-gates/terminal-sota/gate.sh` (needs `npm run build`).
