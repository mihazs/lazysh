import type {Page} from '@playwright/test';
import type {mountAgentWorkHarness} from './AgentWorkHarness';
declare global {interface Window {agentWork:ReturnType<typeof mountAgentWorkHarness>; agentReads:{agent?:string;path?:string}[]}}

/** Opens the Agent view's timeline reader on a synthetic conversation of `agent` (Claude Code unless told otherwise) made of `messages`; `extra` adds page fields such as `work`; `children` maps a transcript path to the messages of that conversation. */
export async function openAgentWork(page: Page, messages: unknown[], extra: Record<string, unknown> = {}, children: Record<string, unknown[]> = {}, agent: 'claude' | 'codex' | 'gemini' = 'claude', withEnter = false) {
  await page.goto('/');
  await page.evaluate(([messages, extra, children, agent]) => {
    window.agentReads = [];
    Object.defineProperty(window, '__TAURI_INTERNALS__', {configurable: true, value: {invoke: async (_command: string, args: {path?: string; agent?: string}) => (window.agentReads.push({agent: args.agent, path: args.path}), args.path && children[args.path]
      ? {schemaVersion: 1, agent, view: 'active_branch', messages: children[args.path], nextOffset: 1, hasMore: false}
      : {schemaVersion: 1, agent, view: 'active_branch', messages, nextOffset: 1, hasMore: false, ...extra})}});
  }, [messages, extra, children, agent] as const);
  await page.evaluate(async ([agent, withEnter]) => {
    const {mountAgentWorkHarness} = await import('/e2e/fixtures/AgentWorkHarness.tsx');
    window.agentWork = mountAgentWorkHarness(agent, withEnter);
  }, [agent, withEnter] as const);
}

/** The background-work panel with its list of sub-agents opened. */
export async function openWorkList(page: Page) {
  const panel = page.getByRole('region', {name: 'Background work'});
  await panel.getByRole('button', {name: '1 running'}).click();
  return panel;
}
