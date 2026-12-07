import {createRoot} from 'react-dom/client';
import AgentModelChip from '../../src/AgentModelChip';
import {useAgentModelPicker} from '../../src/useAgentModelPicker';
import '../../src/AgentView.css';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const session = {model: 'claude-sonnet-5-5', effort: 'high'};
const target = {sessionId: 'fixture-host', agent: 'claude', paneId: '%7'};

function Chip({invoke}: {invoke: Invoke}) {
  const picker = useAgentModelPicker({target, session, turnRunning: false, invoke});
  return <section className="agent-view"><div className="agent-status-bar"><AgentModelChip session={session} picker={picker} agent="Claude Code" /></div></section>;
}

/** The model chip and its picker over a host whose answers the test supplies. */
export function mountAgentModelHarness(invoke: Invoke) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  root.render(<Chip invoke={invoke} />);
  return {dispose() { root.unmount(); host.remove(); }};
}
