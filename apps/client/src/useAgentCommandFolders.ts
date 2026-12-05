import {useEffect,useRef,useState} from 'react';
import type {FileEntry} from './bridge';
import type {bindProtectedInvoke} from './access';
import {slashName,type SlashCommand} from './agentSlashCommands';

const none: readonly SlashCommand[] = [];

/** The custom commands (`commands/*.md`) and skills (`skills/<name>/`) in Claude Code's project and home `.claude` folders, read once
 * per open conversation, when a draft first starts with `/`. A folder that cannot be read contributes nothing.
 * shortcut: nested command folders (`ns:name`) and folders that change while the conversation is open are not picked up. */
export function useAgentCommandFolders({sessionId, invoke, cwd, wanted}: {
  sessionId: string; invoke: ReturnType<typeof bindProtectedInvoke>; cwd?: string; wanted: boolean;
}): readonly SlashCommand[] {
  const done = useRef(false);
  const [found, setFound] = useState(none);
  useEffect(() => { done.current = false; setFound(none); }, [sessionId, cwd]);
  useEffect(() => {
    if (!wanted || done.current) return;
    let alive = true;
    // A short pause keeps a fast typist from asking for listings per key.
    const timer = setTimeout(async () => {
      const home = await invoke<string>('host_home', {sessionId}).catch(() => undefined);
      const roots = [cwd, home].filter((root): root is string => !!root?.startsWith('/')).map(root => `${root.replace(/\/+$/, '')}/.claude`);
      const listings = await Promise.all(roots.flatMap(root => [['commands', root], ['skills', root]] as const).map(([kind, root]) =>
        invoke<FileEntry[]>('list_directory', {sessionId, path: `${root}/${kind}`}).then(entries => Array.isArray(entries) ? entries.flatMap((entry): SlashCommand[] => {
          const name = kind === 'commands' ? entry.name.replace(/\.md$/, '') : entry.name;
          return (kind === 'commands' ? !entry.isDir && entry.name.endsWith('.md') : entry.isDir) && slashName(name) ? [{name, kind: kind === 'commands' ? 'command' : 'skill'}] : [];
        }) : [], () => [] as SlashCommand[])));
      if (!alive) return;
      done.current = true;
      setFound(listings.flat());
    }, 150);
    return () => { alive = false; clearTimeout(timer); };
  }, [sessionId, cwd, wanted, invoke]);
  return found;
}
