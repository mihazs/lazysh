import {expect, it} from 'vitest';
import {approvalAnswer} from './agentDialogApproval';
import type {LiftedDialog} from './agentDialogLift';

const dialog = (title: string, id?: string) => ({id, title, signature: title}) as LiftedDialog;
const plan = dialog('Claude has written up a plan and is ready to execute. Would you like to proceed?', 'list');

it.each([
  ['Claude Code', plan, 'Yes, manually approve edits', 'allow'],
  ['Claude Code', plan, undefined, 'deny'],
  // Opens a text box: nothing is decided yet.
  ['Claude Code', plan, 'Tell Claude what to change', undefined],
  ['Codex', dialog('Would you like to make the following edits?'), 'No, and tell Codex what to do differently (esc)', 'deny'],
  ['OpenCode', dialog('Permission required', 'permission'), 'Allow once', 'allow'],
  ['Codex', dialog('Update Model Permissions', 'permissions'), undefined, undefined],
  ['Claude Code', dialog('Accessing workspace:', 'folder-trust'), 'Yes, I trust this folder', undefined],
])('reads the decision of %s on a dialog', (agent, shown, option, decision) => {
  expect(approvalAnswer(agent, shown, option)?.decision).toBe(decision);
});
