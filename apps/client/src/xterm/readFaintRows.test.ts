// @vitest-environment jsdom
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {readScreenBox} from '../agentInputLift';
import type {ScreenSource} from '../AgentPickerDock';
import {fixtureAdapter} from './fixtureAdapter';

/** A real Claude Code 2.1.326 pane (tmux `capture-pane -e`, 110 columns) replayed into the xterm.js backend, as the Agent view reads it. */
const pane=async(name:string):Promise<ScreenSource>=>{
  const rows=readFileSync(`src/test/agentDialogs/${name}.ansi.txt`,'utf8').replace(/\n$/,'').split('\n');
  return fixtureAdapter({id:name,cols:110,rows:rows.length,scrollback:0,write:rows.join('\r\n')});
};

it('reads the suggestion Claude Code draws faint in its empty input box as a suggestion, and the box as empty',async()=>{
  expect(readScreenBox(await pane('claude-2.1.326-suggestion'),'Claude Code')).toEqual({box:{kind:'empty'},suggestion:'commit this'});
});
it('reads the same words as typed text once they are no longer faint (after Tab took them into the box)',async()=>{
  expect(readScreenBox(await pane('claude-2.1.326-suggestion-accepted'),'Claude Code')).toEqual({box:{kind:'text',text:'commit this'}});
});
it('has no suggestion for an agent without a profile that draws one',async()=>{
  const screen=await pane('claude-2.1.326-suggestion');
  expect(readScreenBox(screen,'OpenCode')).toEqual({box:{kind:'unknown'}});
  expect(readScreenBox(screen,'Codex').suggestion).toBeUndefined();
});
it('cannot tell a suggestion from typed text on a backend that reads no cell styles (native, Herdr, Zellij), and offers none',async()=>{
  const screen=await pane('claude-2.1.326-suggestion');
  const withoutStyles:ScreenSource={readRows:(first,count)=>screen.readRows!(first,count),viewport:()=>screen.viewport(),subscribe:(listener,types)=>screen.subscribe(listener,types)};
  expect(readScreenBox(withoutStyles,'Claude Code')).toEqual({box:{kind:'text',text:'commit this'}});
});
