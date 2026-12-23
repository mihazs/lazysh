// @vitest-environment jsdom
import {invoke} from '@tauri-apps/api/core';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,render} from '@testing-library/react';
import {Profiler} from 'react';
import recorded from '../bench/fixtures/agent-page-typical.json';
import ChatPanel from './ChatPanel';
import {forgetConversations} from './agentConversationCache';
import {answerTranscripts} from './test/boundTranscript';
import * as injected from './chatInjected';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));
vi.mock('./chatInjected',async original=>{const real=await original<typeof import('./chatInjected')>();return {...real,projectMessages:vi.fn(real.projectMessages)};});

// Syntax colours load the highlighter with a real dynamic import and land in one extra commit whenever it resolves, which depends on machine load, not on fake timers.
// They stay pending here so the budget counts only what opening the conversation renders; ChatCode.test.tsx covers the colours.
vi.mock('./syntax',async original=>({...await original<typeof import('./syntax')>(),highlight:vi.fn(()=>new Promise<never>(()=>{}))}));

// Deterministic guardrails for the cost of opening the Agent view's conversation (docs/reference/agent-view-performance.md, #1459):
// counts of renders, projection passes and host reads on the page the real companion recorded for the seeded fixture. No wall-clock budget.
const settle=()=>act(async()=>{await vi.advanceTimersByTimeAsync(0);});
// A long first read paints its newest turn and mounts the older ones two frames later.
const reveal=()=>act(async()=>{await vi.advanceTimersByTimeAsync(64);});
let commits=0,answer:unknown=recorded;
function open() {
  return render(<Profiler id="chat" onRender={()=>{commits++;}}><ChatPanel sessionId="budget" shown bound={{agent:'claude',path:'/host/a.jsonl'}} timeline allowStage={false}/></Profiler>);
}
const reads=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='agent_transcript').length;
const projections=()=>vi.mocked(injected.projectMessages).mock.calls.length;
beforeEach(()=>{answer=recorded;answerTranscripts(()=>answer);forgetConversations();commits=0;vi.mocked(injected.projectMessages).mockClear();});
afterEach(()=>{cleanup();vi.useRealTimers();});

describe('a recorded 100 message conversation',()=>{
  it('opens with one host read, a bounded number of message projections and a bounded number of commits',async()=>{
    open();await settle();await reveal();
    expect(document.querySelectorAll('.agent-bubble').length).toBeGreaterThan(0);
    // Measured 2026-12-22: 7 commits (two of them mount the turns older than the newest), 3 projections, 1 read. A regression that renders or projects more often fails here.
    expect(reads()).toBe(1);expect(projections()).toBeLessThanOrEqual(3);expect(commits).toBeLessThanOrEqual(7);
  });

  it('constructs a timestamp formatter once per render, not once for every visible message', async () => {
    const Original = Intl.DateTimeFormat;
    const formatter = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      open(); await settle(); await reveal();
      const stamps = [...document.querySelectorAll<HTMLTimeElement>('.agent-stamp')];
      expect(stamps.length).toBeGreaterThan(10);
      const dates = new Original('en', {dateStyle: 'medium', timeStyle: 'short'});
      for (const stamp of stamps) expect(stamp.textContent).toContain(dates.format(Date.parse(stamp.dateTime)));
      const stampFormatters = formatter.mock.calls.filter(([, options]) => options?.dateStyle === 'medium' && options.timeStyle === 'short');
      expect(stampFormatters.length).toBeLessThanOrEqual(commits);
    } finally { formatter.mockRestore(); }
  });

  it('paints the newest turn of a first open before it mounts the older turns, without asking for an earlier page',async()=>{
    open();await settle();
    const first=document.querySelectorAll('.agent-turn');
    expect(first).toHaveLength(1);
    await reveal();
    const turns=document.querySelectorAll('.agent-turn');
    expect(turns.length).toBeGreaterThan(1);
    expect(turns[turns.length-1]).toBe(first[0]);
    expect(reads()).toBe(1);
  });

  it('takes one more message with one more read, one projection and a bounded number of commits',async()=>{
    open();await settle();await reveal();
    const [opened,projected,read]=[commits,projections(),reads()];
    const next={...recorded,messages:[...recorded.messages.slice(1),{id:'budget-new',role:'assistant',blocks:[{type:'text',text:'One more answer'}]}]};
    answer=next;
    await act(async()=>{await vi.advanceTimersByTimeAsync(10_000);});
    expect(document.body.textContent).toContain('One more answer');
    // Measured: 3 commits, 1 projection, 1 read for the whole poll.
    expect(reads()-read).toBe(1);expect(projections()-projected).toBe(1);expect(commits-opened).toBeLessThanOrEqual(3);
  });
});
