import {expect,test} from '@playwright/test';
import {connectLocalTerminal,installLocalTerminal} from './fixtures/localTerminal';

declare global {interface Window {nativeCodexCalls:{command:string;args:Record<string,unknown>}[]}}

test.use({userAgent:'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'});

test('Agent view reviews the local native Codex launch and keeps the conversation inside the app',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='desktop','The owned stdio launch starts on Linux desktop.');
  await installLocalTerminal(page,true);
  await page.goto('/');
  await page.evaluate(()=>{
    window.nativeCodexCalls=[];
    const invoke=window.nativeFixtureInvoke;
    let next:((event:unknown)=>void)|undefined;
    window.nativeFixtureInvoke=async(command,args)=>{
      if(!command.startsWith('codex_native_'))return invoke(command,args);
      window.nativeCodexCalls.push({command,args});
      if(command==='codex_native_open')return {id:'owned-codex'};
      if(command==='codex_native_next')return new Promise(resolve=>{next=resolve;});
      if(command==='codex_native_send'){
        next?.({type:'question',token:'owned-question',questions:[{
          id:'choice',header:'Confirm the plan',question:'Which option?',isOther:false,isSecret:false,
          options:[{label:'Keep',description:'Keep it'},{label:'Change',description:'Change it'}],
        }]});
      }
      if(command==='codex_native_answer'){
        next?.({type:'finished'});
        return true;
      }
      if(command==='codex_native_close')next?.({type:'closed'});
    };
  });
  await connectLocalTerminal(page);
  await page.getByRole('group',{name:'Session view'}).getByRole('button',{name:'Agent',exact:true}).click();
  await page.getByRole('button',{name:'Agent view options'}).click();
  await page.getByRole('button',{name:'Native Codex in Plan mode'}).click();
  const dialog=page.getByRole('dialog',{name:'Native Codex in Plan mode'});
  await expect(dialog.getByText(/read-only Codex conversation/)).toBeVisible();
  expect(await page.evaluate(()=>window.nativeCodexCalls)).toEqual([]);
  await dialog.getByRole('textbox',{name:'Local project folder'}).fill('/owned/project');
  await dialog.getByRole('button',{name:'Start Codex in Plan mode'}).click();
  await dialog.getByRole('textbox',{name:'Message'}).fill('Review my plan');
  expect(await page.evaluate(()=>window.nativeCodexCalls.slice(0,2))).toEqual([
    {command:'codex_native_open',args:{hostSession:'local:shortcut-fixture',cwd:'/owned/project'}},
    {command:'codex_native_start',args:{hostSession:'local:shortcut-fixture',id:'owned-codex'}},
  ]);
  await dialog.getByRole('button',{name:'Send to the agent'}).click();
  await dialog.getByRole('button',{name:'Keep',exact:true}).click();
  await expect(dialog.getByRole('textbox',{name:'Message'})).toBeVisible();
  await dialog.getByRole('button',{name:'Close Native Codex in Plan mode'}).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(()=>window.nativeCodexCalls.filter(call=>call.command==='codex_native_answer'))).toEqual([
    {command:'codex_native_answer',args:{hostSession:'local:shortcut-fixture',id:'owned-codex',token:'owned-question',answers:{choice:'Keep'}}},
  ]);
  expect(await page.evaluate(()=>window.simpleShortcutWrites)).toEqual([]);
});
