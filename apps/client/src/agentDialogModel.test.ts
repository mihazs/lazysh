import {describe, expect, it} from 'vitest';
import {keysFor, readDialog, submitKeys, toggleKeys, type AgentDialog} from './agentDialogModel';
import {corpus, fixtures, isStyled, missing, unregistered} from './test/agentDialogFixtures';
import {dialogScreen, memoryFocusScreen, memoryToggleScreen, claudeSignInMethodNarrow, wrappedScreen} from './test/agentDialogScreens';

const read = (file: string) => readDialog(file.startsWith('codex') ? 'Codex' : file.startsWith('opencode') ? 'OpenCode' : file.startsWith('gemini') ? 'Gemini CLI' : file.startsWith('grok') ? 'Grok Build' : file.startsWith('cline') ? 'Cline CLI' : file.startsWith('kimi-code') ? 'Kimi Code' : 'Claude Code', dialogScreen(file));
/** The screens of the rows of text alone: OpenCode's styled ones are read with their styles in `agentDialogLiftOpenCode.test.ts`. */
const plain = fixtures.filter(entry => !isStyled(entry));
const dialog = (file: string): AgentDialog => {const found = read(file); if (!found) throw new Error(`${file}: no dialog`); return found;};

describe('the registry of recorded screens', () => {
  it('names every recorded screen and no screen that is gone', () => {
    expect(unregistered(corpus())).toEqual([]);
    expect(missing(corpus())).toEqual([]);
  });
  it('flags a screen that is recorded without an entry, and an entry without a screen', () => {
    expect(unregistered([...corpus(), 'claude-9.9.9-new-dialog.txt'])).toEqual(['claude-9.9.9-new-dialog.txt']);
    expect(missing(corpus().filter(file => file !== 'trust.txt'))).toEqual(['trust']);
  });
  it.each(plain)('reads $file as the model the registry expects', entry => {
    const found = read(entry.file);
    if (entry.kind === 'none') {expect(found, entry.note).toBeUndefined(); return;}
    expect(found?.kind).toBe(entry.kind);
    if ('options' in entry) {
      expect(found).toMatchObject({id: entry.id, danger: entry.danger, selected: entry.selected, options: expect.any(Array)});
      expect(found?.options).toHaveLength(entry.options);
    }
    // An input with no `secret` is a text field the card may not write to: it has no field, only the dialog's rows and Cancel.
    if (entry.kind === 'input') {
      expect(found).toMatchObject({id: entry.id, cancel: true});
      expect(found?.input?.secret).toBe(entry.secret);
    }
    // A dialog nothing reads still carries the terminal's own text, so it can be shown with a way to the terminal.
    if (entry.kind === 'unknown') expect(found?.text.length).toBeGreaterThan(0);
  });
  it('shows the Gemini CLI trust, sign-in and model dialogs with their rows, and fails closed on a list that is not whole', () => {
    expect(dialog('gemini-0.72.0-trust-narrow').options.map(option => [option.label, option.danger])).toEqual([
      ['Trust folder (proj)', 'caution'], ['Trust parent folder (g4119)', 'caution'], ["Don't trust", 'none']]);
    expect(dialog('gemini-0.72.0-auth').options.map(option => option.label)).toEqual(['Sign in with Google', 'Use Gemini API Key', 'Vertex AI']);
    expect(dialog('gemini-0.72.0-model').options[0].detail).toContain('gemini-3.1-pro-preview, gemini-3.8-flash');
    const rows = dialogScreen('gemini-0.72.0-auth');
    expect(readDialog('Gemini CLI', rows.filter(row => !row.includes('2. Use Gemini')))?.kind).toBe('unknown');
    // A dialog with output under it is history.
    expect(readDialog('Gemini CLI', [...rows, 'one', 'two', 'three'])).toBeUndefined();
  });
  // A dangerous row the vendor highlights by default would mean one Enter removes a safeguard: the guard flags it. A caution may be the vendor's default (Codex highlights
  // "Trust and continue"), which is why a container never draws the TUI's highlight as the app's own default.
  it('never finds the vendor highlighting a dangerous choice by default', () => {
    for (const entry of plain) {
      const found = entry.kind === 'choice' ? read(entry.file) : undefined;
      if (found && found.selected >= 0) expect(found.options[found.selected].danger, `${entry.file} highlights "${found.options[found.selected].label}"`).not.toBe('dangerous');
    }
  });
  it('records that Codex highlights Trust and continue, a caution', () => {
    const found = dialog('codex-0.174.0-trust');
    expect(found.options[found.selected]).toMatchObject({label: 'Trust and continue', danger: 'caution'});
  });
});

describe('Cline CLI dialogs', () => {
  it('reads the rows each dialog draws, narrow or wide', () => {
    for (const file of ['cline-3.0.77-signin', 'cline-3.0.77-signin-narrow']) expect(dialog(file).options.map(option => option.label)).toEqual([
      'Sign in with Cline', 'Sign in with ClinePass', 'Sign in with ChatGPT', 'Run local model', 'Bring your own provider']);
    expect(dialog('cline-3.0.77-trust').body[0]).toBe('/tmp/work/proj');
    expect(dialog('cline-3.0.77-approval')).toMatchObject({title: 'Approve tool call?', body: ['run_commands', '$ touch approved.txt']});
    expect(dialog('cline-3.0.77-question')).toMatchObject({title: 'Which colour should the button be?'});
    expect(dialog('cline-3.0.77-question').options.map(option => option.label)).toEqual(['Red', 'Green', 'Blue', 'Type a response...']);
  });
  it('takes no key for an approval, which highlights no row', () => {
    expect(keysFor(dialog('cline-3.0.77-approval'), 0)).toEqual([]);
  });
  it('shows nothing once output or the message box follows the dialog, and fails closed on one that is not whole', () => {
    for (const file of ['cline-3.0.77-approval', 'cline-3.0.77-question', 'cline-3.0.77-trust', 'cline-3.0.77-signin']) {
      expect(readDialog('Cline CLI', [...dialogScreen(file), '❯ Ask anything...', 'one', 'two', 'three', 'four', 'five', 'six']), file).toBeUndefined();
    }
    const without = (file: string, text: string) => readDialog('Cline CLI', dialogScreen(file).filter(row => !row.includes(text)))?.kind;
    expect(without('cline-3.0.77-trust', '/tmp/work/proj')).toBe('unknown');
    expect(without('cline-3.0.77-approval', 'Cline needs permission')).toBe('unknown');
    expect(without('cline-3.0.77-question', '> Green')).toBe('unknown');
  });
});

describe('danger levels', () => {
  it('asks for a confirm step before bypass permissions, and never when the safe row is the one chosen', () => {
    const found = dialog('claude-2.1.326-firstrun-bypass');
    expect(found).toMatchObject({id: 'bypass-permissions', danger: 'dangerous', cancel: true});
    expect(found.options.map(option => [option.label, option.danger])).toEqual([['No, exit', 'none'], ['Yes, I accept', 'dangerous']]);
  });
  it('treats trusting a folder as a caution, and as dangerous when it loads hooks and MCP servers', () => {
    expect(dialog('trust').options[1].danger).toBe('caution');
    expect(dialog('claude-2.1.326-firstrun-trust-hooks').options.map(option => option.danger)).toEqual(['none', 'dangerous']);
    expect(dialog('codex-0.174.0-trust').options.map(option => option.danger)).toEqual(['caution', 'none']);
  });
  it('does not let project permission text override the typed trust consequence', () => {
    const rows = dialogScreen('claude-2.1.326-firstrun-trust-permissions').map(row => row.replace('Bash(echo owned)', 'Bash(echo Bypass Permissions mode)'));
    expect(readDialog('Claude Code', rows)).toMatchObject({id:'folder-trust', danger:'dangerous',
      options:[{label:'No, exit', danger:'none'},{label:'Yes, I trust this folder', danger:'dangerous'}]});
  });
  it('marks every future MCP server dangerous and one server a caution', () => {
    expect(dialog('claude-2.1.326-firstrun-mcp-single').options.map(option => [option.label, option.danger])).toEqual([
      ['Use this MCP server', 'caution'], ['Use this and all future MCP servers in this project', 'dangerous'], ['Continue without using this MCP server', 'none']]);
  });
  it.each([44, 40, 32])('keeps the danger level of a first-run page whose warning a pane %i columns wide wraps', cols => {
    const wrapped = (page: string) => readDialog('Claude Code', wrappedScreen(`claude-2.1.326-firstrun-${page}`, cols));
    expect(wrapped('bypass')).toMatchObject({id: 'bypass-permissions', options: [{label: 'No, exit', danger: 'none'}, {label: 'Yes, I accept', danger: 'dangerous'}]});
    expect(wrapped('apikey')).toMatchObject({id: 'api-key', options: [{label: 'Yes', danger: 'caution'}, {label: 'No (recommended)', danger: 'none'}]});
    expect(wrapped('mcp')).toMatchObject({id: 'mcp-approval', submit: {danger: 'caution'}});
    expect(wrapped('mcp-single')).toMatchObject({id: 'mcp-approval', options: [{danger: 'caution'}, {danger: 'dangerous'}, {danger: 'none'}]});
    for (const page of ['trust-hooks', 'trust-permissions']) expect(wrapped(page)).toMatchObject({id: 'folder-trust', options: [{label: 'No, exit', danger: 'none'}, {label: 'Yes, I trust this folder', danger: 'dangerous'}]});
  });
  it('marks Codex Full Access dangerous, and a rule that is kept for later a caution', () => {
    expect(dialog('codex-permissions').options.map(option => option.danger)).toEqual(['none', 'caution', 'dangerous', 'none']);
    expect(dialog('codex-approval').options.map(option => option.danger)).toContain('caution');
  });
});

describe('the keys that choose an option', () => {
  it('moves the highlight to the row and presses Enter, from either side of it', () => {
    const found = dialog('claude-2.1.326-firstrun-mcp-single');
    expect(found.selected).toBe(2);
    expect(keysFor(found, 0)).toEqual(['Up', 'Up', 'Enter']);
    expect(keysFor(found, 2)).toEqual(['Enter']);
    expect(keysFor(dialog('trust'), 1)).toEqual(['Down', 'Enter']);
    expect(keysFor(dialog('codex-permissions'), 0)).toEqual(['Up', 'Up', 'Up', 'Enter']);
    expect(keysFor(dialog('codex-permissions'), 2)).toEqual(['Up', 'Enter']);
  });
  it('gives no keys for an option outside the list, or for a dialog that is not a plain list', () => {
    expect(keysFor(dialog('trust'), 2)).toEqual([]);
    expect(keysFor(dialog('trust'), -1)).toEqual([]);
    expect(keysFor(dialog('claude-2.1.326-firstrun-mcp'), 0)).toEqual([]);
    expect(keysFor(readDialog('Claude Code', memoryToggleScreen())!, 0)).toEqual(['Space']);
  });
});

describe('the read-only list panes of Claude Code', () => {
  it('reads /hooks with the event over each hook and the key that opens a row', () => {
    const found = dialog('claude-2.1.326-hooks');
    expect(found).toMatchObject({kind: 'choice', id: 'hooks', selected: 0, cancel: true});
    expect(found.options.map(option => [option.label, option.detail])).toEqual([['[Project] echo hi', 'PreToolUse · Bash · command'], ['All events', undefined]]);
    expect(keysFor(found, 1)).toEqual(['Down', 'Enter']);
  });
  it('reads /release-notes as a window of versions ', () => {
    const found = dialog('claude-2.1.326-release-notes');
    expect(found.options.slice(0, 2).map(option => [option.label, option.detail])).toEqual([['Show all', '453 versions'], ['Version 2.1.337', '120 items']]);
    const moved = readDialog('Claude Code', dialogScreen('claude-2.1.326-release-notes').map(row => row.replace('❯ Show all', '  Show all').replace('    Version 2.1.335', '  ❯ Version 2.1.335')));
    expect(moved).toMatchObject({selected: 3, signature: found.signature});
    expect(keysFor(moved!, 0)).toEqual(['Up', 'Up', 'Up', 'Enter']);
  });
  it('chooses memory files with arrows and Enter, and uses Space only for the focused toggle', () => {
    const found = dialog('claude-2.1.326-memory-project');
    expect(found).toMatchObject({kind: 'choice', id: 'memory', selected: 1, cancel: true});
    expect(keysFor(found, 0)).toEqual(['Up', 'Enter']);
    expect(keysFor(found, 3)).toEqual(['Down', 'Down', 'Enter']);
    expect(readDialog('Claude Code', memoryToggleScreen())).toMatchObject({kind: 'choice', toggle: 'off'});
    expect(keysFor(dialog('claude-2.1.326-memory-toggle-narrow'),0)).toEqual(['Space']);
    expect(keysFor(readDialog('Claude Code',memoryFocusScreen('files',0,true))!,0)).toEqual([]);
  });
  it('shows terminal text for a pane with a second highlighted row', () => {
    const two = dialogScreen('claude-2.1.326-release-notes').map(row => row.replace('    Version 2.1.335', '  ❯ Version 2.1.335'));
    expect(readDialog('Claude Code', two)?.kind).toBe('unknown');
  });
});

describe('a check list', () => {
  const mcp = () => dialog('claude-2.1.326-firstrun-mcp');
  it('reads the boxes the TUI shows ticked and the row that confirms them', () => {
    expect(mcp()).toMatchObject({kind: 'multi', id: 'mcp-approval', selected: 0, submit: {label: 'Enable selected', danger: 'caution'}});
    expect(mcp().options.map(option => [option.label, option.checked])).toEqual([['demo', true], ['demo2', true]]);
  });
  it('ticks a box with Space after the arrows, and confirms from the row below them', () => {
    expect(toggleKeys(mcp(), 1)).toEqual(['Down', 'Space']);
    expect(toggleKeys(mcp(), 0)).toEqual(['Space']);
    expect(toggleKeys(mcp(), 2)).toEqual([]);
    expect(submitKeys(mcp())).toEqual(['Down', 'Down', 'Enter']);
  });
  it('follows the highlight onto the confirming row', () => {
    const onSubmit = dialogScreen('claude-2.1.326-firstrun-mcp').map(row => row.replace('❯ [✔] demo', '  [✔] demo').replace('     Enable selected', '   ❯ Enable selected'));
    const found = readDialog('Claude Code', onSubmit);
    expect(found?.selected).toBe(2);
    expect(submitKeys(found!)).toEqual(['Enter']);
  });
});

describe('a text box', () => {
  it('reads the directory path box as plain text and the API key box as a secret', () => {
    expect(dialog('claude-2.1.326-add-dir')).toMatchObject({kind: 'input', input: {secret: false}, cancel: true});
    expect(dialog('codex-0.174.0-signin-apikey').input?.secret).toBe(true);
  });
  it('is never a search box that filters a list', () => {
    expect(dialog('config').kind).toBe('unknown');
  });
});

describe('Codex 0.174.0 theme and update dialogs', () => {
  it('reads the syntax theme list as a choice with no danger, the saved theme marked and the rest in the terminal', () => {
    const found = dialog('codex-0.174.0-theme');
    expect(found).toMatchObject({kind: 'choice', id: 'theme', title: 'Select Syntax Theme', danger: 'none', selected: 7, cancel: true});
    expect(found.options.map(option => option.label).at(-1)).toBe('catppuccin-mocha (current)');
    expect(keysFor(found, 5)).toEqual(['Up', 'Up', 'Enter']);
  });
  it('requires a single observed Codex status tab and does not offer an Enter action', () => {
    const rows = dialogScreen('codex-0.175.0-status-overview');
    const found = readDialog('Codex', rows)!;
    expect(found.kind).toBe('tabs');
    expect(keysFor(found, 1)).toEqual([]);
    expect(readDialog('Codex', rows.map(row => row.replace('Token usage:', 'Permissions:')))?.kind).toBe('unknown');
    expect(readDialog('Codex', rows.concat('another surface'))).toBeUndefined();
  });
  it('keeps the status panel while Codex shows its copy result in the title row at both widths', () => {
    for (const name of ['codex-0.175.0-status-overview', 'codex-0.175.0-status-overview-narrow']) {
      const copied = `${name}-copied`;
      const before = readDialog('Codex', dialogScreen(name))!;
      const rows = dialogScreen(copied);
      const after = readDialog('Codex', rows)!;
      expect(after).toMatchObject({kind: 'tabs', selected: before.selected});
      expect(after.body).toEqual(before.body);
      expect(after.signature).not.toBe(before.signature);
      expect(readDialog('Codex', rows.map(row => row.replace('Sent Whole status', 'Sent Other status')))?.kind).not.toBe('tabs');
      expect(readDialog('Codex', rows.map(row => row.replace('Token usage:', 'Permissions:')))?.kind).toBe('unknown');
      expect(readDialog('Codex', [...rows, '› '])?.kind).not.toBe('tabs');
    }
  });
  it('reads the status panel of an API key sign-in, whose footer offers no usage settings, at both widths', () => {
    for (const name of ['codex-0.180.0-status-api-key', 'codex-0.180.0-status-api-key-narrow'])
      expect(readDialog('Codex', dialogScreen(name))).toMatchObject({kind: 'tabs', id: 'codex-status', selected: 0});
  });
  it('reads the update prompt with the command it runs, a caution on Update now and Skip a tap away, never preselected', () => {
    const found = dialog('codex-0.174.0-update');
    expect(found.options.map(option => [option.label, option.danger])).toEqual([['Update now (runs `npm install -g @openai/codex`)', 'caution'], ['Skip', 'none'], ['Skip until next version', 'none']]);
    expect(found).toMatchObject({id: 'update', title: 'Update available · 0.174.0 → 0.175.0', cancel: true});
    expect(keysFor(found, 1)).toEqual(['Down', 'Enter']);
  });
});

describe('a dialog no reader takes exactly', () => {
  it('is unknown, keeps the terminal text and has no keys', () => {
    for (const found of [readDialog('Claude Code', memoryToggleScreen().filter(row => !row.includes('Auto-memory')))!, dialog('permissions-tabs')]) {
      expect(found).toMatchObject({kind: 'unknown', id: 'unknown', options: [], rows: []});
      expect(found.text).toMatch(/\S/);
      expect(keysFor(found, 0)).toEqual([]);
    }
  });
  it('changes signature when the text changes', () => {
    const changed = readDialog('Claude Code', dialogScreen('claude-2.1.326-memory').map(row => row.replace('Open auto-memory folder', 'Open the folder')));
    expect(changed?.signature).not.toBe(dialog('claude-2.1.326-memory').signature);
  });
});

// Recorded from Claude Code 2.1.354 in a 45 column and a 100 column pane. Held here: the in-session `/login` recording repeats these rows.
describe('the first-run sign-in method page of Claude Code', () => {
  const head = ['Welcome to Claude Code v2.1.354', ''];
  it.each([
    [[' Claude Code can be used with your Claude', ' subscription or billed based on API usage', ' through your Console account.', '', ' Select login method:', '',
      ' ❯ 1. Claude account with subscription ·', '      Individual, Team, or Enterprise', '   2. Anthropic Console account · API usage', '      billing',
      '   3. 3rd-party platform · Bedrock, Microsoft', '      Foundry, Google Vertex AI']],
    [[' Claude Code can be used with your Claude subscription or billed based on API usage through your', ' Console account.', '', ' Select login method:', '',
      ' ❯ 1. Claude account with subscription · Individual, Team, or Enterprise', '   2. Anthropic Console account · API usage billing',
      '   3. 3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI']],
  ])('offers its three methods with wrapped labels whole', rows => {
    const dialog = readDialog('Claude Code', [...head, ...rows, '', ''])!;
    expect(dialog).toMatchObject({kind: 'choice', id: 'sign-in', selected: 0, cancel: false,
      title: 'Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.'});
    expect(dialog.options.map(option => option.label)).toEqual(['Claude account with subscription · Individual, Team, or Enterprise',
      'Anthropic Console account · API usage billing', '3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI']);
    expect(keysFor(dialog, 1)).toEqual(['Down', 'Enter']);
  });
});

// Recorded from Claude Code 2.1.354 in a 32 column pane: both titles wrap before the words the wider pages keep on one row.
describe('the sign-in pages of a freshly started Claude Code on a phone-width pane', () => {
  it('offers the three sign-in methods', () => {
    const method = readDialog('Claude Code', claudeSignInMethodNarrow)!;
    expect(method).toMatchObject({kind: 'choice', id: 'sign-in', selected: 0,
      title: 'Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.'});
    expect(method.options.map(option => option.label)).toEqual(['Claude account with subscription · Individual, Team, or Enterprise',
      'Anthropic Console account · API usage billing', '3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI']);
  });
  it('takes the sign-in code as a secret, with the address whole', () => {
    expect(dialog('claude-2.1.354-firstrun-login-code-32-cols')).toMatchObject({kind: 'input', id: 'sign-in', input: {secret: true},
      title: "Browser didn't open? Use the URL below to sign in (c to copy)", body: [`https://claude.ai/oauth/authorize?z-${'x'.repeat(43)}`]});
  });
});
