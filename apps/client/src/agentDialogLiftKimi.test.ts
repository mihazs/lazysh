import {describe, expect, it} from 'vitest';
import {liftKimiDialog} from './agentDialogLiftKimi';
import {dialogScreen} from './test/agentDialogScreens';

const approval = dialogScreen('kimi-code-2.11.0-approval'), edit = dialogScreen('kimi-code-2.12.0-approval-edit');

describe('liftKimiDialog on recorded Kimi Code approvals', () => {
  it('reads the call and its four rows, keeps the feedback row in the terminal and offers no Cancel', () => {
    expect(liftKimiDialog(approval)).toMatchObject({kind: 'dialog', dialog: {title: 'Run this command?', highlighted: 0, noCancel: true,
      body: ['cwd: /home/dev/proj', 'Dangerous: recursive delete', '$ rm -rf build'],
      options: [{label: 'Approve once'}, {label: 'Approve for this session', remember: true}, {label: 'Reject'}, {label: 'Reject with feedback', unavailable: true}]}});
  });
  // 2.12.0 drew both of these: the field `Reject with feedback` opens, and a changed line wider than the panel.
  it('answers nothing from the feedback field or from a file row the panel cut', () => {
    const typing = approval.map(row => row.replace('▶ 1.', '  1.').replace('  4.', '▶ 4.').replace(/↑\/↓ select .*/, 'Type feedback · ↵ submit.'));
    expect(liftKimiDialog(typing).kind).toBe('unliftable');
    expect(liftKimiDialog(edit).kind).toBe('dialog');
    expect(liftKimiDialog(edit.map(row => row.replace('1 + beta', '1 + beta yyyyyyyy...'))).kind).toBe('unliftable');
  });
  it('reads no approval that text follows, such as one an agent printed above its input box', () => {
    expect(liftKimiDialog([...approval, ...dialogScreen('kimi-code-2.6.3-idle')]).kind).toBe('none');
  });
  it('reads no approval with a row it does not know', () => {
    expect(liftKimiDialog(approval.map(row => row.replace('3. Reject', '3. Deny'))).kind).toBe('unliftable');
  });
});
