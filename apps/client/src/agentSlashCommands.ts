import type {BoundConversation} from './ChatPanel';

/** A command of an agent's own prompt box. `picker` ones open a dialog in the terminal UI, which the Agent view answers when `liftDialog` can read it and leaves to the terminal otherwise. */
export type SlashCommand = Readonly<{name: string; picker?: true; /** Sent without the space after it: the agent reads `/name ` as a prompt for the model. */ bare?: true; kind?: 'skill' | 'command'}>;
type Agent = BoundConversation['agent'];

/** From each agent's public command reference; the agent's own `/help` stays the authority, so this lists the common
 * ones rather than every command, and a command a version does not know is answered by the agent itself. */
export const slashCommands: Record<Agent, readonly SlashCommand[]> = {
  claude: [
    {name: 'clear'}, {name: 'compact'}, {name: 'context'}, {name: 'cost'}, {name: 'doctor'}, {name: 'help'}, {name: 'init'},
    {name: 'memory', picker: true}, {name: 'model', picker: true}, {name: 'permissions', picker: true}, {name: 'review'},
    {name: 'resume', picker: true}, {name: 'rewind', picker: true}, {name: 'status', picker: true}, {name: 'agents', picker: true},
    {name: 'mcp', picker: true}, {name: 'config', picker: true}, {name: 'usage'},
  ],
  codex: [
    {name: 'compact'}, {name: 'diff'}, {name: 'init'}, {name: 'new'}, {name: 'review'}, {name: 'status', picker: true},
    {name: 'model', picker: true}, {name: 'approvals', picker: true}, {name: 'resume', picker: true}, {name: 'mcp'}, {name: 'mention', picker: true},
  ],
  // Only what a real session showed (2.6.7): `/undo` and `/redo` with a space after them go to the model as a prompt.
  opencode: [{name: 'undo', bare: true}, {name: 'redo', bare: true}],
  'grok-acp': [],
  cline: [],
  gemini: [
    {name: 'about'}, {name: 'clear'}, {name: 'compress'}, {name: 'copy'}, {name: 'help'}, {name: 'init'}, {name: 'mcp'}, {name: 'plan'},
    {name: 'stats'}, {name: 'tools'}, {name: 'auth', picker: true}, {name: 'memory', picker: true}, {name: 'model', picker: true},
    {name: 'permissions', picker: true}, {name: 'resume', picker: true}, {name: 'rewind', picker: true}, {name: 'settings', picker: true},
    {name: 'theme', picker: true},
  ],
};

const MATCHES = 50;
/** A name safe to put after a slash: skills of plugins read `plugin:skill`, nothing else is offered. */
export const slashName = (name: string) => /^\w[\w:.-]*$/.test(name);

/** The commands a draft is asking for: only while the first word is being typed, never inside a longer prompt. The agent's own
 * commands come first, then `extra` (skills and custom commands read from the session or the host); a name is listed once, and
 * names that start with the typed text come before names that only contain it. */
export function matchSlash(agent: Agent, draft: string, extra: readonly SlashCommand[] = []): readonly SlashCommand[] | undefined {
  const typed = /^\/([\w:.-]*)$/.exec(draft);
  if (!typed) return;
  const query = typed[1].toLowerCase(), seen = new Set<string>();
  const all = [...slashCommands[agent], ...extra].filter(command => !seen.has(command.name) && seen.add(command.name));
  const at = (command: SlashCommand) => command.name.toLowerCase().indexOf(query);
  const items = [...all.filter(command => at(command) === 0), ...all.filter(command => at(command) > 0)].slice(0, MATCHES);
  return items.length ? items : undefined;
}

export const slashText = (command: SlashCommand) => `/${command.name}${command.bare ? '' : ' '}`;

/** The first character that switches the prompt box into another mode in the agent's own UI. */
export type PromptMode = 'bash' | 'memory';
export function promptMode(agent: Agent, draft: string): PromptMode | undefined {
  // Nothing here has checked what a leading ! or # means in OpenCode's or Grok Build's prompt, so it is not named as a mode.
  if (agent === 'opencode' || agent === 'grok-acp') return;
  if (draft.startsWith('!')) return 'bash';
  if (agent === 'claude' && draft.startsWith('#')) return 'memory';
}

/** The command a draft starts with when that command opens a dialog in the terminal UI. */
export function pickerCommand(agent: Agent, draft: string): SlashCommand | undefined {
  const typed = /^\/([a-z-]+)(?:\s|$)/i.exec(draft);
  return typed ? slashCommands[agent].find(command => command.picker && command.name === typed[1].toLowerCase()) : undefined;
}
