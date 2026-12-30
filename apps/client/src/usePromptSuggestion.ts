import {useEffect, useState} from 'react';
import {readScreenBox} from './agentInputLift';
import type {ScreenSource} from './AgentPickerDock';

/** What `read` makes of the screen, read when it appears and about 150 ms after output; nothing without a screen and a `key`.
 * With `keep`, a read that finds nothing (a modal covers the row) leaves the last value of that `key`. `read` must be a module function. */
export function useScreenValue(screen: ScreenSource | undefined, key: string | undefined, read: (screen: ScreenSource, key: string) => string | undefined, keep = false): string | undefined {
  const [held, setHeld] = useState<{key: string; value?: string}>();
  useEffect(() => {
    if (!screen || !key) {setHeld(undefined); return;}
    let timer: ReturnType<typeof setTimeout> | undefined, gone = false;
    const look = () => {
      timer = undefined;
      if (gone) return;
      const found = read(screen, key);
      setHeld(previous => {
        const value = found ?? (keep && previous?.key === key ? previous.value : undefined);
        return previous?.key === key && previous.value === value ? previous : {key, value};
      });
    };
    look();
    // A screen read from the host is read again first: what it holds from the last time is older than the terminal.
    void screen.readAgain?.().then(look);
    const subscription = screen.subscribe(() => {timer ??= setTimeout(look, 150);}, ['output']);
    return () => {gone = true; subscription.dispose(); clearTimeout(timer);};
  }, [screen, key, read, keep]);
  return held && held.key === key ? held.value : undefined;
}

// Both readings travel as one string; NUL, which no screen row holds, stands for the sub-agent.
const subagentShown = '\0';
const boxNoteOf = (screen: ScreenSource, agent: string) => {
  const {suggestion, subagent} = readScreenBox(screen, agent);
  return subagent ? subagentShown : suggestion;
};

/** What the agent's input box says besides a draft, read as `useScreenValue` reads: the next prompt it suggests in its empty box (Claude Code draws it in
 * faint text; only a backend with `readFaintRows` can tell it from typed text), and whether Codex shows a sub-agent in its place.
 * The suggestion is gone when the agent starts a turn (the box is drawn without it). */
export function usePromptSuggestion({screen, agent, active}: {screen?: ScreenSource; agent?: string; active: boolean}): Readonly<{suggestion?: string; subagent?: true}> {
  const note = useScreenValue(screen?.readRows ? screen : undefined, active ? agent : undefined, boxNoteOf);
  return note === subagentShown ? {subagent: true} : {suggestion: note};
}
