import {$} from '@wdio/globals';
import Page from '../page';
import AgentView from './agent-view.component';

export type LaunchLocation = 'An existing folder' | 'A new folder' | 'A new Git worktree';

/** The New agent flow from the Agent view options through review and confirmation. */
class AgentLaunchComponent extends Page {
  readonly context = 'WEBVIEW' as const;
  get root() { return $('[role="dialog"][aria-label="New agent"]'); }
  get options() { return AgentView.root.$('button[aria-label="Agent view options"]'); }
  get openButton() { return AgentView.root.$('[role="group"][aria-label="Agent view options"]').$('button=New agent'); }
  get agent() { return $('label=Agent').$('select'); }
  location(name: LaunchLocation) { return $(`aria/${name}`); }
  /** The folder field is named "Host folder", or "A folder inside the Git repository" for a worktree. */
  get folder() { return $('aria/Host folder'); }
  get repositoryFolder() { return $('aria/A folder inside the Git repository'); }
  get prompt() { return $('aria/Initial prompt (optional)'); }
  get browse() { return $('button=Browse host folders'); }
  /** A folder listed by the host's directory browser; its name is its accessible name. */
  browsed(name: string) { return $(`aria/${name}`); }
  get readRepository() { return $('aria/Read the repository'); }
  get branch() { return $('aria/New branch'); }
  get worktreePath() { return $('aria/Worktree path'); }
  get review() { return $('aria/Review commands'); }
  get plan() { return this.root.$('.herdr-create-review'); }
  get confirm() { return $('aria/Create and start agent'); }

  async open() {
    await this.tap(() => this.options);
    await this.tap(() => this.openButton);
  }
  /** The agents the host has are offered once its `command -v` probe answers. */
  async chooseAgent(kind: string) {
    await this.in(async () => { await this.agent.waitForDisplayed({timeoutMsg: 'The launcher did not list the host agents'}); await this.agent.selectByAttribute('value', kind); });
  }
  async chooseLocation(name: LaunchLocation) { await this.tap(() => this.location(name)); }
  async typeFolder(path: string) { await this.enter(() => this.folder, path); }
  async typeRepository(path: string) { await this.enter(() => this.repositoryFolder, path); }
  async typePrompt(text: string) { await this.enter(() => this.prompt, text); }
  async typeBranch(name: string) { await this.enter(() => this.branch, name); }
  async typeWorktreePath(path: string) { await this.enter(() => this.worktreePath, path); }
  async browseFolders() { await this.closeKeyboard(); await this.tap(() => this.browse); }
  async openBrowsed(name: string) { await this.tap(() => this.browsed(name)); }
  async readTheRepository() { await this.closeKeyboard(); await this.tap(() => this.readRepository); }
  async reviewPlan() { await this.closeKeyboard(); await this.tap(() => this.review); }
  async confirmPlan() { await this.tap(() => this.confirm); }
}
export default new AgentLaunchComponent();
