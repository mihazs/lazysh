import {describe, expect, it} from 'vitest';
import {liftInputBox} from './agentInputLift';
import {dialogScreen} from './test/agentDialogScreens';

/** Screens captured from Claude Code 2.1.326, Codex 0.174.0 and OpenCode 2.3.2 in a real 100-column tmux pane (`-s`: a session, `-h`: the start screen). */
const claude = (name: string) => liftInputBox('Claude Code', dialogScreen(name));
const codex = (name: string) => liftInputBox('Codex', dialogScreen(name));
const opencode = (name: string) => liftInputBox('OpenCode', dialogScreen(`opencode-input-${name}`));
const wrapped = 'and now a much longer line of typed text that will certainly wrap around the pane width of one hundred columns wide okay';

describe('liftInputBox on recorded screens', () => {
  it('reads the text typed in the Claude Code and Codex boxes', () => {
    expect(claude('claude-input-typed')).toEqual({kind: 'text', text: 'hello wor'});
    expect(codex('codex-input-typed')).toEqual({kind: 'text', text: 'hello wor'});
  });
  it('joins a row the box wrapped with one space, and keeps a typed new line', () => {
    expect(claude('claude-input-wrapped')).toEqual({kind: 'text', text: wrapped});
    expect(codex('codex-input-wrapped')).toEqual({kind: 'text', text: `hello wor ${wrapped}`});
    expect(claude('claude-input-lines')).toEqual({kind: 'text', text: 'line one\nline two'});
    expect(codex('codex-input-lines')).toEqual({kind: 'text', text: `hello wor ${wrapped}\nline two`});
  });
  it('reads a box that shows the editor hint on its status row, and a recalled history entry', () => {
    expect(claude('claude-input-lines-editor-hint')).toEqual({kind: 'text', text: 'line one\nline two\nline threeor'});
    expect(claude('claude-input-history')).toEqual({kind: 'text', text: 'second old prompt that is long enough', history: true});
  });
  it('reads the caret from the terminal cursor, which Claude Code and Codex park on it (cursor cells measured with tmux)', () => {
    const at = (agent: string, name: string, x: number, y: number) => liftInputBox(agent, dialogScreen(name), {x, y});
    // `hello |wor`, then `line one` / `line t|wo` (and the same screen with the cursor moved to `line| three`), then a wrapped box with the caret at its start.
    expect(at('Claude Code', 'claude-caret-mid', 8, 5)).toEqual({kind: 'text', text: 'hello wor', caret: 6});
    expect(at('Claude Code', 'claude-caret-lines', 8, 5)).toEqual({kind: 'text', text: 'line one\nline two\nline three', caret: 15});
    expect(at('Claude Code', 'claude-caret-lines', 6, 6)).toEqual({kind: 'text', text: 'line one\nline two\nline three', caret: 22});
    expect(at('Codex', 'codex-caret-wrapped', 2, 5)).toEqual({kind: 'text', text: `hello wor and now a much longer line of typed text that will certainly wrap around the pane width of one hundred columns wide okay`, caret: 0});
  });
  it('gives no caret for a cursor outside the box or past its text, and none without a cursor', () => {
    const lift = (cursor?: {x: number; y: number}) => liftInputBox('Claude Code', dialogScreen('claude-caret-mid'), cursor);
    expect(lift()).toEqual({kind: 'text', text: 'hello wor'});
    expect(lift({x: 8, y: 0})).toEqual({kind: 'text', text: 'hello wor'});
    expect(lift({x: 1, y: 5})).toEqual({kind: 'text', text: 'hello wor'});
    expect(lift({x: 40, y: 5})).toEqual({kind: 'text', text: 'hello wor', caret: 9});
  });
  it('reads a placeholder, which is not typed text, as an empty box', () => {
    expect(claude('idle')).toEqual({kind: 'empty'});
    expect(codex('codex-input-empty')).toEqual({kind: 'empty'});
  });
  it('reads the bare prompt mark of Claude Code 2.1.326, a box emptied with Ctrl+U, as an empty box', () => {
    expect(claude('claude-input-empty')).toEqual({kind: 'empty'});
  });
  it('lifts nothing while a dialog is open or when the box is not on the screen', () => {
    for (const name of ['trust', 'model', 'permission', 'rewind-list', 'plan']) expect(claude(name)).toEqual({kind: 'unknown'});
    for (const name of ['codex-model', 'codex-approval', 'codex-question']) expect(codex(name)).toEqual({kind: 'unknown'});
    expect(codex('codex-idle')).toEqual({kind: 'unknown'});
    expect(liftInputBox('Claude Code', [])).toEqual({kind: 'unknown'});
  });
  it('reads the OpenCode box on a session and on the start screen', () => {
    for (const layout of ['s', 'h']) {
      expect(opencode(`typed-${layout}`)).toEqual({kind: 'text', text: 'hello wor'});
      expect(opencode(`lines-${layout}`)).toEqual({kind: 'text', text: layout === 's' ? 'hello wor\nline two' : 'alpha\nbeta'});
      expect(opencode(`empty-${layout}`)).toEqual({kind: 'empty'});
    }
    expect(opencode('wrapped-s')).toEqual({kind: 'text', text: 'a long line of text that is sure to wrap around the width of the one hundred column pane because it keeps going on'});
    expect(opencode('wrapped-h')).toEqual({kind: 'text', text: 'a long line of text that is sure to wrap around the width of the narrower home box because it keeps going on and on'});
  });
  it('does not read the OpenCode slash list as text, and reads nothing for a pasted-text token or a screen without a box', () => {
    expect(opencode('slash-s')).toEqual({kind: 'text', text: '/mo'});
    expect(opencode('paste')).toEqual({kind: 'unknown'});
    expect(liftInputBox('OpenCode', dialogScreen('claude-input-typed'))).toEqual({kind: 'unknown'});
    expect(liftInputBox('OpenCode', [])).toEqual({kind: 'unknown'});
    // A permission prompt draws buttons where the agent and model row is.
    expect(liftInputBox('OpenCode', dialogScreen('opencode-input-typed-s').map(row => row.replace('Build · Big Pickle OpenCode', 'Allow once   Allow always   Reject')))).toEqual({kind: 'unknown'});
  });
  it('does not guess for an agent without a captured box, or for a wrapped box of wide characters', () => {
    expect(liftInputBox('Gemini CLI', dialogScreen('opencode-input-typed-s'))).toEqual({kind: 'unknown'});
    const wide = dialogScreen('claude-input-wrapped').map(row => row.replace('typed', '日本語'));
    expect(liftInputBox('Claude Code', wide)).toEqual({kind: 'unknown'});
  });
});
