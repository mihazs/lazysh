import {describe, expect, it} from 'vitest';
import {liftInputBox} from './agentInputLift';
import {dialogScreen} from './test/agentDialogScreens';

/** Screens captured from Claude Code 2.1.326 and Codex 0.174.0 in a real 100-column tmux pane. */
const claude = (name: string) => liftInputBox('Claude Code', dialogScreen(name));
const codex = (name: string) => liftInputBox('Codex', dialogScreen(name));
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
  it('lifts nothing while a dialog is open or when the box is not on the screen', () => {
    for (const name of ['trust', 'model', 'permission', 'rewind-list']) expect(claude(name)).toEqual({kind: 'unknown'});
    for (const name of ['codex-model', 'codex-approval', 'codex-question']) expect(codex(name)).toEqual({kind: 'unknown'});
    expect(codex('codex-idle')).toEqual({kind: 'unknown'});
    expect(liftInputBox('Claude Code', [])).toEqual({kind: 'unknown'});
  });
  it('does not guess for an agent without a captured box, or for a wrapped box of wide characters', () => {
    expect(liftInputBox('OpenCode', dialogScreen('claude-input-typed'))).toEqual({kind: 'unknown'});
    const wide = dialogScreen('claude-input-wrapped').map(row => row.replace('typed', '日本語'));
    expect(liftInputBox('Claude Code', wide)).toEqual({kind: 'unknown'});
  });
});
