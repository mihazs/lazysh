import {createRoot} from 'react-dom/client';
import ChatPanel from '../../src/ChatPanel';
import '../../src/AgentView.css';
import {accessSnapshot,applyAccessStatus} from '../../src/access';

/** The Agent view's timeline reader bound to a synthetic conversation; the page's `agent_transcript` answers come from the test. */
declare global {interface Window {enterThreads: string[]; enterReply?: string; terminalShown: number}}

/** `withEnter` offers a sub-agent row the "Open in terminal" action: `window.enterThreads` collects the thread ids asked for, `window.enterReply` is the
 * reason it fails with (none: it works), and `window.terminalShown` counts the times the terminal was brought forward. */
export function mountAgentWorkHarness(agent: 'claude' | 'codex' | 'gemini' = 'claude', withEnter = false) {
  applyAccessStatus({initialized:true,supported:true,reason:'Synthetic browser access fixture.',enabled:true,locked:false,
    generation:String(BigInt(accessSnapshot().status?.generation??'0')+1n),nonce:'a'.repeat(64)});
  const host=document.createElement('section');
  Object.assign(host.style,{position:'fixed',inset:'0',display:'grid',zIndex:'100',background:'var(--background)'});
  document.body.append(host);
  const root=createRoot(host);
  // Inside .agent-view, as the app mounts it, so the Agent view layout rules apply.
  root.render(<section className="agent-view"><ChatPanel sessionId="fixture-host" bound={{agent,path:`/fixture/${agent}.jsonl`}} timeline allowStage={false} onOpenTerminal={() => {window.terminalShown = (window.terminalShown ?? 0) + 1;}}
    enterThread={withEnter ? async thread => {(window.enterThreads ??= []).push(thread); return window.enterReply;} : undefined}/></section>);
  return {dispose(){root.unmount();host.remove();}};
}
