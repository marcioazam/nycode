// Core TUI interfaces and classes

export { Marked, type Token, type Tokens } from "marked";
// nycode: K10 public hooks for built-in extensions (scroll snapshot, selection state, raw input observer)
export {
	getPrimaryScrollSnapshot,
	isSelectionPressActive,
	observeTerminalInput,
	type PrimaryScrollRect,
	type PrimaryScrollSnapshot,
	replaceScrollToEndIndicator,
} from "./alt-screen/public-hooks.ts";
export { TuiAltScreen, type TuiAltScreenOptions } from "./alt-screen/tui-alt-screen.ts";
export type { WheelScrollLines } from "./alt-screen/wheel-scroll.ts";
// Utilities
export {
	getOsc8LinkAtColumn,
	replaceControlCharacters,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "./ansi-text/ansi-text.ts";
// Autocomplete support
export { CombinedAutocompleteProvider } from "./autocomplete/autocomplete.ts";
export type {
	AutocompleteItem,
	AutocompleteProvider,
	AutocompleteSuggestions,
	SlashCommand,
} from "./autocomplete/autocomplete-types.ts";
// Fuzzy matching
export { type FuzzyMatch, fuzzyFilter, fuzzyMatch } from "./autocomplete/fuzzy.ts";
// Colors and styling
export {
	backgroundAnsi,
	type Color,
	type ColorMixSpace,
	colorToHex,
	colorToOkhsl,
	colorToOklch,
	colorToRgb,
	foregroundAnsi,
	type IndexedColor,
	indexedColor,
	mixColors,
	type OkhslChannels,
	type OklchChannels,
	type OklchColorValue,
	okhslColor,
	oklchColor,
	parseColor,
	type RgbColorValue,
	rgbColor,
	styleText,
	styleTextWithAnsi,
	type TerminalColorMode,
	type TextAttributes,
	type TextStyle,
} from "./color/colors.ts";
export { oklabToOkhslLightness } from "./color/oklab.ts";
// Terminal colors
export {
	parseTerminalColorSchemeReport,
	type RgbColor,
	type TerminalColorScheme,
	type TerminalColors,
} from "./color/terminal-colors.ts";
// Components
export { Box } from "./components/box.ts";
export { CancellableLoader } from "./components/cancellable-loader.ts";
export { Loader, type LoaderIndicatorOptions } from "./components/loader.ts";
export { MouseRegion, type MouseRegionHandler } from "./components/mouse-region.ts";
export { Spacer } from "./components/spacer.ts";
export { Text } from "./components/text.ts";
export { TruncatedText } from "./components/truncated-text.ts";
export { Editor, type EditorOptions, type EditorTheme } from "./editor/editor.ts";
// Editor component interface (for custom editors)
export type { EditorComponent } from "./editor/editor-component.ts";
export {
	Image,
	type ImageOptions,
	type ImageTheme,
	type ImageTranscoder,
	setImageTranscoder,
} from "./image/image.ts";
// Terminal image support
// nycode: K15 isImageLine for built-in extensions (chat-margin keeps image lines out of its text insets)
export {
	allocateImageId,
	type CellDimensions,
	calculateImageRows,
	deleteAllKittyImages,
	deleteKittyImage,
	detectCapabilities,
	encodeITerm2,
	encodeKitty,
	getCapabilities,
	getCellDimensions,
	getGifDimensions,
	getImageDimensions,
	getJpegDimensions,
	getPngDimensions,
	getTerminalColorMode,
	getWebpDimensions,
	hyperlink,
	type ImageDimensions,
	type ImageProtocol,
	type ImageRenderOptions,
	imageFallback,
	isImageLine,
	renderImage,
	resetCapabilitiesCache,
	setCapabilities,
	setCapabilityOverrides,
	setCellDimensions,
	type TerminalCapabilities,
} from "./image/terminal-image.ts";
export { Key, type KeyId } from "./keyboard/key-ids.ts";
export { matchesKey } from "./keyboard/key-matching.ts";
export { parseKey } from "./keyboard/key-parsing.ts";
// Keybindings
export {
	getKeybindings,
	getSelectPageIndex,
	type Keybinding,
	type KeybindingConflict,
	type KeybindingDefinition,
	type KeybindingDefinitions,
	type Keybindings,
	type KeybindingsConfig,
	KeybindingsManager,
	setKeybindings,
	TUI_KEYBINDINGS,
} from "./keyboard/keybindings.ts";
// Keyboard input handling
export {
	decodeKittyPrintable,
	decodePrintableKey,
	isKeyRelease,
	isKeyRepeat,
	isKittyProtocolActive,
	type KeyEventType,
	setKittyProtocolActive,
} from "./keyboard/protocol/kitty-protocol.ts";
export { HStack } from "./layout/h-stack.ts";
export {
	ScrollView,
	type ScrollViewOptions,
	type ScrollViewScrollbar,
	type ScrollViewScrollToOptions,
} from "./layout/scroll-view.ts";
export {
	type StackChild,
	type StackEntry,
	type StackEntryOptions,
	type StackOptions,
	VStack,
} from "./layout/v-stack.ts";
export { Input } from "./line-editing/input.ts";
// LaTeX rendering
export { type RenderLatexOptions, renderLatex } from "./markdown/latex/render-latex.ts";
export { Markdown } from "./markdown/markdown.ts";
export type { DefaultTextStyle, MarkdownOptions, MarkdownTheme } from "./markdown/markdown-types.ts";
// Native platform integration
export { getNativeClipboard, type NativeClipboard } from "./native-platform.ts";
// Program resume reporting (OSC 7577)
export {
	formatProgramResume,
	formatProgramResumeClear,
	type ProgramResumeCommand,
	type ProgramResumeSender,
	takeProgramResumeToken,
} from "./program-resume.ts";
export {
	type SelectItem,
	SelectList,
	type SelectListLayoutOptions,
	type SelectListTheme,
	type SelectListTruncatePrimaryContext,
} from "./selection-lists/select-list.ts";
export { type SettingItem, SettingsList, type SettingsListTheme } from "./selection-lists/settings-list.ts";
// Program status reporting (OSC 7501)
export { formatProgramStatus, type ProgramStatus } from "./terminal/program-status.ts";
// Input buffering for batch splitting
export { StdinBuffer, type StdinBufferEventMap, type StdinBufferOptions } from "./terminal/stdin-buffer.ts";
// Terminal interface and implementations
export { isAppleTerminalSession, ProcessTerminal, type Terminal } from "./terminal/terminal.ts";
export {
	type Component,
	CURSOR_MARKER,
	type Focusable,
	isFocusable,
	renderFakeCursor,
	type TuiInputListener,
	type TuiInputListenerResult,
} from "./tui/component.ts";
export { Container } from "./tui/container.ts";
export type { TuiMouseButton, TuiMouseEvent, TuiMouseEventResult, TuiMouseEventType } from "./tui/mouse-events.ts";
export { compositeTuiLine } from "./tui/overlay/overlay-compositing.ts";
export type {
	OverlayAnchor,
	OverlayBounds,
	OverlayHandle,
	OverlayMargin,
	OverlayOptions,
	OverlayUnfocusOptions,
	SizeValue,
} from "./tui/overlay/overlay-types.ts";
export { isViewportTUI, type TUI, type TuiMode, type TuiStopOptions, type ViewportTUI } from "./tui/tui.ts";
export { TuiMainScreen, type TuiMainScreenRenderState } from "./tui/tui-main-screen.ts";
