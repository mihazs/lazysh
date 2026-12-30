import type {SshEvent} from './bridge';
/**
 * The contract between lazysh's UI and a terminal implementation. React owns the
 * layout around the terminal; an adapter owns the terminal state of ONE session:
 * emulation, scrollback, selection and drawing. Nothing here exposes cells,
 * xterm.js types or DOM nodes of a backend. See docs/architecture/terminal-adapter.md.
 */

import type {PathLink} from './terminalLinks';

/** What app code matches instead of a backend's own class names: the typed-input editor and the root of the drawn terminal. A DOM backend sets these on attach. */
export const terminalEditorSelector = '[data-terminal-editor]';
export const terminalRootSelector = '[data-terminal-root]';

export type TerminalBackendId = 'native' | 'xterm';

export type TerminalSize = {columns: number; rows: number; pixelWidth?: number; pixelHeight?: number};

/** What a backend really does. A backend must not claim a capability it cannot pass tests for. */
export type TerminalCapabilities = {
  readonly nativeRendering: boolean;
  readonly selection: boolean;
  readonly scrollback: boolean;
  readonly mouseReporting: boolean;
  /** `observeInput` is available: IME composition is separated from terminal control input. */
  readonly ime: boolean;
  /** Screen readers can reach the content. */
  readonly accessibility: boolean;
  /** `readRows` returns the text of buffer rows. */
  readonly screenInspection: boolean;
  /** `enableCanonicalResize` applies Mosh's transport-authoritative framebuffer geometry. */
  readonly canonicalMoshResize: boolean;
  readonly customBoldColor: boolean;
};

export type TerminalMountTarget =
  | {kind: 'dom'; element: HTMLElement}
  /** A native surface still has a DOM anchor so layout stays in React. */
  /** `surface` is the session id the shell's surface and keyboard editor are under (Android). */
  | {kind: 'native'; anchorId: string; surface?: string; touchSelection?: 'pane'};

export type TerminalTheme = {
  foreground?: string; background?: string; cursor?: string; cursorAccent?: string;
  selectionBackground?: string; selectionForeground?: string; selectionInactiveBackground?: string;
  black?: string; red?: string; green?: string; yellow?: string; blue?: string; magenta?: string; cyan?: string; white?: string;
  brightBlack?: string; brightRed?: string; brightGreen?: string; brightYellow?: string; brightBlue?: string;
  brightMagenta?: string; brightCyan?: string; brightWhite?: string; extendedAnsi?: string[];
};

export type TerminalPreferences = {
  fontFamily: string;
  fontSize: number;
  cursorStyle: 'block' | 'underline' | 'bar';
  cursorBlink: boolean;
  scrollbackLines: number;
  optionAsMeta: boolean;
  screenReader: boolean;
  /** Draw bold text in the bright palette variant. */
  brightBold: boolean;
  /** A fixed colour for default-coloured bold text; only with `customBoldColor`. */
  boldColor?: string;
  theme: TerminalTheme;
};

export type TerminalScrollAction =
  | {kind: 'lines'; delta: number}
  | {kind: 'pages'; delta: number}
  | {kind: 'toTop'}
  | {kind: 'toBottom'}
  | {kind: 'toRow'; row: number};

/** A buffer cell: `x` is a column, `y` an absolute buffer row. */
export type TerminalCell = {x: number; y: number};
/** The end cell is inclusive. */
export type TerminalRange = {start: TerminalCell; end: TerminalCell};
export type TerminalSelection = {range: TerminalRange; text: string};

export type TerminalModes = {
  bracketedPaste: boolean;
  mouseTracking: 'none' | 'x10' | 'vt200' | 'drag' | 'any';
  alternateScreen: boolean;
  applicationCursorKeys: boolean;
};

/** The drawn screen's rectangle in client (viewport) coordinates. */
export type TerminalBounds = {left: number; top: number; width: number; height: number};

/** `top` is the first visible absolute row; `length` the rows held; `following` means the view shows live output. */
export type TerminalViewport = {top: number; rows: number; length: number; following: boolean};

export type TerminalInputOrigin = 'keyboard' | 'ime' | 'paste' | 'pointer' | 'terminal-reply';

export type TerminalFailure = 'invalid-frame' | 'partial-frame';

export type TerminalEvent =
  /** The user asked for a size (a layout change); the transport decides what it becomes. */
  | {type: 'resizeIntent'; size: TerminalSize; onRejected?: () => void}
  /** The terminal's own size changed. `transport` authority is Mosh's canonical framebuffer. */
  | {type: 'geometry'; size: TerminalSize; authority: 'local' | 'transport'}
  /** The visible rows or their place on screen changed: scrolling, new output that moves the view, a redraw or a font change. */
  | {type: 'viewport'; viewport: TerminalViewport}
  /** Bytes written to the terminal were parsed; the screen may differ now. Fires once per applied write. */
  | {type: 'output'}
  /** The selection changed; `range` is undefined once nothing is selected. Read `selectedText()` for the text. */
  | {type: 'selection'; range: TerminalRange | undefined}
  | {type: 'modes'; modes: TerminalModes}
  | {type: 'title'; title: string}
  | {type: 'bell'}
  /** A paste was larger than the backend takes in one write; nothing of it was sent. */
  | {type: 'pasteRefused'}
  /** A native keyboard edit that was not sent (the terminal is unchanged); the UI offers the editor's text for review. */
  | ({type: 'unappliedEdit'} & UnappliedTerminalEdit)
  /** The shell reported its working directory (OSC 7 `file://host/path`); `path` is the decoded path. */
  | {type: 'cwd'; path: string}
  /** The program asked to write `text` to the clipboard (OSC 52); the UI decides whether to allow it. */
  | {type: 'clipboard'; text: string}
  | {type: 'failure'; reason: TerminalFailure};

export type UnappliedTerminalEdit = {text: string; truncated: boolean};

/** Separates IME composition from control input; mirrors the lifecycle `TerminalPane` drives. */
export type TerminalInputObserver = {
  /** False when the backend could not install its input marker; virtual modifiers are then unavailable. */
  readonly available: boolean;
  readonly idle: boolean;
  composing(): boolean | undefined;
  reset(): void; clear(): void; resume(): void; flush(): void; settle(): void; dismiss(): void;
  dispose(): void;
};

/** Transport-authoritative geometry (Mosh). User sizes are intent until the framebuffer says otherwise. */
export type CanonicalResize = {
  /** Restore the snapshot's grid before consuming the replacement transport channel. */
  restoreSize?(cols: number, rows: number): void;
  requestSize(cols: number, rows: number): void;
  onResizeIntent(listener: (size: {cols: number; rows: number}) => void): {dispose(): void};
  close(): Promise<void>;
  dispose(): void;
  readonly failure: TerminalFailure | null;
};

export type TerminalSearchHit = {row: number; column: number; length: number};

export interface Disposable {dispose(): void}

/**
 * A runtime-owned data path: the transport starts with `events` (a Tauri Channel; the core attaches to the session that
 * starts on it, so its bytes never reach JS) and reports the new session through `bind`; `onEvent` takes what is not the
 * core's (auth hints, closed).
 */
export type RuntimeTransport = {
  events: unknown;
  bind(session: Promise<string>): void;
  onEvent?: (event: SshEvent) => void;
};

/** Cells of one row that share a background colour and weight (`TerminalAdapter.readStyledRows`). */
export type StyledRun = Readonly<{text: string; background: string; bold: boolean; /** Reverse video, present only when set: a tab Claude Code highlights by swapping its colours. */ inverse?: true; /** Text colour, present only when asked for (`ink`): OpenCode's question list marks its highlighted row by it alone. */ color?: string}>;

export interface TerminalAdapter {
  readonly backend: TerminalBackendId;
  readonly capabilities: TerminalCapabilities;
  /** Who receives transport bytes: the JS side (`write`) or a native runtime that owns the transport. */
  readonly dataPath: 'renderer' | 'runtime';
  /** Present when `dataPath` is 'runtime': how the session's transport starts on this adapter's core. */
  readonly transport?: RuntimeTransport;

  /** The session outlives any view: `detach` and `attach` keep every byte of state. */
  attach(target: TerminalMountTarget): Promise<void>;
  detach(): Promise<void>;
  /** Inactive terminals keep parsing; they must not draw continuously. */
  setActive(active: boolean): void;
  /** Idempotent. Pending writes reject; subscribers are released. */
  dispose(): Promise<void>;

  /**
   * Present when `dataPath` is 'renderer'. Resolves once the bytes are applied: the point to return transport credits.
   * `onApplied` runs synchronously at that point, in write order, before any promise continuation.
   */
  write?(bytes: Uint8Array, onApplied?: () => void): Promise<void>;
  /** Inject input as if it were typed; it reaches the observer like keyboard input. */
  sendInput(data: string | Uint8Array, origin: TerminalInputOrigin): void;
  /** Queues a toolbar action behind native keyboard events already delivered by the surface. */
  afterSurfaceInput?(action: () => Promise<void>): boolean;
  /** Answers once every command sent to a native core has. */
  settled?(): Promise<unknown>;
  /** Present when the adapter delivers typed text itself (a native Android surface): the pane's virtual Ctrl, Alt and Shift are applied to it, once, by this function, which returns what is sent. */
  setInputModifier?(modifier: ((typed: string) => string) | undefined): void;
  /** Present with the `ime` capability. */
  observeInput?(listener: (data: string, userInput: boolean) => void, acceptsInput?: () => boolean, onUnappliedEdit?: (edit: UnappliedTerminalEdit | null) => void): TerminalInputObserver;
  /** Present with the `canonicalMoshResize` capability; call before the first output of a Mosh transport. */
  enableCanonicalResize?(): CanonicalResize;
  /** Bracketed-paste aware. False: the backend refused it as too large (a `pasteRefused` event says so), so keep the text. */
  paste(text: string): void | false;

  requestSize(size: TerminalSize): void;
  /** The grid's size; free to call on every event, unlike `metrics`, which measures the drawn screen. */
  size(): {columns: number; rows: number};
  metrics(): {columns: number; rows: number; cellWidth: number; cellHeight: number; scrollbackLines: number};
  /** Where the screen is drawn, so overlays (selection handles) can be placed; undefined while nothing is mounted. */
  screenBounds(): TerminalBounds | undefined;
  applyPreferences(preferences: TerminalPreferences): void;
  scroll(action: TerminalScrollAction): void;
  viewport(): TerminalViewport;
  /** True only while the primary screen shows live output (not history, not the alternate screen). Fails closed: false when the backend cannot tell. */
  atLiveScreen(): boolean;
  modes(): TerminalModes;

  cellAt(clientX: number, clientY: number): TerminalCell | undefined;
  getSelection(): TerminalSelection | undefined;
  /** Cheap: `getSelection() !== undefined` without building the text. */
  hasSelection(): boolean;
  /** The selected cells without their text, so selection handles can follow a large selection cheaply. */
  selectionRange(): TerminalRange | undefined;
  /** The selected text, or '' when nothing is selected. It is the text as it was when the user chose it: scrolling, output, a resize or a program redrawing the rows under the cells never change it. */
  selectedText(): string;
  /** The core's exact visible text, including hard line breaks but joining soft wraps, when supported. */
  copyScreenText?(): Promise<string> | undefined;
  select(range: TerminalRange): void;
  selectWordAt(cell: TerminalCell): TerminalRange;
  selectAll(): void;
  clearSelection(): void;
  /** Present with the `screenInspection` capability: trimmed text of absolute rows, optionally of a column span. Never cells. */
  readRows?(first: number, count: number, columns?: {start: number; end: number}): string[];
  /** Present on a backend that reads which cells are faint (xterm.js and the native core; not Herdr, Zellij or the other multiplexer screens, which hand over text only): per absolute row, whether it has text in the column span and every cell of that text is faint (SGR 2), as an agent's placeholder suggestion is drawn. No other style leaves the backend. */
  readFaintRows?(first: number, count: number, columns?: {start: number; end: number}): boolean[];
  /** Present on a backend that reads cell styles (xterm.js): per absolute row, its text as runs of cells that share one background colour and weight, to tell the row an agent highlights by colour alone (OpenCode's modals). `background` is `''` for the default colour, else a key that names one colour and nothing else (equal keys are the same colour); no other style leaves the backend. */
  readStyledRows?(first: number, count: number, ink?: boolean): StyledRun[][];
  /** A screen-reader mirror of the rows is mounted (terminalScreenReader.ts): `capabilities.accessibility` is true until the result is disposed. Only a backend a screen reader cannot reach by itself has this. */
  screenReaderMirrored?(): Disposable;
  /** Wraps around the buffer; `from` is the previous hit's row. */
  search(query: string, direction: 1 | -1, from?: number): TerminalSearchHit | undefined;
  /** Present when the backend must ask for the answer: `search` over every row it holds, where the synchronous one reads only the rows it has at hand. */
  searchBuffer?(query: string, direction: 1 | -1, from?: number): Promise<TerminalSearchHit | undefined>;

  /** The cursor's row in the live screen (0 is its first row) and column. */
  cursor(): {x: number; y: number};
  /** Return a reader who scrolled back to the live screen, as typed input would, unless the backend is configured to keep the reader's place. */
  followLive(): void;
  /** Deliver one wheel notch where the pointer is: a mouse report when the program tracks the mouse, a scroll otherwise. */
  wheel(input: {clientX: number; clientY: number; deltaY: number; unit: 'pixel' | 'line'}): void;

  /** Where the typed-input editor lives on a DOM backend: it holds focus while typing and its `value` is the IME's preedit. */
  inputElement(): HTMLTextAreaElement | undefined;
  /** The element holding the drawn rows, for layout observation; DOM backends only. */
  screenElement(): HTMLElement | undefined;
  /** One row's height in layout pixels (what the container must at least hold), 0 while nothing is measured. */
  layoutRowHeight(): number;
  /** The grid the mounted container can hold, measured; undefined while nothing is measurable. */
  proposeSize(): TerminalSize | undefined;
  /** Resizes to what the container holds. A reader scrolled into history keeps the line they were reading, even across a reflow. */
  fit(): void;
  /** Re-derives the scroll area after a layout change, so a clamp the layout caused is not mistaken for the reader scrolling. */
  syncViewport(): void;
  /** Sees every key event before the terminal; return false to keep it from the terminal. Dispose restores the default. */
  interceptKeys(handler: (event: KeyboardEvent) => boolean): Disposable;
  /**
   * URL and host-path links in the output, plus OSC 8 hyperlinks. A tap or click goes to `openUrl`; a right click over one goes to `menuUrl`
   * (the pane shows its menu). Only host paths `exists` confirms are links.
   */
  registerLinks(handlers: {openUrl(uri: string): void; menuUrl?(uri: string, at: {x: number; y: number; pointer: 'mouse' | 'touch'}): void; hostPaths?: {exists(link: PathLink): Promise<boolean>; open(link: PathLink): void}}): Disposable;
  /** The address of the URL or OSC 8 hyperlink drawn at `cell` (an OSC 8 link answers its target, not its text); none where there is nothing. Present when the backend can read links. */
  urlAt?(cell: TerminalCell): Promise<string | undefined>;

  focus(): void;
  blur(): void;
  /** Ask the native editor to release only if it still owns focus and has no pending input. */
  dismissKeyboardIfIdle?(): void;

  /** Listeners run in order and never outlive `dispose`. */
  /** `types` limits delivery to those event types; a backend then wires only what was asked for. */
  subscribe(listener: (event: TerminalEvent) => void, types?: readonly TerminalEvent['type'][]): Disposable;
}
