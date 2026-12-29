import {$,browser,expect} from '@wdio/globals';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {connectOwnedHost} from '../../../pageobjects/connect-owned-host';
import AgentLaunch from '../../../pageobjects/components/agent-launch.component';
import AgentView from '../../../pageobjects/components/agent-view.component';
import SideMenu from '../../../pageobjects/components/side-menu.component';
import {resetApp} from '../../../support/app';
import {ownedCodexReply,promptReceipt} from '../../../support/freshCodex';
import {freshCodexFolder,freshCodexSession} from '../../../support/freshCodexHost';
import {hostKinds,readEndpoint,runNonce} from '../../../support/hosts';

const regression=hostKinds().includes('herdr-fresh-codex')?describe:describe.skip;

regression('Fresh managed Codex on Android',()=>{
  after(resetApp);

  it('keeps native draft focus before the first report and promotes one exact send in place',async()=>{
    const endpoint=await readEndpoint('herdr-fresh-codex');
    const file=(name:string)=>join(endpoint.directory,name);
    const read=async(name:string)=>readFile(file(name),'utf8').catch(error=>{
      if(error.code==='ENOENT')return '';
      throw error;
    });
    const draft='Owned editable draft '+runNonce();
    const suffix=' with native edits';
    await connectOwnedHost({kind:'herdr-fresh-codex',label:'fresh-managed',managedHerdrSession:freshCodexSession});
    await SideMenu.openByEdgeSwipe();
    await SideMenu.chooseAgentView();
    await AgentView.in(async()=>{await AgentView.root.waitForDisplayed({timeout:30_000});});
    await AgentLaunch.open();
    await AgentLaunch.chooseAgent('codex');
    await AgentLaunch.chooseLocation('An existing folder');
    await AgentLaunch.typeFolder(file(freshCodexFolder));
    await AgentLaunch.reviewPlan();
    await AgentLaunch.confirmPlan();

    await AgentView.in(async()=>{
      const trust=AgentView.root.$('button[aria-label="Trust and continue"]');
      await trust.waitForClickable({timeout:35_000});
      await expect(AgentView.root.$('button=Show terminal')).not.toExist();
      expect(await read('first-hook.json')).toBe('');
      await trust.click();
      const confirm=$('section[aria-label="Confirm a choice with consequences"]').$('button=Yes, choose it');
      await confirm.waitForClickable({timeout:10_000});
      await confirm.click();
      await trust.waitForDisplayed({reverse:true,timeout:30_000});
    });

    await AgentView.write(draft);
    await AgentView.in(async()=>{
      const composer=await AgentView.draft;
      const start=Date.now();
      // Observe two production refresh intervals with the actual keyboard focus and caret held.
      await browser.waitUntil(async()=>{
        const state=await browser.execute(element=>{
          const field=element as HTMLTextAreaElement;
          return {focused:document.activeElement===field,value:field.value,caret:field.selectionEnd};
        },composer);
        expect(state).toEqual({focused:true,value:draft,caret:draft.length});
        return Date.now()-start>=6500;
      },{timeout:9000,interval:250});
      await composer.addValue(suffix);
      await expect(composer).toHaveValue(draft+suffix);
      await expect(AgentView.send).toBeEnabled({wait:25_000});
      expect(await read('first-hook.json')).toBe('');
      expect(await read('provider.jsonl')).toBe('');
      await AgentView.submit();
      await browser.waitUntil(async()=>!!await read('first-hook.json'),{timeout:25_000});
      const submitted=JSON.parse(await read('first-hook.json')) as {pane:string;bytes:number;sha256:string};
      expect(submitted).toEqual({pane:expect.stringMatching(/^w\d+:p\d+$/),...promptReceipt(draft+suffix)});
      expect(await read('first-report.json')).toBe('');
      await expect(AgentView.root).toBeDisplayed();
      await expect(AgentView.root.$('button=Show terminal')).not.toExist();
      await writeFile(file('allow-first-report'),'',{flag:'wx',mode:0o600});
      await browser.waitUntil(async()=>!!await read('first-report.json'),{timeout:15_000});
      expect(JSON.parse(await read('first-report.json'))).toEqual({pane:submitted.pane,reported:true,correlated:true});
      await expect(AgentView.root).toHaveText(expect.stringContaining(draft+suffix),{wait:30_000});
      await expect(AgentView.root).toHaveText(expect.stringContaining(ownedCodexReply),{wait:30_000});
      try {
        await browser.waitUntil(async()=>await AgentView.draft.getValue()==='',{timeout:15_000});
      } catch {
        const text=await AgentView.root.getText();
        const awaiting=text.includes('The transfer reached the agent input');
        const unknown=text.includes('Delivery is not confirmed')||text.includes('Delivery could not be confirmed');
        throw new Error(`First prompt draft did not clear (awaiting=${awaiting}, unknown=${unknown}, sendEnabled=${await AgentView.send.isEnabled()})`);
      }
      expect(await AgentView.draft.elementId).toBe(composer.elementId);
      await expect(AgentView.root.$('button=Show terminal')).not.toExist();
      const second='A second native draft that stays unsent';
      await AgentView.write(second);
      await expect(AgentView.draft).toHaveValue(second);
      await expect(AgentView.send).toBeEnabled({wait:15_000});
      expect((await read('provider.jsonl')).trimEnd().split('\n').map(line=>JSON.parse(line))).toEqual([promptReceipt(draft+suffix)]);
    });
  });
});
