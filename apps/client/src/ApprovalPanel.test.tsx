// @vitest-environment jsdom
import { cleanupNativeMocks } from "./test/nativeCoreMock";
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import ApprovalPanel, { parseApprovals } from "./ApprovalPanel";
vi.mock("@tauri-apps/api/core", async original => (await import("./test/nativeCoreMock")).mockNativeCore(original));
afterEach(cleanupNativeMocks);

const request = {
  id: "b714333f-82b1-4ee0-a383-6fd6dc1eca01",
  expectedHash: "a".repeat(64),
  agent: "claude",
  sessionId: "agent-session",
  project: "/work",
  paneId: "%7",
  toolName: "Bash",
  toolInput: { command: "git status" },
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 300000).toISOString(),
};
it("binds an explicit decision to the exact pending request without terminal input", async () => {
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "agent_approvals"
      ? { schemaVersion: 1, requests: [request] }
      : { schemaVersion: 1, accepted: true },
  );
  render(<ApprovalPanel sessionId="ssh1" />);
  const allow = await screen.findByRole("button", {
    name: "Allow this request",
  });
  expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
    "agent_approvals",
  ]);
  fireEvent.click(allow);
  await screen.findByText(
    "Only requests from a waiting lazysh approval hook can be answered here.",
  );
  expect(invoke).toHaveBeenLastCalledWith("resolve_agent_approval", {
    sessionId: "ssh1",
    id: request.id,
    expectedHash: request.expectedHash,
    agentSessionId: "agent-session",
    paneId: "%7",
    decision: "allow",
  }, { headers: { "X-Lazysh-Access": expect.any(String) } });
});
it("keeps rejected/stale decisions visible as an error instead of pretending success", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "agent_approvals")
      return { schemaVersion: 1, requests: [request] };
    throw { message: "Request is no longer pending" };
  });
  render(<ApprovalPanel sessionId="ssh1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Deny request" }));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Request is no longer pending",
  );
  expect(
    screen.getByRole("button", { name: "Allow this request" }),
  ).toBeTruthy();
});
it("rejects malformed request hashes, ambiguous panes and unbounded payloads", () => {
  expect(parseApprovals({ schemaVersion: 1, requests: [request] })).toEqual([
    { ...request, options: [], canMessage: false },
  ]);
  for (const row of [
    { ...request, expectedHash: "a" },
    { ...request, paneId: "%7;command" },
    { ...request, paneId: "zellij:work" },
    { ...request, paneId: "herdr:work:w3V:p1;command" },
    { ...request, toolInput: "x".repeat(32769) },
  ])
    expect(() =>
      parseApprovals({ schemaVersion: 1, requests: [row] }),
    ).toThrow();
});
it('accepts a complete tmux instance binding and rejects incomplete or invalid bindings',()=>{
  const bound={...request,paneServer:'tmux:work',paneServerInstance:'b'.repeat(64)};
  expect(parseApprovals({schemaVersion:1,requests:[bound]})[0]).toMatchObject(bound);
  for(const row of [{...bound,paneServerInstance:undefined},{...bound,paneServer:'tmux:..'},{...bound,paneServer:`tmux:${'é'.repeat(33)}`},{...bound,paneServerInstance:'x'.repeat(64)},{...bound,paneId:'zellij:work:3'}])
    expect(()=>parseApprovals({schemaVersion:1,requests:[row]})).toThrow();
});

it.each(['zellij:work:3','herdr:work:w3V:p1'])('lists a request of the pane %s and answers it with exactly that pane',async paneId=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:[{...request,paneId}]}:{schemaVersion:1,accepted:true});
  render(<ApprovalPanel sessionId="ssh1"/>);
  await screen.findByText(paneId);
  fireEvent.click(screen.getByRole('button',{name:'Deny request'}));
  await vi.waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('resolve_agent_approval',{sessionId:'ssh1',id:request.id,expectedHash:request.expectedHash,agentSessionId:'agent-session',paneId,decision:'deny'},expect.anything()));
});

it('does not read approvals or keep its interval active while hidden',async()=>{
  vi.useFakeTimers();
  try {
    vi.mocked(invoke).mockResolvedValue({schemaVersion:1,requests:[request]});
    const view=render(<ApprovalPanel sessionId="visible-owner" visible={false}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(30000);});expect(invoke).not.toHaveBeenCalled();
    view.rerender(<ApprovalPanel sessionId="visible-owner"/>);await act(async()=>{});expect(invoke).toHaveBeenCalledTimes(1);
    view.rerender(<ApprovalPanel sessionId="visible-owner" visible={false}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(30000);});expect(invoke).toHaveBeenCalledTimes(1);
    view.rerender(<ApprovalPanel sessionId="visible-owner"/>);await act(async()=>{});expect(invoke).toHaveBeenCalledTimes(2);
  } finally {vi.useRealTimers();}
});
it.each(['accepted','rejected'])('retires an old hidden decision %s without changing the reopened owner',async outcome=>{
  let complete!:(value:unknown)=>void,fail!:(error:unknown)=>void;
  vi.mocked(invoke).mockImplementation(command=>command==='agent_approvals'?Promise.resolve({schemaVersion:1,requests:[request]}):new Promise((yes,no)=>{complete=yes;fail=no;}));
  const view=render(<ApprovalPanel sessionId="original-ssh"/>);fireEvent.click(await screen.findByRole('button',{name:'Allow this request'}));
  view.rerender(<ApprovalPanel sessionId="original-ssh" visible={false}/>);view.rerender(<ApprovalPanel sessionId="new-ssh"/>);
  await screen.findByRole('button',{name:'Allow this request'});
  await act(async()=>{if(outcome==='accepted')complete({schemaVersion:1,accepted:true});else fail('obsolete hidden decision');});
  expect(screen.getByRole('button',{name:'Allow this request'})).toHaveProperty('disabled',false);expect(screen.queryByText('obsolete hidden decision')).toBeNull();
  const decisions=vi.mocked(invoke).mock.calls.filter(([command])=>command==='resolve_agent_approval');
  expect(decisions).toHaveLength(1);expect(decisions[0][1]).toMatchObject({sessionId:'original-ssh',agentSessionId:request.sessionId,id:request.id,expectedHash:request.expectedHash});
});

it('keeps empty board approvals compact while polling and reveals real requests and failures immediately',async()=>{
  vi.useFakeTimers();
  try {
    let result:unknown={schemaVersion:1,requests:[]};
    vi.mocked(invoke).mockImplementation(async command=>{
      if(command==='agent_approvals'){if(result instanceof Error)throw result;return result;}
      return {schemaVersion:1,accepted:true};
    });
    render(<ApprovalPanel sessionId="compact-approvals" compactEmpty/>);
    await act(async()=>{});expect(screen.queryByRole('region')).toBeNull();
    result={schemaVersion:1,requests:[request]};
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
    expect(screen.getByRole('button',{name:'Allow this request'})).toBeTruthy();
    expect(screen.getByText('Bash',{exact:false})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Deny request'}));await act(async()=>{});
    expect(invoke).toHaveBeenLastCalledWith('resolve_agent_approval',expect.objectContaining({id:request.id,expectedHash:request.expectedHash,decision:'deny'}),expect.anything());
    expect(screen.queryByRole('region')).toBeNull();
    result=new Error('Owned approval reader unavailable');
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
    expect(screen.getByRole('alert')).toHaveProperty('textContent','Owned approval reader unavailable');
    result={schemaVersion:1,requests:[]};
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
    expect(screen.queryByRole('region')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='agent_approvals')).toHaveLength(4);
  } finally {vi.useRealTimers();}
});

it('counts down to expiry and then refuses a decision for the expired request',async()=>{
  vi.useFakeTimers({now:new Date('2026-10-29T12:05:00Z'),toFake:['setInterval','clearInterval','setTimeout','clearTimeout','Date']});
  try {
    const expiring={...request,createdAt:'2026-10-29T12:04:00Z',expiresAt:'2026-10-29T12:06:05Z'};
    vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:[expiring]}:{schemaVersion:1,accepted:true});
    render(<ApprovalPanel sessionId="countdown-owner"/>);
    await act(async()=>{});
    const card=screen.getByRole('article',{name:'claude · Bash'});
    expect(card.textContent).toContain('Expires in 1:05');
    expect(card.querySelector('time[datetime="2026-10-29T12:06:05Z"]')).toBeTruthy();
    const facts=Object.fromEntries(Array.from(card.querySelectorAll('dt'),term=>[term.textContent,term.nextElementSibling?.textContent]));
    expect(facts).toEqual({Project:'/work','Agent session':'agent-session','Account usage':'Unavailable: this request names no account',Pane:'%7'});
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(card.textContent).toContain('Expires in 1:00');
    expect(screen.getByRole('button',{name:'Allow this request'})).toHaveProperty('disabled',false);
    await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});
    expect(card.textContent).toContain("Expired. Answer it in the agent's terminal instead.");
    const allow=screen.getByRole('button',{name:'Allow this request'});
    expect(allow).toHaveProperty('disabled',true);expect(screen.getByRole('button',{name:'Deny request'})).toHaveProperty('disabled',true);
    fireEvent.click(allow);await act(async()=>{});
    expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='resolve_agent_approval')).toHaveLength(0);
  } finally {vi.useRealTimers();}
});

it('lets the Agent view refresh an expired approval without sending a decision',async()=>{
  vi.useFakeTimers({now:new Date('2026-10-29T12:05:00Z')});
  try {
    const expiring={...request,createdAt:'2026-10-29T12:04:00Z',expiresAt:'2026-10-29T12:05:02Z'};
    let requests=[expiring];
    vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests}:{schemaVersion:1,accepted:true});
    render(<ApprovalPanel sessionId="agent-expiry" dock compactEmpty match={{agent:'claude',agentSessionId:request.sessionId,paneId:request.paneId}}/>);
    await act(async()=>{});
    const allow=screen.getByRole('button',{name:'Allow this request'});
    expect(allow).toHaveProperty('disabled',false);
    await act(async()=>{await vi.advanceTimersByTimeAsync(2000);});
    expect(allow).toHaveProperty('disabled',true);
    expect(screen.getByRole('button',{name:'Deny request'})).toHaveProperty('disabled',true);
    expect(screen.getByRole('article').textContent).toContain('This approval expired. Refresh approvals to check for a new request.');
    expect(screen.queryByText(/answer it in the agent.s terminal/i)).toBeNull();
    fireEvent.click(allow);
    requests=[];
    fireEvent.click(screen.getByRole('button',{name:'Refresh approvals'}));
    await act(async()=>{});
    expect(screen.queryByRole('article')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.map(([command])=>command)).toEqual(['agent_approvals','agent_approvals']);
  } finally {vi.useRealTimers();}
});

const suggestion={type:'addRules',rules:[{toolName:'Bash',ruleContent:'git status'}],behavior:'allow',destination:'localSettings'};
it('offers only the permission updates it can read, each behind a confirmation that shows the exact rule',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'
    ?{schemaVersion:1,requests:[{...request,options:[suggestion,{type:'setMode',mode:'bypassPermissions',destination:'session'},{type:'addRules',rules:[{toolName:'Bash'}],behavior:'deny',destination:'session'},{type:'setMode',mode:'acceptEdits',destination:'session'},'junk']}]}
    :{schemaVersion:1,accepted:true});
  render(<ApprovalPanel sessionId="ssh1"/>);
  const rule=await screen.findByRole('button',{name:'Allow and remember Bash(git status)…'});
  expect(screen.getAllByRole('button').map(button=>button.textContent)).toEqual(expect.arrayContaining(['Allow and switch to acceptEdits mode…','Deny with a message']));
  expect(screen.queryByText(/bypassPermissions/)).toBeNull();
  fireEvent.click(rule);
  const confirm=screen.getByRole('region',{name:'Allow and remember Bash(git status)…'});
  expect(confirm.textContent).toContain('.claude/settings.local.json');expect(confirm.querySelector('code')?.textContent).toBe('Bash(git status)');
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='resolve_agent_approval')).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button',{name:'Allow and remember Bash(git status)…'}));
  fireEvent.click(screen.getByRole('button',{name:'Allow and apply'}));
  await act(async()=>{});
  expect(invoke).toHaveBeenLastCalledWith('resolve_agent_approval',{sessionId:'ssh1',id:request.id,expectedHash:request.expectedHash,agentSessionId:'agent-session',paneId:'%7',decision:'allow',option:0},expect.anything());
});
it('offers no message form to an older companion that does not list options',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:[request]}:{schemaVersion:1,accepted:true});
  render(<ApprovalPanel sessionId="ssh1"/>);
  await screen.findByRole('button',{name:'Deny request'});
  expect(screen.queryByRole('button',{name:'Deny with a message'})).toBeNull();
});
it.each(['claude','codex'])('denies a %s request with a trimmed message and sends nothing for a blank one',async agent=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:[{...request,agent,options:[]}]}:{schemaVersion:1,accepted:true});
  render(<ApprovalPanel sessionId="ssh1"/>);
  expect(await screen.findByRole('heading',{name:`${agent} · Bash`})).toBeTruthy();
  fireEvent.click(await screen.findByRole('button',{name:'Deny with a message'}));
  const send=screen.getByRole('button',{name:'Deny and send message'});
  fireEvent.change(screen.getByLabelText('Message the agent will read'),{target:{value:'   '}});
  expect(send).toHaveProperty('disabled',true);
  fireEvent.change(screen.getByLabelText('Message the agent will read'),{target:{value:'  Use staging  '}});
  fireEvent.click(send);await act(async()=>{});
  expect(invoke).toHaveBeenLastCalledWith('resolve_agent_approval',{sessionId:'ssh1',id:request.id,expectedHash:request.expectedHash,agentSessionId:'agent-session',paneId:'%7',decision:'deny',message:'Use staging'},expect.anything());
});

const mine = {agent: 'claude' as const, agentSessionId: 'agent-session', paneId: '%7'};
it('says a request was answered elsewhere and sends nothing when the host no longer lists it',async()=>{
  let listed=[request];
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:listed}:{schemaVersion:1,accepted:true});
  render(<ApprovalPanel sessionId="ssh1" match={mine} compactEmpty/>);
  const allow=await screen.findByRole('button',{name:'Allow this request'});
  // The terminal answers it first; the card on screen is still the old one.
  listed=[];
  fireEvent.click(allow);await act(async()=>{});
  expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='resolve_agent_approval')).toHaveLength(0);
  expect(screen.getByRole('status').textContent).toContain('already answered');
  expect(screen.queryByRole('button',{name:'Allow this request'})).toBeNull();
});
it('focuses the request a review asked for, and says so when the host no longer lists it',async()=>{
  vi.mocked(invoke).mockImplementation(async()=>({schemaVersion:1,requests:[request]}));
  const view=render(<ApprovalPanel sessionId="ssh1" compactEmpty focusRequest={{id:request.id}}/>);
  await act(async()=>{});
  expect(document.activeElement?.getAttribute('aria-labelledby')).toBe(`approval-${request.id}`);
  view.rerender(<ApprovalPanel sessionId="ssh1" compactEmpty focusRequest={{id:'b714333f-82b1-4ee0-a383-6fd6dc1eca09'}}/>);
  await act(async()=>{});
  expect(screen.getByRole('status').textContent).toContain('already answered');
  expect(vi.mocked(invoke).mock.calls.some(([command])=>command==='resolve_agent_approval')).toBe(false);
});
it('says nothing about a request that the agent answered here or that expired',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:[request]}:{schemaVersion:1,accepted:true});
  render(<ApprovalPanel sessionId="ssh1" match={mine} compactEmpty/>);
  fireEvent.click(await screen.findByRole('button',{name:'Deny request'}));
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:[]}:{schemaVersion:1,accepted:true});
  await act(async()=>{});
  expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='resolve_agent_approval')).toHaveLength(1);
  expect(screen.queryByRole('status')).toBeNull();
});

const bound={...request,paneServer:'tmux:work',paneServerInstance:'b'.repeat(64)};
const listing=(rows:unknown[])=>vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:rows}:{schemaVersion:1,accepted:true});
const resolves=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='resolve_agent_approval');

it('opens the terminal of a request on its named server only after the explicit action, deciding nothing',async()=>{
  listing([bound]);const open=vi.fn(async()=>true);
  render(<ApprovalPanel sessionId="ssh1" onOpenTerminal={open}/>);
  const button=await screen.findByRole('button',{name:'Open terminal'});expect(open).not.toHaveBeenCalled();
  fireEvent.click(button);
  await vi.waitFor(()=>expect(open).toHaveBeenCalledWith({paneId:'%7',paneServer:'tmux:work'}));
  expect(resolves()).toHaveLength(0);expect(screen.queryByRole('alert')).toBeNull();
});
it('disables the action with the reason when the request names no pane or no server',async()=>{
  listing([{...request,paneId:null},request]);const open=vi.fn(async()=>true);
  render(<ApprovalPanel sessionId="ssh1" onOpenTerminal={open}/>);
  await screen.findByText('This request names no pane, so its terminal cannot be found.');
  screen.getByText('This request does not name the terminal server of its pane, so the terminal cannot be verified.');
  const buttons=screen.getAllByRole('button',{name:'Open terminal'});expect(buttons.map(button=>(button as HTMLButtonElement).disabled)).toEqual([true,true]);
  fireEvent.click(buttons[0]);expect(open).not.toHaveBeenCalled();
});
it('says nothing was opened when the destination cannot be verified',async()=>{
  listing([bound]);
  render(<ApprovalPanel sessionId="ssh1" onOpenTerminal={async()=>false}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Open terminal'}));
  expect((await screen.findByRole('alert')).textContent).toBe('That terminal is not connected here, or the request changed. Nothing was opened.');
  expect(resolves()).toHaveLength(0);
});
it('opens nothing for a request the host replaced or answered since the last poll',async()=>{
  let rows:unknown[]=[bound];vi.mocked(invoke).mockImplementation(async command=>command==='agent_approvals'?{schemaVersion:1,requests:rows}:{schemaVersion:1,accepted:true});
  const open=vi.fn(async()=>true);
  render(<ApprovalPanel sessionId="ssh1" onOpenTerminal={open}/>);
  const button=await screen.findByRole('button',{name:'Open terminal'});
  rows=[{...bound,expectedHash:'c'.repeat(64)}];fireEvent.click(button);
  await screen.findByRole('alert');expect(open).not.toHaveBeenCalled();
});
it('shows no terminal action without an opener',async()=>{
  listing([bound]);render(<ApprovalPanel sessionId="ssh1"/>);
  await screen.findByRole('button',{name:'Allow this request'});expect(screen.queryByRole('button',{name:'Open terminal'})).toBeNull();
});
it("shows the usage of the request's own account and never another one", async () => {
  const entry = (id: string, name: string, percent: number, fetchedAt = new Date().toISOString()) => ({
    id, name, shortName: name, plan: null, status: "ready", stale: false, fetchedAt, resetCredits: null,
    rows: [{ type: "metric", label: "5h", percent, value: `${percent}%`, detail: "", headline: "percent", reading: "used", resetAt: null, windowSeconds: null, regen: null, modelPool: false }],
  });
  const rows = [
    { ...request, usageAccount: "anthropic@work" },
    { ...request, id: "c714333f-82b1-4ee0-a383-6fd6dc1eca01", usageAccount: "anthropic@gone" },
    // No association, and one naming another provider than the request's: both are unavailable.
    { ...request, id: "d714333f-82b1-4ee0-a383-6fd6dc1eca01" },
    { ...request, id: "e714333f-82b1-4ee0-a383-6fd6dc1eca01", usageAccount: "openai" },
    { ...request, id: "f714333f-82b1-4ee0-a383-6fd6dc1eca01", agent: "codex", usageAccount: "openai" },
  ];
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "agent_approvals"
      ? { schemaVersion: 1, requests: rows }
      : {
          schemaVersion: 1, state: "ready", source: "builtin",
          report: { primary: "anthropic", entries: [entry("anthropic", "Claude", 91), entry("anthropic@work", "Claude work", 42), entry("openai", "Codex", 7, "2026-01-01T00:00:00Z")] },
        },
  );
  render(<ApprovalPanel sessionId="ssh1" />);
  await screen.findByText("Claude work · 42% used");
  expect(screen.getAllByRole("article").map((card) => within(card).getByText("Account usage").nextSibling?.textContent)).toEqual([
    "Claude work · 42% used",
    "Unavailable: the host reported no usage for this account",
    "Unavailable: this request names no account",
    "Unavailable: this request names no account",
    "Codex · 7% used · stale",
  ]);
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "account_usage")).toHaveLength(1);
});
it("asks again shortly when the host is busy with another usage read", async () => {
  vi.useFakeTimers();
  try {
    let reads = 0;
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "agent_approvals"
        ? { schemaVersion: 1, requests: [{ ...request, usageAccount: "anthropic" }] }
        : { schemaVersion: 1, state: reads++ ? "disabled" : "busy", source: null, report: null },
    );
    render(<ApprovalPanel sessionId="ssh1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(reads).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(reads).toBe(2);
    expect(screen.getByText("Account usage").nextSibling?.textContent).toContain("This host does not allow account usage reads");
  } finally {
    vi.useRealTimers();
  }
});
