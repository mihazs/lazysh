import type {Page} from '@playwright/test';
import type {mountAgentWorkHarness} from './AgentWorkHarness';
declare global {interface Window {agentWork:ReturnType<typeof mountAgentWorkHarness>; agentReads:{agent?:string;path?:string}[]}}

/** Opens the Agent view's timeline reader on a synthetic conversation of `agent` (Claude Code unless told otherwise) made of `messages`; `extra` adds page fields such as `work`; `children` maps a transcript path to the messages of that conversation. */
export async function openAgentWork(page: Page, messages: unknown[], extra: Record<string, unknown> = {}, children: Record<string, unknown[]> = {}, agent: 'claude' | 'codex' | 'gemini' = 'claude') {
  await page.goto('/');
  await page.evaluate(([messages, extra, children, agent]) => {
    window.agentReads = [];
    Object.defineProperty(window, '__TAURI_INTERNALS__', {configurable: true, value: {invoke: async (_command: string, args: {path?: string; agent?: string}) => (window.agentReads.push({agent: args.agent, path: args.path}), args.path && children[args.path]
      ? {schemaVersion: 1, agent, view: 'active_branch', messages: children[args.path], nextOffset: 1, hasMore: false}
      : {schemaVersion: 1, agent, view: 'active_branch', messages, nextOffset: 1, hasMore: false, ...extra})}});
  }, [messages, extra, children, agent] as const);
  await page.evaluate(async agent => {
    const {mountAgentWorkHarness} = await import('/e2e/fixtures/AgentWorkHarness.tsx');
    window.agentWork = mountAgentWorkHarness(agent);
  }, agent);
}

/** The background-work panel with its list of sub-agents opened. */
export async function openWorkList(page: Page) {
  const panel = page.getByRole('region', {name: 'Background work'});
  await panel.getByRole('button', {name: '1 running'}).click();
  return panel;
}

/** The composer publishes its bound input and the view vouches for the pane; here both are stood in for, and `sentStops` reads what a Stop sent. */
export async function standInTaskInput(page: Page) {
  await page.evaluate(async () => {
    const {publishComposerControl, publishTaskGuard} = await import('/src/agentDialogAnswer.ts');
    const sent: string[] = [];
    (window as unknown as {sent: string[]}).sent = sent;
    publishComposerControl('fixture-host', {ready: true, busy: false, failed: false, send() {}, stop() {}, retry() {}, cycleMode: async () => undefined, answer: async answer => {if (answer.kind === 'send') sent.push(answer.text); return true;}});
    publishTaskGuard('fixture-host', async () => true);
  });
}
export const sentStops = (page: Page) => page.evaluate(() => (window as unknown as {sent: string[]}).sent);
