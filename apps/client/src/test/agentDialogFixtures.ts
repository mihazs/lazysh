import {readdirSync} from 'node:fs';
import type {Danger, DialogAgent} from '../agentDialogModel';

/** The registry of recorded screens: every file of `src/test/agentDialogs` with the agent and version that drew it and what the dialog model must read from it. A vendor redraw
 * changes what a reader returns, so the test that walks this list fails before a user sees a card that disappeared; a screen added without an entry fails it too (`unregistered`).
 * `version` is `unrecorded` for a screen captured before versions were part of the file name. `unknown` is a dialog no reader takes exactly (shown as the terminal draws it);
 * `none` is a screen with no dialog to show, or one a different card owns. Record new screens with `bun src/test/agentDialogDrift.ts --record DIR` or by hand, redacted. */
/** Agents whose screens are recorded but that the dialog model has no reader for yet: their entries are `none`. */
export type UnreadAgent = 'Gemini CLI';
/** The styled screens of OpenCode (`NAME.ansi.txt`) are read through a terminal that keeps cell styles; every other screen is its rows of text. */
export const isStyled = (entry: Pick<Fixture, 'file' | 'agent'>) => entry.agent === 'OpenCode' && entry.file.endsWith('.ansi');
export type Fixture = Readonly<{file: string; agent: DialogAgent | UnreadAgent; version: string} & (
  | {kind: 'choice' | 'multi'; id: string; danger: Danger; options: number; selected: number}
  | {kind: 'input'; id: string; secret: boolean}
  | {kind: 'unknown'}
  | {kind: 'none'; note: string})>;
type Where = readonly [file: string, agent: Fixture['agent'], version: string];
const choice = (...[file, agent, version, id, danger, options, selected]: [...Where, string, Danger, number, number]): Fixture => ({file, agent, version, kind: 'choice', id, danger, options, selected});
const multi = (...[file, agent, version, id, danger, options, selected]: [...Where, string, Danger, number, number]): Fixture => ({file, agent, version, kind: 'multi', id, danger, options, selected});
const input = (...[file, agent, version, id, secret]: [...Where, string, boolean]): Fixture => ({file, agent, version, kind: 'input', id, secret});
const unknown = (...[file, agent, version]: Where): Fixture => ({file, agent, version, kind: 'unknown'});
const none = (...[file, agent, version, note]: [...Where, string]): Fixture => ({file, agent, version, kind: 'none', note});

export const fixtures: readonly Fixture[] = [
  unknown('ask-single', 'Claude Code', 'unrecorded'),
  input('claude-2.1.326-add-dir', 'Claude Code', '2.1.326', 'add-directory', false),
  choice('claude-2.1.326-export', 'Claude Code', '2.1.326', 'export', 'none', 2, 0),
  choice('claude-2.1.326-firstrun-apikey', 'Claude Code', '2.1.326', 'api-key', 'caution', 2, 1),
  choice('claude-2.1.326-firstrun-bypass', 'Claude Code', '2.1.326', 'bypass-permissions', 'dangerous', 2, 0),
  choice('claude-2.1.326-firstrun-mcp-single', 'Claude Code', '2.1.326', 'mcp-approval', 'dangerous', 3, 2),
  multi('claude-2.1.326-firstrun-mcp', 'Claude Code', '2.1.326', 'mcp-approval', 'caution', 2, 0),
  choice('claude-2.1.326-firstrun-theme', 'Claude Code', '2.1.326', 'theme', 'none', 7, 0),
  choice('claude-2.1.326-firstrun-trust-hooks', 'Claude Code', '2.1.326', 'folder-trust', 'dangerous', 2, 0),
  choice('claude-2.1.326-hooks', 'Claude Code', '2.1.326', 'hooks', 'none', 2, 0),
  unknown('claude-2.1.326-memory', 'Claude Code', '2.1.326'),
  choice('claude-2.1.326-model', 'Claude Code', '2.1.326', 'model', 'none', 6, 3),
  none('claude-2.1.326-question-2-page1', 'Claude Code', '2.1.326', 'a question page: the question card reads it (#3708)'),
  none('claude-2.1.326-question-2-page2', 'Claude Code', '2.1.326', 'a question page: the question card reads it (#3708)'),
  unknown('claude-2.1.326-question-2-review', 'Claude Code', '2.1.326'),
  none('claude-2.1.326-question-3-page1', 'Claude Code', '2.1.326', 'recorded three-question page; the question card reads it (#4127)'),
  none('claude-2.1.326-question-3-page2', 'Claude Code', '2.1.326', 'recorded three-question page; the question card reads it (#4127)'),
  none('claude-2.1.326-question-3-page3', 'Claude Code', '2.1.326', 'recorded three-question page; the question card reads it (#4127)'),
  unknown('claude-2.1.326-question-3-review', 'Claude Code', '2.1.326'),
  unknown('claude-2.1.326-question-multi-page1', 'Claude Code', '2.1.326'),
  choice('claude-2.1.326-release-notes', 'Claude Code', '2.1.326', 'release-notes', 'none', 19, 0),
  choice('claude-2.1.326-resume-list', 'Claude Code', '2.1.326', 'resume', 'none', 3, 0),
  choice('claude-2.1.326-rewind', 'Claude Code', '2.1.326', 'rewind', 'none', 2, 1),
  none('claude-2.1.326-suggestion.ansi', 'Claude Code', '2.1.326', 'the composer input box with a faint suggested next prompt, as SGR escapes: read by the composer placeholder (#4120)'),
  none('claude-2.1.326-suggestion-accepted.ansi', 'Claude Code', '2.1.326', 'the composer input box after the suggestion is accepted, as SGR escapes: read by the composer placeholder (#4120)'),
  none('claude-caret-lines', 'Claude Code', 'unrecorded', 'the composer input box, no dialog'),
  none('claude-caret-mid', 'Claude Code', 'unrecorded', 'the composer input box, no dialog'),
  none('claude-input-empty', 'Claude Code', '2.1.326', 'the composer input box emptied with Ctrl+U: the bare prompt mark, no placeholder'),
  none('claude-input-history', 'Claude Code', 'unrecorded', 'the composer input box, no dialog'),
  none('claude-input-lines-editor-hint', 'Claude Code', 'unrecorded', 'the composer input box, no dialog'),
  none('claude-input-lines', 'Claude Code', 'unrecorded', 'the composer input box, no dialog'),
  none('claude-input-typed', 'Claude Code', 'unrecorded', 'the composer input box, no dialog'),
  none('claude-input-wrapped', 'Claude Code', 'unrecorded', 'the composer input box, no dialog'),
  choice('codex-0.172.0-model-scrolled', 'Codex', '0.172.0', 'model', 'none', 8, 7),
  none('codex-0.174.0-rewind-hint', 'Codex', '0.174.0', 'the idle input box after the first Esc of a rewind, read by the rewind plan (#4141)'),
  none('codex-0.174.0-rewind-reverted', 'Codex', '0.174.0', 'the chosen prompt back in the input box after a rewind, read by the rewind plan (#4141)'),
  none('codex-0.174.0-rewind-transcript-short', 'Codex', '0.174.0', 'the transcript of a short conversation, with blank rows above its footer: read by the rewind plan (#4141)'),
  none('codex-0.174.0-rewind-transcript', 'Codex', '0.174.0', 'the transcript a second Esc opens, from which a rewind picks a prompt: read by the rewind plan (#4141)'),
  input('codex-0.174.0-signin-apikey', 'Codex', '0.174.0', 'input', true),
  choice('codex-0.174.0-signin-other', 'Codex', '0.174.0', 'sign-in', 'none', 4, 0),
  unknown('codex-0.174.0-signin-url', 'Codex', '0.174.0'),
  choice('codex-0.174.0-signin', 'Codex', '0.174.0', 'sign-in', 'none', 3, 0),
  none('codex-0.174.0-subagents-viewing', 'Codex', '0.174.0', 'the prompt of a sub-agent view, no dialog'),
  choice('codex-0.174.0-subagents', 'Codex', '0.174.0', 'list', 'none', 3, 0),
  choice('codex-0.174.0-skills', 'Codex', '0.174.0', 'skills', 'none', 2, 0),
  none('codex-0.174.0-status', 'Codex', '0.174.0', 'tabbed read-only pane with no footer a reader knows'),
  choice('codex-0.174.0-theme', 'Codex', '0.174.0', 'theme', 'none', 8, 7),
  choice('codex-0.174.0-trust', 'Codex', '0.174.0', 'folder-trust', 'caution', 2, 0),
  choice('codex-0.174.0-update-narrow', 'Codex', '0.174.0', 'update', 'caution', 3, 0),
  choice('codex-0.174.0-update', 'Codex', '0.174.0', 'update', 'caution', 3, 0),
  choice('codex-approval', 'Codex', 'unrecorded', 'approval', 'caution', 3, 0),
  none('codex-caret-wrapped', 'Codex', 'unrecorded', 'the composer input box, no dialog'),
  choice('codex-effort', 'Codex', 'unrecorded', 'model', 'none', 5, 1),
  none('codex-idle', 'Codex', 'unrecorded', 'the idle prompt'),
  none('codex-input-empty', 'Codex', 'unrecorded', 'the composer input box, no dialog'),
  none('codex-input-lines', 'Codex', 'unrecorded', 'the composer input box, no dialog'),
  none('codex-input-ruleless-empty', 'Codex', '0.174.0', 'the composer input box a Codex 0.174.0 draws without rules (no color), no dialog'),
  none('codex-input-ruleless-empty-h40', 'Codex', '0.174.0', 'the composer input box a Codex 0.174.0 draws without rules (no color), no dialog'),
  none('codex-input-ruleless-lines', 'Codex', '0.174.0', 'the composer input box a Codex 0.174.0 draws without rules (no color), no dialog'),
  none('codex-input-ruleless-typed', 'Codex', '0.174.0', 'the composer input box a Codex 0.174.0 draws without rules (no color), no dialog'),
  none('codex-input-ruleless-wrapped', 'Codex', '0.174.0', 'the composer input box a Codex 0.174.0 draws without rules (no color), no dialog'),
  none('codex-input-typed', 'Codex', 'unrecorded', 'the composer input box, no dialog'),
  none('codex-input-wrapped', 'Codex', 'unrecorded', 'the composer input box, no dialog'),
  choice('codex-model', 'Codex', 'unrecorded', 'model', 'none', 8, 2),
  choice('codex-permissions', 'Codex', 'unrecorded', 'permissions', 'dangerous', 4, 3),
  choice('codex-question-last', 'Codex', 'unrecorded', 'list', 'none', 3, 0),
  choice('codex-question-multi', 'Codex', 'unrecorded', 'list', 'none', 3, 0),
  choice('codex-question-narrow', 'Codex', 'unrecorded', 'list', 'none', 3, 0),
  unknown('codex-question-notes', 'Codex', 'unrecorded'),
  choice('codex-question', 'Codex', 'unrecorded', 'list', 'none', 3, 0),
  choice('codex-ratelimit', 'Codex', 'unrecorded', 'list', 'none', 3, 0),
  unknown('codex-resume', 'Codex', 'unrecorded'),
  choice('codex-review', 'Codex', 'unrecorded', 'review', 'none', 4, 0),
  unknown('config', 'Claude Code', 'unrecorded'),
  none('gemini-0.72.0-busy', 'Gemini CLI', '0.72.0', 'the busy screen, no dialog'),
  none('gemini-0.72.0-draft', 'Gemini CLI', '0.72.0', 'the composer input box, no dialog'),
  none('gemini-0.72.0-idle', 'Gemini CLI', '0.72.0', 'the idle prompt'),
  none('gemini-0.72.0-model-manual', 'Gemini CLI', '0.72.0', 'Gemini CLI: no reader yet, its model picker is not read by the dialog model (#4119)'),
  none('gemini-0.72.0-model', 'Gemini CLI', '0.72.0', 'Gemini CLI: no reader yet, its model picker is not read by the dialog model (#4119)'),
  unknown('hooks', 'Claude Code', 'unrecorded'),
  none('idle', 'Claude Code', 'unrecorded', 'the idle prompt'),
  unknown('login', 'Claude Code', 'unrecorded'),
  none('model-closed', 'Claude Code', 'unrecorded', 'the idle prompt after /model closed'),
  choice('model', 'Claude Code', 'unrecorded', 'model', 'none', 5, 4),
  none('opencode-caret-lines-h', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box with the cursor on its caret, no dialog, read by the input box mirror (#4105)'),
  none('opencode-caret-lines-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box with the cursor on its caret, no dialog, read by the input box mirror (#4105)'),
  none('opencode-caret-typed-h', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box with the cursor on its caret, no dialog, read by the input box mirror (#4105)'),
  none('opencode-caret-typed-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box with the cursor on its caret, no dialog, read by the input box mirror (#4105)'),
  none('opencode-caret-wrapped-h', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box with the cursor on its caret, no dialog, read by the input box mirror (#4105)'),
  none('opencode-caret-wrapped-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box with the cursor on its caret, no dialog, read by the input box mirror (#4105)'),
  // OpenCode marks the highlighted row by colour only: its `.ansi` screens (tmux `capture-pane -e`) are read with their styles, the plain ones without, which is `unknown`.
  unknown('opencode-2.3.2-models', 'OpenCode', '2.3.2'),
  unknown('opencode-2.3.2-update', 'OpenCode', '2.3.2'),
  choice('opencode-2.3.2-agents.ansi', 'OpenCode', '2.3.2', 'agent', 'none', 2, 0),
  choice('opencode-2.3.2-connect-moved.ansi', 'OpenCode', '2.3.2', 'connect', 'none', 11, 2),
  choice('opencode-2.3.2-connect.ansi', 'OpenCode', '2.3.2', 'connect', 'none', 11, 0),
  none('opencode-2.3.2-idle.ansi', 'OpenCode', '2.3.2', 'the start screen, no modal'),
  choice('opencode-2.3.2-help.ansi', 'OpenCode', '2.3.2', 'help', 'none', 1, 0),
  unknown('opencode-2.3.2-mcps.ansi', 'OpenCode', '2.3.2'),
  choice('opencode-2.3.2-mcps-servers-moved.ansi', 'OpenCode', '2.3.2', 'mcp', 'none', 2, 1),
  choice('opencode-2.3.2-mcps-servers.ansi', 'OpenCode', '2.3.2', 'mcp', 'none', 2, 0),
  choice('opencode-2.3.2-models-moved.ansi', 'OpenCode', '2.3.2', 'model', 'none', 13, 3),
  choice('opencode-2.3.2-models.ansi', 'OpenCode', '2.3.2', 'model', 'none', 13, 0),
  choice('opencode-2.3.2-sessions-moved.ansi', 'OpenCode', '2.3.2', 'sessions', 'none', 2, 1),
  choice('opencode-2.3.2-sessions.ansi', 'OpenCode', '2.3.2', 'sessions', 'none', 2, 0),
  choice('opencode-2.3.2-themes-moved.ansi', 'OpenCode', '2.3.2', 'theme', 'none', 14, 7),
  choice('opencode-2.3.2-themes.ansi', 'OpenCode', '2.3.2', 'theme', 'none', 14, 7),
  choice('opencode-2.3.2-update-skip.ansi', 'OpenCode', '2.3.2', 'update', 'caution', 2, 0),
  choice('opencode-2.3.2-update.ansi', 'OpenCode', '2.3.2', 'update', 'caution', 2, 1),
  none('opencode-input-empty-h', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-empty-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-lines-h', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-lines-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-paste', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-slash-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-typed-h', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-typed-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-wrapped-h', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  none('opencode-input-wrapped-s', 'OpenCode', 'unrecorded', 'OpenCode: the composer input box, no dialog, read by the input box mirror (#4122)'),
  unknown('permission', 'Claude Code', 'unrecorded'),
  unknown('permissions-tabs', 'Claude Code', 'unrecorded'),
  choice('plan', 'Claude Code', 'unrecorded', 'list', 'none', 3, 0),
  choice('resume', 'Claude Code', 'unrecorded', 'resume', 'none', 6, 0),
  unknown('rewind-confirm', 'Claude Code', 'unrecorded'),
  choice('rewind-list', 'Claude Code', 'unrecorded', 'rewind', 'none', 2, 1),
  choice('theme', 'Claude Code', 'unrecorded', 'theme', 'none', 8, 1),
  choice('trust', 'Claude Code', 'unrecorded', 'folder-trust', 'caution', 2, 0),
];

/** The files of the corpus that no entry names, and the entries whose file is missing: both mean the registry and the recorded screens no longer agree. */
export const unregistered = (files: readonly string[], registry: readonly Fixture[] = fixtures) => files.filter(file => !registry.some(entry => `${entry.file}.txt` === file));
export const missing = (files: readonly string[], registry: readonly Fixture[] = fixtures) => registry.filter(entry => !files.includes(`${entry.file}.txt`)).map(entry => entry.file);
export const corpus = () => readdirSync('src/test/agentDialogs').filter(file => file.endsWith('.txt')).sort();
