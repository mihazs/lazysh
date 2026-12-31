// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {codexModelWindow, dialogScreen, fakeTerminal, memoryFocusScreen, memoryToggleScreen, modelScreen, onTmux} from './test/agentDialogScreens';
import {mountPicker} from './test/mountPicker';
import {act, cleanup, configure, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import AgentPickerDock from './AgentPickerDock';
import {publishComposerControl, publishQuestionCard} from './agentDialogAnswer';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';
import {t} from './i18n/core';

configure({asyncUtilTimeout: 5000});
const fixture = dialogScreen, model = modelScreen;
const closed = fixture('model-closed');

const answers: DialogAnswer[] = [];
/** The keys sent, without the rows each pick names. */
const keys = () => answers.map(body => body.kind === 'pick' ? {kind: body.kind, rows: body.rows, enter: body.enter} : body);
/** The card is gone and the one key that went out is Enter on the highlighted row. */
const closedByOneEnter = async () => {await waitFor(() => expect(screen.queryByRole('region')).toBeNull()); expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]);};
/** The rows of the /model dialog as a card reads them: from its title to its footer. */
const modelRows = (rows: string[]) => rows.slice(rows.findIndex(row => row.includes('Select model')), rows.findIndex(row => row.includes('Enter to set as default')) + 1).map(row => row.trimEnd());
let screenOf: ReturnType<typeof fakeTerminal>;
let ahead = 0;
/** The bound input of a pane running the picker: arrow keys move the highlight on screen, Enter and Escape close it. */
/** Publishes a bound input whose answers are `answer`, as the composer of a pane would. */
function bindTo(answer: TerminalControl['answer'],freshTheme?:boolean,hookTrust?:boolean) {
  const control: TerminalControl = {ready: true, busy: false, failed: false, memoryFocus:true, send: vi.fn(), stop: vi.fn(), retry: vi.fn(), answer, cycleMode: vi.fn(async () => undefined),freshTheme,hookTrust};
  act(() => publishComposerControl('s', control));
}
function bind(react = true) {
  answers.length = 0; ahead = 0;
  const answer = vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (!react) return true;
    if (body.kind === 'pick' && !body.enter) {ahead += body.rows; screenOf.set(model(5 + ahead));}
    else screenOf.set(closed);
    return true;
  });
  bindTo(answer);
  return answer;
}
function mount(rows: string[], props: Partial<Parameters<typeof AgentPickerDock>[0]> = {}) {
  const {screenOf: made, ...rest} = mountPicker(rows, props);
  screenOf = made;
  return rest;
}
/** Taps an option as soon as it can be answered, then waits for the card to go with its dialog. */
async function chooseAndClose(name: string) {
  await waitFor(() => expect(option(name).disabled).toBe(false));
  fireEvent.click(option(name));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
}
const option = (name: string) => screen.getByRole('button', {name: new RegExp(`^${name}`)}) as HTMLButtonElement;
beforeEach(() => {bind();});
afterEach(() => {act(() => {publishComposerControl('s', undefined); publishQuestionCard('s', false);}); cleanup();});

it('shows the open /model dialog as options with the highlighted one marked, and its footer', async () => {
  mount(model(5));
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getByRole('heading', {name: 'Select model'})).toBeTruthy();
  expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Sonnet')]));
  expect(option('Haiku').getAttribute('aria-current')).toBe('true');
  expect(option('Opus').getAttribute('aria-current')).toBeNull();
  expect(card.textContent).toContain('Enter to set as default');
});

it('moves the highlight, reads it back, and only then presses Enter, once', async () => {
  const onApproval = vi.fn();
  mount(model(5), {onApproval});
  await waitFor(() => expect(option('Sonnet').disabled).toBe(false));
  fireEvent.click(option('Sonnet'));
  // The card goes with the dialog it answered.
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: -1, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
  // Each key names the dialog it is sent to, for the host to compare with the pane just before pressing it: the dialog as it was
  // tapped, then as read back with the chosen option highlighted.
  expect(answers.map(body => body.kind === 'pick' ? body.seen : undefined)).toEqual([modelRows(model(5)), modelRows(model(4))]);
  expect(modelRows(model(5))).not.toEqual(modelRows(model(4)));
  // A model picker is not an approval.
  await act(async () => {await new Promise(resolve => setTimeout(resolve, 400));});
  expect(onApproval).not.toHaveBeenCalled();
});

const expectStalePick = async (name: string) => {
  fireEvent.click(option(name));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t('agentPickerStale')));
  expect(keys()).toEqual([]);
};

it('does not select a memory file if focus moves onto the Auto-memory toggle after the card was drawn', async () => {
  mount(onTmux(fixture('claude-2.1.326-memory-project')));
  await waitFor(() => expect(option('Project instructions').disabled).toBe(false));
  screenOf.set(onTmux(memoryToggleScreen()), false);
  await expectStalePick('Project instructions');
});

it.each([true, false])('sends one guarded Space on the focused memory toggle (initially on: %s)', async enabled => {
  mount(onTmux(memoryToggleScreen(enabled)));
  bindTo(async body => {answers.push(body); screenOf.set(onTmux(memoryToggleScreen(!enabled))); return true;});
  const action = enabled ? 'Turn Auto-memory off' : 'Turn Auto-memory on';
  await waitFor(() => expect(option(action).disabled).toBe(false));
  fireEvent.click(option(action));
  await waitFor(() => expect(option(enabled ? 'Turn Auto-memory on' : 'Turn Auto-memory off')).toBeTruthy());
  expect(answers).toEqual([{kind: 'pick', rows: 0, enter: false, space: true, seen: expect.arrayContaining([`   ❯ Auto-memory  ${enabled ? 'on' : 'off'}`, '   ↑/↓ to navigate · Space to toggle · Esc to close'])}]);
});

it.each([false, true])('refuses a stale memory toggle (file focus: %s)', async fileFocus => {
  mount(onTmux(memoryToggleScreen()));
  await waitFor(() => expect(option('Turn Auto-memory off').disabled).toBe(false));
  screenOf.set(onTmux(fileFocus ? fixture('claude-2.1.326-memory') : memoryToggleScreen(false)), false);
  await expectStalePick('Turn Auto-memory off');
});

it('moves from the last memory file to the switch with one verified key per row, showing both groups', async () => {
  let selected=2,focus:'files'|'toggle'='files';
  const rows=()=>onTmux(memoryFocusScreen(focus,selected));
  const {guard}=mount(rows());
  bindTo(async body=>{
    answers.push(body);
    expect(body.kind).toBe('pick');
    if(body.kind!=='pick')return false;
    expect(body).toMatchObject({rows:focus==='files'?-1:1,enter:false});
    expect(body.seen).toContain(rows().find(row=>row.includes('to close')));
    if(focus==='toggle')focus='files';else if(selected>0)selected--;else focus='toggle';
    screenOf.set(rows());return true;
  });
  await waitFor(()=>expect(option('Focus Auto-memory').disabled).toBe(false));
  fireEvent.click(option('Focus Auto-memory'));
  await waitFor(()=>expect(option('Turn Auto-memory off').disabled).toBe(false));
  expect(screen.getByText('Project instructions')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Project instructions'})).toBeNull();
  expect(keys()).toEqual(Array(3).fill({kind:'pick',rows:-1,enter:false}));
  expect(guard).toHaveBeenCalledTimes(3);
  fireEvent.click(option('Focus memory files'));
  await waitFor(()=>expect(option('User instructions').disabled).toBe(false));
  expect(keys().at(-1)).toEqual({kind:'pick',rows:1,enter:false});
});

it('opens a memory file only after verifying each intermediate selected row', async () => {
  let selected=2;
  mount(onTmux(memoryFocusScreen('files',selected)));
  bindTo(async body=>{
    answers.push(body);
    if(body.kind!=='pick')return false;
    if(body.enter){expect(selected).toBe(0);screenOf.set(closed);}
    else {expect(body.rows).toBe(-1);screenOf.set(onTmux(memoryFocusScreen('files',--selected)));}
    return true;
  });
  await chooseAndClose('User instructions');
  expect(keys()).toEqual([{kind:'pick',rows:-1,enter:false},{kind:'pick',rows:-1,enter:false},{kind:'pick',rows:0,enter:true}]);
});

it('stops memory focus movement if the next guarded row is not the expected transition', async () => {
  mount(onTmux(memoryFocusScreen('files',2)));
  bindTo(async body=>{answers.push(body);screenOf.set(onTmux(memoryFocusScreen('files',1).map(row=>row.replace('Checked in at ./CLAUDE.md','Checked in at ./other/CLAUDE.md'))));return true;});
  await waitFor(()=>expect(option('Focus Auto-memory').disabled).toBe(false));
  fireEvent.click(option('Focus Auto-memory'));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe(t('agentPickerStale')));
  expect(keys()).toEqual([{kind:'pick',rows:-1,enter:false}]);
});

it('toggles Auto-memory from the captured narrow layout while clipped files remain read-only', async () => {
  mount(onTmux(memoryFocusScreen('files',0,true)));
  bindTo(async body=>{
    answers.push(body);
    const rows=memoryFocusScreen('toggle',0,true);
    screenOf.set(onTmux(body.kind==='pick'&&body.space?rows.map(row=>row.replace('Auto-memory  on','Auto-memory  off')):rows));
    return true;
  });
  await waitFor(()=>expect(option('Focus Auto-memory').disabled).toBe(false));
  expect(screen.getByText('User instructi…')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'User instructi…'})).toBeNull();
  fireEvent.click(option('Focus Auto-memory'));
  await waitFor(()=>expect(option('Turn Auto-memory off').disabled).toBe(false));
  fireEvent.click(option('Turn Auto-memory off'));
  await waitFor(()=>expect(option('Turn Auto-memory on').disabled).toBe(false));
  expect(screen.queryByRole('button',{name:'User instructi…'})).toBeNull();
  expect(keys()).toEqual([{kind:'pick',rows:-1,enter:false},{kind:'pick',rows:0,enter:false}]);
  expect(answers[1]).toMatchObject({space:true,seen:expect.arrayContaining(['   Space to toggle · Esc to close'])});
});

it('presses Enter alone for the option that is already highlighted, and picks with a digit on a desktop keyboard', async () => {
  vi.useFakeTimers();
  try {
    mount(model(5));
    // The digits are heard by an effect that runs after the render that enables the options: act() runs it, and waitFor can return before it.
    await act(async () => {await vi.advanceTimersByTimeAsync(400);});
    expect(option('Haiku').disabled).toBe(false);
    fireEvent.keyDown(window, {key: '5'});
    await act(async () => {await vi.advanceTimersByTimeAsync(0);});
    expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]);
  } finally {vi.useRealTimers();}
});

it('presses no Enter when the dialog does not move to the chosen option', async () => {
  bind(false);
  mount(model(5));
  await waitFor(() => expect(option('Sonnet').disabled).toBe(false));
  fireEvent.click(option('Sonnet'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t('agentPickerNotMoved')), {timeout: 8000});
  expect(keys()).toEqual([{kind: 'pick', rows: -1, enter: false}]);
}, 12000);

it.each([
  ['the screen no longer shows the dialog that was tapped', ({set}: ReturnType<typeof fakeTerminal>) => set(fixture('rewind-list'), false)],
  ['an option description changed after the card was drawn', ({set}: ReturnType<typeof fakeTerminal>) => set(model(5).map(row => row.replace('Efficient for routine tasks', 'Different capabilities')), false)],
  ['the pane is no longer the one the agent reported', (_: ReturnType<typeof fakeTerminal>, guard?: ReturnType<typeof vi.fn>) => guard?.mockResolvedValue(false)],
])('sends nothing when %s', async (_, change) => {
  const {guard} = mount(model(5));
  await waitFor(() => expect(option('Sonnet').disabled).toBe(false));
  // The change reaches the screen without the output signal reaching the card, as when the agent redraws under a finger.
  change(screenOf, guard);
  await expectStalePick('Sonnet');
});

it.each([
  ['this screen still shows the dialog', undefined, 'agentPickerFailed'],
  ['this screen has moved on too', () => screenOf.set(closed), 'agentPickerStale'],
] as const)('says so, and presses no Enter, when the host refuses the move because the pane no longer shows the dialog and %s', async (_, redraw, note) => {
  // The host read the pane again right before the key and found something else: it sent nothing and answers false.
  bindTo(vi.fn(async (body: DialogAnswer) => {answers.push(body); redraw?.(); return false;}));
  mount(model(5));
  await waitFor(() => expect(option('Sonnet').disabled).toBe(false));
  fireEvent.click(option('Sonnet'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t(note)));
  expect(keys()).toEqual([{kind: 'pick', rows: -1, enter: false}]);
});

it('finds the chosen option by what it says when the list scrolls as the highlight moves, then presses Enter', async () => {
  const titles = ['One', 'Two', 'Three', 'Four', 'Five'];
  // A window of three sessions: the list scrolls so that the highlighted one stays inside it.
  const list = (first: number, highlighted: number) => ['─'.repeat(40), '  Resume session', '', ...titles.slice(first, first + 3).flatMap((title, index) =>
    [`${first + index === highlighted ? '  ❯ ' : '    '}${title}`, `    ${first + index} days ago`, '']), '  Type to search · Esc to cancel'];
  bind(false);
  const control = vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick' && !body.enter) screenOf.set(list(1, 2));
    else screenOf.set(closed);
    return true;
  });
  bindTo(control);
  mount(list(0, 0));
  await chooseAndClose('Three');
  // Two rows down from "One"; the redrawn list shows other sessions, with "Three" highlighted, so Enter is pressed.
  expect(keys()).toEqual([{kind: 'pick', rows: 2, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
});

it('refuses a tap that lands as the dialog appears', async () => {
  mount(model(5));
  expect(option('Sonnet').disabled).toBe(true);
  fireEvent.click(option('Sonnet'));
  expect(keys()).toEqual([]);
});

it('cancels the dialog with Escape through the bound input', async () => {
  mount(fixture('trust'));
  await waitFor(() => expect(screen.getByRole('button', {name: t('agentPickerCancel')}).hasAttribute('disabled')).toBe(false));
  expect(screen.getByRole('region').textContent).toContain('Is this a project you created or one you trust?');
  fireEvent.click(screen.getByRole('button', {name: t('agentPickerCancel')}));
  await waitFor(() => expect(answers).toEqual([{kind: 'dismiss', seen: expect.arrayContaining([expect.stringContaining('Accessing workspace:')])}]));
});

it('keeps recognized native options disabled for a pane without an answer binding', async () => {
  mount(model(5), {answerable: false});
  expect(option('Sonnet').disabled).toBe(true);
  expect(screen.queryByRole('button', {name: t('agentViewShowTerminal')})).toBeNull();
  expect(screen.getByRole('status').textContent).toBe(t('agentDialogUnavailable'));
  fireEvent.click(option('Sonnet'));
  expect(keys()).toEqual([]);
});

it('keeps the same native picker controls through busy and disconnected bindings and reconnects without input',async()=>{
  const answer=vi.fn(async()=>true),rebind=vi.fn(),retry=vi.fn();
  const control:TerminalControl={ready:true,busy:false,failed:false,send:vi.fn(),stop:vi.fn(),retry,rebind,answer,cycleMode:vi.fn(async()=>undefined)};
  act(()=>publishComposerControl('s',control));
  mount(model(5));
  await waitFor(()=>expect(option('Sonnet').disabled).toBe(false));
  const row=option('Sonnet');
  act(()=>publishComposerControl('s',{...control,busy:true}));
  expect(option('Sonnet')).toBe(row);expect(row.disabled).toBe(true);
  act(()=>publishComposerControl('s',{...control,ready:false,failed:true}));
  expect(option('Sonnet')).toBe(row);expect(row.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:t('agentDialogReconnect')}));
  expect(rebind).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();expect(answer).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  act(()=>publishComposerControl('s',control));
  await waitFor(()=>expect(row.disabled).toBe(false));
});

it('keeps an unknown dialog native and read-only without a terminal handoff', async () => {
  mount(fixture('permissions-tabs'));
  expect((await screen.findByRole('status')).textContent).toBe('This dialog is not recognized yet. Waiting for a live update.');
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  const rebind=vi.fn(), retry=vi.fn(), answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',{ready:false,busy:false,failed:true,send:vi.fn(),stop:vi.fn(),retry,rebind,answer,cycleMode:vi.fn(async()=>undefined)}));
  fireEvent.click(screen.getByRole('button',{name:t('agentDialogReconnect')}));
  expect(rebind).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();expect(answer).not.toHaveBeenCalled();
  expect(keys()).toEqual([]);
});

it('shows nothing for an idle screen, and nothing for a dialog an approval or question card already answers', async () => {
  mount(fixture('idle'));
  await act(async () => {await new Promise(resolve => setTimeout(resolve, 200));});
  expect(screen.queryByRole('region')).toBeNull();
  cleanup();
  mount(fixture('permission'), {waiting: 'approval'});
  await act(async () => {await new Promise(resolve => setTimeout(resolve, 200));});
  expect(screen.queryByRole('region')).toBeNull();
});

it('shows a native unknown state when the hook reports a menu but none is on screen', async () => {
  mount(fixture('idle'), {waiting: 'menu'});
  expect((await screen.findByRole('status')).textContent).toBe(t('agentDialogUnrecognized'));
});

it('follows the dialog as output arrives, and goes away when it closes', async () => {
  mount(fixture('idle'));
  screenOf.set(model(5));
  await screen.findByRole('region', {name: t('agentPickerTitle')});
  screenOf.set(closed);
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
});

/** Codex's approval prompt as the TUI redraws it with the highlight on option `to` (1 to 3): the real captured screen with the marker moved. */
const codexApproval = (to: number) => onTmux(fixture('codex-approval')).map(row => row.replace(/^[› ] (\d)\. /, (_: string, digit: string) => `${digit === String(to) ? '›' : ' '} ${digit}. `));

it('answers a Codex approval prompt: moves the highlight to the chosen row, reads it back, then presses Enter', async () => {
  bind(false);
  const control = vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick' && !body.enter) {ahead += body.rows; screenOf.set(codexApproval(1 + ahead));} else screenOf.set(onTmux([]));
    return true;
  });
  bindTo(control);
  const onApproval = vi.fn();
  mount(codexApproval(1), {agent: 'Codex', waiting: 'approval', onApproval});
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getByRole('heading', {name: 'Would you like to run the following command?'})).toBeTruthy();
  expect(card.textContent).toContain('$ touch note.txt');
  await chooseAndClose('No, and');
  expect(keys()).toEqual([{kind: 'pick', rows: 2, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
  await waitFor(() => expect(onApproval.mock.calls).toEqual([[{agent: 'codex', decision: 'deny', prompt: expect.stringContaining('touch note.txt')}]]));
});

it.each(['wide','wrapped'])('does not confirm a %s Codex approval whose command changed after the highlight moved', async width => {
  const approval = (at: number) => codexApproval(at).flatMap(row =>
    (width === 'wrapped' ? row.replace('following command?', 'following\n  command?') : row).split('\n'));
  vi.useFakeTimers();
  try {
    bindTo(async body => {
      answers.push(body);
      if (body.kind === 'pick' && !body.enter) {
        screenOf.set(approval(1).map(row => row.replace('$ touch note.txt', '$ touch other.txt')));
      }
      return true;
    });
    mount(approval(3), {agent: 'Codex', waiting: 'approval'});
    await act(async () => {await vi.advanceTimersByTimeAsync(400);});
    expect(option('Yes, proceed').disabled).toBe(false);
    fireEvent.click(option('Yes, proceed'));
    await act(async () => {await vi.advanceTimersByTimeAsync(3500);});
    expect(screen.getByRole('region').textContent).toContain('$ touch other.txt');
    expect(keys()).toEqual([{kind: 'pick', rows: -2, enter: false}]);
  } finally {vi.useRealTimers();}
});

it('does not confirm a trust prompt whose folder changed after the highlight moved', async () => {
  const trust = onTmux(fixture('trust'));
  const moved = trust.map(row => row.replace('❯ No, exit', '  No, exit').replace('  Yes, I trust this folder', '❯ Yes, I trust this folder'));
  vi.useFakeTimers();
  try {
    bindTo(async body => {
      answers.push(body);
      if (body.kind === 'pick' && !body.enter) screenOf.set(moved.map(row => row.replace('/tmp/lazysh-c/work', '/tmp/other')));
      return true;
    });
    mount(trust);
    await act(async () => {await vi.advanceTimersByTimeAsync(400);});
    fireEvent.click(option('Yes, I trust this folder'));
    fireEvent.click(screen.getByRole('button', {name: t('agentPickerDangerApply')}));
    await act(async () => {await vi.advanceTimersByTimeAsync(3500);});
    expect(screen.getByRole('region').textContent).toContain('/tmp/other');
    expect(keys()).toEqual([{kind: 'pick', rows: 1, enter: false}]);
  } finally {vi.useRealTimers();}
});

it('reads each agent\'s own dialogs only: another agent\'s screen is never answerable', async () => {
  const unanswerable = async (rows: string[], agent: string) => {
    mount(rows, {agent});
    await act(async () => {await new Promise(resolve => setTimeout(resolve, 200));});
    expect(screen.queryAllByRole('button').map(button => button.textContent)).not.toContain('Yes, proceed (y)');
    expect(screen.queryAllByRole('button').map(button => button.textContent)).not.toContain('Sonnet');
    cleanup();
  };
  await unanswerable(codexApproval(1), 'Claude Code');
  await unanswerable(model(5), 'Codex');
  await unanswerable(codexApproval(1), 'Gemini');
});

it('keeps an unreadable Codex dialog in a native read-only state, even while Codex reports an approval', async () => {
  mount(onTmux(fixture('codex-resume').slice(1, 40)), {agent: 'Codex', waiting: 'approval'});
  expect((await screen.findByRole('status')).textContent).toBe(t('agentDialogUnrecognized'));
  expect(keys()).toEqual([]);
});

it.each(['Grok Build','Gemini CLI','OpenCode'])('keeps an unrecognized approval or plan decision of %s read-only and sends nothing',async agent => {
  for (const waiting of ['approval','plan'] as const) {
    mount(closed, {agent, waiting});
    expect((await screen.findByRole('status')).textContent).toBe(t('agentDialogUnrecognized'));
    expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
    cleanup();
  }
  expect(answers).toEqual([]);
});

it('shows a Grok Build question read-only and sends nothing, since a typed digit would answer it', async () => {
  mount(['  ┃  Which colour should the marker be?', '  ┃  1 (○) Red    A red marker', '  ┃  2 (○) Green  A green marker', '  ┃  z (○) Type your answer here'], {agent: 'Grok Build', waiting: 'question'});
  expect((await screen.findByRole('status')).textContent).toBe(t('agentDialogUnrecognized'));
  expect(answers).toEqual([]);
});

it('keeps quiet for an agent that reports no approval, and for Claude Code, whose approval has its own card', () => {
  mount(closed, {agent: 'Grok Build'});
  expect(screen.queryByRole('status')).toBeNull();
  cleanup();
  mount(closed, {agent: 'Claude Code', waiting: 'approval'});
  expect(screen.queryByRole('status')).toBeNull();
});

it('shows what a Codex option that keeps a permission rule keeps, and sends nothing until it is confirmed', async () => {
  bind(false);
  const control = vi.fn(async (body: DialogAnswer) => {answers.push(body); screenOf.set(onTmux([])); return true;});
  bindTo(control);
  mount(codexApproval(2), {agent: 'Codex'});
  await waitFor(() => expect(option('Yes, and').disabled).toBe(false));
  fireEvent.click(option('Yes, and'));
  const confirm = screen.getByRole('region', {name: t('agentPickerRememberTitle')});
  expect(confirm.textContent).toContain("Yes, and don't ask again for commands that start with `touch note.txt` (p)");
  fireEvent.click(within(confirm).getByRole('button', {name: t('agentPickerRememberCancel')}));
  expect(screen.queryByRole('region', {name: t('agentPickerRememberTitle')})).toBeNull();
  expect(keys()).toEqual([]);
  fireEvent.click(option('Yes, and'));
  fireEvent.click(screen.getByRole('button', {name: t('agentPickerRememberApply')}));
  await waitFor(() => expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]));
});

/** Codex's question dialog as the TUI redraws it with the highlight on option `to` (1 to 3): the real captured screen with the marker moved. */
const codexQuestion = (name: string, to: number) => onTmux(fixture(name)).map(row => row.replace(/^( {2}[› ]|    ) ?(\d)\. /, (_: string, _lead: string, digit: string) => `  ${digit === String(to) ? '›' : ' '} ${digit}. `));

it('answers the questions Codex asks one after the other, with the arrows and Enter a person presses, and offers no Cancel that would interrupt the turn', async () => {
  bind(false);
  const control = vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick' && !body.enter) {ahead += body.rows; screenOf.set(codexQuestion('codex-question-multi', 1 + ahead));}
    // Enter takes the highlighted option, and Codex goes on to the next question and then closes the dialog.
    else screenOf.set(answers.filter(item => item.kind === 'pick' && item.enter).length === 1 ? codexQuestion('codex-question-last', 1) : onTmux([]));
    return true;
  });
  bindTo(control);
  mount(codexQuestion('codex-question-multi', 1), {agent: 'Codex', waiting: 'question'});
  const first = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(first).getByRole('heading', {name: 'Which color?'})).toBeTruthy();
  expect(first.textContent).toContain('Question 1/2 (2 unanswered)');
  expect(within(first).queryByRole('button', {name: t('agentPickerCancel')})).toBeNull();
  await waitFor(() => expect(option('Green').disabled).toBe(false));
  fireEvent.click(option('Green'));
  // The next question is its own dialog: the card shows it and waits for its own tap.
  await waitFor(() => expect(screen.getByRole('heading', {name: 'Which size?'})).toBeTruthy());
  expect(keys()).toEqual([{kind: 'pick', rows: 1, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
  ahead = 0;
  await waitFor(() => expect(option('Small').disabled).toBe(false));
  fireEvent.click(option('Small'));
  await waitFor(() => expect(keys().slice(2)).toEqual([{kind: 'pick', rows: 0, enter: true}]));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
}, 20000);

it('waits for the safety delay again when a new question replaces the previous one', async () => {
  vi.useFakeTimers();
  try {
    mount(codexQuestion('codex-question-multi', 1), {agent: 'Codex', waiting: 'question'});
    await act(async () => {await vi.advanceTimersByTimeAsync(400);});
    expect(option('Green').disabled).toBe(false);
    act(() => screenOf.set(codexQuestion('codex-question-last', 1)));
    await act(async () => {await vi.advanceTimersByTimeAsync(150);});
    expect(option('Small').disabled).toBe(true);
    fireEvent.click(option('Small'));
    expect(answers).toEqual([]);
    await act(async () => {await vi.advanceTimersByTimeAsync(400);});
    expect(option('Small').disabled).toBe(false);
  } finally {vi.useRealTimers();}
});

it('does not send a second answer while the first answer is still pending', async () => {
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    await new Promise(resolve => setTimeout(resolve, 250));
    screenOf.set(closed);
    return true;
  }));
  mount(model(5));
  await waitFor(() => expect(option('Haiku').disabled).toBe(false));
  fireEvent.click(option('Haiku'));
  fireEvent.click(option('Haiku'));
  await closedByOneEnter();
});

it('keeps a recognized Codex notes box read-only on an unsupported binding and sends nothing', async () => {
  mount(onTmux(fixture('codex-question-notes')), {agent: 'Codex'});
  expect((await screen.findByRole('status')).textContent).toBe(t('agentDialogUnavailable'));
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  expect(option('Green').disabled).toBe(true);fireEvent.click(option('Green'));
  expect(screen.getByRole('textbox',{name:'Your notes'})).toHaveProperty('disabled',true);
  expect(keys()).toEqual([]);
});

it.each([
  ['Codex', 'codex-question-notes', /Which color\?/, 'Add notes'],
  ['Claude Code', 'ask-single', /Which color do you want to pick\?/, 'Type something'],
])('shows the live %s question without a terminal handoff when no answer card is available', async (agent, file, question, input) => {
  mount(onTmux(fixture(file)), {agent, waiting: 'question'});
  expect((await screen.findByRole('status')).textContent).toBe(t(agent==='Codex'?'agentDialogUnavailable':'agentDialogUnrecognized'));
  if(agent==='Codex'){
    expect(screen.getByRole('heading',{name:question})).toBeTruthy();expect(screen.getByRole('textbox',{name:'Your notes'})).toHaveProperty('disabled',true);
    expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  }else{
    expect(screen.getByText(question).textContent).toContain(input);
    expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
    }
  expect(keys()).toEqual([]);
});

it.each([['reported as a question', {waiting: 'question' as const}], ['unreported (a Herdr pane)', {}]])('leaves a Claude question to the conversation card that shows it, %s', async (_, props) => {
  act(() => publishQuestionCard('s', true));
  mount(onTmux(fixture('ask-single')), {agent: 'Claude Code', ...props});
  await act(async () => {await new Promise(resolve => setTimeout(resolve, 300));});
  expect(screen.queryByRole('region')).toBeNull();
  expect(screen.queryByText(t('agentDialogUnrecognized'))).toBeNull();
});

it('updates the visible unliftable question when the next question arrives', async () => {
  const rows = fixture('codex-question-notes');
  mount(onTmux(rows), {agent: 'Codex', waiting: 'question'});
  expect(await screen.findByText(/Which color\?/)).toBeTruthy();
  act(() => screenOf.set(onTmux(rows.map(row => row.replace('Which color?', 'Which fruit?').replace('Question 1/1', 'Question 2/2')))));
  expect(await screen.findByText(/Which fruit\?/)).toBeTruthy();
  expect(screen.queryByText(/Which color\?/)).toBeNull();
  expect(keys()).toEqual([]);
});

it('keeps a new answer pending when an older question finishes late', async () => {
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const first = new Promise<void>(resolve => {releaseFirst = resolve;});
  const second = new Promise<void>(resolve => {releaseSecond = resolve;});
  const answer = vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (answers.length === 1) {screenOf.set(codexQuestion('codex-question-last', 1)); await first;}
    else {await second; screenOf.set(onTmux([]));}
    return true;
  });
  bindTo(answer);
  mount(codexQuestion('codex-question-multi', 1), {agent: 'Codex', waiting: 'question'});
  await waitFor(() => expect(option('Red').disabled).toBe(false));
  fireEvent.click(option('Red'));
  await waitFor(() => expect(screen.getByRole('heading', {name: 'Which size?'})).toBeTruthy());
  await waitFor(() => expect(option('Small').disabled).toBe(false));
  fireEvent.click(option('Small'));
  await waitFor(() => expect(answers).toHaveLength(2));
  await act(async () => {releaseFirst(); await new Promise(resolve => setTimeout(resolve, 350));});
  expect(option('Small').disabled).toBe(true);
  fireEvent.click(option('Small'));
  expect(answers).toHaveLength(2);
  await act(async () => {releaseSecond();});
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
});

it.each(['screen', 'composer binding'] as const)('sends nothing if the %s changes while the pane guard is pending', async change => {
  let release!: (allowed: boolean) => void;
  const pending = new Promise<boolean>(resolve => {release = resolve;});
  const {guard} = mount(codexQuestion('codex-question-multi', 1), {agent: 'Codex', waiting: 'question'});
  guard.mockReturnValue(pending);
  await waitFor(() => expect(option('Red').disabled).toBe(false));
  fireEvent.click(option('Red'));
  await waitFor(() => expect(guard).toHaveBeenCalledTimes(1));
  if (change === 'screen') act(() => screenOf.set(codexQuestion('codex-question-last', 1), false));
  else bindTo(vi.fn(async (body: DialogAnswer) => {answers.push(body); return true;}));
  await act(async () => {release(true);});
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t('agentPickerStale')));
  expect(answers).toEqual([]);
});

it('releases a replaced guard without letting its result release the new answer', async () => {
  let releaseOld!: (allowed: boolean) => void, releaseNew!: (allowed: boolean) => void;
  const oldGuard = vi.fn(() => new Promise<boolean>(resolve => {releaseOld = resolve;}));
  const newGuard = vi.fn(() => new Promise<boolean>(resolve => {releaseNew = resolve;}));
  bindTo(vi.fn(async (body: DialogAnswer) => {answers.push(body); screenOf.set(closed); return true;}));
  screenOf = fakeTerminal(model(5));
  const props = {sessionId: 's', shown: true, terminal: screenOf.terminal, answerable: true};
  const view = render(<AgentPickerDock {...props} guard={oldGuard}/>);
  await waitFor(() => expect(option('Haiku').disabled).toBe(false));
  fireEvent.click(option('Haiku'));
  await waitFor(() => expect(oldGuard).toHaveBeenCalledTimes(1));
  view.rerender(<AgentPickerDock {...props} guard={newGuard}/>);
  await waitFor(() => expect(option('Haiku').disabled).toBe(false));
  fireEvent.click(option('Haiku'));
  await waitFor(() => expect(newGuard).toHaveBeenCalledTimes(1));
  await act(async () => {releaseOld(true);});
  expect(option('Haiku').disabled).toBe(true);
  expect(answers).toEqual([]);
  await act(async () => {releaseNew(true);});
  await closedByOneEnter();
});

it('answers the /model picker Claude Code 2.1.326 draws, with the keys a person presses: arrows to the chosen row, read back, then Enter', async () => {
  // The recorded screen with the highlight on option `to`, as the TUI redraws it after an arrow key.
  const picker = (to: number) => fixture('claude-2.1.326-model').map(row => row.replace(/^ {3}❯ (\d\.)/, '     $1').replace(new RegExp(`^ {5}${to}\\.`), `   ❯ ${to}.`));
  let at = 4;
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick' && !body.enter) {at += body.rows; screenOf.set(picker(at));} else screenOf.set(closed);
    return true;
  }));
  mount(picker(at));
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getByRole('heading', {name: 'Select model'})).toBeTruthy();
  expect(within(card).getAllByRole('button').map(button => button.textContent?.split(/(?=[A-Z])/)[0])).toEqual(expect.arrayContaining(['Default (recommended)', 'Opus 5.5', 'More models']));
  expect(option('Sonnet 5.5').getAttribute('aria-current')).toBe('true');
  await chooseAndClose('Opus 5.5');
  expect(keys()).toEqual([{kind: 'pick', rows: -2, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
});

const modelAbove = 'More models above', modelBelow = 'More models below';
const pickerNavigation = (name: string) => screen.queryByRole<HTMLButtonElement>('button', {name});
async function browsePicker(name: string) {
  await waitFor(() => expect(pickerNavigation(name)?.disabled).toBe(false));
  fireEvent.click(pickerNavigation(name)!);
}

it('browses hidden Codex model options in Agent view and confirms only an explicit choice', async () => {
  let at = 1, first = 1;
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick' && !body.enter) {
      at += body.rows;
      first = Math.min(at, Math.max(first, at - 7));
      screenOf.set(codexModelWindow(first, at));
    } else screenOf.set(closed);
    return true;
  }));
  mount(codexModelWindow(first, at), {agent: 'Codex'});
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getByRole('heading', {name: 'Select Model and Effort'})).toBeTruthy();
  expect(within(card).getAllByRole('button').filter(button => /^GPT/.test(button.textContent ?? ''))).toHaveLength(8);
  expect(pickerNavigation(modelAbove)).toBeNull();
  expect(within(card).queryByRole('button', {name: t('agentViewShowTerminal')})).toBeNull();
  expect(card.textContent).not.toContain(t('agentPickerMore'));
  expect(option('GPT-6.2-Sol').getAttribute('aria-current')).toBe('true');
  await browsePicker(modelBelow);
  await waitFor(() => expect(pickerNavigation(modelAbove)).not.toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: 8, enter: false}]);
  await browsePicker(modelAbove);
  await waitFor(() => expect(pickerNavigation(modelAbove)).toBeNull());
  expect(option('GPT-6.2-Sol').getAttribute('aria-current')).toBe('true');
  await browsePicker(modelBelow);
  await browsePicker(modelBelow);
  await waitFor(() => expect(pickerNavigation(modelBelow)).toBeNull());
  const choice = within(card).getByRole('button', {current: true}).getAttribute('aria-label')!;
  await chooseAndClose(choice);
  expect(keys()).toEqual([8, -8, 8, 1].map(rows => ({kind: 'pick', rows, enter: false})).concat({kind: 'pick', rows: 0, enter: true}));
});

it('browses empty Claude hook events entirely in Agent view', async () => {
  const hooks = 'claude-2.1.326-hooks-empty-40';
  const events = 'claude-2.1.326-hook-events-40';
  const nextPage = 'claude-2.1.326-hook-events-scrolled';
  const matcher = 'claude-2.1.326-hook-matchers-40';
  const transitions = [events, matcher, events, nextPage, events, hooks];
  const set = (file: string) => screenOf.set(onTmux(fixture(file)));
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    set(transitions[answers.length - 1]);
    return true;
  }));
  mount(onTmux(fixture(hooks)));
  await browsePicker('All events');
  await waitFor(() => expect(option('PreToolUse').disabled).toBe(false));
  fireEvent.click(option('PreToolUse'));
  expect(await screen.findByText('No hooks for this event yet')).toBeTruthy();
  await browsePicker(t('navigationBack'));
  await browsePicker(t('agentPickerHookEventsBelow'));
  await waitFor(() => expect(option('UserPromptSubmit').getAttribute('aria-current')).toBe('true'));
  await browsePicker(t('agentPickerHookEventsAbove'));
  await waitFor(() => expect(option('PreToolUse').getAttribute('aria-current')).toBe('true'));
  await browsePicker(t('navigationBack'));
  expect(await screen.findByRole('button', {name: 'All events'})).toBeTruthy();
  expect(screen.queryByRole('button', {name: t('agentViewShowTerminal')})).toBeNull();
  expect(keys()).toEqual([
    {kind: 'pick', rows: 0, enter: true}, {kind: 'pick', rows: 0, enter: true},
    expect.objectContaining({kind: 'dismiss'}), {kind: 'pick', rows: 6, enter: false},
    {kind: 'pick', rows: -6, enter: false}, expect.objectContaining({kind: 'dismiss'}),
  ]);
});

it.each([40, 100])('refuses a Claude hook event after the terminal changes at %s columns', async width => {
  const rows = fixture(`claude-2.1.326-hook-events-${width}`);
  mount(onTmux(rows));
  await waitFor(() => expect(option('PreToolUse').disabled).toBe(false));
  screenOf.set(onTmux(rows.map(row => row.replace('33 events · 0 with hooks', '33 events · 1 with hooks'))), false);
  fireEvent.click(option('PreToolUse'));
  expect((await screen.findByRole('alert')).textContent).toBe(t('agentPickerStale'));
  expect(keys()).toEqual([]);
});

it.each([
  ['model',codexModelWindow(1,1),codexModelWindow(2,9),modelBelow,'GPT-5.6-Terra'],
  ['theme',fixture('codex-0.174.0-theme'),fixture('codex-0.175.0-theme-next'),'More themes below','coldark-cold'],
] as const)('refuses a Codex %s navigation request when the live window moves during its pane guard', async (_,before,after,control,selected) => {
  const guard = vi.fn(async () => {screenOf.set(after); return true;});
  mount(before, {agent: 'Codex', guard});
  await browsePicker(control);
  await waitFor(() => expect(option(selected).getAttribute('aria-current')).toBe('true'));
  expect(guard).toHaveBeenCalledTimes(1);
  expect(keys()).toEqual([]);
});

it('browses both ways in the Codex theme picker and confirms only an explicit choice',async()=>{
  const lower=fixture('codex-0.175.0-theme-next'),upper=fixture('codex-0.175.0-theme-previous');
  const answer=vi.fn(async(body:DialogAnswer)=>{
    answers.push(body);
    if(body.kind==='pick'&&!body.enter)screenOf.set(body.rows>0?lower:upper);
    else screenOf.set(closed);
    return true;
  });
  bindTo(answer);
  mount(fixture('codex-0.174.0-theme'),{agent:'Codex'});
  await browsePicker('More themes below');
  expect((await screen.findByRole('button',{name:'coldark-cold'})).getAttribute('aria-current')).toBe('true');
  await browsePicker('More themes above');
  await chooseAndClose('base16-eighties-dark');
  expect(keys()).toEqual([1,-8,0].map(rows=>({kind:'pick',rows,enter:rows===0})));
});

it("answers Codex's /resume table from Agent view: pages it, then resumes the tapped session", async () => {
  const first = fixture('codex-0.180.0-resume');
  // Down past the window: the first two sessions scroll off and the highlight is on the row below the old window.
  const next = [...first.slice(0, 6), '  ↑ more', ...first.slice(8, 19), '    12h ago     numbered session 12', '  › 13h ago     numbered session 13', ...first.slice(19)];
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind !== 'pick' || body.enter) screenOf.set(closed);
    // The second move takes the highlight up to session 05.
    else screenOf.set(body.rows > 0 ? next : next.map(row => row.replace('  › 13h', '    13h').replace('    5h', '  › 5h')));
    return true;
  }));
  mount(first, {agent: 'Codex'});
  expect(await screen.findByRole('button', {name: t('agentCodexResumeClose')})).toBeDefined();
  await browsePicker(t('agentCodexResumeBelow'));
  await chooseAndClose('numbered session 05');
  expect(keys()).toEqual([{kind: 'pick', rows: 13, enter: false}, {kind: 'pick', rows: -8, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
});

it.each([
  ['Claude Code', 'config', 'Auto-compact'],
  ['Claude Code', 'login', 'Select login method:'],
  ['Claude Code', 'permissions-tabs', 'Recently blocked'],
  ['Codex', 'codex-resume', 'No sessions yet'],
])('shows the rows of the %s %s dialog it cannot read exactly, read-only in Agent view, and sends nothing', async (agent, file, text) => {
  mount(onTmux(fixture(file).slice(0, 39)), {agent});
  expect((await screen.findByRole('status')).textContent).toBe(t('agentDialogUnrecognized'));
  expect(screen.getByText(new RegExp(text)).closest('pre')).not.toBeNull();
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  expect(keys()).toEqual([]);
});

it.each([
  {width: 'wide', down: 24, up: -23, hidden: 'Version 2.1.303'},
  {width: 'narrow', down: 22, up: -21, hidden: 'Version 2.1.305'},
])('browses the recorded $width Claude release-notes list and opens a version only on selection', async ({width, down, up, hidden}) => {
  const first = fixture(`claude-2.1.326-release-notes-${width}`);
  const next = fixture(`claude-2.1.326-release-notes-${width}-scrolled`);
  const back = first.map(row => row.replace('❯ Show all', '  Show all').replace(/^ {5}Version 2\.1\.326/, '   ❯ Version 2.1.326'));
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick') screenOf.set(body.enter ? closed : body.rows === down ? next : back);
    return true;
  }));
  mount(first);
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).queryByRole('button', {name: 'More versions above'})).toBeNull();
  await waitFor(() => expect(option('More versions below').disabled).toBe(false));
  fireEvent.click(option('More versions below'));
  await waitFor(() => expect(option(hidden).getAttribute('aria-current')).toBe('true'));
  expect(keys()).toEqual([{kind: 'pick', rows: down, enter: false}]);
  await waitFor(() => expect(option('More versions above').disabled).toBe(false));
  fireEvent.click(option('More versions above'));
  await waitFor(() => expect(option('Version 2.1.326').getAttribute('aria-current')).toBe('true'));
  await chooseAndClose('Version 2.1.326');
  expect(keys()).toEqual([
    {kind: 'pick', rows: down, enter: false}, {kind: 'pick', rows: up, enter: false}, {kind: 'pick', rows: 0, enter: true},
  ]);
  expect(answers.filter(answer => answer.kind === 'pick').map(({seen}) => seen)).toEqual(
    [first, next, back].map(rows => rows.slice(1, -1))
  );
});

it.each([false, true])('splits a tall release-notes move at the guarded key limit (stale intermediate: %s)', async stale => {
  const first = fixture('claude-2.1.326-release-notes-tall');
  const intermediate = first.map(row => row.replace('❯ Show all', '  Show all').replace(/^ {5}Version 2\.1\.297/, '   ❯ Version 2.1.297'));
  const next = fixture('claude-2.1.326-release-notes-tall-scrolled');
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick' && body.rows === 30) screenOf.set(intermediate);
    else screenOf.set(next);
    return true;
  }));
  const guard = vi.fn(async () => {
    if (stale && answers.length === 1) screenOf.set(next);
    return true;
  });
  mount(first,{guard});
  await waitFor(() => expect(option('More versions below').disabled).toBe(false));
  fireEvent.click(option('More versions below'));
  await waitFor(() => expect(option('Version 2.1.288').getAttribute('aria-current')).toBe('true'));
  expect(answers).toEqual([
    {kind: 'pick', rows: 30, enter: false, seen: first.slice(1, -1)},
    ...stale ? [] : [{kind: 'pick', rows: 9, enter: false, seen: intermediate.slice(1, -1)}],
  ]);
  expect(guard).toHaveBeenCalledTimes(2);
});

it('opens a visible version of /release-notes with the arrows and Enter', async () => {
  // The recorded screen with the highlight on row `to`, as the TUI redraws it after an arrow key.
  const base = fixture('claude-2.1.326-release-notes').map(row => row.replace(/^ {2}❯ /, '    ')), first = base.findIndex(row => row.startsWith('    Show all'));
  const notes = (to: number) => base.map((row, index) => index === first + to ? row.replace(/^ {4}/, '  ❯ ') : row);
  let at = 0;
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick' && !body.enter) {at += body.rows; screenOf.set(notes(at));} else screenOf.set(closed);
    return true;
  }));
  mount(notes(at));
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getByRole('heading', {name: 'Release notes'})).toBeTruthy();
  expect(card.textContent).not.toContain(t('agentPickerMore'));
  await chooseAndClose('Version 2.1.335');
  expect(keys()).toEqual([{kind: 'pick', rows: 3, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
});
it('walks the Claude Code 2.1.354 changelog: a version\'s notes page down and back, then a version opens with one arrow and Enter', async () => {
  const list = fixture('claude-2.1.354-release-notes'), notes = fixture('claude-2.1.354-release-notes-version');
  const second = list.map(row => row.replace('❯ 2.1.353', '  2.1.353').replace('  2.1.352', '❯ 2.1.352'));
  answers.length = 0;
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'dismiss') screenOf.set(list);
    else if (body.kind === 'pick') screenOf.set(body.enter ? notes : body.rows === 1 ? second : fixture('claude-2.1.354-release-notes-version-scrolled'));
    return true;
  }));
  mount(notes);
  expect(within(await screen.findByRole('region')).getByRole('heading', {name: 'Changelog 2.1.353'})).toBeTruthy();
  await waitFor(() => expect(option('More notes below').disabled).toBe(false));
  fireEvent.click(option('More notes below'));
  await waitFor(() => expect(screen.getByRole('button', {name: 'More notes above'})).toBeTruthy());
  await waitFor(() => expect(option(t('navigationBack')).disabled).toBe(false));
  fireEvent.click(option(t('navigationBack')));
  await waitFor(() => expect(option('2.1.352').disabled).toBe(false));
  fireEvent.click(option('2.1.352'));
  await waitFor(() => expect(screen.getByRole('heading', {name: 'Changelog 2.1.353'})).toBeTruthy());
  expect(keys()).toEqual([
    {kind: 'pick', rows: 14, enter: false}, expect.objectContaining({kind: 'dismiss'}), {kind: 'pick', rows: 1, enter: false}, {kind: 'pick', rows: 0, enter: true},
  ]);
});

it('adds a directory from Claude Code 2.1.354 only after a second tap that names what trusting it allows', async () => {
  answers.length = 0;
  const trust = fixture('claude-2.1.354-add-dir-trust-narrow');
  const yes = trust.map(row => row.replace('❯ No, leave it out', '  No, leave it out').replace('  Yes, add it', '❯ Yes, add it'));
  bindTo(vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    if (body.kind === 'pick') screenOf.set(body.enter ? closed : yes);
    return true;
  }));
  mount(trust);
  await waitFor(() => expect(option('Yes, add it').disabled).toBe(false));
  fireEvent.click(option('Yes, add it'));
  expect(screen.getByText(t('agentPickerDangerTrustFolder'))).toBeTruthy();
  expect(answers).toEqual([]);
  await chooseAndClose(t('agentPickerDangerApply'));
  expect(keys()).toEqual([{kind: 'pick', rows: 1, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
});

it('answers a first-run page of a fresh agent with one Enter on the highlighted row and offers no Cancel, because Esc has nowhere to go back to', async () => {
  bind(false);
  mount(onTmux(fixture('claude-2.1.326-firstrun-theme')), {fresh: true});
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(card.getAttribute('data-fresh')).toBe('true');
  expect(within(card).queryByRole('button', {name: t('agentPickerCancel')})).toBeNull();
  expect(within(card).queryByRole('button', {name: t('agentViewShowTerminal')})).toBeNull();
  await waitFor(() => expect(option('Auto').disabled).toBe(false));
  fireEvent.click(option('Auto'));
  await waitFor(() => expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]));
  // The keys carry the rows the card read, which the host compares with the pane before it presses anything.
  expect(answers[0]).toMatchObject({seen: expect.arrayContaining([' Choose the text style that looks best with your terminal'])});
});
it.each([true,false])('uses the live managed guard capability for a first-run Claude theme (supported: %s)',async supported=>{
  const theme=fixture('claude-2.1.326-firstrun-theme');
  const moved=theme.map(row=>row.replace(' ❯ ✔ Auto','   ✔ Auto').replace(/^     Dark mode$/,' ❯   Dark mode'));
  bindTo(async body=>{
    answers.push(body);
    screenOf.set(body.kind==='pick'&&!body.enter?moved:closed);
    return true;
  },supported);
  mount(theme,{fresh:true,managedFresh:true});
  const dark=await screen.findByRole<HTMLButtonElement>('button',{name:'Dark mode'});
  if(!supported){
    expect(dark.disabled).toBe(true);
    fireEvent.click(dark);
    expect(keys()).toEqual([]);
    return;
  }
  await waitFor(()=>expect(dark.disabled).toBe(false));
  fireEvent.click(dark);
  await waitFor(()=>expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind:'pick',rows:1,enter:false},{kind:'pick',rows:0,enter:true}]);
});
it.each([
  ['bypass', 'Yes, I accept', 'agentPickerDangerBypass', 1],
  ['trust-hooks', 'Yes, I trust this folder', 'agentPickerDangerTrustHooks', 1],
  ['mcp-single', 'Use this and all future', 'agentPickerDangerMcpFuture', -1],
  ['mcp-single', 'Use this MCP server', 'agentPickerDangerCaution', -2],
  ['apikey', 'Yes', 'agentPickerDangerCaution', -1],
] as const)('asks a second tap naming the consequence of a risky first-run choice (%s: %s), and sends nothing on the first', async (file, name, consequence, rows) => {
  bind(false);
  mount(onTmux(fixture(`claude-2.1.326-firstrun-${file}`)), {fresh: true});
  await waitFor(() => expect(option(name).disabled).toBe(false));
  // The TUI's own highlight is the safe row; the card never moves it before the second tap.
  expect(screen.getByRole('button', {name: /^No|^Continue without/}).getAttribute('aria-current')).not.toBeNull();
  const risky = option(name);
  fireEvent.click(risky);
  const confirm = screen.getByRole('region', {name: t('agentPickerDangerTitle')});
  expect(confirm.textContent).toContain(t(consequence));
  expect(confirm.textContent).toContain(name);
  expect(keys()).toEqual([]);
  await act(async () => {fireEvent.click(risky); fireEvent.keyDown(window, {key: risky.getAttribute('aria-keyshortcuts')!});});
  expect(keys()).toEqual([]);
  expect(confirm.isConnected).toBe(true);
  fireEvent.click(within(confirm).getByRole('button', {name: t('agentPickerRememberCancel')}));
  expect(screen.queryByRole('region', {name: t('agentPickerDangerTitle')})).toBeNull();
  expect(keys()).toEqual([]);
  fireEvent.click(option(name));
  fireEvent.click(screen.getByRole('button', {name: t('agentPickerDangerApply')}));
  await waitFor(() => expect(keys()[0]).toEqual({kind: 'pick', rows: expect.any(Number), enter: false}));
  expect(keys()[0]).toMatchObject({rows});
});
it.each([['codex-0.175.0-status-overview-narrow'], ['codex-0.175.0-status-configuration']])('opens Codex usage settings on this device and sends the pane no key (%s)', async name => {
  const opened = vi.spyOn(window, 'open').mockReturnValue({opener: null} as never);
  mount(onTmux(fixture(name)), {agent: 'Codex'});
  fireEvent.click(option('Open usage settings'));
  await waitFor(() => expect(opened).toHaveBeenCalledWith('https://chatgpt.com/settings/usage', expect.anything(), expect.anything()));
  expect(keys()).toEqual([]);
  opened.mockRestore();
});
it.each([
  ['', 'configuration', 'Configuration', 1, 'Permissions'],
  ['provider-', 'configuration-narrow', 'Configuration', 1, 'Permissions'],
  ['provider-', 'session-narrow', 'Session', 2, 'Collaboration mode'],
] as const)('reads a Codex status tab after guarded horizontal movement and closes without Enter (%s%s)', async (provider, tab, label, moved, shown) => {
  const overview = fixture(`codex-0.175.0-status-${provider}overview-narrow`);
  const next = fixture(`codex-0.175.0-status-${provider}${tab}`);
  bindTo(async input => {
    answers.push(input);
    screenOf.set(input.kind === 'pick' && !input.enter ? onTmux(next) : closed);
    return true;
  });
  mount(onTmux(overview), {agent: 'Codex'});
  const card = screen.getByRole('region', {name: 'Session status'});
  expect(option('Overview').getAttribute('aria-current')).toBe('true');
  expect(card.textContent).toContain('Token usage');
  await waitFor(() => expect(option(label).disabled).toBe(false));
  fireEvent.click(option(label));
  await waitFor(() => expect(option(label).getAttribute('aria-current')).toBe('true'));
  expect(card.textContent).toContain(shown);
  expect(card.textContent).not.toContain('Token usage');
  await waitFor(() => expect(option('Close session status').disabled).toBe(false));
  fireEvent.click(option('Close session status'));
  await waitFor(() => expect(card.isConnected).toBe(false));
  expect(answers).toEqual([
    {kind: 'pick', rows: moved, across: true, enter: false, seen: overview.slice(0,-1)},
    {kind: 'dismiss', seen: next.slice(0,-1)},
  ]);
});

it('sends one Copy all for the status panel on screen and says when nothing reached this device', async () => {
  const rows = fixture('codex-0.175.0-status-overview');
  const made = mount(onTmux(rows), {agent: 'Codex'});
  const answer = vi.fn(async (body: DialogAnswer) => {answers.push(body); return true;});
  act(() => publishComposerControl('s', {ready: true, busy: false, failed: false, send: vi.fn(), stop: vi.fn(), retry: vi.fn(), answer, cycleMode: vi.fn(async () => undefined), copyStatus: true}));
  await waitFor(() => expect(option('Copy all').disabled).toBe(false));
  fireEvent.click(option('Copy all'));
  fireEvent.click(option('Copy all'));
  await waitFor(() => expect(screen.getByRole('region', {name: 'Session status'}).textContent).toContain(t('agentCodexStatusCopyMissing')), {timeout: 8000});
  expect(answers).toEqual([{kind: 'copy_status', seen: rows.slice(0, -1)}]);
  expect(made).toBeDefined();
}, 15000);

it('offers no Copy all where the bound pane cannot take it', async () => {
  answers.length = 0;
  bindTo(vi.fn(async () => true));
  mount(onTmux(fixture('codex-0.175.0-status-overview')), {agent: 'Codex'});
  await waitFor(() => expect(option('Session').disabled).toBe(false));
  expect(screen.queryByRole('button', {name: 'Copy all'})).toBeNull();
});

it('does not move a Codex status tab if its contents changed under the tap', async () => {
  const rows = fixture('codex-0.175.0-status-overview');
  mount(onTmux(rows), {agent: 'Codex'});
  await waitFor(() => expect(option('Session').disabled).toBe(false));
  screenOf.set(onTmux(rows.map(row => row.replace('reasoning low', 'reasoning high'))), false);
  fireEvent.click(option('Session'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(t('agentPickerStale')));
  expect(answers).toEqual([]);
});

it('focuses Skip first for a Codex update and requires the named install confirmation', async () => {
  mount(onTmux(fixture('codex-0.174.0-update')), {agent: 'Codex', fresh: true});
  const skip = await screen.findByRole('button', {name: /^Skip$/}) as HTMLButtonElement;
  await waitFor(() => expect(skip.disabled).toBe(false));
  const card = screen.getByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getAllByRole('button')[0]).toBe(skip);
  await waitFor(() => expect(document.activeElement).toBe(skip));
  expect(option('Update now').getAttribute('aria-current')).toBeNull();
  fireEvent.click(option('Update now'));
  const confirm = screen.getByRole('region', {name: t('agentPickerInstallTitle')});
  expect(confirm.textContent).toContain('npm install -g @openai/codex');
  await act(async () => {fireEvent.click(option('Update now'));});
  expect(keys()).toEqual([]);
  fireEvent.click(within(confirm).getByRole('button', {name: t('agentPickerInstallApply')}));
  await closedByOneEnter();
});

it.each(['codex-0.179.0-hooks-review', 'codex-0.179.0-hooks-review-narrow'])('asks for a second tap before trusting every new Codex hook (%s)', async name => {
  mount(onTmux(fixture(name)), {agent: 'Codex', fresh: true});
  await waitFor(() => expect(option('Trust all and continue').disabled).toBe(false));
  await act(async () => {fireEvent.click(option('Trust all and continue'));});
  expect(screen.getByRole('region', {name: t('agentPickerDangerTitle')})).toBeTruthy();
  expect(keys()).toEqual([]);
});

it('shows a Codex hook before trusting it with `t`, after a second tap', async () => {
  const rows = onTmux(fixture('codex-0.180.0-hook-list'));
  const second = rows.map(row => row.replace('› [!]  1', '  [!]  1').replace('  [!]  2', '› [!]  2').replace('printf guard', 'printf other'));
  bindTo(async body => {answers.push(body); screenOf.set(body.kind === 'pick' ? second : closed); return true;}, undefined, true);
  mount(rows, {agent: 'Codex', fresh: true});
  const other = () => screen.getByRole('button', {name: /Checking the workspace/}) as HTMLButtonElement;
  await waitFor(() => expect(other().disabled).toBe(false));
  // Choosing another hook only moves the highlight, which shows its command.
  await act(async () => {fireEvent.click(other());});
  expect(await screen.findByText(/printf other/)).toBeTruthy();
  expect(keys()).toEqual([expect.objectContaining({kind: 'pick', rows: 1, enter: false})]);
  const trust = () => screen.getByRole('button', {name: t('agentCodexHookTrust')}) as HTMLButtonElement;
  await waitFor(() => expect(trust().disabled).toBe(false));
  await act(async () => {fireEvent.click(trust());});
  expect(keys()).toHaveLength(1);
  const confirm = screen.getByRole('region', {name: t('agentPickerDangerTitle')});
  expect(confirm.textContent).toContain(t('agentPickerDangerHookTrust'));
  await act(async () => {fireEvent.click(within(confirm).getByRole('button', {name: t('agentPickerDangerApply')}));});
  await waitFor(() => expect(keys()).toHaveLength(2));
  expect(keys()[1]).toEqual({kind: 'trust_hook', seen: expect.arrayContaining(['  PreToolUse hooks', '  t trust · esc back'])});
});

it('turns a trusted Codex hook off with Space', async () => {
  mount(onTmux(fixture('codex-0.180.0-hook-list-trusted')), {agent: 'Codex', fresh: true});
  const off = () => screen.getByRole('button', {name: t('agentCodexHookOff')}) as HTMLButtonElement;
  await waitFor(() => expect(off().disabled).toBe(false));
  await act(async () => {fireEvent.click(off());});
  await act(async () => {fireEvent.click(within(screen.getByRole('region', {name: t('agentPickerDangerTitle')})).getByRole('button', {name: t('agentPickerDangerApply')}));});
  await waitFor(() => expect(answers).toEqual([expect.objectContaining({kind: 'pick', rows: 0, enter: false, space: true})]));
});

it('offers no hook trust where the host cannot type `t`', async () => {
  mount(onTmux(fixture('codex-0.180.0-hook-list')), {agent: 'Codex', fresh: true});
  await waitFor(() => expect((screen.getByRole('button', {name: /Checking the workspace/}) as HTMLButtonElement).disabled).toBe(false));
  expect((screen.getByRole('button', {name: t('agentCodexHookTrust')}) as HTMLButtonElement).disabled).toBe(true);
});

it('keeps an unrecognized update choice native and read-only', async () => {
  mount(onTmux(fixture('codex-0.174.0-update').map(row => row.replace('Skip until next version', 'Install another version'))), {agent: 'Codex', fresh: true});
  expect(await screen.findByText(t('agentDialogUnrecognized'))).toBeTruthy();
  expect(screen.queryByRole('button', {name: /^Update now/})).toBeNull();
  expect(keys()).toEqual([]);
});

it('sends the original Codex row offset when the reordered Skip is chosen', async () => {
  const rows = onTmux(fixture('codex-0.174.0-update'));
  bindTo(async body => {
    answers.push(body);
    if (body.kind === 'pick' && !body.enter) screenOf.set(rows.map(row => row.replace('› 1. Update', '  1. Update').replace('  2. Skip', '› 2. Skip')));
    else screenOf.set(closed);
    return true;
  });
  mount(rows, {agent: 'Codex', fresh: true});
  const skip = screen.getByRole('button', {name: /^Skip$/}) as HTMLButtonElement;
  await waitFor(() => expect(skip.disabled).toBe(false));
  fireEvent.click(skip);
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: 1, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
});
it('answers the safe first-run choices with one tap, as before', async () => {
  bind(false);
  mount(onTmux(fixture('claude-2.1.326-firstrun-bypass')), {fresh: true});
  await waitFor(() => expect(option('No, exit').disabled).toBe(false));
  fireEvent.click(option('No, exit'));
  expect(screen.queryByRole('region', {name: t('agentPickerDangerTitle')})).toBeNull();
  await waitFor(() => expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]));
});
it.each([true, false])('answers the Codex new-model page only on a tap and offers no Cancel (fresh pane: %s)', async fresh => {
  bind(false);
  mount(onTmux(fixture('codex-0.180.0-new-model')), {agent: 'Codex', fresh});
  await waitFor(() => expect(option('Try new model').disabled).toBe(false));
  expect(screen.queryByRole('button', {name: t('agentPickerCancel')})).toBeNull();
  expect(keys()).toEqual([]);
  fireEvent.click(option('Try new model'));
  await waitFor(() => expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]));
});

it('offers Cancel on a first-run page where Esc goes back', async () => {
  bind(false);
  mount(onTmux(fixture('codex-0.174.0-signin-other')), {fresh: true, agent: 'Codex'});
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getByRole('button', {name: t('agentPickerCancel')})).toBeTruthy();
});

it('shows the Gemini CLI trust dialog read-only: its rows are listed, none is a button and nothing is sent', async () => {
  mount(fixture('gemini-0.72.0-trust'), {agent: 'Gemini CLI'});
  const card = await screen.findByRole('region', {name: 'Do you trust the files in this folder?'});
  expect(within(card).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Trust folder (proj)', 'Trust parent folder (g4119)', "Don't trust"]);
  expect(within(card).queryAllByRole('button')).toEqual([]);
  expect(within(card).getByRole('status').textContent).toBe(t('openCodeNativeReadOnly'));
  expect(answers).toEqual([]);
});

it('reverts Gemini CLI code only after a second tap', async () => {
  bind(false);
  mount(fixture('gemini-0.72.0-rewind-confirm'), {agent: 'Gemini CLI'});
  const revert = 'Rewind conversation and revert code changes';
  await waitFor(() => expect(option(revert).disabled).toBe(false));
  fireEvent.click(option(revert));
  expect(keys()).toEqual([]);
  const confirm = screen.getByRole('region', {name: t('agentPickerDangerTitle')});
  fireEvent.click(within(confirm).getByRole('button', {name: t('agentPickerDangerApply')}));
  await waitFor(() => expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]));
});

it('answers Grok Build\'s rewind confirmation on its panel rows, and asks a second tap to stop being asked', async () => {
  bind(false);
  const rows = fixture('grok-1.0.116-rewind-confirm.ansi').map(row => row.replace(/\u001b\[[\d;]*m/g, ''));
  mount(rows, {agent: 'Grok Build'});
  await waitFor(() => expect(option('Yes, and don').disabled).toBe(false));
  fireEvent.click(option('Yes, and don'));
  expect(keys()).toEqual([]);
  const kept = screen.getByRole('region', {name: t('agentPickerRememberTitle')});
  fireEvent.click(within(kept).getByRole('button', {name: t('agentPickerRememberCancel')}));
  fireEvent.click(option('Yes(?!,)'));
  await waitFor(() => expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]));
  expect(answers[0]).toMatchObject({seen: rows.filter(row => row.startsWith('  ┃')).map(row => row.trimEnd())});
});
