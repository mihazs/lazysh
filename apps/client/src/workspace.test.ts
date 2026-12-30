// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { readWorkspace, saveWorkspace } from "./workspace";
afterEach(() => localStorage.clear());
it("persists only host and durable multiplexer identity, excluding credentials and output", () => {
  const input = {
    hostId: "a",
    attached: { kind: "tmux" as const, name: "agent workspace" },
    password: "SECRET",
    output: "PRIVATE",
  };
  saveWorkspace([input]);
  expect(readWorkspace()).toEqual([
    { hostId: "a", attached: { kind: "tmux", name: "agent workspace" } },
  ]);
  expect(localStorage.getItem("lazysh.workspace.v1")).not.toMatch(
    /SECRET|PRIVATE/,
  );
});
it("rejects corrupt or unbounded workspace state", () => {
  for (const value of [
    "broken",
    "{}",
    JSON.stringify(Array(21).fill({ hostId: "a" })),
  ]) {
    localStorage.setItem("lazysh.workspace.v1", value);
    expect(readWorkspace()).toEqual([]);
  }
  localStorage.setItem(
    "lazysh.workspace.v1",
    JSON.stringify([
      { hostId: "a", attached: { kind: "shell-command", name: "bad" } },
    ]),
  );
  expect(readWorkspace()).toEqual([]);
});

it('persists the exact native restoration name, omitting unrestorable terminals without a substitute', () => {
  saveWorkspace([
    {hostId:'plain'},
    {hostId:'exact',attached:{kind:'tmux' as const,name:'safe label',restoreName:'actual\u00a0name'}},
    {hostId:'unsupported',attached:{kind:'tmux' as const,name:'old or sanitized label',restoreName:null}},
  ]);
  expect(readWorkspace()).toEqual([{hostId:'plain'},{hostId:'exact',attached:{kind:'tmux',name:'actual\u00a0name'}}]);
  expect(localStorage.getItem('lazysh.workspace.v1')).not.toMatch(/safe label|old or sanitized|unsupported|restoreName/);
});

it('rejects tmux restoration names with controls or more than 200 UTF8 bytes before saving or reading', () => {
  for (const name of ['é'.repeat(101),'line\nbreak','control\u0085name']) {
    saveWorkspace([{hostId:'invalid',attached:{kind:'tmux',name}},
      {hostId:'invalid-exact',attached:{kind:'tmux',name:'safe label',restoreName:name}}]);
    expect(localStorage.getItem('lazysh.workspace.v1')).toBe('[]');
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'invalid',attached:{kind:'tmux',name}}]));
    expect(readWorkspace()).toEqual([]);
  }
  saveWorkspace([{hostId:'valid',attached:{kind:'tmux',name:'é'.repeat(100)}}]);
  expect(readWorkspace()).toHaveLength(1);
});

it('restores a Rex terminal by its exact block id only', () => {
  const rex=(name:string)=>({hostId:'a',attached:{kind:'rex' as const,name}});
  const block='block:00000000-0000-7000-8000-000000000002';
  saveWorkspace([rex(block),rex('shell')]);
  expect(readWorkspace()).toEqual([rex(block)]);
});

it('restores an rmux terminal on its labelled server and refuses an unsafe label', () => {
  saveWorkspace([
    {hostId:'a',attached:{kind:'rmux',name:'agent workspace',tmuxServer:'lab 世界'}},
    {hostId:'b',attached:{kind:'rmux',name:'agent workspace',tmuxServer:'a/b'}},
    {hostId:'c',attached:{kind:'zellij',name:'agent workspace',tmuxServer:'lab'}},
  ]);
  expect(readWorkspace()).toEqual([{hostId:'a',attached:{kind:'rmux',name:'agent workspace',tmuxServer:'lab 世界'}}]);
  localStorage.setItem('lazysh.workspace.v1',JSON.stringify([
    {hostId:'a',attached:{kind:'rmux',name:'line\nbreak'}},
    {hostId:'b',attached:{kind:'rmux',name:'ok',tmuxServer:'..'}},
  ]));
  expect(readWorkspace()).toEqual([]);
});

it("restores bounded Mosh options without storing transport secrets", () => {
  const mosh = {
    serverPath: "/opt/mosh-server",
    portMin: 60000,
    portMax: 60010,
    key: "PRIVATE",
  };
  saveWorkspace([{ hostId: "a", mosh }]);
  expect(readWorkspace()).toEqual([
    {
      hostId: "a",
      mosh: { serverPath: "/opt/mosh-server", portMin: 60000, portMax: 60010 },
    },
  ]);
  expect(localStorage.getItem("lazysh.workspace.v1")).not.toContain("PRIVATE");
  for (const bad of [
    { ...mosh, portMax: 65536 },
    { ...mosh, portMin: 1 },
    { ...mosh, serverPath: "bad\ncommand" },
  ]) {
    localStorage.setItem(
      "lazysh.workspace.v1",
      JSON.stringify([{ hostId: "a", mosh: bad }]),
    );
    expect(readWorkspace()).toEqual([]);
  }
});

it('preserves ET bootstrap options but rejects conflicting transport intentions',()=>{
  const et={serverPath:'/opt/etterminal',port:2022,key:'PRIVATE'};
  saveWorkspace([{hostId:'a',et}]);
  expect(readWorkspace()).toEqual([{hostId:'a',et:{serverPath:'/opt/etterminal',port:2022}}]);
  expect(localStorage.getItem('lazysh.workspace.v1')).not.toContain('PRIVATE');
  for(const item of [{hostId:'a',et:{...et,port:0}},{hostId:'a',et,mosh:{serverPath:'mosh-server',portMin:60000,portMax:60000}}]){
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([item]));expect(readWorkspace()).toEqual([]);
  }
});

it.each(['tmux','herdr','zellij'] as const)('retains an exact Mosh %s attachment without transport secrets or input authority',kind=>{
  const mosh={serverPath:'mosh-server',portMin:60000,portMax:61000,key:'PRIVATE'};
  const attached={kind,name:'label',restoreName:'named-work',...(kind==='tmux'?{tmuxServer:'agents'}:{}),ticket:'PRIVATE'};
  saveWorkspace([{hostId:'composed',mosh,attached}]);
  expect(readWorkspace()).toEqual([{hostId:'composed',mosh:{serverPath:'mosh-server',portMin:60000,portMax:61000},
    attached:{kind,name:'named-work',...(kind==='tmux'?{tmuxServer:'agents'}:{})}}]);
  expect(localStorage.getItem('lazysh.workspace.v1')).not.toMatch(/PRIVATE|restoreName|ticket/);
});

it('retains Auto options instead of its last selected transport and excludes credentials',()=>{
  const mosh={serverPath:'mosh-server',portMin:60000,portMax:61000,key:'PRIVATE'};
  const et={serverPath:'etterminal',port:2022,password:'PRIVATE'};
  saveWorkspace([{hostId:'a',auto:{mosh,et},mosh}]);
  expect(readWorkspace()).toEqual([{hostId:'a',auto:{mosh:{serverPath:'mosh-server',portMin:60000,portMax:61000},et:{serverPath:'etterminal',port:2022}}}]);
  expect(localStorage.getItem('lazysh.workspace.v1')).not.toContain('PRIVATE');
  for(const bad of [
    {hostId:'a',auto:{mosh,et},et},
    {hostId:'a',auto:{mosh:{...mosh,portMax:65536},et}},
    {hostId:'a',auto:{mosh,et:{...et,serverPath:'bad\npath'}}},
  ]) {
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([bad]));
    expect(readWorkspace()).toEqual([]);
  }
});

it('persists local intent without inventing an SSH host or retaining output',()=>{
  saveWorkspace([{local:true,hostId:'',password:'SECRET',output:'PRIVATE'} as never]);
  expect(readWorkspace()).toEqual([{local:true}]);
  expect(localStorage.getItem('lazysh.workspace.v1')).toBe('[{"local":true}]');
  for(const item of [{local:true,hostId:'fake-local'},{local:true,et:{serverPath:'etterminal',port:2022}},{local:'true'}]) {
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([item]));expect(readWorkspace()).toEqual([]);
  }
});
it('keeps the multiplexer a WSL terminal attached together with its target',()=>{
  saveWorkspace([{local:true,target:'wsl:Ubuntu',attached:{kind:'tmux',name:'work'}}] as never);
  expect(readWorkspace()).toEqual([{local:true,target:'wsl:Ubuntu',attached:{kind:'tmux',name:'work'}}]);
});
it('saves the multiplexer a local terminal attached, and refuses an attachment in another target or with a bad name',()=>{
  saveWorkspace([{local:true,attached:{kind:'tmux',name:'work',restoreName:'work',tmuxServer:'agents'}},{local:true,target:'pwsh',attached:{kind:'zellij',name:'dev'}}] as never);
  expect(readWorkspace()).toEqual([{local:true,attached:{kind:'tmux',name:'work',tmuxServer:'agents'}},{local:true,target:'pwsh'}]);
  for(const item of [{local:true,target:'pwsh',attached:{kind:'tmux',name:'work'}},{local:true,attached:{kind:'tmux',name:'bad\u0000name'}},{local:true,attached:{kind:'screen',name:'x'}},{local:true,attached:{kind:'zellij',name:'x',tmuxServer:'s'}}]) {
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([item]));expect(readWorkspace()).toEqual([]);
  }
});
it('saves the local target of a session, never the default one or anything that is not a target id',()=>{
  saveWorkspace([{local:true,target:'wsl:Ubuntu-22.04'},{local:true,target:'default'},{local:true,target:'pwsh'},{local:true,target:'..\\x'}] as never);
  expect(readWorkspace()).toEqual([{local:true,target:'wsl:Ubuntu-22.04'},{local:true},{local:true,target:'pwsh'},{local:true}]);
  for(const target of ['default','C:\\Windows\\System32\\cmd.exe','wsl:-d','wsl:a b','wsl:',7,null]) {
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{local:true,target}]));expect(readWorkspace()).toEqual([]);
  }
});
it('preserves named server identity with the exact restored session and rejects dropped or invalid contexts',()=>{
  const attached={kind:'tmux' as const,name:'label',restoreName:'actual',tmuxServer:"世界 '$(touch NO);"};
  saveWorkspace([{hostId:'host',attached}]);
  expect(readWorkspace()).toEqual([{hostId:'host',attached:{kind:'tmux',name:'actual',tmuxServer:attached.tmuxServer}}]);
  for(const item of [
    {...attached,tmuxServer:'/tmp/socket'}, {...attached,tmuxServer:'.'},
    {...attached,tmuxServer:'世'.repeat(22)}, {...attached,kind:'herdr' as const},
  ]) {
    saveWorkspace([{hostId:'host',attached:item}]);expect(readWorkspace()).toEqual([]);
    localStorage.setItem('lazysh.workspace.v1',JSON.stringify([{hostId:'host',attached:item}]));expect(readWorkspace()).toEqual([]);
  }
});
