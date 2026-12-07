import {expect,test,type Locator,type Page} from '@playwright/test';
import {openAgentWork} from './fixtures/agentWorkPage';
import {openAgentView} from './fixtures/agentViewHost';

const output=Array.from({length:40},(_,index)=>`error[E${1000+index}]: something long happened in a file with a rather long path name to force wrapping on a phone`).join('\n');
const messages=[
  {id:'p',role:'user',blocks:[{type:'text',text:'Fix the build'}]},
  {id:'a1',role:'assistant',blocks:[{type:'tool_use',id:'t1',name:'Bash',text:JSON.stringify({command:'cargo build --workspace --all-targets'})}]},
  {id:'r1',role:'user',blocks:[{type:'tool_result',id:'t1',text:`Exit code 101\n${output}`,isError:true}]},
  {id:'a2',role:'assistant',blocks:[{type:'tool_use',id:'t2',name:'Edit',text:JSON.stringify({file_path:'src/lib.rs',old_string:'fn a() {\n    old();\n}',new_string:'fn a() {\n    new_one();\n    new_two();\n}'})}]},
  {id:'r2',role:'user',blocks:[{type:'tool_result',id:'t2',text:'The file src/lib.rs has been updated.'}]},
  {id:'a3',role:'assistant',blocks:[{type:'text',text:'Fixed the build.'}]},
];

test('a call and its result are one card: failing command with its output tail, and an edit as a diff, inside the viewport',async({page})=>{
  await openAgentWork(page,messages);
  await page.locator('.agent-turn-activity > summary').click();
  const cards=page.locator('.agent-tool');
  await expect(cards).toHaveCount(2);
  const [command,edit]=[cards.nth(0),cards.nth(1)];
  await expect(command).toHaveAttribute('data-status','error');
  await expect(command.locator('summary')).toContainText('cargo build --workspace --all-targets');
  await expect(command.locator('summary')).toContainText('exit code 101');
  await command.locator('summary').click();
  const tail=command.getByLabel('Output');
  await expect(tail).toContainText('E1039');
  await expect(tail).not.toContainText('E1000');
  await command.getByRole('button',{name:'Show 20 earlier lines'}).click();
  await expect(command.getByLabel('Output')).toContainText('E1000');

  await expect(edit).toHaveAttribute('data-kind','diff');
  await expect(edit.locator('summary')).toContainText('src/lib.rs');
  await expect(edit.locator('.agent-diff-counts').first()).toHaveAttribute('aria-label','2 lines added, 1 removed');
  await edit.locator('summary').click();
  await expect(edit.locator('.agent-diff-lines [data-kind="-"]')).toHaveText('-    old();');
  await expect(edit.locator('.agent-diff-lines [data-kind="+"]')).toHaveText(['+    new_one();','+    new_two();']);

  const viewport=page.viewportSize()!;
  for(const card of [command,edit]) {
    const box=(await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(viewport.width);
  }
  // The raw JSON block of the call is gone, and so is the separate result block.
  await expect(page.getByText('Recorded tool error')).toHaveCount(0);
  await expect(page.getByText('The file src/lib.rs has been updated.')).toHaveCount(0);
});

test('a unified diff from a patch tool is one card per file with its operation, inside the viewport',async({page})=>{
  const diff=['--- a/src/a.rs','+++ b/src/a.rs','@@ -1,2 +1,2 @@',' fn a() {','-    old();','+    new();','--- /dev/null','+++ b/src/b.rs','@@ -0,0 +1 @@','+fn b() {}'].join('\n');
  await openAgentWork(page,[
    {id:'p',role:'user',blocks:[{type:'text',text:'Apply the patch'}]},
    {id:'a1',role:'assistant',blocks:[{type:'tool_use',id:'t1',name:'patch',text:JSON.stringify({patchText:diff})}]},
    {id:'r1',role:'user',blocks:[{type:'tool_result',id:'t1',text:'Patch applied.'}]},
    {id:'a2',role:'assistant',blocks:[{type:'text',text:'Applied.'}]},
  ]);
  await page.locator('.agent-turn-activity > summary').click();
  const card=page.locator('.agent-tool');
  await expect(card).toHaveAttribute('data-kind','diff');
  await card.locator('summary').click();
  await expect(card.locator('.agent-diff-file')).toHaveCount(2);
  await expect(card.locator('h5[data-op="create"]')).toContainText('src/b.rs');
  await expect(card.locator('.agent-diff-lines [data-kind="-"]')).toHaveText('-    old();');
  const box=(await card.boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

async function openEditedFileCard(page:Page){
  const agent=await openAgentView(page,{messages:[
    {id:'p',role:'user',blocks:[{type:'text',text:'Change app.ts'}]},
    {id:'a1',role:'assistant',blocks:[{type:'tool_use',id:'t1',name:'Edit',text:JSON.stringify({file_path:'/work/src/app.ts',old_string:'a',new_string:'b'})}]},
    {id:'r1',role:'user',blocks:[{type:'tool_result',id:'t1',text:'The file has been updated.'}]},
    {id:'a2',role:'assistant',blocks:[{type:'text',text:'Changed app.ts.'}]},
  ],state:'done'});
  await agent.locator('.agent-turn-activity > summary').click();
  await agent.locator('.agent-tool > summary').click();
  return agent;
}
async function expectWithinViewport(page:Page,region:Locator){
  const box=(await region.boundingBox())!;
  expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test('tapping a changed file on its card opens that file in the Files view',async({page})=>{
  const agent=await openEditedFileCard(page);
  await agent.getByRole('button',{name:'Open /work/src/app.ts in Files'}).click();
  const files=page.getByRole('region',{name:'Remote files',exact:true});
  await expect(files).toBeVisible();
  await expect(files.getByRole('textbox',{name:'Remote directory',exact:true})).toHaveValue('/work/src');
  await expect(files).toContainText('text of /work/src/app.ts');
  await expectWithinViewport(page,files);
});

test('tapping a changed file on its card opens its change in the Diff view',async({page})=>{
  const agent=await openEditedFileCard(page);
  await agent.getByRole('button',{name:'Open /work/src/app.ts in Diff'}).click();
  const diff=page.getByRole('region',{name:'Repository review',exact:true});
  await expect(diff.getByRole('table',{name:'Side by side diff'})).toContainText('b');
  await expectWithinViewport(page,diff);
});
