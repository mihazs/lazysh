import type {BoundConversation} from './ChatPanel';

/** The host companion's `models` and `set-model` answers (`docs/companion.md`, "Model and effort"), read defensively: anything
 * this client cannot read is not a list, and the chip stays read-only. Effort is always per model. */
export type ModelEffort = {id: string; name?: string | null; description?: string | null};
/** `group` is a heading to list the model under (OpenCode: its provider); `reportedAs` is the id the agent's own transcript uses for it when that is not `id`. */
export type ModelEntry = {id: string; name: string; description?: string | null; section?: 'main' | 'more'; group?: string; reportedAs?: string; defaultEffort?: string | null; efforts: ModelEffort[]};
export type ModelCapability = {version: number; canModel: boolean; canEffort: boolean; midTurn: 'refuse' | 'queue' | 'apply'; mechanism: string; readOnly?: string};
/** `current` is what the host read from the agent for this session, when the agent can say; for an agent that reports nothing else (Cline) it is what its own settings name: configured, not proof of the running session. */
export type ModelCatalog = {agent: string; models: ModelEntry[]; capability: ModelCapability; current?: {model: string; effort?: string}};
export type ModelChange = {model?: string; effort?: string};
export type ModelOutcome = {result: 'applied' | 'queued' | 'refused'; reason?: string; observed?: {model: string; effort?: string}};
export type ModelTarget = {sessionId: string; agent: string; paneId?: string; server?: string; agentSessionId?: string};
type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/** Why nothing can be switched, and why one switch failed: the host's fixed words, plus `companion_too_old` which only this client knows. */
export const readOnlyReasons = ['agent_cannot_switch', 'no_input_path', 'unsupported_version', 'catalog_missing', 'companion_too_old'] as const;
export const failureReasons = ['not_confirmed', 'dialog_closed', 'unknown_model', 'unsupported_effort', 'pane_busy', 'timeout'] as const;

const text = (value: unknown, max = 400): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\p{Cc}]/u.test(value);
const optional = (value: unknown): string | undefined => text(value) ? value : undefined;

/** The Agent view's conversation kinds are named as the host names the agent. */
export const modelAgent = (agent: BoundConversation['agent']) => agent === 'grok-acp' ? 'grok' : agent;

/** Agents with no conversation to read whose hook still reports a model, by the name their report uses. */
const reportedModelAgents: Record<string, string> = {Antigravity: 'antigravity'};
export const reportedModelAgent = (agent: string) => Object.hasOwn(reportedModelAgents, agent) ? reportedModelAgents[agent] : undefined;

/** Agents the view cannot switch a model for, by the name their hooks or process report uses (Cline only names its configured one).
 * Their badge is read-only with the host's reason; the host needs no pane or session id to give it. */
const fixedModelAgents: Record<string, string> = {'Cline CLI': 'cline', 'GitHub Copilot CLI': 'copilot', 'Kimi CLI': 'kimi', 'Kimi Code': 'kimi', Droid: 'droid', 'Cursor CLI': 'cursor', Amp: 'amp', Pi: 'pi'};
export const fixedModelAgent = (agent: string) => Object.hasOwn(fixedModelAgents, agent) ? fixedModelAgents[agent] : undefined;

/** Agents whose model list exists only on their own screen: the host opens their `/model` dialog to read it, so the list is asked
 * for when the person opens the picker, never while they merely look at the session. */
export const listsOnOpen = (agent: string) => agent === 'gemini' || agent === 'kimi' || agent === 'pi';

/** Agents no hook reports while idle, by the program a multiplexer says a pane runs. The binding is only a candidate: the host types
 * nothing unless the pane shows that agent's own idle screen. */
const paneModelAgents: Record<string, {agent: string; name: string}> = {'kimi-code': {agent: 'kimi', name: 'Kimi Code'}, pi: {agent: 'pi', name: 'Pi'}};
export const paneModelAgent = (command: string | null | undefined) => command && Object.hasOwn(paneModelAgents, command) ? paneModelAgents[command] : undefined;

export function parseModelCatalog(value: unknown): ModelCatalog | undefined {
  const list = value as {schemaVersion?: number; agent?: unknown; models?: unknown; capability?: Record<string, unknown>; current?: {model?: unknown; effort?: unknown}} | null;
  const capability = list?.capability;
  if (list?.schemaVersion !== 1 || !text(list.agent) || !Array.isArray(list.models) || list.models.length > 64 || !capability) return undefined;
  const models: ModelEntry[] = [];
  for (const raw of list.models as Record<string, unknown>[]) {
    const efforts = Array.isArray(raw?.efforts) ? raw.efforts.slice(0, 16).filter(effort => text(effort?.id, 64)) : [];
    if (!text(raw?.id, 128) || !text(raw.name)) continue;
    models.push({id: raw.id, name: raw.name, description: optional(raw.description), section: raw.section === 'more' ? 'more' : 'main', group: optional(raw.group), reportedAs: optional(raw.reportedAs), defaultEffort: optional(raw.defaultEffort),
      efforts: efforts.map(effort => ({id: effort.id, name: optional(effort.name), description: optional(effort.description)}))});
  }
  const midTurn = capability.midTurn === 'queue' || capability.midTurn === 'apply' ? capability.midTurn : 'refuse';
  const current = text(list.current?.model, 128) ? {model: list.current.model, effort: optional(list.current.effort)} : undefined;
  return {agent: list.agent, models, current, capability: {version: Number(capability.version) || 1, canModel: capability.canModel === true, canEffort: capability.canEffort === true, midTurn,
    mechanism: optional(capability.mechanism) ?? '', readOnly: optional(capability.readOnly)}};
}

export function parseModelOutcome(value: unknown): ModelOutcome | undefined {
  const outcome = value as {schemaVersion?: number; result?: string; reason?: unknown; observed?: {model?: unknown; effort?: unknown}} | null;
  if (outcome?.schemaVersion !== 1 || !['applied', 'queued', 'refused'].includes(outcome.result ?? '')) return undefined;
  const observed = text(outcome.observed?.model, 128) ? {model: outcome.observed.model, effort: optional(outcome.observed.effort)} : undefined;
  return {result: outcome.result as ModelOutcome['result'], reason: optional(outcome.reason), observed};
}

/** A companion that predates `models` or `set-model` answers with the command line parser's usage error. */
export const companionTooOld = (error: unknown) => /unrecognized subcommand/i.test(typeof error === 'string' ? error : (error as {message?: string})?.message ?? JSON.stringify(error) ?? '');

const args = (target: ModelTarget) => ({sessionId: target.sessionId, agent: target.agent, paneId: target.paneId, server: target.server, agentSessionId: target.agentSessionId});

export async function listModels(invoke: Invoke, target: ModelTarget): Promise<ModelCatalog | undefined> {
  return parseModelCatalog(await invoke('agent_models_list', args(target)));
}
export async function setModel(invoke: Invoke, target: ModelTarget, change: ModelChange): Promise<ModelOutcome | undefined> {
  return parseModelOutcome(await invoke('agent_models_set', {...args(target), model: change.model, effort: change.effort}));
}

/** Shows a Codex sub-agent in the agent's own terminal (`open-codex-thread`): `undefined` once the host read the switch back from the TUI's list,
 * else the host's fixed reason, or `companion_too_old` for a host that predates the command. */
export async function openCodexThread(invoke: Invoke, target: Omit<ModelTarget, 'agent'>, thread: string): Promise<string | undefined> {
  try {
    const outcome = await invoke<{schemaVersion?: number; result?: string; reason?: unknown}>('agent_codex_thread_open', {sessionId: target.sessionId, paneId: target.paneId, server: target.server, agentSessionId: target.agentSessionId, thread});
    if (outcome?.schemaVersion === 1 && outcome.result === 'opened') return undefined;
    return outcome?.schemaVersion === 1 && outcome.result === 'refused' ? optional(outcome.reason) ?? 'not_confirmed' : 'not_confirmed';
  } catch (error) {
    return companionTooOld(error) ? 'companion_too_old' : 'not_confirmed';
  }
}
