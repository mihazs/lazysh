import {LocalUiError} from './i18n/localError';
import {validBackground, type Background} from './agentBackground';

export type AgentState = 'working' | 'needs_attention' | 'done';
export type AgentSession = {
  sessionId: string;
  agent: string;
  project: string;
  state: AgentState;
  updatedAt: string;
  summary: string;
  paneId: string | null;
  /** The tmux or rmux server `paneId` belongs to, as `tmux:<label>` or `rmux:<label>`; from a companion that records it. */
  paneServer?: string;
  paneServerInstance?: string;
  eventCount: number;
  /** What a needs-attention report waits for, and since when; from a companion that records it. */
  waiting?: 'approval' | 'question' | 'plan' | 'menu' | 'unknown';
  waitingSince?: string;
  /** What the session is about (its first prompt, or the agent's own title), from a companion that reports it; or the name the user gave it. */
  title?: string;
  /** What the session still runs after its turn ended (the row then reads working); from a companion that records it. */
  background?: Background;
  /** The model the agent's hook reports for the session (Antigravity), for an agent with no conversation to read it from; from a companion that records it. */
  model?: string;
  /** A companion revalidated this report’s live process; never an input destination. */
  liveProcess?: true;
  /** The process the report's hook ran under is proven gone. */
  processGone?: true;
  /** The terminal and process group of the agent in a terminal lazysh launched, which confirmed input there is proved against. */
  paneTty?: PaneTty;
};
export type PaneTty = Readonly<{device: string; pgrp: number; start: number}>;
function paneTtyOf(value: unknown): PaneTty | undefined {
  const tty = value as Partial<PaneTty> | null | undefined;
  return tty && typeof tty.device === 'string' && /^(pts\/|tty)\d{1,3}$/.test(tty.device) && Number.isSafeInteger(tty.pgrp) && Number(tty.pgrp) > 1 && Number.isSafeInteger(tty.start) && Number(tty.start) >= 0
    ? {device: tty.device, pgrp: Number(tty.pgrp), start: Number(tty.start)} : undefined;
}
export const maxTitle = 80;
/** Markup the agent harness injects as a prompt (task notices, messages from other sessions, reminders, command echoes): never a name. */
const harnessMarkup = /^<(task-notification|cross-session-message|system-reminder|command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|user-prompt-submit-hook|bash-input)[\s>/]/;
/** One line without control characters, at most `maxTitle` characters; `undefined` when nothing is left or it is harness markup. */
export function cleanTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const line = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().replace(/\s+/g, ' ');
  const characters = [...line];
  return characters.length === 0 || harnessMarkup.test(line) ? undefined : characters.length > maxTitle ? `${characters.slice(0, maxTitle - 1).join('')}\u2026` : line;
}
/** How a session is named for a screen reader: its name, then its agent. */
export const reportLabel = (row: Pick<AgentSession, 'agent' | 'title'>) => row.title ? `${row.title} (${row.agent})` : row.agent;
export const states: AgentState[] = ['needs_attention', 'working', 'done'];
export function reportKey(row:Pick<AgentSession,'agent'|'sessionId'>) {return JSON.stringify([row.agent,row.sessionId]);}
export const reportedStateNames = {needs_attention:'agentsNeedsYou',working:'agentsWorking',done:'agentsDone'} as const;
/** Groups reports by project, most recently reported project first. */
export function projectGroups(rows:AgentSession[]) {
  const groups=new Map<string,AgentSession[]>();
  for(const row of rows) {const group=groups.get(row.project);if(group)group.push(row);else groups.set(row.project,[row]);}
  return [...groups];
}

export function parseSnapshot(value: unknown): AgentSession[] {
  if (!value || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 1 || !('sessions' in value) || !Array.isArray(value.sessions) || value.sessions.length > 100) {
    throw new LocalUiError('agentsUnsupportedSnapshot');
  }
  return value.sessions.map((item: unknown) => {
    if (!item || typeof item !== 'object') throw new LocalUiError('agentsInvalidSession');
    const row = item as Record<string, unknown>;
    for (const key of ['sessionId', 'agent', 'project', 'updatedAt', 'summary']) {
      if (typeof row[key] !== 'string' || row[key].length > 4096) throw new LocalUiError('agentsInvalidSession');
    }
    if (!states.includes(row.state as AgentState) || !Number.isFinite(Date.parse(row.updatedAt as string)) || !Number.isSafeInteger(row.eventCount) || Number(row.eventCount) < 1 || (row.paneId !== null && typeof row.paneId !== 'string')) {
      throw new LocalUiError('agentsInvalidSession');
    }
    if ((row.paneServer !== undefined && (typeof row.paneServer !== 'string' || row.paneServer.length > 256))
      || (row.waiting !== undefined && !['approval', 'question', 'plan', 'menu', 'unknown'].includes(row.waiting as string))
      || (row.waitingSince !== undefined && (typeof row.waitingSince !== 'string' || !Number.isFinite(Date.parse(row.waitingSince))))
      || (row.background !== undefined && !validBackground(row.background))) throw new LocalUiError('agentsInvalidSession');
    // A title is a convenience: an unusable one is dropped, never a reason to reject the report.
    // A model is a convenience too: anything but a short identifier is dropped.
    const {title, model, liveProcess, paneServerInstance, paneTty, ...report} = row;
    const tty = paneTtyOf(paneTty);
    const instance=typeof paneServerInstance==='string' && /^[0-9a-f]{64}$/.test(paneServerInstance) && typeof row.paneServer==='string' && row.paneServer.startsWith('tmux:')?paneServerInstance:undefined;
    const clean = cleanTitle(title);
    const label = typeof model === 'string' && /^[\w.:/ -]{1,64}$/.test(model) ? model : undefined;
    return {...report,...instance&&{paneServerInstance:instance}, ...(clean === undefined ? {} : {title: clean}), ...(label === undefined ? {} : {model: label}), ...(liveProcess === true ? {liveProcess} : {}), ...(tty && {paneTty: tty})} as AgentSession;
  });
}

/** What to tell the user when the host could not look for running agent processes; older companions say nothing. */
export function discoveryNotice(value: unknown) {
  const status = (value as {liveAgents?: {status?: unknown}} | null)?.liveAgents?.status;
  return status === 'unsupported' ? 'agentsDiscoveryUnsupported' : status === 'unavailable' ? 'agentsDiscoveryUnavailable' : undefined;
}

/** A board's snapshot: valid rows with one row per agent session. */
export function parseReports(value: unknown): AgentSession[] {
  const rows = parseSnapshot(value);
  if (new Set(rows.map(reportKey)).size !== rows.length) throw new LocalUiError('agentsInvalidSession');
  return rows;
}
