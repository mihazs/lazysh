// @vitest-environment jsdom
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {readScreenBox} from '../agentInputLift';
import type {ScreenSource} from '../AgentPickerDock';
import {fixtureAdapter} from './fixtureAdapter';
import {openNativeTerminalAdapter} from '../nativeTerminalAdapter';
import {createHeadlessCore} from './nativeCoreHeadless';
import {hostScreen,hostRead} from '../agentHerdrAnswer';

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

/** The same pane through the native adapter (the core's `ink`, which `packages/terminal-runtime/tests/read_ink.rs` pins on the Rust core), as the Agent view reads it. */
const nativePane=async(name:string):Promise<ScreenSource>=>{
  const rows=readFileSync(`src/test/agentDialogs/${name}.ansi.txt`,'utf8').replace(/\n$/,'').split('\n');
  const adapter=await openNativeTerminalAdapter(createHeadlessCore({columns:110,rows:rows.length,scrollbackLines:0}));
  await adapter.write!(new TextEncoder().encode(rows.join('\r\n')));
  return adapter;
};
it('reads the suggestion and the typed text the same on the native backend',async()=>{
  expect(readScreenBox(await nativePane('claude-2.1.326-suggestion'),'Claude Code')).toEqual({box:{kind:'empty'},suggestion:'commit this'});
  expect(readScreenBox(await nativePane('claude-2.1.326-suggestion-accepted'),'Claude Code')).toEqual({box:{kind:'text',text:'commit this'}});
});
it('reads it from a Herdr or Zellij screen when the host says where the text is faint, and as typed text when it cannot',async()=>{
  const xterm=await pane('claude-2.1.326-suggestion'),rows=xterm.readRows!(0,6);
  const ink=rows.map(row=>row.startsWith('❯')?'t ffffff ffff':'t'.repeat(row.length));
  const host=(value:unknown)=>{const screen=hostScreen(async()=>hostRead(value));return screen.readAgain().then(()=>screen);};
  expect(readScreenBox(await host({rows,ink}),'Claude Code')).toEqual({box:{kind:'empty'},suggestion:'commit this'});
  // A bare list of rows (a host that sends no styles), and an answer that is not a screen.
  expect(readScreenBox(await host(rows),'Claude Code')).toEqual({box:{kind:'text',text:'commit this'}});
  expect(hostRead({rows:'x',ink})).toEqual({rows:[],ink:[],readFailed:true});
  expect(hostRead({rows,ink:[1]})).toEqual({rows,ink:[]});
});
