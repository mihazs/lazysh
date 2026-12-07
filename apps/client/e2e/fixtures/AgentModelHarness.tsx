import {createRoot} from 'react-dom/client';
import AgentModelChip from '../../src/AgentModelChip';
import {listsOnOpen} from '../../src/agentModels';
import {useAgentModelPicker} from '../../src/useAgentModelPicker';
import '../../src/AgentView.css';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const sessions = {claude: {model: 'claude-sonnet-5-5', effort: 'high'}, gemini: {model: 'gemini-2.5-pro'}};
const names = {claude: 'Claude Code', gemini: 'Gemini CLI'};

function Chip({invoke, agent}: {invoke: Invoke; agent: keyof typeof sessions}) {
  const session = sessions[agent];
  const picker = useAgentModelPicker({target: {sessionId: 'fixture-host', agent, paneId: '%7'}, session, turnRunning: false, invoke, lazy: listsOnOpen(agent)});
  return <section className="agent-view"><div className="agent-status-bar"><AgentModelChip session={session} picker={picker} agent={names[agent]} /></div></section>;
}

/** The model chip and its picker over a host whose answers the test supplies. */
export function mountAgentModelHarness(invoke: Invoke, agent: keyof typeof sessions = 'claude') {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  root.render(<Chip invoke={invoke} agent={agent} />);
  return {dispose() { root.unmount(); host.remove(); }};
}
