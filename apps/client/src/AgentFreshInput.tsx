import {useCallback, useMemo, useRef} from 'react';
import ChatTerminalInput, {type TerminalControl, type TerminalDestination, type TerminalInputLabels, type TerminalSource, type HerdrDestination} from './ChatTerminalInput';
import {publishComposerControl} from './agentDialogAnswer';
import type {AccessLease, bindProtectedInvoke} from './access';

const noop = () => undefined;
type FreshPaneProof={paneId:string}|Pick<HerdrDestination,'workspace'|'tab'|'pane'|'terminal'>;
export const matchesFreshPane=(target:FreshPaneProof,destination:TerminalDestination)=>'paneId' in target ? 'paneId' in destination && destination.paneId===target.paneId
  : 'pane' in destination && destination.workspace===target.workspace && destination.tab===target.tab && destination.pane===target.pane && destination.terminal===target.terminal;
/** The bound input of a pane whose agent has no transcript yet. The host takes only a guarded `pick` or `dismiss` from it, and only while the
 * pane still runs the agent; the card of the first-run dialog answers through it, and nothing else in the view can write to the pane.
 * Kimi Code's read-only records use it for its approvals and its `/undo` picker, whose one extra key types `/undo`. */
export default function AgentFreshInput({sessionId, agent, target, labels, access, invoke}: {
  sessionId: string; agent: 'claude' | 'codex' | 'kimi-code'; target: FreshPaneProof; labels: TerminalInputLabels; access: AccessLease; invoke: ReturnType<typeof bindProtectedInvoke>;
}) {
  const source = useMemo<TerminalSource>(() => Object.freeze({agent, path: '', view: 'dialog', inlineImages: false}), [agent]);
  const proves = useCallback((destination: TerminalDestination) => matchesFreshPane(target,destination),[target]);
  const publish = useCallback((control?: TerminalControl) => publishComposerControl(sessionId, control), [sessionId]);
  const composing = useRef(false);
  return <div hidden><ChatTerminalInput sessionId={sessionId} source={source} labels={labels} notes={false} access={access} invoke={invoke}
    draft="" draftRevision={0} composing={composing} onSent={noop} proves={proves} onControl={publish} /></div>;
}
