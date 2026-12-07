import {useEffect, useState} from 'react';
import {readScreenBox} from './agentInputLift';
import type {ScreenSource} from './AgentPickerDock';

/** The next prompt the agent suggests in its empty input box (Claude Code draws it in faint text), read when the view appears and about 150 ms after output.
 * It is gone when the agent starts a turn (the box is drawn without it) and while `hold` is set (a dialog, a send in flight). Only a backend that reads faint
 * cells (`readFaintRows`) can tell it from typed text, so another backend, and an agent with no profile, have none. */
export function usePromptSuggestion({screen, agent, active, hold}: {screen?: ScreenSource; agent?: string; active: boolean; hold: boolean}): string | undefined {
  const [suggestion, setSuggestion] = useState<string>();
  useEffect(() => {
    if (!screen?.readRows || !screen.readFaintRows || !agent || !active) {setSuggestion(undefined); return;}
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {timer = undefined; setSuggestion(readScreenBox(screen, agent).suggestion);};
    read();
    const subscription = screen.subscribe(() => {timer ??= setTimeout(read, 150);}, ['output']);
    return () => {subscription.dispose(); clearTimeout(timer);};
  }, [screen, agent, active]);
  return hold ? undefined : suggestion;
}
