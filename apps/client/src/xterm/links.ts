import type {ILink, Terminal} from '@xterm/xterm';
import type {TerminalCell} from '../terminalAdapter';
import {findPaths, findUrls, type PathLink} from '../terminalLinks';
import {terminalCellAt} from './selection';

type HostPaths = {exists: (link: PathLink) => Promise<boolean>; open: (link: PathLink) => void};
export type LinkMenuHandler = (uri: string, at: {x: number; y: number; pointer: 'mouse' | 'touch'}) => void;

/** The address under a cell: an OSC 8 hyperlink's target (never its visible text), else a URL read from the printed text. */
export function urlAt(terminal: Terminal, cell: TerminalCell): string | undefined {
  const line = terminal.buffer.active.getLine(cell.y);
  const urlId = (line?.getCell(cell.x) as {extended?: {urlId?: number}} | undefined)?.extended?.urlId;
  if (urlId) {
    // shortcut: xterm exposes no public reader for an OSC 8 target, so this asks its link service and answers nothing if a release moves it; xterm is pinned and links.test.ts covers it.
    try {
      const uri = (terminal as unknown as {_core: {_oscLinkService: {getLinkData(id: number): {uri: string} | undefined}}})._core._oscLinkService.getLinkData(urlId)?.uri;
      if (uri) return uri;
    } catch { /* fall through to the printed text */ }
  }
  const [x, y] = [cell.x + 1, cell.y + 1];
  return findUrls(terminal.buffer.active, terminal.cols, y).find(({range: {start, end}}) =>
    (y > start.y || (y === start.y && x >= start.x)) && (y < end.y || (y === end.y && x <= end.x)))?.text;
}

/** Only the primary button opens a link; WebKitGTK may emit a button-0 mouseup while the secondary button is still held. */
const primary = (event: MouseEvent) => event.button === 0 && (event.buttons & ~1) === 0;

/**
 * Registers URL and host-path detection on `terminal` and routes OSC 8 hyperlinks to the URL handler. xterm asks
 * its OSC 8 provider first and drops overlapping links of later providers, so an application's explicit hyperlink
 * wins over a URL guessed from the same cells, and a URL over a path guessed inside it.
 */
export function installTerminalLinks(terminal: Terminal, open: (url: string) => void, hostPaths?: HostPaths, menu?: LinkMenuHandler) {
  const urls = terminal.registerLinkProvider({
    provideLinks: (line, callback) => callback(findUrls(terminal.buffer.active, terminal.cols, line)
      .map<ILink>(({text, range}) => ({text, range, activate: (event, uri) => { if (primary(event)) open(uri); }}))),
  });
  const taps = hostPaths && openPathsTappedByFinger(terminal, hostPaths);
  // Only paths the host confirms are links, so prose and false positives stay plain text.
  const paths = hostPaths && terminal.registerLinkProvider({
    provideLinks: (line, callback) => {
      const found = findPaths(terminal.buffer.active, terminal.cols, line).slice(0, 8);
      void Promise.all(found.map(link => hostPaths.exists(link).catch(() => false))).then(ok => callback(found
        .filter((_, index) => ok[index])
        .map<ILink>(link => ({text: link.text, range: link.range, activate: () => {
          if (!taps?.ownsPointer()) hostPaths.open(link);
        }}))));
    },
  });
  terminal.options.linkHandler = {activate: (event, uri) => { if (primary(event)) open(uri); }};
  const menus = menu && showMenuOnRightClick(terminal, menu);
  return {dispose() { urls.dispose(); paths?.dispose(); taps?.dispose(); menus?.(); terminal.options.linkHandler = null; }};
}

/** On the document, because the links are installed before the terminal is opened and has an element. */
const inside = (terminal: Terminal, event: Event) => event.target instanceof Node && !!terminal.element?.contains(event.target);

/**
 * A right click over a URL asks for the link menu instead of the platform's. A program that tracks the mouse owns the click
 * (Shift takes it back), and a touch hold is the pane's: it shows the same menu when the finger lifts.
 */
function showMenuOnRightClick(terminal: Terminal, menu: LinkMenuHandler) {
  const context = (event: MouseEvent) => {
    if (!inside(terminal, event) || (event as PointerEvent).pointerType === 'touch' || (terminal.modes.mouseTrackingMode !== 'none' && !event.shiftKey)) return;
    const cell = terminalCellAt(terminal, event.clientX, event.clientY);
    const uri = cell && urlAt(terminal, cell);
    if (!uri) return;
    event.preventDefault(); event.stopPropagation();
    menu(uri, {x: event.clientX, y: event.clientY, pointer: 'mouse'});
  };
  document.addEventListener('contextmenu', context, true);
  return () => document.removeEventListener('contextmenu', context, true);
}

/**
 * A finger has no hover, and xterm activates a link only if its provider answered while the pointer was over it. A tap
 * delivers mouseover, mousemove, mousedown, mouseup and click within two milliseconds and the pointer leaves the terminal
 * right after, but the path provider answers only after the host confirmed the file. So a tap reads the path under it from
 * the buffer, asks the host and opens it itself; a mouse still uses xterm's hover.
 */
function openPathsTappedByFinger(terminal: Terminal, hostPaths: HostPaths) {
  let touchInTerminal = false;
  let downInGrid = false;
  let latestTap = 0;
  const onGrid = (event: MouseEvent) => {
    const rect = terminal.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
    return !!rect && event.clientX >= rect.left && event.clientX < rect.right
      && event.clientY >= rect.top && event.clientY < rect.bottom;
  };
  const pressed = (event: PointerEvent) => {
    touchInTerminal = event.pointerType === 'touch' && inside(terminal, event);
    downInGrid = touchInTerminal && onGrid(event);
  };
  const clicked = (event: MouseEvent) => {
    if (!downInGrid) return;
    downInGrid = false;
    if (!inside(terminal, event) || !onGrid(event)) return;
    const tap = ++latestTap;
    const cell = terminalCellAt(terminal, event.clientX, event.clientY);
    if (!cell) return;
    const [x, y] = [cell.x + 1, cell.y + 1];
    const link = findPaths(terminal.buffer.active, terminal.cols, y).slice(0, 8).find(({range: {start, end}}) =>
      (y > start.y || (y === start.y && x >= start.x)) && (y < end.y || (y === end.y && x <= end.x)));
    if (link) void hostPaths.exists(link).then(found => { if (found && tap === latestTap) hostPaths.open(link); }, () => {});
  };
  document.addEventListener('pointerdown', pressed, true);
  document.addEventListener('click', clicked, true);
  return {
    // The compatibility mouseup from a touch can activate the provider before click.
    ownsPointer: () => touchInTerminal,
    dispose() { latestTap++; document.removeEventListener('pointerdown', pressed, true); document.removeEventListener('click', clicked, true); },
  };
}
