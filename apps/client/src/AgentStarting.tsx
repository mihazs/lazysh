import {useEffect, useState} from 'react';
import Spinner from './Spinner';
import {startingRemaining, type Starting} from './startingProgress';
import {t, useUi} from './i18n/core';
import './AgentStarting.css';

/** One row under the Agent view's header while a launched agent has not reported yet: it never takes focus and sits above the conversation, so the header and the composer keep their place. */
export default function AgentStarting({starting, onShowTerminal, onDismiss}: {starting: Starting; onShowTerminal: () => void; onDismiss: () => void}) {
  useUi();
  const [late, setLate] = useState(() => startingRemaining(starting.since, Date.now()) === 0);
  useEffect(() => {
    const left = startingRemaining(starting.since, Date.now());
    if (left === 0) {setLate(true); return;}
    setLate(false);
    const timer = setTimeout(() => setLate(true), left);
    return () => clearTimeout(timer);
  }, [starting.since]);
  return <div className="agent-starting" role="status" data-late={late ? '' : undefined}>
    {late ? null : <Spinner/>}
    <span className="agent-starting-text">{late ? t('agentLaunchNotReported', {agent: starting.agent}) : t('agentLaunchStartingAgent', {agent: starting.agent})}{starting.folder && <small>{starting.folder}</small>}</span>
    {late && <button type="button" className="subtle-button" onClick={onShowTerminal}>{t('agentViewShowTerminal')}</button>}
    {late && <button type="button" className="subtle-button" onClick={onDismiss}>{t('appDismiss')}</button>}
  </div>;
}
