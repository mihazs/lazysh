import {describe, expect, it} from 'vitest';
import {createHash} from 'node:crypto';
import {liftDialog} from './agentDialogLift';
import {liftCodexDialog} from './agentDialogLiftCodex';
import {dialogScreen, onTmux, runsOn} from './test/agentDialogScreens';

const cases = [
  {file:'claude-2.1.326-firstrun-trust-permissions', lift:liftDialog, title:'Accessing workspace:', footer:'Enter to confirm · Esc to cancel',
    selected:' ❯ No, exit', other:'   Yes, I trust this folder', marker:'❯', warning:'Bash(echo owned)'},
  {file:'codex-0.175.0-trust-repository-narrow', lift:liftCodexDialog, title:'Folder access', footer:'enter continue · esc back · ^c quit',
    selected:'› 1. Trust and continue', other:'  2. Back to Agent Command Center', marker:'›', warning:'the repository root:'},
];
describe.each(cases)('complete trust screen ($file)', ({file,lift,title,footer,selected,other,marker,warning}) => {
  const rows = dialogScreen(file);
  const start = rows.findIndex(row => row.trim() === title), end = rows.findIndex(row => row.trim() === footer);
  it('keeps the entire warning and exact title-through-footer rows stable through a highlight change', () => {
    const result = lift(onTmux(rows));
    expect(result).toMatchObject({kind:'dialog', dialog:{title, highlighted:0, rows:rows.slice(start,end+1)}});
    if(result.kind !== 'dialog') throw new Error('trust card absent');
    expect(result.dialog.body).toEqual(rows.slice(start+1,rows.indexOf(selected)).map(row=>row.trim()).filter(Boolean));
    expect(result.dialog.body.join('\n')).toContain(warning);
    expect(runsOn(onTmux(rows), result.dialog.rows)).toBe(1);
    const moved = rows.map(row => row === selected ? row.replace(marker,' ') : row === other ? row.replace(/^ ( *) /, (_match, indent) => indent+marker+' ') : row);
    expect(lift(moved)).toMatchObject({kind:'dialog',dialog:{highlighted:1,signature:result.dialog.signature}});
  });
  it.each([
    ['clipped title', rows.slice(start+1)],
    ['missing warning context', rows.filter(row=>!row.includes('able to read') && !row.includes('permission settings'))],
    ['changed footer', rows.map(row=>row.includes(footer) ? ' enter confirm · esc back' : row)],
    ['both rows highlighted', rows.map(row=>row===other ? row.replace(/^ ( *) /, (_match, indent) => indent+marker+' ') : row)],
    ['oversized UTF-8 row', [...rows.slice(0,start+2), ' '+ 'é'.repeat(1001), ...rows.slice(start+2)]],
    ['oversized warning', [...rows.slice(0,start+2), ...Array(48).fill(' warning'), ...rows.slice(start+2)]],
    ['new output below the footer', [...rows,'another prompt']],
  ])('refuses %s rather than guessing from a generic list', (_name, changed) => {
    expect(lift(changed)).toEqual({kind:'unliftable'});
  });
});

// The shared @rows fragments in these recorded fixtures must reconstruct the exact
// sanitized capture bytes, including indentation and observed terminal wrapping.
it.each([
  ['claude-2.1.326-firstrun-trust-permissions', '557c027cca5ac5a0495542960f83f5beb243278a5ad58675d030d8bb216ce049'],
  ['claude-2.1.326-firstrun-trust-permissions-clipped', '9f6f52b9966d6fd9facba60d0a097cb5ee9405df804e0f93644d3eeeda6d5691'],
  ['codex-0.175.0-trust-repository', '74236c476b6577845e659cde81097d2d41142e0ed93a7bd6937ad068846fa8a2'],
  ['codex-0.175.0-trust-repository-narrow', '3d6a3b57f989f645ad59e538c93b4a623b827b35a9b1036b6f0f225ff23db477'],
])('reconstructs captured %s byte for byte', (file, expected) => {
  expect(createHash('sha256').update(dialogScreen(file).join('\n')).digest('hex')).toBe(expected);
});
