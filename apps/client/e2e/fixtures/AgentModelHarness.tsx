import {createRoot} from 'react-dom/client';
import AgentModelChip from '../../src/AgentModelChip';
import {listsOnOpen} from '../../src/agentModels';
import {useAgentModelPicker} from '../../src/useAgentModelPicker';
import '../../src/AgentView.css';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Fixture = {name: string; session: {model?: string; effort?: string}; target: {sessionId: string; agent: string; paneId?: string; agentSessionId?: string}};
const claude: Fixture = {name: 'Claude Code', session: {model: 'claude-sonnet-5-5', effort: 'high'}, target: {sessionId: 'fixture-host', agent: 'claude', paneId: '%7'}};
/** OpenCode reports the bare model id and is switched by its session id, with no pane. */
export const opencode: Fixture = {name: 'OpenCode', session: {model: 'gpt-5', effort: 'low'}, target: {sessionId: 'fixture-host', agent: 'opencode', agentSessionId: 'ses_1'}};
/** Cline has no conversation and no model it can switch; the badge shows what its settings name. */
const cline: Fixture = {name: 'Cline', session: {}, target: {sessionId: 'fixture-host', agent: 'cline', paneId: '%7'}};
/** Gemini CLI has no effort and its list is read only when the picker opens. */
const gemini: Fixture = {name: 'Gemini CLI', session: {model: 'gemini-2.5-pro'}, target: {sessionId: 'fixture-host', agent: 'gemini', paneId: '%7'}};
/** Grok Build saves every switch as its default, which the picker says. */
const grok: Fixture = {name: 'Grok Build', session: {model: 'grok-4.6', effort: 'high'}, target: {sessionId: 'fixture-host', agent: 'grok', paneId: '%7', agentSessionId: 's-1'}};
/** `agy` reports the id of one effort level as its model. */
const antigravity: Fixture = {name: 'Antigravity', session: {model: 'gemini-3.8-flash-medium'}, target: {sessionId: 'fixture-host', agent: 'antigravity', paneId: '%7'}};
const fixtures = {claude, opencode, cline, gemini, grok, antigravity};

function Chip({invoke, fixture}: {invoke: Invoke; fixture: Fixture}) {
  const picker = useAgentModelPicker({target: fixture.target, session: fixture.session, turnRunning: false, invoke, lazy: listsOnOpen(fixture.target.agent)});
  return <section className="agent-view"><div className="agent-status-bar"><AgentModelChip session={fixture.session} picker={picker} agent={fixture.name} /></div></section>;
}

/** The model chip and its picker over a host whose answers the test supplies (Claude Code unless `agent` names another). */
export function mountAgentModelHarness(invoke: Invoke, agent: keyof typeof fixtures = 'claude') {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  root.render(<Chip invoke={invoke} fixture={fixtures[agent]} />);
  return {dispose() { root.unmount(); host.remove(); }};
}
