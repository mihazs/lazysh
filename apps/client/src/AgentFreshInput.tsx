import {useCallback, useMemo, useRef} from 'react';
import ChatTerminalInput, {type TerminalControl, type TerminalDestination, type TerminalInputLabels, type TerminalSource} from './ChatTerminalInput';
import {publishComposerControl} from './agentDialogAnswer';
import type {AccessLease, bindProtectedInvoke} from './access';

const noop = () => undefined;
/** The bound input of a tmux pane whose agent has no transcript yet. The host takes only a guarded `pick` or `dismiss` from it, and only while the
 * pane still runs the agent; the card of the first-run dialog answers through it, and nothing else in the view can write to the pane. */
export default function AgentFreshInput({sessionId, agent, paneId, labels, access, invoke}: {
  sessionId: string; agent: 'claude' | 'codex'; paneId: string; labels: TerminalInputLabels; access: AccessLease; invoke: ReturnType<typeof bindProtectedInvoke>;
}) {
  const source = useMemo<TerminalSource>(() => Object.freeze({agent, path: '', view: 'dialog', inlineImages: false}), [agent]);
  const proves = useCallback((destination: TerminalDestination) => 'paneId' in destination && destination.paneId === paneId, [paneId]);
  const publish = useCallback((control?: TerminalControl) => publishComposerControl(sessionId, control), [sessionId]);
  const composing = useRef(false);
  return <div hidden><ChatTerminalInput sessionId={sessionId} source={source} labels={labels} notes={false} access={access} invoke={invoke}
    draft="" draftRevision={0} composing={composing} onSent={noop} proves={proves} onControl={publish} /></div>;
}
