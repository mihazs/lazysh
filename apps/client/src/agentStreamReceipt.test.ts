import {expect,it} from 'vitest';
import {MAX_QUEUED_PROMPTS} from './agentPromptDigests';
import {parseStreamReceipt,streamReceipt,streamSettled,type StreamIdentity} from './agentStreamReceipt';
import {tmuxChatTarget} from './test/tmuxChat';
const identity:StreamIdentity={...tmuxChatTarget,agent:'claude',path:'/owned/thread.jsonl',reference:false,serverInstance:'c'.repeat(64)};
const digest='a'.repeat(64),baseline={latest:true,prompts:[],messageIds:['frontier'],queued:[digest]};

it('requires a new exact receipt after the verified frontier in the exact source and runtime',()=>{
  const receipt=streamReceipt(identity,digest,70000,baseline)!;
  const latest={...baseline,messageIds:['frontier','new'],prompts:[{id:'new',sha256:digest}]};
  expect(streamSettled(receipt,identity,latest)).toBe(true); // Unknown dispatch can settle by exact conversation evidence.
  for(const current of [{...identity,path:'/other'},{...identity,reference:true},{...identity,paneId:'%9'},{...identity,serverInstance:'b'.repeat(64)}])
    expect(streamSettled(receipt,current,latest)).toBe(false);
  for(const wrong of [{...latest,messageIds:['new']},{...latest,messageIds:['frontier','frontier','new']},{...latest,latest:false},{...latest,messageIds:['new','frontier']},{...latest,prompts:[{id:'missing',sha256:digest}]}])
    expect(streamSettled(receipt,identity,wrong)).toBe(false);
  expect(streamSettled(receipt,identity,baseline)).toBe(false);
  expect(streamSettled(receipt,identity,{...baseline,queued:[digest,digest]})).toBe(true);
  expect(streamSettled(receipt,identity,{...baseline,messageIds:[],queued:[digest,digest]})).toBe(false);
});

it('retains an OpenCode transfer until the exact database session confirms it',()=>{
  const open:StreamIdentity={...tmuxChatTarget,agent:'opencode',path:'/owned/opencode.db',reference:false,serverInstance:'c'.repeat(64),transcriptSessionId:'ses_original'};
  const receipt=streamReceipt(open,digest,70000,baseline)!;
  const latest={...baseline,messageIds:['frontier','new'],prompts:[{id:'new',sha256:digest}]};
  expect(streamSettled(receipt,open,latest)).toBe(true);
  expect(streamSettled(receipt,{...open,transcriptSessionId:'ses_other'},latest)).toBe(false);
  const {transcriptSessionId:_,...without}=open;
  expect(parseStreamReceipt({...receipt,identity:without})).toEqual({phase:'unverified'});
});

it('requires a stable server identity across display binding generations',()=>{
  const newDisplay={...identity,generation:'32345678-1234-4234-8234-123456789abc'};
  const latest={...baseline,queued:[digest,digest]};
  expect(streamSettled(streamReceipt(identity,digest,70000,baseline),newDisplay,latest)).toBe(true);
  const unknown={...identity,serverInstance:null};
  expect(streamSettled(streamReceipt(unknown,digest,70000,baseline),{...newDisplay,serverInstance:null},latest)).toBe(false);
});

it('does not trust malformed persisted metadata or an unavailable baseline',()=>{
  const receipt=streamReceipt(identity,digest,70000,{...baseline,latest:false})!;
  expect(streamSettled(receipt,identity,{...baseline,queued:[digest,digest]})).toBe(false);
  for(const malformed of [null,{}, {...receipt,sha256:'x'}, {...receipt,frontier:'x'.repeat(4097)}, {...receipt,beforeQueued:-1},{...receipt,identity:{...identity,path:'x'.repeat(4097)}},{...receipt,extra:'unbounded'}])
    expect(parseStreamReceipt(malformed)).toEqual({phase:'unverified'});
});

it('does not treat a partially digested or possibly clipped queue as new receipt authority',()=>{
  const latest={...baseline,queued:[digest,digest]};
  const incomplete=streamReceipt(identity,digest,70000,baseline,2)!;
  expect(incomplete.beforeQueued).toBeNull();
  expect(streamSettled(incomplete,identity,latest)).toBe(false);
  const full=streamReceipt(identity,digest,70000,baseline)!;
  expect(streamSettled(full,identity,latest,3)).toBe(false);
  const atCap={...baseline,queued:Array(MAX_QUEUED_PROMPTS).fill(digest)};
  expect(streamReceipt(identity,digest,70000,atCap)?.beforeQueued).toBeNull();
  expect(streamSettled(full,identity,atCap)).toBe(false);
  expect(streamSettled(incomplete,identity,{...latest,messageIds:['frontier','new'],prompts:[{id:'new',sha256:digest}]})).toBe(true);
});

it('settles a managed stream only for the same server-boot and foreground-process fingerprint and exact source',()=>{
  const herdr={workspace:'owned',tab:'tab',pane:'pane',terminal:'terminal',runtimeGeneration:'18446744073709551615',promptRuntime:'c'.repeat(64)};
  const managed:StreamIdentity={agent:'claude',path:'/owned/managed.jsonl',reference:false,herdr};
  const receipt=streamReceipt(managed,digest,70000,baseline)!;
  const latest={...baseline,messageIds:['frontier','new'],prompts:[{id:'new',sha256:digest}]};
  expect(streamSettled(receipt,managed,latest)).toBe(true);
  for(const current of [identity,{...managed,path:'/other'},{...managed,herdr:{...herdr,promptRuntime:'d'.repeat(64)}},{...managed,herdr:{...herdr,runtimeGeneration:'2'}},{...managed,herdr:{...herdr,terminal:'changed'}}])
    expect(streamSettled(receipt,current,latest)).toBe(false);
  for(const bad of [{...herdr,promptRuntime:'unverified'},{...herdr,runtimeGeneration:'18446744073709551616'},{...herdr,pid:42}])
    expect(parseStreamReceipt({...receipt,identity:{...managed,herdr:bad}})).toEqual({phase:'unverified'});
});
