import {screen,within} from '@testing-library/react';
import type {UserEvent} from '@testing-library/user-event';
import {expect} from 'vitest';
import {pathBasename} from '../relativeTime';

/** Fills New agent of an open Agent view with Codex in `folder`, reviews it, and confirms; `before` runs once the review is shown. Returns the request the app sends. */
export async function launchCodexInFolder(user:UserEvent,parent:HTMLElement,folder:string,before:()=>void,draft?:string) {
  await user.click((await within(parent).findAllByRole('button',{name:'New agent'}))[0]);
  const dialog=await screen.findByRole('dialog',{name:'New agent'});
  await user.selectOptions(await within(dialog).findByRole('combobox',{name:'Agent'}),'codex');
  await user.type(within(dialog).getByRole('textbox',{name:'Host folder'}),folder);
  if(draft)await user.type(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),draft);
  await user.click(within(dialog).getByRole('button',{name:'Review commands'}));
  before();
  await user.click(await within(dialog).findByRole('button',{name:'Create and start agent'}));
  return {target:{type:'directory',label:pathBasename(folder),directory:folder},agent:{kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/)},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/)};
}
