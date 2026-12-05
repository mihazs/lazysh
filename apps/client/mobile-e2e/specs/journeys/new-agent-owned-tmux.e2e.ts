import {browser, expect} from '@wdio/globals';
import {basename, join} from 'node:path';
import {userInfo} from 'node:os';
import {connectOwnedHost} from '../../pageobjects/connect-owned-host';
import AgentLaunch from '../../pageobjects/components/agent-launch.component';
import AgentView from '../../pageobjects/components/agent-view.component';
import SessionsPanel from '../../pageobjects/components/sessions-panel.component';
import SideMenu from '../../pageobjects/components/side-menu.component';
import Terminal from '../../pageobjects/terminal.page';
import {agentReports, agentStarts, hostLaunchDirectory, hostRepository, hostWorktrees, isDirectory, tmuxWindows} from '../../support/agentHost';
import {resetApp} from '../../support/app';
import {readEndpoint, runNonce, type Endpoint} from '../../support/hosts';

const SERVER = 'owned-tmux';

describe('New agent from the Agent view over an owned tmux host', () => {
  let endpoint: Endpoint;
  let session: string;
  // A prompt that is hostile to a shell: it must reach the agent as one literal argument.
  const prompt = (kind: string) => `fix the "${kind}"; echo $HOME = ${runNonce()}`;

  before(async () => {
    endpoint = await readEndpoint('tmux-launch');
    session = `${await connectOwnedHost({kind: 'tmux-launch', label: 'tmux'})} / ${SERVER}`;
    await SideMenu.openByEdgeSwipe();
    await SideMenu.showWorkspaces();
    await SideMenu.openSessionManager();
    await SessionsPanel.attach(SERVER);
  });
  after(resetApp);
  beforeEach(async () => {
    await SideMenu.openByEdgeSwipe();
    await SideMenu.chooseAgentView();
  });

  /** The host's own log says the stub agent has been started `count` times. */
  const startedTimes = (count: number) => browser.waitUntil(async () => (await agentStarts(endpoint)).length === count, {timeout: 30_000, timeoutMsg: `The host did not record ${count} agent start(s)`});

  /** The new tmux window is the session's current one, so the terminal shows what the stub printed in its folder. */
  async function expectStubInTerminal(folder: string) {
    await SideMenu.openByEdgeSwipe();
    await SideMenu.chooseTerminalView();
    await Terminal.in(() => expect(Terminal.screen(session)).toHaveText(expect.stringContaining(`AGENT_STUB ${basename(folder)}`)));
  }

  async function expectReportedAgent(text: string) {
    await AgentView.in(() => browser.waitUntil(async () => {
      const content = await AgentView.root.getText();
      return content.includes('Codex') && content.includes(text);
    }, {timeout: 30_000, timeoutMsg: 'The launched Codex report did not appear in the Agent view'}));
  }

  async function expectReportedPane(folder: string, count: number) {
    const reports = await agentReports(endpoint), windows = await tmuxWindows(endpoint);
    expect(reports).toHaveLength(count);
    expect(windows).toContainEqual(expect.objectContaining({path: folder, paneId: reports[count - 1].paneId}));
  }

  it('creates a new folder on the host, reviews the plan and starts the stub agent in a new tmux window there, with the prompt as its argument', async () => {
    const folder = join(hostLaunchDirectory(endpoint), `agent-${runNonce()}`);
    await AgentLaunch.open();
    await AgentLaunch.chooseAgent('codex');
    await AgentLaunch.chooseLocation('A new folder');
    // The folder browser lists what the host's SFTP server shows for the typed parent.
    await AgentLaunch.typeFolder(hostLaunchDirectory(endpoint));
    await AgentLaunch.browseFolders();
    await AgentLaunch.in(() => expect(AgentLaunch.browsed('repo')).toBeDisplayed());
    await AgentLaunch.typeFolder(folder);
    await AgentLaunch.typePrompt(prompt('folder'));
    await AgentLaunch.reviewPlan();
    await AgentLaunch.in(async () => {
      await expect(AgentLaunch.plan).toHaveText(expect.stringContaining(`'mkdir' '-p' '--' '${folder}'`));
      await expect(AgentLaunch.plan).toHaveText(expect.stringContaining("'new-window'"));
    });
    // Nothing has run on the host before the plan is confirmed.
    expect(await isDirectory(folder)).toBe(false);
    expect(await agentStarts(endpoint)).toEqual([]);

    await AgentLaunch.confirmPlan();
    await AgentLaunch.in(() => expect(AgentLaunch.root).not.toBeDisplayed());
    await startedTimes(1);
    expect(await agentStarts(endpoint)).toEqual([{argc: 1, cwd: folder, arg1: prompt('folder')}]);
    expect(await isDirectory(folder)).toBe(true);
    expect(await tmuxWindows(endpoint)).toContainEqual(expect.objectContaining({path: folder}));
    await expectReportedAgent(prompt('folder'));
    await expectReportedPane(folder, 1);
    await expectStubInTerminal(folder);
  });

  it('creates a new Git worktree of the host repository and starts the stub agent in a new tmux window in it', async () => {
    const branch = `e2e-${runNonce()}`;
    const repository = hostRepository(endpoint);
    const worktree = join(userInfo().homedir, 'dev', '.worktrees', branch);
    const ownedWorktree = join(endpoint.directory, 'dev', '.worktrees', branch);
    await AgentLaunch.open();
    await AgentLaunch.chooseAgent('codex');
    await AgentLaunch.chooseLocation('A new Git worktree');
    await AgentLaunch.typeRepository(hostLaunchDirectory(endpoint));
    await AgentLaunch.browseFolders();
    await AgentLaunch.openBrowsed('repo');
    await AgentLaunch.in(() => expect(AgentLaunch.repositoryFolder).toHaveValue(repository));
    await AgentLaunch.readTheRepository();
    await AgentLaunch.typeBranch(branch);
    await AgentLaunch.typeWorktreePath(worktree);
    await AgentLaunch.typePrompt(prompt('tree'));
    await AgentLaunch.reviewPlan();
    await AgentLaunch.in(() => expect(AgentLaunch.plan).toHaveText(expect.stringContaining(`'worktree' 'add' '-b' '${branch}' '--' '${worktree}'`)));
    expect(await hostWorktrees(endpoint)).toEqual([repository]);
    expect(await isDirectory(ownedWorktree)).toBe(false);

    await AgentLaunch.confirmPlan();
    await AgentLaunch.in(() => expect(AgentLaunch.root).not.toBeDisplayed());
    await startedTimes(2);
    expect((await agentStarts(endpoint)).at(-1)).toEqual({argc: 1, cwd: worktree, arg1: prompt('tree')});
    expect(await isDirectory(ownedWorktree)).toBe(true);
    expect(await hostWorktrees(endpoint)).toEqual([repository, worktree]);
    expect(await tmuxWindows(endpoint)).toContainEqual(expect.objectContaining({path: worktree}));
    await expectReportedAgent(prompt('tree'));
    await expectReportedPane(worktree, 2);
    await expectStubInTerminal(worktree);
  });
});
