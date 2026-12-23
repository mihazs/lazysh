import {expect,test,type Page} from '@playwright/test';

/** One display of the app: its own page and draft module over the same IndexedDB. */
async function open(page:Page) {
  await page.goto('/');
  await page.evaluate(async()=>{
    const path='/src/agentDrafts.ts',drafts=await import(/* @vite-ignore */ path);
    await drafts.hydrateDrafts();Object.assign(window,{drafts});
  });
}
type Drafts=typeof import('../src/agentDrafts');
const save=(page:Page,key:string,text:string)=>page.evaluate(async([key,text])=>{
  const {drafts}=window as unknown as {drafts:Drafts};
  drafts.saveDraft(key,{text});await drafts.flushDrafts();
},[key,text] as const);
const adopt=(page:Page,from:string,to:string)=>page.evaluate(async([from,to])=>{
  const {drafts}=window as unknown as {drafts:Drafts};
  drafts.adoptDraft(from,to);await drafts.flushDrafts();
},[from,to] as const);
async function saved(page:Page,...keys:string[]) {
  await open(page);
  return page.evaluate(keys=>keys.map(key=>(window as unknown as {drafts:Drafts}).drafts.readDraft(key)?.text),keys);
}

test('a draft move never loses what another display saved',async({page,context})=>{
  const other=await context.newPage();
  await open(page);await save(page,'fresh','mine');
  await open(other);await save(other,'recorded','theirs');
  await adopt(page,'fresh','recorded');
  expect(await saved(page,'fresh','recorded')).toEqual(['mine','theirs']);

  await save(page,'source','old');
  await open(other);await save(other,'source','newer');
  await adopt(page,'source','empty');
  expect(await saved(page,'source','empty')).toEqual(['newer',undefined]);

  await save(page,'alone','moves');
  await adopt(page,'alone','destination');
  expect(await saved(page,'alone','destination')).toEqual([undefined,'moves']);
});
