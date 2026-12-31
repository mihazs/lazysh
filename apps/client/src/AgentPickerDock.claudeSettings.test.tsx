// @vitest-environment jsdom
import {readFileSync} from 'node:fs';
import {act, cleanup, fireEvent, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {publishComposerControl} from './agentDialogAnswer';
import type {DialogAnswer} from './ChatTerminalInput';
import {mountPicker} from './test/mountPicker';
import {screenOf, styledScreen} from './test/openCodeScreens';
import type {ScreenSource} from './AgentPickerDock';
import AgentPickerDock from './AgentPickerDock';
import {render} from '@testing-library/react';

const tabRows = async (tab: string, cols = 100) =>
  screenOf(await styledScreen(`claude-settings/claude-2.1.326-settings-${tab}.ansi`, cols)).rows;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', {name});
const clickWhenReady = async (name: string) => {
  await waitFor(() => expect(button(name).disabled).toBe(false));
  fireEvent.click(button(name));
};

function bindSettings(answer: (action: DialogAnswer) => Promise<boolean>, supported = true, secretText = false) {
  act(() => publishComposerControl('s', {
    ready: true, busy: false, failed: false, claudeSettingsTabs: supported, claudePermissionTabs: supported, secretText,
    send: vi.fn(), stop: vi.fn(), retry: vi.fn(), answer, cycleMode: async () => undefined,
  }));
}

/** Draws the next recorded screen for each key and keeps what was sent. */
function redraw(term: {set: (rows: string[]) => void}, redraws: readonly string[][]) {
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {
    inputs.push(action);
    term.set(redraws[inputs.length - 1]);
    return true;
  });
  return inputs;
}

afterEach(() => {act(() => publishComposerControl('s', undefined)); cleanup();});

it('visits the verified intermediate Claude tab, opens Usage, and closes without Enter', async () => {
  const status = await tabRows('status'), config = await tabRows('config', 40), usage = await tabRows('usage', 40);
  const {screenOf: term, guard} = mountPicker(status);
  const redraws = [config, usage, [...usage, '─'.repeat(40), '❯ ', '─'.repeat(40)]];
  const inputs = redraw(term, redraws);
  expect(button('Status').getAttribute('aria-current')).toBe('true');
  await clickWhenReady('Usage');
  await waitFor(() => expect(button('Usage').getAttribute('aria-current')).toBe('true'));
  await clickWhenReady('Close settings');
  await waitFor(() => expect(screen.queryByRole('region', {name: 'Claude Settings'})).toBeNull());
  expect(inputs).toEqual([
    {kind: 'pick', rows: 1, enter: false, across: true, seen: status.map(row => row.trimEnd())},
    {kind: 'pick', rows: 1, enter: false, across: true, seen: config.map(row => row.trimEnd())},
    {kind: 'dismiss', seen: usage.map(row => row.trimEnd())},
  ]);
  expect(guard).toHaveBeenCalledTimes(3);
});

it('does not send the second tab key if the first reaches an unexpected pane', async () => {
  const status = await tabRows('status'), stats = await tabRows('stats');
  const {screenOf: term} = mountPicker(status);
  const answer = vi.fn(async () => {term.set(stats); return true;});
  bindSettings(answer);
  await clickWhenReady('Usage');
  await waitFor(() => expect(button('Stats').getAttribute('aria-current')).toBe('true'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(answer).toHaveBeenCalledTimes(1);
});

it('requires the same live Settings pane after the input guard and takes no action without support', async () => {
  const status = await tabRows('status'), usage = await tabRows('usage', 40);
  const guard = vi.fn(async () => {term.set(usage); return true;});
  const {screenOf: term} = mountPicker(status, {guard});
  const answer = vi.fn(async () => true);
  bindSettings(answer, false);
  expect(button('Usage').disabled).toBe(true);
  expect(button('Close settings').disabled).toBe(true);
  bindSettings(answer);
  await clickWhenReady('Stats');
  await waitFor(() => expect(button('Usage').getAttribute('aria-current')).toBe('true'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(answer).not.toHaveBeenCalled();
});

const permissionRows = (name: string) =>
  readFileSync(`src/test/agentDialogs/claude-2.1.354-permissions-${name}.txt`, 'utf8').trimEnd().split('\n').map(row => row.trimEnd());

it('shows the rules of a permission tab, moves to another one with a verified arrow, and closes', async () => {
  const [allow, ask, deny] = ['allow', 'ask', 'deny'].map(permissionRows);
  const {screenOf: term} = mountPicker(allow);
  const redraws = [ask, deny, ['❯ ']];
  const inputs = redraw(term, redraws);
  expect(button('Remove Bash(npm run build)')).toBeTruthy();
  await clickWhenReady('Deny');
  await waitFor(() => expect(button('Deny').getAttribute('aria-current')).toBe('true'));
  expect(button('Remove WebFetch(domain:example.com)')).toBeTruthy();
  await clickWhenReady('Close permissions');
  await waitFor(() => expect(screen.queryByRole('region', {name: 'Claude permissions'})).toBeNull());
  expect(inputs).toEqual([
    {kind: 'pick', rows: 1, enter: false, across: true, seen: allow},
    {kind: 'pick', rows: 1, enter: false, across: true, seen: ask},
    {kind: 'dismiss', seen: deny},
  ]);
});

it('opens Claude\'s delete page for a listed rule one verified arrow at a time, and confirms only after a second tap', async () => {
  const tabs = permissionRows('allow');
  const marked = (rule: string) => permissionRows('allow-list').map(row => row.replace('❯ ', '  ')).map(row => row.replace(`  ${rule}`, `❯ ${rule}`));
  const removal = permissionRows('delete-allow-narrow');
  const {screenOf: term} = mountPicker(tabs);
  // From the tab strip the first Down only enters the list: the same row stays marked.
  const entered = tabs.map(row => row.replace('↓ to navigate', '↑/↓ to navigate').replace('/ to search ·', '/ to search · enter to select ·'));
  const redraws = [entered, marked('Bash(git status:*)'), marked('Bash(npm run build)'), removal,
    removal.map(row => row.replace('    Yes, delete', '  ❯ Yes, delete').replace('  ❯ No, cancel', '    No, cancel')), marked('Read(~/notes/**)')];
  const inputs = redraw(term, redraws);
  await clickWhenReady('Remove Bash(npm run build)');
  await waitFor(() => expect(inputs).toHaveLength(4), {timeout: 4000});
  await waitFor(() => expect(button('Yes, delete').disabled).toBe(false), {timeout: 4000});
  fireEvent.click(button('Yes, delete'));
  expect(inputs).toHaveLength(4);
  await clickWhenReady('Yes, choose it');
  await waitFor(() => expect(inputs).toHaveLength(6), {timeout: 4000});
  expect(inputs.map(input => input.kind === 'pick' && [input.rows, input.enter, input.seen])).toEqual([
    [1, false, tabs], [1, false, entered], [1, false, redraws[1]], [0, true, redraws[2]], [-1, false, removal.slice(1)], [0, true, redraws[4].slice(1)],
  ]);
});

it('lists the rules without a way to remove them where the host cannot move the highlight', () => {
  mountPicker(permissionRows('allow'));
  bindSettings(async () => true, false);
  expect(button('Remove Bash(npm run build)').disabled).toBe(true);
});

it('keeps the permission tabs read-only where the host cannot move them', () => {
  mountPicker(permissionRows('allow'));
  bindSettings(async () => true, false);
  expect(button('Deny').disabled).toBe(true);
  expect(button('Close permissions').disabled).toBe(true);
  expect(screen.getByText("Permission tabs can't be switched from here in this session.")).toBeTruthy();
});

/** A terminal that shows one recorded styled screen at a time, as xterm.js reads it. */
function mountRecorded(first: ScreenSource) {
  let current = first;
  const listeners = new Set<() => void>();
  const terminal: ScreenSource = {
    readRows: (from, count) => current.readRows!(from, count), readStyledRows: (from, count) => current.readStyledRows!(from, count),
    viewport: () => current.viewport(),
    subscribe: listener => {const notify = () => listener({type: 'output'}); listeners.add(notify); return {dispose: () => {listeners.delete(notify);}};},
  };
  render(<AgentPickerDock sessionId="s" shown terminal={terminal} answerable guard={async () => true}/>);
  return (next: ScreenSource) => {current = next; listeners.forEach(listener => listener());};
}
const recorded = (name: string) => styledScreen(`claude-settings/claude-2.1.326-settings-${name}.ansi`, 100);

it('flips a Config switch from the tabs through the search box and the list, and returns to the tabs', async () => {
  const names = ['config-search', 'config-list-first', 'config-list', 'config-list-off', 'config-tabs-off'];
  const screens = await Promise.all(names.map(recorded));
  const tabs = await recorded('config-tabs');
  const show = mountRecorded(tabs);
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {
    inputs.push(action);
    show(screens[inputs.length === 1 ? 0 : inputs.length === 2 ? 1 : inputs.length === 3 ? 2 : inputs.length === 4 ? 3 : 4]);
    return true;
  });
  const idle = screen.getByRole<HTMLInputElement>('switch', {name: 'Idle compaction'});
  expect(idle.checked).toBe(true);
  expect(screen.getByText('Switch models when a message is flagged: Switch automatically ›')).toBeTruthy();
  await waitFor(() => expect(idle.disabled).toBe(false));
  fireEvent.click(idle);
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>('switch', {name: 'Idle compaction'}).checked).toBe(false), {timeout: 4000});
  expect(inputs.map(({kind, ...rest}) => ({kind, ...('rows' in rest && {rows: rest.rows, enter: rest.enter})}))).toEqual([
    {kind: 'pick', rows: 1, enter: false}, {kind: 'pick', rows: 1, enter: false}, {kind: 'pick', rows: 1, enter: false},
    {kind: 'pick', rows: 0, enter: true}, {kind: 'pick', rows: -3, enter: false},
  ]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('stops after the first key when the search box does not take the keyboard', async () => {
  const tabs = await recorded('config-tabs');
  mountRecorded(tabs);
  const answer = vi.fn(async () => true);
  bindSettings(answer);
  const idle = screen.getByRole<HTMLInputElement>('switch', {name: 'Idle compaction'});
  await waitFor(() => expect(idle.disabled).toBe(false));
  fireEvent.click(idle);
  expect(await screen.findByRole('alert', undefined, {timeout: 4000})).toBeTruthy();
  expect(answer).toHaveBeenCalledTimes(1);
  expect(screen.getByRole<HTMLInputElement>('switch', {name: 'Idle compaction'}).checked).toBe(true);
});

it('says how many Config settings the pane leaves out of the card', async () => {
  mountRecorded(await recorded('config-tabs'));
  bindSettings(async () => true);
  expect(screen.getByText('Settings not shown here: 16')).toBeTruthy();
});

async function switchOffIdleCompaction() {
  const idle = () => screen.getByRole<HTMLInputElement>('switch', {name: 'Idle compaction'});
  await waitFor(() => expect(idle().disabled).toBe(false));
  fireEvent.click(idle());
  await waitFor(() => expect(idle().checked).toBe(false), {timeout: 4000});
}
const current = (name: string) => styledScreen(`claude-settings/claude-2.1.354-settings-${name}.ansi`, 100);
const keys = (inputs: readonly DialogAnswer[]) => inputs.map(input => input.kind === 'pick' ? [input.rows, input.enter] : [input.kind]);

it('flips a switch on the Claude Code 2.1.354 pane as /config opens it, with the keyboard in the search box', async () => {
  const screens = await Promise.all(['config-list-first', 'config-list', 'config-list-off', 'config-tabs-off'].map(current));
  const show = mountRecorded(await current('config-search'));
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {inputs.push(action); show(screens[inputs.length - 1]); return true;});
  await switchOffIdleCompaction();
  expect(keys(inputs)).toEqual([[1, false], [2, false], [0, true], [-4, false]]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('moves up to the tabs before closing a 2.1.354 Config pane whose keyboard is in the search box', async () => {
  const tabs = await current('config-tabs');
  const show = mountRecorded(await current('config-search'));
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {
    inputs.push(action);
    show(inputs.length === 1 ? tabs : await styledScreen('claude-input-empty'));
    return true;
  });
  await clickWhenReady('Close settings');
  await waitFor(() => expect(screen.queryByRole('region', {name: 'Claude Settings'})).toBeNull(), {timeout: 4000});
  expect(keys(inputs)).toEqual([[-1, false], ['dismiss']]);
});

// Claude Code 2.1.354 at 40 columns, read as plain rows the way a managed Herdr pane is.
it('leaves the narrow 2.1.354 Config tab that /config opens for Usage', async () => {
  const live = (name: string) => readFileSync(`src/test/agentDialogs/claude-settings/claude-2.1.354-live-${name}-40.txt`, 'utf8').replace(/\n+$/, '').split('\n');
  const search = live('slash-config'), tabs = [...search.slice(0, -1), '  ←/→ to switch · esc to close'];
  const {screenOf: term} = mountPicker(search);
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {
    inputs.push(action);
    term.set(inputs.length === 1 ? tabs : live('usage'));
    return true;
  });
  expect(screen.queryByRole('switch')).toBeNull();
  await clickWhenReady('Usage');
  await waitFor(() => expect(button('Usage').getAttribute('aria-current')).toBe('true'), {timeout: 4000});
  expect(keys(inputs)).toEqual([[-1, false], [1, false]]);
  expect(screen.queryByRole('alert')).toBeNull();
});

// A 40x40 pane cuts these cards off; a managed Herdr pane is read as plain rows (#5535).
const shortRows = async (name: string) =>
  screenOf(await styledScreen(`claude-settings/claude-2.1.354-settings-short40-${name}.ansi`, 40)).rows;
const gone = () => waitFor(() => expect(screen.queryByRole('region', {name: 'Claude Settings'})).toBeNull(), {timeout: 4000});

it.each(['status', 'config-tabs'])('closes the cut %s card of a plain-text pane and sends no arrow', async name => {
  const {screenOf: term} = mountPicker(await shortRows(name));
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {inputs.push(action); term.set(['❯ ']); return true;});
  expect(['Status', 'Config', 'Usage', 'Stats'].every(tab => button(tab).disabled)).toBe(true);
  await clickWhenReady('Close settings');
  await gone();
  expect(keys(inputs)).toEqual([['dismiss']]);
});

it('presses Esc again when the first one only moved a cut card from the search box into the list', async () => {
  const search = await shortRows('config-search'), list = await shortRows('config-list');
  const {screenOf: term} = mountPicker(search);
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {inputs.push(action); term.set(inputs.length === 1 ? list : ['❯ ']); return true;});
  await clickWhenReady('Close settings');
  await gone();
  expect(keys(inputs)).toEqual([['dismiss'], ['dismiss']]);
});

it('offers the tabs of a cut card while its keyboard is on them, and only Close in the list', async () => {
  const show = mountRecorded(await styledScreen('claude-settings/claude-2.1.354-settings-short40-config-tabs.ansi', 40));
  bindSettings(async () => true);
  await waitFor(() => expect(button('Status').disabled).toBe(false));
  const list = await styledScreen('claude-settings/claude-2.1.354-settings-short40-config-list.ansi', 40);
  act(() => show(list));
  await waitFor(() => expect(button('Status').disabled).toBe(true));
  await waitFor(() => expect(button('Close settings').disabled).toBe(false));
  expect(button('Status').disabled).toBe(true);
});

/** Shows `first`, then the next recorded screen after each key; answers with the keys that were sent. */
async function drive(first: string, next: readonly string[], tmux = true, cols = 100) {
  const load = (name: string) => name === 'input-empty' ? styledScreen('claude-input-empty') : styledScreen(`claude-settings/claude-2.1.354-settings-${name}.ansi`, cols);
  const screens = await Promise.all(next.map(load));
  const show = mountRecorded(await load(first));
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {inputs.push(action); show(screens[inputs.length - 1]); return true;}, true, tmux);
  return {sent: () => inputs.map(input => input.kind === 'type_settings' ? input.text : input.kind === 'pick' ? [input.rows, input.enter, ...input.across ? ['across'] : []] : input.kind)};
}
const searchBox = () => screen.getByRole<HTMLInputElement>('searchbox', {name: 'Search Claude settings'});
const searchFor = async (query: string) => {
  await waitFor(() => expect(searchBox().disabled).toBe(false));
  fireEvent.change(searchBox(), {target: {value: query}});
  fireEvent.submit(searchBox().closest('form')!);
};
const settled = (name: string) => waitFor(() => expect(button(name).getAttribute('aria-pressed')).toBe('true'), {timeout: 4000});

it('types a query into the search box of Claude, from the tabs, and shows what it finds', async () => {
  const {sent} = await drive('config-query-tabs-empty', ['config-query-search-empty', 'config-query-search']);
  await searchFor('theme');
  await waitFor(() => expect(screen.queryByRole('switch', {name: 'Idle compaction'})).toBeNull(), {timeout: 4000});
  expect(button('Theme: Dark mode ›')).toBeTruthy();
  expect(searchBox().value).toBe('theme');
  expect(sent()).toEqual([[1, false], 'theme']);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('clears a query with Esc before typing the next one', async () => {
  const {sent} = await drive('config-query-search', ['config-query-search-empty']);
  await searchFor('');
  await waitFor(() => expect(screen.getByRole('switch', {name: 'Idle compaction'})).toBeTruthy(), {timeout: 4000});
  expect(sent()).toEqual(['dismiss']);
});

it('opens the list behind a Config row and offers Back there', async () => {
  const {sent} = await drive('config-query-search', ['config-query-list', 'config-submenu-theme']);
  await clickWhenReady('Theme: Dark mode ›');
  await gone();
  expect(await screen.findByRole('button', {name: 'Back'})).toBeTruthy();
  expect(screen.getByRole('button', {name: 'Light mode'})).toBeTruthy();
  expect(sent()).toEqual([[1, false], [0, true]]);
});

it('flips a switch on a narrow pane that wraps each value under its label', async () => {
  const {sent} = await drive('narrow-config-search', ['narrow-config-list-first', 'narrow-config-list', 'narrow-config-list-off', 'narrow-config-tabs-off'], true, 40);
  await switchOffIdleCompaction();
  expect(sent()).toEqual([[1, false], [2, false], [0, true], [-4, false]]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  ['Next', 1],
  ['Previous', -1],
] as const)('steps a multi-value Config row to its %s value with one arrow, then returns to the tabs', async (name, step) => {
  // Recorded with Right; the same screens stand for Left, which only has to send the other arrow.
  const {sent} = await drive('adjust-search', ['adjust-list-first', 'adjust-list', 'adjust-list-next', 'adjust-tabs']);
  expect(screen.getByText('Dynamic workflow size: large (aim for <50 agents)')).toBeTruthy();
  await clickWhenReady(`${name} value of Dynamic workflow size`);
  await waitFor(() => expect(screen.getByText('Dynamic workflow size: unrestricted')).toBeTruthy(), {timeout: 4000});
  await waitFor(() => expect(sent()).toEqual([[1, false], [12, false], [step, false, 'across'], [-14, false]]), {timeout: 4000});
  expect(screen.queryByRole('alert')).toBeNull();
});

it('sends no arrow when the highlighted row does not offer to be adjusted', async () => {
  const {sent} = await drive('adjust-search', ['adjust-list-first', 'config-list']);
  await clickWhenReady('Next value of Dynamic workflow size');
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy(), {timeout: 8000});
  expect(sent()).not.toContainEqual([1, false, 'across']);
});

// A managed Herdr pane is read as plain rows, under the card's own top edge.
it('keeps Close on a narrow plain-text card while the keyboard is on a row that takes Left and Right', async () => {
  const {rows} = screenOf(await styledScreen('claude-settings/claude-2.1.354-settings-narrow-config-adjust.ansi', 40));
  mountPicker(['▔'.repeat(40), ...rows]);
  bindSettings(async () => true);
  await waitFor(() => expect(button('Close settings').disabled).toBe(false));
});

it('leaves a scrolled Config list by counting the rows above it, then closes', async () => {
  const {sent} = await drive('clipped-config-list-scrolled', ['clipped-config-tabs', 'input-empty']);
  await clickWhenReady('Close settings');
  await gone();
  expect(sent()).toEqual([[-8, false], 'dismiss']);
});

it('switches the Stats view and cycles to a date range, then goes up and closes', async () => {
  const {sent} = await drive('stats-tabs-overview', ['stats-body-overview', 'stats-body-models-all', 'stats-body-models-week', 'stats-body-models-month', 'stats-tabs-models', 'input-empty']);
  await clickWhenReady('Models');
  await settled('Models');
  await clickWhenReady('Last 30 days');
  await settled('Last 30 days');
  await clickWhenReady('Close settings');
  await gone();
  expect(sent()).toEqual([[1, false], [1, false, 'across'], 'r', 'r', [-1, false], 'dismiss']);
});

it('offers no date range from a clipped Stats pane that does not show the dates', async () => {
  await drive('clipped-stats-tabs', []);
  await waitFor(() => expect(button('Models').disabled).toBe(false));
  expect(button('Last 7 days').disabled).toBe(true);
});

it('offers no typing where the host cannot type into the pane', async () => {
  await drive('config-query-search', [], false);
  await waitFor(() => expect(button('Theme: Dark mode ›').disabled).toBe(false));
  expect(searchBox().disabled).toBe(true);
  cleanup();
  await drive('stats-body-overview', [], false);
  await waitFor(() => expect(button('Models').disabled).toBe(false));
  expect(button('Last 7 days').disabled).toBe(true);
});
