import {useEffect, useState} from 'react';
import {readScreenBox} from './agentInputLift';
import type {ScreenSource} from './AgentPickerDock';

/** What `read` makes of the screen, read when it appears and about 150 ms after output; nothing without a screen and a `key`.
 * With `keep`, a read that finds nothing (a modal covers the row) leaves the last value of that `key`. `read` must be a module function. */
export function useScreenValue(screen: ScreenSource | undefined, key: string | undefined, read: (screen: ScreenSource, key: string) => string | undefined, keep = false): string | undefined {
  const [held, setHeld] = useState<{key: string; value?: string}>();
  useEffect(() => {
    if (!screen || !key) {setHeld(undefined); return;}
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      timer = undefined;
      const found = read(screen, key);
      setHeld(previous => {
        const value = found ?? (keep && previous?.key === key ? previous.value : undefined);
        return previous?.key === key && previous.value === value ? previous : {key, value};
      });
    };
    look();
    const subscription = screen.subscribe(() => {timer ??= setTimeout(look, 150);}, ['output']);
    return () => {subscription.dispose(); clearTimeout(timer);};
  }, [screen, key, read, keep]);
  return held && held.key === key ? held.value : undefined;
}

const suggestionOf = (screen: ScreenSource, agent: string) => readScreenBox(screen, agent).suggestion;

/** The next prompt the agent suggests in its empty input box (Claude Code draws it in faint text), read when the view appears and about 150 ms after output.
 * It is gone when the agent starts a turn (the box is drawn without it) and while `hold` is set (a dialog, a send in flight). Only a backend that reads faint
 * cells (`readFaintRows`) can tell it from typed text, so another backend, and an agent with no profile, have none. */
export function usePromptSuggestion({screen, agent, active, hold}: {screen?: ScreenSource; agent?: string; active: boolean; hold: boolean}): string | undefined {
  const suggestion = useScreenValue(screen?.readRows && screen.readFaintRows ? screen : undefined, active ? agent : undefined, suggestionOf);
  return hold ? undefined : suggestion;
}
