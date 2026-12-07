import {createRoot} from 'react-dom/client';
import AgentModelChip from '../../src/AgentModelChip';
import {useAgentModelPicker} from '../../src/useAgentModelPicker';
import '../../src/AgentView.css';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Subject = {agent: string; label: string; session: {model?: string; effort?: string}};
const claude: Subject = {agent: 'claude', label: 'Claude Code', session: {model: 'claude-sonnet-5-5', effort: 'high'}};

function Chip({invoke, subject}: {invoke: Invoke; subject: Subject}) {
  const picker = useAgentModelPicker({target: {sessionId: 'fixture-host', agent: subject.agent, paneId: '%7'}, session: subject.session, turnRunning: false, invoke});
  return <section className="agent-view"><div className="agent-status-bar"><AgentModelChip session={subject.session} picker={picker} agent={subject.label} /></div></section>;
}

/** The model chip and its picker over a host whose answers the test supplies. */
export function mountAgentModelHarness(invoke: Invoke, subject: Subject = claude) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  root.render(<Chip invoke={invoke} subject={subject} />);
  return {dispose() { root.unmount(); host.remove(); }};
}
