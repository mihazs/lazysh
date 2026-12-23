/**
 * A native-core stand-in for tests: the control plane of {@link NativeCoreBridge} over a headless xterm.js terminal, which
 * parses the same VT stream the Rust core does. It lets the adapter contract run where the real core (libghostty-vt, built
 * with Zig) cannot, and it is NOT evidence about the Rust core: the Rust commands have their own tests. It lives with the
 * xterm backend because it is built on xterm.js and goes when xterm.js does (#1343).
 */
import {Terminal} from '@xterm/headless';
import {decodeClipboardRequest} from '../preferences';
import type {CoreMouseInput, NativeCoreBridge, NativeCoreEvent, NativeCoreQuery, NativeCoreSnapshot} from '../nativeCoreBridge';
import {cwdFromOsc7} from '../terminalText';
import type {CanonicalResize, TerminalModes} from '../terminalAdapter';
import type {CoreKeyInput} from '../terminalPlatformKeys';
import {installMoshResize} from './moshResize';

export type HeadlessCoreOptions = {
  columns?: number; rows?: number; scrollbackLines?: number;
  /** Rows of text in every snapshot's window. */
  window?: number;
  /** The WebView hands transport bytes to the core (`feed`); without it the test pushes output with `output()` like a runtime. */
  feed?: boolean;
  /** Answer the questions about soft-wrapped lines and the text of a range (`selectionText`, `lineAt`, `lineOrdinal`, `lineNth`) and refuse every other one, as a core that has only those would. */
  lines?: boolean;
};

export type HeadlessCore = NativeCoreBridge & {
  /** What a transport does in a runtime that owns it: parse the bytes, then ring the doorbell. */
  output(bytes: Uint8Array): Promise<void>;
  readonly closed: boolean;
  /** What the bridge was asked to do, in order. */
  readonly calls: string[];
  /** What the adapter sent the program. */
  readonly inputs: {data: string | Uint8Array; origin: string}[];
  /** The keys the adapter sent, as the core would encode them. */
  readonly keys: CoreKeyInput[];
  /** The wheel reports the adapter sent. */
  readonly mice: CoreMouseInput[];
  /** The focus changes the adapter sent. */
  readonly focuses: boolean[];
};

export function createHeadlessCore({columns = 20, rows = 5, scrollbackLines: opened = 200, window = 256, feed = true, lines = false}: HeadlessCoreOptions = {}): HeadlessCore {
  let scrollbackLines = opened;
  const terminal = new Terminal({cols: columns, rows, scrollback: scrollbackLines, allowProposedApi: true});
  const listeners = new Set<(event: NativeCoreEvent) => void>();
  const send = (event: NativeCoreEvent) => listeners.forEach(listener => listener(event));
  terminal.onTitleChange(title => send({type: 'title', title}));
  terminal.onBell(() => send({type: 'bell'}));
  terminal.parser.registerOscHandler(7, data => { const path = cwdFromOsc7(data); if (path !== undefined) send({type: 'cwd', path}); return true; });
  terminal.parser.registerOscHandler(52, data => { const text = decodeClipboardRequest(data); if (text !== undefined) send({type: 'clipboard', text}); return true; });
  const calls: string[] = [], inputs: HeadlessCore['inputs'] = [], keys: CoreKeyInput[] = [], mice: CoreMouseInput[] = [], focuses: boolean[] = [];
  let closed = false;

  /** What the core's `screen_row_ink` says of a row: `f` faint text, `t` other text, a space a blank cell. */
  const inkOf = (row: number) => {
    const buffer = terminal.buffer.active, line = buffer.getLine(row), cell = buffer.getNullCell();
    return Array.from({length: terminal.cols}, (_, x) => {
      const c = line?.getCell(x, cell);
      return !c?.getChars().trim() ? ' ' : c.isDim() ? 'f' : 't';
    }).join('').trimEnd();
  };

  const snapshot = (): NativeCoreSnapshot => {
    const buffer = terminal.buffer.active, {viewportY, baseY, length} = buffer;
    const first = Math.min(Math.max(0, length - window), viewportY);
    const modes: TerminalModes = {
      bracketedPaste: terminal.modes.bracketedPasteMode, mouseTracking: terminal.modes.mouseTrackingMode,
      alternateScreen: buffer.type === 'alternate', applicationCursorKeys: terminal.modes.applicationCursorKeysMode,
    };
    return {
      state: {columns: terminal.cols, rows: terminal.rows, cursor: {x: buffer.cursorX, y: buffer.cursorY}, modes, scrollbackLines, viewport: {top: viewportY, rows: terminal.rows, length, following: viewportY === baseY}},
      window: {first, rows: Array.from({length: Math.min(window, length - first)}, (_, i) => buffer.getLine(first + i)?.translateToString(true).trimEnd() ?? ''), ink: Array.from({length: Math.min(window, length - first)}, (_, i) => first + i >= viewportY && first + i < viewportY + terminal.rows ? inkOf(first + i) : '')},
    };
  };
  let canonical: CanonicalResize | undefined, told = false;
  const parse = (bytes: Uint8Array) => new Promise<void>(resolve => terminal.write(bytes, () => {
    // As the Rust core does: a display that failed is told once, with the answer to the read that follows.
    if (canonical?.failure && !told) { told = true; send({type: 'failure', reason: canonical.failure}); }
    resolve();
  }));
  const core: HeadlessCore = {
    calls, inputs, keys, mice, focuses,
    get closed() { return closed; },
    async snapshot() { calls.push('snapshot'); return snapshot(); },
    async scroll(action) {
      calls.push('scroll');
      if (action.kind === 'lines') terminal.scrollLines(action.delta);
      else if (action.kind === 'pages') terminal.scrollPages(action.delta);
      else if (action.kind === 'toTop') terminal.scrollToTop();
      else if (action.kind === 'toBottom') terminal.scrollToBottom();
      else terminal.scrollToLine(action.row);
      return snapshot();
    },
    async input(data, origin) { inputs.push({data, origin}); },
    async key(input) { keys.push(input); },
    async mouse(input) { mice.push(input); },
    async focus(focused) { focuses.push(focused); },
    async setScrollback(lines) { calls.push('scrollback'); terminal.options.scrollback = scrollbackLines = lines; return snapshot(); },
    subscribe(listener) { listeners.add(listener); return {dispose: () => { listeners.delete(listener); }}; },
    async close() { closed = true; terminal.dispose(); },
    async output(bytes) { await parse(bytes); send({type: 'changed'}); },
  };
  if (feed) {
    core.feed = async bytes => { calls.push('feed'); await parse(bytes); return snapshot(); };
    core.resize = async size => { calls.push('resize'); terminal.resize(size.columns, size.rows); return snapshot(); };
    // Mosh: the frames' sizes decide the grid, through the xterm backend's own top-anchored resize. A headless terminal has no selection, which that resize reads: it has none to keep.
    core.canonicalFrames = async () => {
      calls.push('canonicalFrames');
      Object.assign(terminal, {getSelectionPosition: () => undefined, clearSelection() {}, select() {}});
      canonical = installMoshResize(terminal as never);
    };
  }
  if (lines) core.query = (async (query: NativeCoreQuery) => {
    const buffer = terminal.buffer.active, last = terminal.cols - 1;
    const first = (row: number) => { while (row > 0 && buffer.getLine(row)?.isWrapped) row--; return row; };
    const chain = (row: number) => { let end = first(row); while (buffer.getLine(end + 1)?.isWrapped) end++; return {start: {x: 0, y: first(row)}, end: {x: last, y: end}}; };
    const starts = (below: number) => Array.from({length: below}, (_, y) => y).filter(y => !buffer.getLine(y)?.isWrapped);
    switch (query.kind) {
      case 'lineAt': return chain(query.row);
      case 'lineOrdinal': return starts(first(query.row)).length;
      case 'lineNth': { const row = starts(buffer.length)[query.ordinal]; return row === undefined ? null : chain(row); }
      case 'selectionText': {
        const {start, end} = query.range, rows: string[] = [];
        for (let y = start.y; y <= end.y; y++) rows.push((buffer.getLine(y)?.translateToString(true, y === start.y ? start.x : 0, y === end.y ? end.x + 1 : terminal.cols) ?? '') + (y < end.y && !buffer.getLine(y + 1)?.isWrapped ? '\n' : ''));
        return rows.join('');
      }
      default: throw new Error(`The headless core does not answer ${query.kind}.`);
    }
  }) as NativeCoreBridge['query'];
  return core;
}
