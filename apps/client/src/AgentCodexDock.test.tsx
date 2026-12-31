// @vitest-environment jsdom
import {fireEvent, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {advance, calls, mountDock, useAgentViewHarness} from './test/agentViewHarness';
import {tmuxPaneReply} from './test/tmuxChat';
import type {AgentSession} from './AgentPanel';
import AgentCodexDock from './AgentCodexDock';
vi.mock('@tauri-apps/api/core', async original => ({...await original<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn()}));

const hash = 'a'.repeat(64);
const approval = {kind: 'command', id: 3, hash, detail: 'make deploy\ncwd: /work', decisions: ['accept', 'decline', 'cancel']};
const question = {kind: 'question', id: 4, hash, fields: [{key: 'color', type: 'string', title: 'Color', description: 'Which color?', required: true, custom: true, options: [{value: 'Red', label: 'Red'}]}]};
const report: AgentSession = {sessionId: '0199c0de-0000-7000-8000-000000000001', agent: 'Codex', project: '/work', state: 'needs_attention', updatedAt: new Date().toISOString(), summary: 'Permission requested', paneId: '%3', eventCount: 2};

function host(state: {requests: unknown[]; available?: boolean; pane?: string; reply?: unknown}) {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'codex_service_list') return {schemaVersion: 1, service: {available: state.available ?? true}, turnId: 't1', requests: state.requests};
    if (command === 'tmux_chat') return tmuxPaneReply(command, args, state.pane);
    if (command === 'agent_snapshot') return {schemaVersion: 1, sessions: [report]};
    if (command === 'record_dialog_approval') return {schemaVersion: 1};
    if (command === 'codex_service_reply' || command === 'codex_service_interrupt') return state.reply ?? {schemaVersion: 1, accepted: true};
    throw new Error(`Unexpected ${command}`);
  });
}
const mount = () => mountDock(AgentCodexDock, report);
const dock = () => screen.getByRole('region', {name: 'Codex requests'});
const press = async (name: string) => { fireEvent.click(within(dock()).getByRole('button', {name})); await advance(50); };
const sent = {sessionId: 'ssh', agentSessionId: report.sessionId};
useAgentViewHarness();

describe('the Codex daemon card', () => {
  it('answers exactly the listed approval and records it in the approval history', async () => {
    host({requests: [approval]});
    await mount();
    expect(within(dock()).getByText(/make deploy/)).toBeTruthy();
    // Only the decisions Codex offers for this request.
    expect(within(dock()).queryByRole('button', {name: 'Allow for this session'})).toBeNull();
    await press('Allow once');
    expect(calls('codex_service_reply')).toEqual([{...sent, id: 3, expectedHash: hash, decision: 'accept'}]);
    expect(calls('record_dialog_approval')).toEqual([expect.objectContaining({agent: 'codex', decision: 'allow', paneId: '%3'})]);
    host({requests: []});
    await advance(4000);
    expect(screen.queryByRole('region', {name: 'Codex requests'})).toBeNull();
  });

  it('sends a typed answer to the question, and stops the turn only on the second press', async () => {
    host({requests: [question]});
    await mount();
    fireEvent.change(within(dock()).getByRole('textbox', {name: 'Another answer'}), {target: {value: 'teal'}});
    await press('Send answer');
    expect(calls('codex_service_reply')).toEqual([{...sent, id: 4, expectedHash: hash, answer: '{"color":"teal"}'}]);
    expect(calls('record_dialog_approval')).toEqual([]);
    await press('Request stop');
    expect(calls('codex_service_interrupt')).toEqual([]);
    await press('Tap again to stop the agent');
    expect(calls('codex_service_interrupt')).toEqual([{...sent, turnId: 't1'}]);
  });

  it('says why nothing was answered, and sends nothing to a pane that changed', async () => {
    host({requests: [approval], reply: {schemaVersion: 1, accepted: false, reason: 'gone'}});
    await mount();
    await press('Reject');
    expect(within(dock()).getByRole('status').textContent).toMatch(/already answered/);
    expect(calls('record_dialog_approval')).toEqual([]);
    host({requests: [approval], pane: '%9'});
    await press('Reject');
    expect(calls('codex_service_reply')).toHaveLength(1);
    expect(within(dock()).getByRole('status').textContent).toMatch(/no longer shows this Codex session/);
  });

  it('shows nothing without a daemon', async () => {
    host({requests: [approval], available: false});
    await mount();
    expect(screen.queryByRole('region', {name: 'Codex requests'})).toBeNull();
  });
});
