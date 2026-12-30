import {expect} from 'vitest';
import {execFile} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import type {NativeGui} from './fixture';
import {typeText,workspaceAction} from './sshUi';

/** A repository under the private HOME whose committed `notes.txt` has one unstaged edit. */
export async function modifiedRepository(gui:NativeGui) {
  const home=join(gui.directory,'home'),repository=join(home,'local project');await mkdir(repository,{recursive:true});
  const git=(...args:string[])=>promisify(execFile)('/usr/bin/git',['-C',repository,'-c','user.name=Local GUI','-c','user.email=local@example.invalid',...args],{env:{PATH:'/usr/bin:/bin',HOME:home}});
  await git('init','-q');
  await writeFile(join(repository,'notes.txt'),'before local edit\n');
  await git('add','--','notes.txt');await git('commit','-qm','initial');
  await writeFile(join(repository,'notes.txt'),'after local edit\n');
  return repository;
}

/** Reads the edited file in Files and its change in Diff from the active local terminal, then leaves Diff open. */
export async function reviewLocalFilesAndDiff(gui:NativeGui,repository:string) {
  const browser=gui.browser!;
  gui.stage='local Files';
  await workspaceAction(gui,'Files');
  const directory=await browser.$('#remote-path');await directory.waitForDisplayed();
  await directory.clearValue();await directory.click();await typeText(browser,`${repository}\n`);
  const file=await browser.$('button*=notes.txt');await file.waitForDisplayed({timeout:20_000});await file.click();
  await browser.waitUntil(async()=>(await (await browser.$('[aria-label="Remote files"]')).getText()).includes('after local edit'),{timeout:20_000,timeoutMsg:'Local file content was not shown'});

  gui.stage='local repository diff';
  await (await browser.$('button[aria-label="Return to terminal"]')).click();
  await workspaceAction(gui,'Diff');
  const review=await browser.$('[aria-label="Repository review"]');await review.waitForDisplayed();
  const input=await review.$('input[required]');await input.clearValue();await input.click();await typeText(browser,`${repository}\n`);
  const unstaged=await review.$('button=Unstaged diff');await unstaged.waitForDisplayed({timeout:20_000});await unstaged.click();
  const diff=await review.$('table[aria-label="Side by side diff"]');await diff.waitForDisplayed({timeout:20_000});
  expect(await diff.getText()).toContain('after local edit');
  expect(await diff.getText()).toContain('before local edit');
}
