import {parseSnapshot} from './AgentPanel';
import {herdrPaneIdentity} from './agentPaneIdentity';
import type {AgentSession} from './agentReports';
import {parseHerdrAgents} from './useHerdrNavigation';
import type {bindProtectedInvoke} from './access';
import type {ScreenSource} from './AgentPickerDock';
import {faintInInk} from './faintInk';

/** The followed Claude Code, Codex or Gemini CLI agent of a Herdr pane: the pane and terminal Herdr reports for this one conversation. */
export type HerdrAgentTarget = Readonly<{server: string; pane: string; terminal: string; agent: 'claude' | 'codex' | 'gemini'; agentSessionId: string}>;
type Invoke = ReturnType<typeof bindProtectedInvoke>;

/** The Gemini CLI report that names a Herdr pane. Herdr has no integration for it (and on Node 24 or newer lists no agent there at all), so the companion's own hook report names the pane: the newest report there, while it is Gemini CLI's, has not ended and its process is not known to be gone. */
export function geminiReport(reports: readonly AgentSession[], server: string, pane: string): AgentSession | undefined {
  const identity = herdrPaneIdentity(server, pane);
  const [newest] = reports.filter(row => row.paneId === identity).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return newest?.agent === 'Gemini CLI' && newest.summary !== 'Session ended' && !newest.processGone ? newest : undefined;
}

/** Reads the Herdr tree again: true only while exactly one live agent names this session, in this pane and terminal; with `focused`, also only while Herdr reports that very pane as the one focused pane. */
export async function herdrStillRuns(invoke: Invoke, sessionId: string, target: HerdrAgentTarget, focused = false): Promise<boolean> {
  try {
    const tree = await invoke('herdr_tree', {sessionId, name: target.server});
    const rows = parseHerdrAgents(tree);
    const {panes} = tree as {panes: {pane_id: string; terminal_id?: string; focused: boolean}[]};
    const here = (pane: {pane_id: string; terminal_id?: string}) => pane.pane_id === target.pane && pane.terminal_id === target.terminal;
    const focus = panes.filter(pane => pane.focused);
    if (focused && !(focus.length === 1 && here(focus[0]))) return false;
    // Herdr names no Gemini CLI session: the pane it keeps and the companion's report of that pane are the proof; the host also reads its process before a key.
    if (target.agent === 'gemini') return panes.some(here)
      && geminiReport(parseSnapshot(await invoke('agent_snapshot', {sessionId})), target.server, target.pane)?.sessionId === target.agentSessionId;
    const mine = rows.filter(row => row.agent_session?.agent === target.agent && row.agent_session.value === target.agentSessionId);
    return mine.length === 1 && mine[0].agent === target.agent && here({pane_id: mine[0].pane_id, terminal_id: mine[0].terminal_id});
  } catch {return false;}
}

/** ... and the companion's report of that session still says it needs the user: the same evidence a tmux answer needs, with Herdr naming the pane. */
export async function herdrStillWaits(invoke: Invoke, sessionId: string, target: HerdrAgentTarget): Promise<boolean> {
  if (!await herdrStillRuns(invoke, sessionId, target)) return false;
  try {
    const rows = parseSnapshot(await invoke('agent_snapshot', {sessionId})).filter(row => row.sessionId === target.agentSessionId);
    return rows.length === 1 && rows[0].agent === 'Claude Code' && rows[0].state === 'needs_attention';
  } catch {return false;}
}

/** What the host read of the followed agent's pane: its visible rows, and per row where the text is faint (`ink`, see `faintInk.ts`; empty when the host could not tell). */
export type HostRead = {rows: readonly string[]; ink: readonly string[]; readFailed?: true};
const textRows = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 200 && value.every(row => typeof row === 'string' && row.length <= 400);
/** The host's answer (`herdr_agent_screen`, `zellij_agent_screen`), or a bare list of rows; anything else is no screen. */
export function hostRead(value: unknown): HostRead {
  if (textRows(value)) return {rows: value, ink: []};
  const {rows, ink} = (value ?? {}) as Partial<Record<keyof HostRead, unknown>>;
  return textRows(rows) ? {rows, ink: textRows(ink) ? ink : []} : {rows: [], ink: [], readFailed: true};
}

/** What the dialog card reads on a Herdr or Zellij pane, whose own terminal shows the multiplexer's screen rather than the agent's: the agent pane's visible rows, read from the
 * host every `interval` ms while something listens and whenever a caller asks (`readAgain`, before the card decides from the screen). A failed read is a blank screen. */
export function hostScreen(read: () => Promise<HostRead>, interval = 3000): ScreenSource & {readAgain: () => Promise<void>} {
  let lines: readonly string[] = [], ink: readonly string[] = [];
  let readFailed = false;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined, flight: Promise<void> | undefined;
  const refresh = () => flight ??= read().catch(() => hostRead(undefined)).then(screen => {
    lines = screen.rows;
    ink = screen.ink;
    readFailed = screen.readFailed === true;
    listeners.forEach(listener => listener());
  }).finally(() => {flight = undefined;});
  return {
    readRows: (first, count) => Array.from({length: count}, (_, row) => lines[first + row] ?? ''),
    // A host that sent no styles has nothing faint: a suggestion is then read as typed text, as it was before.
    readFaintRows: (first, count, columns) => Array.from({length: count}, (_, row) => faintInInk(ink[first + row], columns)),
    viewport: () => ({top: 0, rows: lines.length, length: lines.length, following: true}),
    subscribe(listener) {
      const notify = () => listener({type: 'output'});
      listeners.add(notify);
      timer ??= setInterval(() => void refresh(), interval);
      void refresh();
      return {dispose() {listeners.delete(notify); if (!listeners.size) {clearInterval(timer); timer = undefined;}}};
    },
    readAgain: refresh,
    readFailed: () => readFailed,
  };
}
