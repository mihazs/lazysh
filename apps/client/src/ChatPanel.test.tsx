// @vitest-environment jsdom
import { cleanupNativeMocks } from "./test/nativeCoreMock";
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import userEvent from "@testing-library/user-event";
import ChatPanel, { parseTranscript } from "./ChatPanel";
import {readFileSync} from 'node:fs';
import {accessSnapshot,applyAccessStatus,captureAccess} from './access';
import type {ReportedHistorySource} from './AgentPanel';
import {t,uiI18n} from './i18n/core';

vi.mock("@tauri-apps/api/core", async original => (await import("./test/nativeCoreMock")).mockNativeCore(original));
afterEach(cleanupNativeMocks);

const message = {
  id: "a",
  role: "assistant",
  blocks: [{ type: "text", text: "Hello **world**" }],
};
const page = {
  schemaVersion: 1,
  agent: "claude",
  messages: [message],
  nextOffset: 80,
  hasMore: false,
};
it('admits only canonical user prompt digests in active conversations and Claude queues',()=>{
  const hash='a'.repeat(64), base={...page,view:'active_branch'};
  const user={id:'prompt',role:'user',blocks:[{type:'text',text:'  exact words\t\n'}],promptSha256:hash};
  const parse=(candidate:unknown,fields:object={})=>parseTranscript({...base,...fields,messages:[structuredClone(candidate)]}).messages[0].promptSha256;
  expect(parse(user)).toBe(hash);
  expect(parse(user,{agent:'codex'})).toBe(hash);
  for(const invalid of [null,42,'A'.repeat(64),'a'.repeat(63),'g'.repeat(64)])expect(parse({...user,promptSha256:invalid})).toBeUndefined();
  for(const role of ['assistant','tool'])expect(parse({...user,role})).toBeUndefined();
  expect(parse({...user,role:'event',blocks:[],event:{kind:'compacted',text:''}})).toBeUndefined();
  expect(parse(user,{view:'record_stream'})).toBeUndefined();
  expect(parse(user,{agent:'cursor'})).toBeUndefined();
  expect(parse({...user,blocks:[...user.blocks,{type:'text',text:'extra'}]})).toBeUndefined();
  for(const injected of ['<task-notification>done</task-notification>','<pasted_content id="x">exact words</pasted_content id="x">','ordinary text<system-reminder>injected</system-reminder>'])
    expect(parse({...user,blocks:[{type:'text',text:injected}]})).toBeUndefined();
  // Claude Code records a long sent prompt as one whole wrapper, whose end a clipped display loses.
  const pasted='\n\n<pasted_content id="8439">\none\ntwo\nthree\nfour';
  for(const text of [`${pasted}\n</pasted_content id="8439">\n`,pasted])expect(parse({...user,blocks:[{type:'text',text}]})).toBe(hash);
  expect(parse({...user,blocks:[{type:'text',text:`typed${pasted}`}]})).toBeUndefined();
  const queue=[{text:'queued text',promptSha256:hash},{text:'legacy'}, {text:'malformed',promptSha256:42},{text:'<task-notification>done</task-notification>',promptSha256:hash}];
  expect(parseTranscript({...base,queued:queue}).queued?.map(entry=>entry.promptSha256)).toEqual([hash,undefined,undefined,undefined]);
  expect(parseTranscript({...base,agent:'codex',queued:queue}).queued?.every(entry=>entry.promptSha256===undefined)).toBe(true);
});

it('admits returned image bytes only in supported recorded image contexts and rejects malformed previews',()=>{
  const imagePreview={mimeType:'image/png',data:readFileSync('e2e/fixtures/recorded-images/regions.png').toString('base64'),width:32,height:16};
  const block={type:'image',text:'Image attachment',imagePreview};
  const response={...page,agent:'grok-acp',view:'record_stream',messages:[{...message,blocks:[block]}]};
  expect(parseTranscript(response)).toEqual(response);
  for(const [agent,view] of [['claude','record_stream'],['claude','active_branch'],['codex','record_stream'],['codex','active_branch']]) {
    const recorded={...response,agent,view,messages:[{...message,role:'user',blocks:[block]}]};
    expect(parseTranscript(recorded)).toEqual(recorded);
    for(const role of ['assistant','tool'])expect(()=>parseTranscript({...recorded,messages:[{...message,role,blocks:[block]}]})).toThrow('Invalid recorded-image preview response.');
  }
  for(const invalid of [
    {...response,agent:'claude'}, {...response,view:'active_branch'},
    {...response,agent:'codex',view:'unknown',messages:[{...message,role:'user',blocks:[block]}]},
    {...response,messages:[{...message,role:'tool',blocks:[block]}]},
    ...[{...block,type:'text'},{...block,id:'tool-call'},{...block,status:'completed'},
      {...block,imagePreview:{...imagePreview,width:16,height:32}}].map(value=>({...response,messages:[{...message,blocks:[value]}]})),
  ])expect(()=>parseTranscript(invalid)).toThrow('Invalid recorded-image preview response.');
});
it('validates Claude boolean tool errors and renders recorded failures without changing output',async()=>{
  const blocks=[{type:'tool_result',id:'failed-call',text:'Permission denied',isError:true},
    {type:'tool_result',id:'ok-call',text:'Original success',isError:false},
    {type:'tool_result',id:'unknown-call',text:'Unknown outcome'},
    {type:'tool_result',id:'empty-call',text:'',isError:true}];
  const response={...page,messages:[{...message,blocks}]};
  expect(parseTranscript(response)).toEqual(response);
  for(const value of [null,'false',0,{},[]])expect(()=>parseTranscript({...page,messages:[{...message,blocks:[{...blocks[0],isError:value}]}]})).toThrow('Invalid recorded tool error');
  for(const type of ['text','thinking','tool_use','image'])expect(()=>parseTranscript({...page,messages:[{...message,blocks:[{...blocks[0],type}]}]})).toThrow('Invalid recorded tool error');
  expect(()=>parseTranscript({...response,agent:'qoder-ide'})).toThrow('Invalid recorded tool error');
  vi.mocked(invoke).mockResolvedValue(response);
  render(<ChatPanel sessionId="claude-host"/>);
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/host/claude.jsonl'}});
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));
  expect(await screen.findByText(/Recorded tool error · Tool ID: failed-call/)).toBeTruthy();
  expect(screen.getByText(/Recorded tool error · Tool ID: empty-call/)).toBeTruthy();
  expect(screen.getByText('Permission denied')).toBeTruthy();
  expect(screen.getByText('Original success')).toBeTruthy();
  expect(screen.getAllByText(/Recorded tool error/)).toHaveLength(2);
  expect(screen.queryByRole('button',{name:/approve|deny|stop|retry/i})).toBeNull();
});
it('admits Pi recorded tool errors only on tool result records, preserving raw output without live actions',async()=>{
  const blocks=[{type:'tool_result',id:'pi-failed',name:'bash',text:'RAW {{output}} <native>',isError:true},
    {type:'tool_result',id:'pi-ok',text:'Original success',isError:false},
    {type:'tool_result',id:'pi-unknown',text:'Unknown outcome'}];
  const response={...page,agent:'pi',view:'record_stream',messages:[{id:'pi-result',role:'tool',blocks}]};
  expect(parseTranscript(response)).toEqual(response);
  expect(parseTranscript({...response,agent:'senpi'}).messages[0].blocks[0].isError).toBe(true);
  for(const agent of ['omp','omo','codex','qoder-ide'])expect(()=>parseTranscript({...response,agent})).toThrow('Invalid recorded tool error');
  for(const view of [undefined,'active_branch'])expect(()=>parseTranscript({...response,view})).toThrow('Invalid recorded tool error');
  for(const role of ['user','assistant'])expect(()=>parseTranscript({...response,messages:[{id:'bad',role,blocks}]})).toThrow('Invalid recorded tool error');
  for(const type of ['text','thinking','tool_use','image'])expect(()=>parseTranscript({...response,messages:[{id:'bad',role:'tool',blocks:[{...blocks[0],type}]}]})).toThrow('Invalid recorded tool error');
  for(const isError of [null,'true',1,{},[]])expect(()=>parseTranscript({...response,messages:[{id:'bad',role:'tool',blocks:[{...blocks[0],isError}]}]})).toThrow('Invalid recorded tool error');
  vi.mocked(invoke).mockResolvedValue(response);
  render(<ChatPanel sessionId="pi-host"/>);
  fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'pi'}});
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/owned/pi.jsonl'}});
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));
  expect(await screen.findByText(/Recorded tool error · Tool ID: pi-failed/)).toBeTruthy();
  expect(screen.getAllByText(/Recorded tool error/)).toHaveLength(1);
  expect(screen.getByText('RAW {{output}} <native>')).toBeTruthy();
  expect(screen.getByText('Original success')).toBeTruthy();
  expect(screen.queryByRole('button',{name:/approve|deny|stop|retry/i})).toBeNull();
});
it('renders Grok statuses as recorded tool metadata without claiming live state or inventing output',async()=>{
  const blocks=[{type:'tool_use',id:'call',name:'Inspect source',text:'{"path":"not-read"}',status:'in_progress'},
    {type:'tool_result',id:'call',name:'Tool status',text:'Recorded tool status: failed',status:'failed'},
    {type:'tool_result',id:'call',text:'Original output',status:'completed'},
    {type:'image',id:'call',text:'Attachment: view in terminal',status:'pending'}];
  vi.mocked(invoke).mockResolvedValue({...page,agent:'grok-acp',view:'record_stream',messages:[{...message,blocks}]});
  render(<ChatPanel sessionId="grok-host"/>);
  fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'grok-acp'}});
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/host/updates.jsonl'}});
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));
  for(const status of ['pending','in_progress','completed','failed'])expect(await screen.findByText(new RegExp(`Recorded status: ${status}`))).toBeTruthy();
  expect(screen.getByText('Original output')).toBeTruthy();
  expect(screen.getByText('Recorded tool status: failed')).toBeTruthy();
  expect(screen.getByText('{"path":"not-read"}')).toBeTruthy();
  expect(screen.queryByRole('button',{name:/approve|deny|stop|send/i})).toBeNull();
  expect(screen.queryByLabelText('Follow selected Claude branch')).toBeNull();
});
it('rejects unrecognized or unlinked status metadata and accepts old blocks without status',()=>{
  const block={type:'tool_result',id:'call',text:'Output',status:'failed'};
  const response={...page,agent:'grok-acp',view:'record_stream',messages:[{...message,blocks:[block]}]};
  expect(parseTranscript(response)).toEqual(response);
  for(const invalid of [null,42,'working','',{},'x'.repeat(300)])expect(()=>parseTranscript({...response,messages:[{...message,blocks:[{...block,status:invalid}]}]})).toThrow('Invalid recorded tool status');
  for(const invalid of [{...block,id:undefined},{...block,id:''},{...block,id:'x'.repeat(257)},{...block,id:'😀'.repeat(65)},{...block,type:'text'},{...block,type:'thinking'}])expect(()=>parseTranscript({...response,messages:[{...message,blocks:[invalid]}]})).toThrow();
  expect(()=>parseTranscript({...response,messages:[{...message,blocks:[{...block,id:'😀'.repeat(64)}]}]})).not.toThrow();
  expect(()=>parseTranscript({...response,agent:'claude'})).toThrow();
  expect(parseTranscript(page)).toEqual(page);
});

it("rejects invalid transcript boundaries and executable host content remains inert", () => {
  for (const value of [
    null,
    { ...page, nextOffset: -1 },
    { ...page, agent: "unknown" },
    { ...page, messages: [{ ...message, blocks: [{ type: "script" }] }] },
    { ...page, messages: [{ ...message, usage: { inputTokens: -1 } }] },
  ])
    expect(() => parseTranscript(value)).toThrow();
  expect(parseTranscript(page)).toEqual(page);
});

it("retains explicit Grok file reads without automatic discovery or conversation claims", async () => {
  const grok = { ...page, agent: "grok-acp", view: "record_stream" };
  expect(parseTranscript(grok)).toEqual(grok);
  expect(() => parseTranscript({ ...grok, view: "future_view" })).toThrow();
  expect(() => parseTranscript({ ...grok, view: undefined })).toThrow();
  vi.mocked(invoke).mockResolvedValue(grok);
  render(<ChatPanel sessionId="grok-host" />);
  fireEvent.change(screen.getByLabelText("Agent"), {
    target: { value: "grok-acp" },
  });
  expect(
    screen.getByRole("button", { name: "Find transcripts" }),
  ).toHaveProperty("disabled", false);
  expect(screen.getByLabelText("View")).toHaveProperty("value","records");
  expect(screen.getByText(/rewinds are not filtered/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Transcript path"), {
    target: { value: "/host/updates.jsonl" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open transcript" }));
  await screen.findByText("world");
  expect(invoke).toHaveBeenCalledWith("agent_transcript", {
    sessionId: "grok-host",
    agent: "grok-acp",
    path: "/host/updates.jsonl",
    offset: 0,
  }, { headers: { "X-Lazysh-Access": expect.any(String) } });
  expect(
    vi.mocked(invoke).mock.calls.some(([name]) => name === "agent_transcripts"),
  ).toBe(false);
});

function openHostTranscript(view?: string, agent="claude") {
  const rendered = render(<ChatPanel sessionId="ssh1" />);
  if(agent!=="claude")fireEvent.change(screen.getByLabelText("Agent"),{target:{value:agent}});
  fireEvent.change(screen.getByLabelText("Transcript path"), { target: { value: "/host/session.jsonl" } });
  if (view) fireEvent.change(screen.getByLabelText("View"), { target: { value: view } });
  fireEvent.click(screen.getByRole("button", { name: "Open transcript" }));
  return rendered;
}

it("draws the Not shown natively and compaction lines of a records view", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    ...page,
    agent: "droid",
    view: "record_stream",
    messages: [{ kind: "unmapped", text: "plugin_status" }, { kind: "compacted", text: "" }]
      .map((event, index) => ({ id: `e${index}`, role: "event", blocks: [], event })),
  });
  const { container } = openHostTranscript(undefined, "droid");
  await waitFor(() => expect([...container.querySelectorAll(".agent-event p")].map((line) => line.textContent))
    .toEqual(["Not shown natively · plugin_status", "Conversation compacted"]));
});

// The lines the companion writes for the sessions recorded from each real CLI (`apps/agent/tests/agent_activity.rs`).
it.each([
  ["claude", "claude-code", ["Hook message · SessionStart:startup", "File read · a.txt", "Folder listed · sub", "Hook reported a problem · Stop", "Instructions loaded · sub/CLAUDE.md", "Skills loaded · sub/.claude/skills", "Skills available · deep-skill", "Allowed by hook · PermissionRequest", "Denied by hook · PermissionRequest", "Hook stopped the agent · PostToolUse:Edit", "File referenced · n.txt", "Skills restored · demo-skill", "Hook timed out · UserPromptSubmit"]],
  ["copilot", "copilot-cli", ["Sub-agent finished · Look later (explore)", "Sub-agent failed · Doomed job (general-purpose)"]],
])("draws the recorded hook, skill and sub-agent lines of %s", async (agent, name, labels) => {
  const events = JSON.parse(readFileSync(`${process.cwd()}/../agent/tests/fixtures/agent-activity/${name}.events.json`, "utf8")) as object[];
  vi.mocked(invoke).mockResolvedValueOnce({
    ...page,
    agent,
    view: agent === "copilot" ? "record_stream" : "active_branch",
    messages: events.map((event, index) => ({ id: `e${index}`, role: "event", blocks: [], event })),
  });
  const { container } = openHostTranscript(undefined, agent);
  await waitFor(() => expect(container.querySelectorAll(".agent-event")).toHaveLength(events.length));
  const drawn = [...container.querySelectorAll(".agent-event p, .agent-event summary")].map((line) => line.textContent);
  expect(drawn).toEqual(expect.arrayContaining(labels));
});

it("draws the Not shown natively line of a Grok Build conversation", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    ...page,
    agent: "grok-acp",
    view: "active_branch",
    messages: [{ id: "g", role: "event", blocks: [], event: { kind: "unmapped", text: "plugin_status" } }],
  });
  const { container } = openHostTranscript(undefined, "grok-acp");
  await waitFor(() => expect(container.querySelector(".agent-event p")?.textContent)
    .toBe("Not shown natively · plugin_status"));
});

it("reads selected host transcript, pages by returned cursor, and does not fetch embedded images", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      ...page,
      messages: [
        {
          ...message,
          blocks: [
            {
              type: "text",
              text: "![secret](https://evil.example/tracking) <script>alert(1)</script>",
            },
          ],
        },
      ],
    })
    .mockResolvedValueOnce({
      ...page,
      messages: [{ ...message, id: "b" }],
      nextOffset: 160,
    });
  const { container } = openHostTranscript();
  await screen.findByText("[Image — view in terminal]");
  expect(container.querySelector("img, script, iframe")).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith("agent_transcript", {
    sessionId: "ssh1",
    agent: "claude",
    path: "/host/session.jsonl",
    offset: 0,
  }, { headers: { "X-Lazysh-Access": expect.any(String) } });
  fireEvent.click(screen.getByRole("button", { name: "Refresh new messages" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("agent_transcript", {
      sessionId: "ssh1",
      agent: "claude",
      path: "/host/session.jsonl",
      offset: 80,
    }, { headers: { "X-Lazysh-Access": expect.any(String) } }),
  );
  expect(await screen.findByText("world")).toBeTruthy();
});

it("rejects a non-advancing pagination cursor", async () => {
  vi.mocked(invoke).mockResolvedValue({
    ...page,
    nextOffset: 0,
    hasMore: true,
  });
  openHostTranscript();
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Transcript changed. Open it again to restart.",
  );
});

it.each(["claude","codex"])("replaces the visible %s branch on conversation refresh instead of retaining abandoned messages", async agent => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      ...page,agent,
      view: "active_branch",
      messages: [
        { ...message, blocks: [{ type: "text", text: "Abandoned branch" }] },
      ],
    })
    .mockResolvedValueOnce({
      ...page,agent,
      view: "active_branch",
      messages: [
        {
          ...message,
          id: "b",
          blocks: [{ type: "text", text: "Current branch" }],
        },
      ],
    });
  openHostTranscript("conversation",agent);
  await screen.findByText("Abandoned branch");
  fireEvent.click(screen.getByRole("button", { name: "Refresh new messages" }));
  await screen.findByText("Current branch");
  expect(screen.queryByText("Abandoned branch")).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith("agent_transcript", {
    sessionId: "ssh1",
    agent,
    ...(agent === "codex" ? {allowLargeHistory: true} : {}),
    path: "/host/session.jsonl",
    view: "conversation",
    offset: 0,
  }, { headers: { "X-Lazysh-Access": expect.any(String) } });
});

it("stages the edited text for exactly the existing terminal without issuing a remote command", () => {
  const staged = vi.fn(); window.addEventListener("lazysh-prompt-draft", staged);
  const openTerminal = vi.fn();
  render(<ChatPanel sessionId="ssh-specific" onOpenTerminal={openTerminal} />);
  expect(screen.getByRole("button", { name: "Stage in terminal" })).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("Draft for this terminal"), { target: { value: "Please review this\n世界" } });
  fireEvent.click(screen.getByRole("button", { name: "Stage in terminal" }));
  expect(staged).toHaveBeenCalledOnce();
  expect((staged.mock.calls[0][0] as CustomEvent).detail).toEqual({ sessionId: "ssh-specific", text: "Please review this\n世界" });
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveProperty("textContent", "Review this draft in the terminal before pasting it.");
  expect(screen.getByLabelText("Draft for this terminal")).toHaveProperty("value", "Please review this\n世界");
  expect(screen.queryByRole("button", { name: /send|stop|approve/i })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open terminal" })); expect(openTerminal).toHaveBeenCalledOnce();
  window.removeEventListener("lazysh-prompt-draft", staged);
});

it("does not stage IME composition or plain Enter, and clears the draft when the SSH session changes", () => {
  const staged = vi.fn(); window.addEventListener("lazysh-prompt-draft", staged);
  const { rerender } = render(<ChatPanel sessionId="first" />);
  const input = screen.getByLabelText("Draft for this terminal");
  fireEvent.change(input, { target: { value: "draft" } });
  fireEvent.keyDown(input, { key: "Enter" }); expect(staged).not.toHaveBeenCalled();
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, isComposing: true }); expect(staged).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true }); expect(staged).toHaveBeenCalledOnce();
  const help=screen.getByRole("button", {name:"How staging works"});fireEvent.click(help);
  expect(help.getAttribute("aria-expanded")).toBe("true");
  rerender(<ChatPanel sessionId="second" />);
  expect(help.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByLabelText("Draft for this terminal")).toHaveProperty("value", "");
  expect(screen.getByRole("button", { name: "Stage in terminal" })).toHaveProperty("disabled", true);
  window.removeEventListener("lazysh-prompt-draft", staged);
});

it("retains an editable draft after a transcript request fails", async () => {
  vi.mocked(invoke).mockRejectedValue({ message: "Transcript unavailable" });
  render(<ChatPanel sessionId="ssh1" />);
  fireEvent.change(screen.getByLabelText("Draft for this terminal"), { target: { value: "Keep this draft" } });
  fireEvent.change(screen.getByLabelText("Transcript path"), { target: { value: "/host/session.jsonl" } });
  fireEvent.click(screen.getByRole("button", { name: "Open transcript" }));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Draft for this terminal")).toHaveProperty("value", "Keep this draft");
  fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
  expect(screen.getByLabelText("Draft for this terminal")).toHaveProperty("value", "");
});

const antigravityRecord = {
  id: 'antigravity-record-0', role: 'record',
  record: { source: 'fixture', type: 'FUTURE_STEP', status: 'RECORDED', stepIndex: 0, exitCode: 0, errorCode: 0, truncatedFields: ['content','thinking'] },
  blocks: [{type:'text',text:'Synthetic step'}, {type:'thinking',text:'Bounded reasoning'}, {type:'tool_use',name:'Recorded tool summary',text:'{"path":"not-opened"}'}, {type:'image',text:'Attachment: view in terminal'}],
  usage: {inputTokens:'18446744073709551615',cacheReadTokens:'0'},
};
const antigravityPage = {
  schemaVersion:1,agent:'antigravity-jsonl',view:'record_stream',messages:[antigravityRecord],nextOffset:100,hasMore:true,
  checkpoint:`v1:1000:${'a'.repeat(64)}`,
};
it('opens explicit Antigravity records with literal metadata, bounded thinking, inert media and precise counters',async()=>{
  vi.mocked(invoke).mockResolvedValue(antigravityPage);const {container}=render(<ChatPanel sessionId="antigravity-host"/>);
  fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'antigravity-jsonl'}});
  expect(screen.getByRole('button',{name:'Find transcripts'})).toHaveProperty('disabled',true);
  expect(screen.queryByLabelText('View')).toBeNull();expect(screen.getByText(/not a reconstructed conversation/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/host/transcript.jsonl'}});
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));await screen.findByText('Synthetic step');
  expect(screen.getByText(/Step 0 · Source: fixture · Type: FUTURE_STEP · Status: RECORDED/)).toBeTruthy();
  expect(screen.getByText(/Exit code: 0 · Error code: 0 · Compact truncation: content, thinking/)).toBeTruthy();
  expect(screen.getByText('Bounded reasoning').closest('details')).toBeTruthy();
  expect(screen.getByText(/inputTokens: 18446744073709551615 · cacheReadTokens: 0/)).toBeTruthy();
  expect(container.querySelector('img,iframe,script')).toBeNull();
  expect(invoke).toHaveBeenCalledWith('agent_transcript',{sessionId:'antigravity-host',agent:'antigravity-jsonl',path:'/host/transcript.jsonl',offset:0}, { headers: { "X-Lazysh-Access": expect.any(String) } });
  expect(vi.mocked(invoke).mock.calls.some(([command])=>command==='agent_transcripts')).toBe(false);
});
it('forwards the snapshot checkpoint and keeps repeated step updates as distinct physical records',async()=>{
  vi.mocked(invoke).mockResolvedValueOnce(antigravityPage).mockResolvedValueOnce({...antigravityPage,messages:[{...antigravityRecord,id:'antigravity-record-100',blocks:[{type:'text',text:'Second step update'}]}],nextOffset:200,hasMore:false});
  render(<ChatPanel sessionId="host"/>);fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'antigravity-jsonl'}});
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/host/transcript.jsonl'}});
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));await screen.findByText('Synthetic step');
  fireEvent.click(screen.getByRole('button',{name:'Load next messages'}));await screen.findByText('Second step update');
  expect(invoke).toHaveBeenLastCalledWith('agent_transcript',{sessionId:'host',agent:'antigravity-jsonl',path:'/host/transcript.jsonl',offset:100,checkpoint:antigravityPage.checkpoint}, { headers: { "X-Lazysh-Access": expect.any(String) } });
  expect(screen.getAllByRole('heading',{name:'record'})).toHaveLength(2);
});
it('reports rewrites without mixing replacement records and reopens from zero without the old checkpoint',async()=>{
  vi.mocked(invoke).mockResolvedValueOnce(antigravityPage).mockRejectedValueOnce(new Error('lazysh-agent: TranscriptChanged: operation failed'))
    .mockResolvedValueOnce({...antigravityPage,messages:[{...antigravityRecord,blocks:[{type:'text',text:'Replacement step'}]}]});
  render(<ChatPanel sessionId="host"/>);fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'antigravity-jsonl'}});
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/host/transcript.jsonl'}});
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));await screen.findByText('Synthetic step');
  fireEvent.click(screen.getByRole('button',{name:'Load next messages'}));await screen.findByText('Transcript changed. Open it again to restart.');
  expect(screen.queryByText('Replacement step')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));await screen.findByText('Replacement step');
  expect(screen.queryByText('Synthetic step')).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith('agent_transcript',{sessionId:'host',agent:'antigravity-jsonl',path:'/host/transcript.jsonl',offset:0}, { headers: { "X-Lazysh-Access": expect.any(String) } });
});
it('rejects invalid Antigravity metadata, checkpoint boundaries and rounded or overflowing usage',()=>{
  expect(parseTranscript(antigravityPage)).toEqual(antigravityPage);
  for(const value of [
    {...antigravityPage,checkpoint:undefined}, {...antigravityPage,checkpoint:`v1:0:${'a'.repeat(64)}`},
    {...antigravityPage,checkpoint:`v1:99999999:${'a'.repeat(64)}`}, {...antigravityPage,view:'active_branch'},
    ...[{...antigravityRecord,role:'assistant'}, {...antigravityRecord,record:{...antigravityRecord.record,stepIndex:-1}},
      {...antigravityRecord,record:{...antigravityRecord.record,truncatedFields:{content:true}}},
      {...antigravityRecord,usage:{inputTokens:9007199254740992}}, {...antigravityRecord,usage:{inputTokens:'18446744073709551616'}}]
      .map(message=>({...antigravityPage,messages:[message]})),
    {...page,messages:[{...message,record:antigravityRecord.record}]},
  ]) expect(()=>parseTranscript(value)).toThrow();
});
it('lists Grok metadata only and requires explicit selection and opening through the record reader',async()=>{
  vi.mocked(invoke).mockResolvedValueOnce({schemaVersion:1,agent:'grok-acp',sessions:[{path:'/host/.grok/sessions/cwd/id/updates.jsonl',name:'id',bytes:100,modifiedAt:'2026-10-26T00:00:00Z'}]});
  render(<ChatPanel sessionId="grok-discovery"/>);
  fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'grok-acp'}});
  fireEvent.click(screen.getByRole('button',{name:'Find transcripts'}));
  const picker=await screen.findByLabelText('Recent transcripts');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('agent_transcripts',{sessionId:'grok-discovery',agent:'grok-acp'},{headers:{'X-Lazysh-Access':expect.any(String)}});
  fireEvent.change(picker,{target:{value:'0'}});
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Transcript path')).toHaveProperty('value','/host/.grok/sessions/cwd/id/updates.jsonl');
  vi.mocked(invoke).mockResolvedValueOnce({...page,agent:'grok-acp',view:'record_stream'});
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));
  await screen.findByText('world');
  expect(invoke).toHaveBeenLastCalledWith('agent_transcript',{sessionId:'grok-discovery',agent:'grok-acp',path:'/host/.grok/sessions/cwd/id/updates.jsonl',offset:0},{headers:{'X-Lazysh-Access':expect.any(String)}});
  expect(screen.getByLabelText('View')).toHaveProperty('value','records');
  expect(screen.queryByRole('checkbox',{name:'Follow selected Claude branch'})).toBeNull();
});
it('rejects malformed Grok discovery metadata without opening any record file',async()=>{
  vi.mocked(invoke).mockResolvedValueOnce({schemaVersion:1,agent:'grok-acp',sessions:[{path:4,name:'unsafe'}]});
  render(<ChatPanel sessionId="grok-invalid"/>);
  fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'grok-acp'}});
  fireEvent.click(screen.getByRole('button',{name:'Find transcripts'}));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','Invalid transcript list.');
  expect(invoke).toHaveBeenCalledTimes(1);
});

function reportedSource():ReportedHistorySource {
  const generation=BigInt(accessSnapshot().status?.generation ?? '0')+1n;
  applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:false,generation:String(generation),nonce:'a'.repeat(64)});
  return {sessionId:'ssh-reported',agentSessionId:'claude-opaque',path:'/host/Claude 世界.jsonl ',reportedAt:'2026-10-24T19:30:00Z',paneId:null,lease:captureAccess()};
}
function revokeReportedSource() {
  const generation=BigInt(accessSnapshot().status!.generation)+1n;
  applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:true,generation:String(generation)});
  applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:false,generation:String(generation+1n),nonce:'b'.repeat(64)});
}
it('prefills reported Claude Records with images/follow off and preserves exact path only on explicit Open',async()=>{
  const source=reportedSource();vi.mocked(invoke).mockResolvedValue({...page,view:'record_stream'});
  render(<ChatPanel sessionId={source.sessionId} reportedHistory={source}/>);
  expect(screen.getByLabelText('Agent')).toHaveProperty('value','claude');expect(screen.getByLabelText('View')).toHaveProperty('value','records');
  expect(screen.getByLabelText('Transcript path')).toHaveProperty('value',source.path);expect(screen.getByLabelText('Include recorded images')).toHaveProperty('checked',false);
  expect(screen.queryByLabelText('Follow selected Claude branch')).toBeNull();expect(screen.getByLabelText('Draft for this terminal')).toHaveProperty('value','');
  expect(screen.getByText(t('agentsHistoryNotice'))).toBeTruthy();expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));await screen.findByText(/Hello/);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('agent_transcript',{sessionId:source.sessionId,agent:'claude',path:source.path,offset:0},{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
});
it('reported prefill does not replace subsequent manual path, draft, agent, or display choices',async()=>{
  const source=reportedSource();vi.mocked(invoke).mockResolvedValue({...page,agent:'codex'});
  render(<ChatPanel sessionId={source.sessionId} reportedHistory={source}/>);
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'  /manual/codex.jsonl  '}});
  fireEvent.change(screen.getByLabelText('Draft for this terminal'),{target:{value:'held unsent draft'}});
  fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'codex'}});
  expect(screen.queryByText(t('agentsHistoryNotice'))).toBeNull();expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));await screen.findByText(/Hello/);
  expect(invoke).toHaveBeenCalledWith('agent_transcript',{sessionId:source.sessionId,agent:'codex',path:'/manual/codex.jsonl',offset:0},expect.anything());
  expect(screen.getByLabelText('Draft for this terminal')).toHaveProperty('value','held unsent draft');
});
it('does not prefill or renew a stale original reported source on a new Chat mount',async()=>{
  const source=reportedSource();revokeReportedSource();render(<ChatPanel sessionId={source.sessionId} reportedHistory={source}/>);
  expect(screen.getByLabelText('Transcript path')).toHaveProperty('value','');expect(screen.queryByText(t('agentsHistoryNotice'))).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Find transcripts'}));await act(async()=>{});expect(invoke).not.toHaveBeenCalled();
});
it('does not carry reported-source prefill or read authority into a different session on the same Chat mount',async()=>{
  const source=reportedSource();const view=render(<ChatPanel sessionId={source.sessionId} reportedHistory={source}/>);
  view.rerender(<ChatPanel sessionId="different-ssh" reportedHistory={source}/>);
  expect(screen.getByLabelText('Transcript path')).toHaveProperty('value','');expect(screen.queryByText(t('agentsHistoryNotice'))).toBeNull();
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/manual/new-path'}});fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));
  await act(async()=>{});expect(invoke).not.toHaveBeenCalled();
});
it.each(['success','failure'] as const)('drops reported-file pending read %s on the same old Chat mount after revoke/reunlock',async outcome=>{
  const source=reportedSource();let finish!:(value:unknown)=>void,fail!:(error:unknown)=>void;
  vi.mocked(invoke).mockImplementationOnce(()=>new Promise((yes,no)=>{finish=yes;fail=no;}));
  render(<ChatPanel sessionId={source.sessionId} reportedHistory={source}/>);fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));
  await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1));
  await act(async()=>{revokeReportedSource();if(outcome==='success')finish(page);else fail('obsolete reported-file failure');});
  expect(screen.queryByText(/Hello/)).toBeNull();expect(screen.queryByRole('alert')).toBeNull();expect(invoke).toHaveBeenCalledTimes(1);
});
it.each(['en','pt-BR','es'])('explains reported provenance and explicit Open in %s without reading',async locale=>{
  const source=reportedSource();
  try {
    await uiI18n.changeLanguage(locale);render(<ChatPanel sessionId={source.sessionId} reportedHistory={source}/>);
    expect(screen.getByText(t('agentsHistoryNotice'))).toBeTruthy();expect(screen.getByRole('button',{name:t('chatOpen')})).toBeTruthy();expect(invoke).not.toHaveBeenCalled();
  } finally {await uiI18n.changeLanguage('en');}
});

it.each(['chosen','foreign'])('publishes only the selected OpenCode conversation (returned session=%s)', async branchId=>{
  const response={...page,agent:'opencode',view:'active_branch',nextOffset:0,branchId,truncated:false};
  vi.mocked(invoke).mockResolvedValueOnce({...response,messages:[{...message,blocks:[{type:'text',text:'Before rewind'}]}]});
  if(branchId==='chosen')vi.mocked(invoke).mockResolvedValueOnce({...response,messages:[{...message,id:'new',blocks:[{type:'tool_result',id:'tool',text:'Current tool failure',status:'failed',isError:true}]}]});
  render(<ChatPanel sessionId="opencode-host"/>);
  fireEvent.change(screen.getByLabelText('Agent'),{target:{value:'opencode'}});
  expect(screen.getByLabelText('View')).toHaveProperty('value','records');
  fireEvent.change(screen.getByLabelText('View'),{target:{value:'conversation'}});
  fireEvent.change(screen.getByLabelText('Transcript path'),{target:{value:'/owned/opencode.db'}});
  fireEvent.change(screen.getByLabelText(t('chatSessionId')),{target:{value:'chosen'}});
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Open transcript'}));
  if(branchId!=='chosen') {
    await screen.findByRole('alert');
    expect(screen.queryByText('Before rewind')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.every(([command])=>command==='agent_transcript')).toBe(true);
    return;
  }
  await screen.findByText('Before rewind');
  expect(screen.getByRole('checkbox',{name:t('chatOpencodeFollow')})).toBeTruthy();
  expect(screen.queryByLabelText(t('chatFollow'))).toBeNull();
  expect(screen.queryByLabelText(t('chatImageInclude'))).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Refresh new messages'}));await screen.findByText('Current tool failure');
  expect(screen.queryByText('Before rewind')).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith('agent_transcript',{sessionId:'opencode-host',agent:'opencode',path:'/owned/opencode.db',transcriptSessionId:'chosen',view:'conversation',offset:0},{headers:{'X-Lazysh-Access':expect.any(String)}});
  expect(vi.mocked(invoke).mock.calls.every(([command])=>command==='agent_transcript')).toBe(true);
});


it.each([
  [{type:'text',text:'Agent response failed; inspect the host agent terminal'},'unknown','This content is not available in the recorded conversation.'],
  [{type:'text',text:'Agent response failed; error details unavailable.',responseFailure:'authentication'},'authentication','The provider rejected authentication.'],
  [{type:'text',text:'Agent response failed; error details unavailable.',responseFailure:'provider'},'provider','The provider request failed.'],
] as const)('renders a recorded OpenCode response error as a native status (%s)',async(block,reason,description)=>{
  const response={...page,agent:'opencode',view:'active_branch',branchId:'selected',nextOffset:0,truncated:false,
    messages:[{id:'p',role:'user',blocks:[{type:'text',text:'Owned request'}]},{...message,blocks:[{...block}]}]};
  expect(parseTranscript(structuredClone(response)).messages[1].blocks[0].responseFailure).toBe(reason);
  vi.mocked(invoke).mockImplementation(async(command)=>command==='agent_transcript'?structuredClone(response):undefined);
  render(<ChatPanel sessionId="owned-opencode" shown bound={{agent:'opencode',path:'/owned/opencode.db',transcriptSessionId:'selected'}} timeline/>);
  const status=await screen.findByRole('status',{name:'Agent response failed'});
  expect(status.textContent).toContain(description);
  expect(document.body.textContent).not.toContain('inspect the host agent terminal');
});

it('does not treat arbitrary or foreign response error metadata as an OpenCode failure',()=>{
  const response={...page,agent:'opencode',view:'active_branch',branchId:'selected',nextOffset:0,truncated:false};
  const parse=(block:object,fields:object={},role='assistant')=>parseTranscript({...response,...fields,messages:[{...message,role,blocks:[block]}]}).messages[0].blocks[0];
  const actual={type:'text',text:'Agent response failed; error details unavailable.',responseFailure:'provider'};
  for(const block of [{...actual,responseFailure:'private'},{...actual,text:'ordinary response'},{...actual,type:'thinking'}])expect(parse(block).responseFailure).toBeUndefined();
  expect(parse(actual,{agent:'codex'}).responseFailure).toBeUndefined();
  expect(parse(actual,{},'user').responseFailure).toBeUndefined();
  expect(parse({type:'text',text:'ordinary response'}).text).toBe('ordinary response');
});

it('requires bounded OpenCode projection metadata and valid error-result blocks',()=>{
  const response={...page,agent:'opencode',view:'active_branch',branchId:'selected',nextOffset:0,truncated:false,
    messages:[{...message,blocks:[{type:'image',text:'Host attachment',id:'call',status:'failed'},
      {type:'tool_result',text:'Tool failed',id:'call',status:'failed',isError:true}]}]};
  expect(parseTranscript(response)).toEqual(response);
  for(const invalid of [{branchId:''},{branchId:'selected\n'},{branchId:'x'.repeat(257)},
    {branchId:undefined},{truncated:undefined},{hasMore:true},{nextOffset:1}]) {
    expect(()=>parseTranscript({...response,...invalid})).toThrow();
  }
  expect(()=>parseTranscript({...response,messages:[{...message,blocks:[{type:'image',text:'File',isError:true}]}]})).toThrow('Invalid recorded tool error');
});

it.each(['en','pt-BR','es'])('labels explicit Codex recorded follow accurately in %s',async locale=>{
  try {
  await uiI18n.changeLanguage(locale);
  vi.mocked(invoke).mockResolvedValue({...page,agent:'codex',view:'active_branch'});
  render(<ChatPanel sessionId="codex-recorded"/>);
  fireEvent.change(screen.getByLabelText(t('chatAgent')),{target:{value:'codex'}});
  fireEvent.change(screen.getByLabelText(t('chatView')),{target:{value:'conversation'}});
  fireEvent.change(screen.getByLabelText(t('chatPath')),{target:{value:'/owned/codex.jsonl'}});
  fireEvent.click(screen.getByRole('button',{name:t('chatOpen')}));
  expect(await screen.findByRole('checkbox',{name:t('chatCodexFollow')})).toHaveProperty('checked',false);
  expect(screen.queryByRole('button',{name:/approve|deny|stop/i})).toBeNull();
  expect(invoke).toHaveBeenCalledWith('agent_transcript',expect.objectContaining({agent:'codex',view:'conversation',offset:0}),expect.anything());
  } finally {await uiI18n.changeLanguage('en');}
});
it('admits Codex recorded command failures only in a reconstructed conversation',()=>{
  const response={...page,agent:'codex',view:'active_branch',messages:[{...message,blocks:[{type:'tool_result',id:'call',text:'literal failed output',isError:true}]}]};
  expect(parseTranscript(response)).toEqual(response);
  for(const view of ['record_stream',undefined])expect(()=>parseTranscript({...response,view})).toThrow('Invalid recorded tool error');
  for(const isError of ['false',null,0])expect(()=>parseTranscript({...response,messages:[{...message,blocks:[{...response.messages[0].blocks[0],isError}]}]})).toThrow('Invalid recorded tool error');
});

it('keeps old assistant text as a fallback when recorded async question metadata is malformed or not Codex history',()=>{
  const question={id:'["request_user_input_async","call",0]',title:'Which color?',options:['Red']};
  const base={...page,agent:'codex',view:'active_branch'};
  const parsed=(value:unknown,agent='codex',role='assistant')=>parseTranscript({...base,agent,messages:[{...message,role,blocks:[{type:'text',text:'Original recorded text',recordedAsyncQuestions:value}]}]}).messages[0].blocks[0];
  expect(parsed([question]).recordedAsyncQuestions).toEqual([question]);
  for(const value of [[question,question],[{...question,options:['x'.repeat(4097)]}],[{...question,title:''}],Array.from({length:33},(_,index)=>({...question,id:String(index)}))]){
    expect(parsed(value)).toEqual({type:'text',text:'Original recorded text'});
  }
  expect(parsed([question],'claude')).toEqual({type:'text',text:'Original recorded text'});
  expect(parsed([question],'codex','user')).toEqual({type:'text',text:'Original recorded text'});
});

it("keeps a pasted draft over the limit whole and refuses to stage it", async () => {
  const staged = vi.fn(); window.addEventListener("lazysh-prompt-draft", staged);
  render(<ChatPanel sessionId="ssh-specific" />);
  const input = screen.getByLabelText("Draft for this terminal"), pasted = "x".repeat(65_600);
  await userEvent.click(input); await userEvent.paste(pasted);
  expect(input).toHaveProperty("value", pasted);
  expect(screen.getByRole("alert").textContent).toContain("65,536");
  expect(screen.getByRole("button", { name: "Stage in terminal" })).toHaveProperty("disabled", true);
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true }); expect(staged).not.toHaveBeenCalled();
  window.removeEventListener("lazysh-prompt-draft", staged);
});
