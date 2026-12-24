import {execFileSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {liftDialog} from './agentDialogLift';
import {agents, checkAgent, failed, formatReport, main, sanitize, type AgentSpec} from './test/agentDialogDrift';
import {dialogScreen} from './test/agentDialogScreens';

const hasTmux = (() => {try {execFileSync('tmux', ['-V'], {stdio: 'ignore'}); return true;} catch {return false;}})();
/** A program that draws a screen when it is typed a slash command and goes back to its prompt on Escape, in a real terminal: what the check drives in place of an agent. */
const program = `#!/usr/bin/env node
const {existsSync} = require('node:fs');
if (process.argv[2] === '--version') {console.log('fake 9.9.9'); process.exit(0);}
const screens = JSON.parse(process.env.FAKE_SCREENS);
// What an isolated run prepared for the real agents: a trusted folder and a model endpoint.
const seeded = () => {
  const read = name => {try {return require('node:fs').readFileSync(process.env.HOME + '/' + name, 'utf8');} catch {return '';}};
  const claude = JSON.parse(read('.claude.json') || '{}');
  if (claude.hasCompletedOnboarding) return 'claude ' + (claude.projects?.[process.cwd()]?.hasTrustDialogAccepted ? 'trusted ' : '') + process.env.ANTHROPIC_BASE_URL;
  return 'codex ' + (read('.codex/auth.json').includes('throwaway') ? 'throwaway ' : '') + (/openai_base_url = "(.*)"/.exec(read('.codex/config.toml'))?.[1] ?? '');
};
const draw = rows => process.stdout.write('\\x1b[2J\\x1b[H' + rows.slice(0, 40).join('\\r\\n'));
process.stdin.setRawMode(true); process.stdin.resume();
draw(process.env.FAKE_START ? JSON.parse(process.env.FAKE_START) : ['fake agent ready']);
let line = '';
process.stdin.on('data', chunk => {for (const key of chunk.toString()) {
  if (key === '\\x1b') {if (!process.env.FAKE_STUCK) draw(process.env.FAKE_IDLE ? JSON.parse(process.env.FAKE_IDLE) : ['fake agent ready']);}
  else if (key === '\\r') {if (screens[line]) draw(screens[line].map(row => row.replace('{cwd}', process.cwd()).replace('{home}', process.env.HOME).replace('{login}', existsSync(process.env.HOME + '/.fake-login') ? 'logged-in' : 'anonymous').replace('{key}', process.env.FAKE_API_KEY ?? 'unset').replace('{seed}', seeded()))); line = '';}
  else line += key;
}});
`;
const model = dialogScreen('model'), tabs = dialogScreen('permissions-tabs');
let directory: string;
const spec = (dialogs: AgentSpec['dialogs']): AgentSpec => ({name: 'Fake', bin: join(directory, 'fake-agent'), lift: liftDialog, dialogs});
const options = (screens: Record<string, string[]>) => ({interval: 150, maxWait: 4000, env: {FAKE_SCREENS: JSON.stringify(screens)}});

// Each dialog takes a few reads of a real pane to settle.
const timeout = 30_000;
describe.skipIf(!hasTmux)('the dialog drift check, against a program in a real tmux pane', () => {
  beforeAll(() => {directory = mkdtempSync(join(tmpdir(), 'lazysh-drift-test-')); writeFileSync(join(directory, 'fake-agent'), program); chmodSync(join(directory, 'fake-agent'), 0o755);});
  afterAll(() => rmSync(directory, {recursive: true, force: true}));

  it('reports the version and every dialog that is as expected, and does not fail', async () => {
    const report = await checkAgent(spec([{command: '/model', expect: 'dialog'}, {command: '/tabs', expect: 'unliftable'}, {command: '/either', expect: 'visible'}]), options({'/model': model, '/tabs': tabs, '/either': tabs}));
    expect(formatReport(report)).toBe(['Fake 9.9.9', '  ok   /model dialog', '  ok   /tabs unliftable', '  ok   /either unliftable'].join('\n'));
    expect(failed([report])).toBe(false);
  }, timeout);

  it('names the dialog and the version when a redraw makes a dialog that must lift unreadable', async () => {
    const redrawn = model.map(row => row.replace('Enter to set as default', 'Return to set as default'));
    const report = await checkAgent(spec([{command: '/model', expect: 'dialog'}, {command: '/tabs', expect: 'unliftable'}]), options({'/model': redrawn, '/tabs': tabs}));
    expect(formatReport(report)).toBe(['Fake 9.9.9', '  FAIL /model unliftable (expected dialog)', '  ok   /tabs unliftable'].join('\n'));
    expect(failed([report])).toBe(true);
  }, timeout);

  it('never accepts a dialog the card does not see at all', async () => {
    const report = await checkAgent(spec([{command: '/quiet', expect: 'visible'}]), options({'/quiet': ['  Some text', '', '  and no way to leave it']}));
    expect(formatReport(report)).toBe(['Fake 9.9.9', '  FAIL /quiet none (expected visible)'].join('\n'));
  }, timeout);

  it('does not send another command after an unrecognized screen', async () => {
    const report = await checkAgent(spec([{command: '/quiet', expect: 'visible'}, {command: '/model', expect: 'dialog'}]),
      options({'/quiet': ['  Some text', '', '  and no way to leave it'], '/model': model}));
    expect(report.results.map(result => result.command)).toEqual(['/quiet']);
    expect(failed([report])).toBe(true);
  }, timeout);

  it('does not send another command when a recognized screen has no Escape footer', async () => {
    const noEscape = model.map(row => row.replace('Esc to cancel', ''));
    const report = await checkAgent({...spec([{command: '/model', expect: 'visible'}, {command: '/tabs', expect: 'unliftable'}]), lift: () => ({kind: 'unliftable'})},
      options({'/model': noEscape, '/tabs': tabs}));
    expect(report.results.map(result => result.command)).toEqual(['/model']);
    expect(failed([report])).toBe(true);
  }, timeout);

  it('does not send another command when Escape leaves the dialog open', async () => {
    const settings = options({'/model': model, '/tabs': tabs});
    const report = await checkAgent(spec([{command: '/model', expect: 'dialog'}, {command: '/tabs', expect: 'unliftable'}]), {...settings, env: {...settings.env, FAKE_STUCK: '1'}});
    expect(report.results.map(result => result.command)).toEqual(['/model']);
    expect(failed([report])).toBe(true);
    expect(formatReport(report)).toContain('FAIL /model dialog (dialog still open)');
  }, timeout);

  it('does not mistake the Codex idle Escape hint for an open dialog', async () => {
    const settings = options({'/model': model, '/tabs': tabs});
    const report = await checkAgent(spec([{command: '/model', expect: 'dialog'}, {command: '/tabs', expect: 'unliftable'}]),
      {...settings, env: {...settings.env, FAKE_IDLE: JSON.stringify(dialogScreen('codex-idle'))}});
    expect(report.results.map(result => result.command)).toEqual(['/model', '/tabs']);
    expect(failed([report])).toBe(false);
  }, timeout);

  it('exits 0 or 1, prints the report, and records sanitized screens when asked', async () => {
    const screens = {'/model': [...model.slice(0, 18), '  cwd {cwd}', model[19], '  home {home} owner someone@example.org']};
    const lines: string[] = [], record = join(directory, 'recorded');
    const [good, bad] = [spec([{command: '/model', expect: 'dialog'}]), spec([{command: '/model', expect: 'unliftable'}])];
    // `main` takes the program's name from the spec, so the fake is found by its path.
    const extra = {FAKE_SCREENS: JSON.stringify(screens)};
    expect(await main(['--agent', good.bin, '--record', record], [good], text => lines.push(text), extra)).toBe(0);
    expect(await main(['--agent', bad.bin], [bad], text => lines.push(text), extra)).toBe(1);
    expect(await main(['--agent', 'nothing'], [good], text => lines.push(text), extra)).toBe(1);
    expect(lines).toEqual(['Fake 9.9.9\n  ok   /model dialog', 'Fake 9.9.9\n  FAIL /model dialog (expected unliftable)', 'no agent matches nothing']);
    const [file] = readdirSync(record);
    expect(file).toBe(`fake-agent-9.9.9-model.txt`);
    const text = readFileSync(join(record, file), 'utf8');
    expect(text).toContain('cwd ~/…/work');
    expect(text).toContain('home /home/user owner user@example.com');
    expect(text).not.toContain(homedir());
  }, timeout);

  it('runs the agent with an empty home and no credentials unless the operator passes --authenticated', async () => {
    const operatorHome = join(directory, 'operator-home'), record = join(directory, 'recorded-auth');
    mkdirSync(operatorHome); writeFileSync(join(operatorHome, '.fake-login'), 'token');
    const only = spec([{command: '/model', expect: 'dialog'}]);
    const screens = {'/model': [...model.slice(0, 20), '  login {login} key {key}', ...model.slice(21)]};
    const extra = {FAKE_SCREENS: JSON.stringify(screens)}, saved = {HOME: process.env.HOME, FAKE_API_KEY: process.env.FAKE_API_KEY};
    const recorded = async (...flags: string[]) => {
      rmSync(record, {recursive: true, force: true});
      await main(['--agent', only.bin, '--record', record, ...flags], [only], () => undefined, extra);
      return readFileSync(join(record, readdirSync(record)[0]), 'utf8');
    };
    Object.assign(process.env, {HOME: operatorHome, FAKE_API_KEY: 'sk-operator'});
    try {
      expect(await recorded()).toContain('login anonymous key unset');
      expect(await recorded('--authenticated')).toContain('login logged-in key sk-operator');
    } finally {
      for (const [name, value] of Object.entries(saved)) {if (value === undefined) delete process.env[name]; else process.env[name] = value;}
    }
  }, timeout);

  it('seeds the empty home past onboarding, with a model endpoint nothing listens on', async () => {
    const record = join(directory, 'recorded-seed'), bin = join(directory, 'fake-agent');
    const extra = {FAKE_SCREENS: JSON.stringify({'/model': [...model.slice(0, 20), '  {seed}', ...model.slice(21)]})};
    const seen = [];
    for (const real of agents) {
      rmSync(record, {recursive: true, force: true});
      await main(['--record', record], [{...real, bin, lift: liftDialog, dialogs: [{command: '/model', expect: 'dialog'}]}], () => undefined, extra);
      seen.push(/^\s*((?:claude|codex) .*)$/m.exec(readFileSync(join(record, readdirSync(record)[0]), 'utf8'))?.[1]);
    }
    expect(seen).toEqual(['claude trusted http://127.0.0.1:9', 'codex throwaway http://127.0.0.1:9/v1']);
  }, timeout);

  it('types nothing into a dialog that is open before the first command', async () => {
    const settings = options({'/model': model});
    const report = await checkAgent({...spec([{command: '/model', expect: 'dialog'}]), lift: () => ({kind: 'unliftable'})},
      {...settings, env: {...settings.env, FAKE_START: JSON.stringify(['  Trust this folder?', '  > No, exit', '  enter to confirm · esc to cancel'])}});
    expect(formatReport(report)).toBe(['Fake 9.9.9', '  FAIL start unliftable (a dialog is open before the first command)'].join('\n'));
    expect(failed([report])).toBe(true);
  }, timeout);

  it('reports an agent that exits and still checks the next one', async () => {
    const quitter = join(directory, 'quitting-agent'), lines: string[] = [];
    writeFileSync(quitter, "#!/usr/bin/env node\nif (process.argv[2] === '--version') console.log('1.0.0');\n"); chmodSync(quitter, 0o755);
    const only = spec([{command: '/model', expect: 'dialog'}]);
    expect(await main([], [{...only, name: 'Quitter', bin: quitter}, only], text => lines.push(text), {FAKE_SCREENS: JSON.stringify({'/model': model})})).toBe(1);
    expect(lines).toEqual(['Quitter\n  FAIL the program did not stay running', 'Fake 9.9.9\n  ok   /model dialog']);
  }, timeout);
});

describe('sanitize', () => {
  it('keeps no working directory, home directory or e-mail address of the machine it was recorded on', () => {
    expect(sanitize(['  cwd /home/alice/proj/x  ', '  ~/proj/x · -home-alice-dev', '  /home/alice/.config and a.b+c@mail.example.co.uk'], '/home/alice/proj/x', '/home/alice', 'alice'))
      .toEqual(['  cwd ~/…/work', '  ~/…/work · -home-user-dev', '  /home/user/.config and user@example.com']);
  });
});
