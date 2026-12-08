import {expect,it} from 'vitest';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {SshFixture} from '../../../tests/support/sshFixture';
import {NativeGui} from './fixture';
import {openOwnedSsh,ownedSshGui} from './sshUi';

const fixture=ownedSshGui();
const provider = `#!/bin/sh
set -eu
test "$1" = acp
IFS= read -r init
case "$init" in *'"elicitation":{"form":{}}'*) ;; *) exit 2 ;; esac
printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
IFS= read -r new
printf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"owned-session"}}'
IFS= read -r prompt
case "$prompt" in *'Choose a fixture answer'*) ;; *) exit 3 ;; esac
printf '%s\\n' '{"jsonrpc":"2.0","id":"q1","method":"elicitation/create","params":{"sessionId":"owned-session","mode":"form","message":"Choose the owned answer","requestedSchema":{"type":"object","properties":{"choice":{"type":"string","enum":["a","b"]}},"required":["choice"]}}}'
IFS= read -r answer
case "$answer" in *'"id":"q1"'*'"action":"accept"'*'"choice":"b"'*) ;; *) exit 4 ;; esac
printf '%s\\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Owned form accepted"}}}}'
printf '%s\\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
`;

async function openFixture(program:string) {
  const companion=process.env.LAZYSH_TEST_AGENT_BIN;
  if(!companion?.startsWith('/'))throw new Error('An owned companion is required');
  const ssh=fixture.ssh=await SshFixture.start(undefined,{privateTtyGroup:true,tmuxBinary:'/usr/bin/tmux',agentBinary:companion});
  await writeFile(join(ssh.directory,'bin','agy'),program,{mode:0o700,flag:'wx'});
  const gui=fixture.gui=await NativeGui.startWithAcpFixture();
  const name='owned-antigravity';
  const {browser}=await openOwnedSsh(gui,ssh,'ssh',ssh.port,{kind:'tmux',name});
  gui.stage='Antigravity lifecycle report';
  const report=JSON.stringify({hookEventName:'PreInvocation',conversationId:'owned-hook-conversation',cwd:ssh.directory});
  await ssh.tmuxServer(['send-keys','-t',name,'-l',`printf '%s\\n' '${report}' | lazysh-agent ingest --agent antigravity`]).finish('stage owned report',5000);
  await ssh.tmuxServer(['send-keys','-t',name,'Enter']).finish('publish owned report',5000);
  await (await browser.$('[role="group"][aria-label="Session view"] button[aria-label="Agent"]')).click();
  const start=await browser.$('button=Start Antigravity conversation');
  await start.waitForDisplayed({timeout:25_000});
  await start.click();
  const chat=await browser.$('section[aria-label="Antigravity conversation"]');
  const draft=await chat.$('textarea');
  await draft.waitForEnabled({timeout:25_000});
  return {browser,chat,draft,gui};
}

it.skipIf(process.env.LAZYSH_TEST_ACP_NATIVE_UI !== '1')('answers an owned Antigravity form through the native app and SSH companion',async()=>{
  const {browser,chat,draft,gui}=await openFixture(provider);
  gui.stage='native Antigravity prompt';
  await draft.setValue('Choose a fixture answer');
  await (await chat.$('button=Send')).click();
  gui.stage='native Antigravity question';
  const form=await chat.$('[aria-label="Antigravity requests information"]');
  await form.waitForDisplayed({timeout:20_000});
  const choice=await form.$('select[aria-label="choice *"]');
  await choice.selectByVisibleText('b');
  await (await form.$('button=Review answers')).click();
  expect(await (await form.$('pre')).getText()).toContain('"choice": "b"');
  await (await form.$('button=Send answers')).click();
  gui.stage='native Antigravity answer acknowledged';
  await browser.waitUntil(async()=> (await chat.getText()).includes('Owned form accepted'),{timeout:20_000});
  await form.waitForDisplayed({reverse:true,timeout:20_000});
},180_000);

const replayProvider = `#!/bin/sh
set -eu
test "$1" = acp
IFS= read -r init
case "$init" in *'"elicitation"'*) exit 2 ;; esac
printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}'
IFS= read -r session
case "$session" in
  *'"method":"session/new"'*)
    printf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"owned-session"}}'
    IFS= read -r end
    ;;
  *'"method":"session/load"'*'"sessionId":"owned-session"'*)
    printf '%s\\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"Owned replay question"}}}}'
    printf '%s\\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Owned replay answer"}}}}'
    printf '%s\\n' '{"jsonrpc":"2.0","id":2,"result":{}}'
    IFS= read -r prompt
    case "$prompt" in *'"method":"session/prompt"'*'"sessionId":"owned-session"'*) ;; *) exit 3 ;; esac
    printf '%s\\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"owned-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Owned follow-up accepted"}}}}'
    printf '%s\\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
    IFS= read -r end
    ;;
  *) exit 4 ;;
esac
`;

it.skipIf(process.env.LAZYSH_TEST_ACP_NATIVE_REPLAY !== '1')('reloads bound Antigravity history through the native app and SSH companion',async()=>{
  const {browser,gui}=await openFixture(replayProvider);
  gui.stage='restore closed ACP conversation';
  const switcher=await browser.$('[role="group"][aria-label="Session view"]');
  await (await switcher.$('button[aria-label="Terminal"]')).click();
  await (await switcher.$('button[aria-label="Agent"]')).click();
  const chat=await browser.$('section[aria-label="Antigravity conversation"]');
  const restore=await chat.$('button=Restore previous Antigravity conversation');
  await restore.waitForDisplayed({timeout:20_000});
  await restore.click();
  await browser.waitUntil(async()=> (await chat.getText()).includes('Conversation history reloaded.'),{timeout:20_000});
  const history=await chat.getText();
  expect(history).toMatch(/Owned replay question[\s\S]*Owned replay answer/);
  expect(history.match(/Owned replay answer/g)).toHaveLength(1);
  gui.stage='prompt after bound ACP history reload';
  await (await chat.$('textarea')).setValue('Continue after reload');
  await (await chat.$('button=Send')).click();
  await browser.waitUntil(async()=> (await chat.getText()).includes('Owned follow-up accepted'),{timeout:20_000});
},180_000);
