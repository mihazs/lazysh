import {expect,test,type Page} from '@playwright/test';
import {connectAttachmentTerminal} from './fixtures/attachmentTerminal';

async function connect(page:Page,options:{uploadedPath?:string;local?:'supported'|'unsupported'}={}) {
  await connectAttachmentTerminal(page,{nonce:'c'.repeat(64),...options,ready:'\x1b[?2004lcomposer-ready'});
  await expect(page.locator('.xterm-screen')).toContainText('composer-ready');
}
const steps=()=>window.attachmentTerminal.writes.map(write=>write.steps??[write.data]);

const editor=(page:Page)=>page.getByRole('textbox',{name:'Compose text',exact:true});

async function uploadFromComposer(page:Page,file:{name:string;mimeType:string;buffer:Buffer}) {
  await page.locator('.terminal-composer-sheet').getByRole('button',{name:'Attach',exact:true}).click();
  await page.getByLabel('Choose attachment',{exact:true}).setInputFiles(file);
  await page.getByRole('button',{name:'Upload attachment',exact:true}).click();
  // A composer-originated upload offers the draft, not a direct terminal paste.
  await expect(page.getByRole('button',{name:'Paste uploaded path',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Add to the terminal draft',exact:true}).click();
}
async function attachFromComposer(page:Page,file:{name:string;mimeType:string;buffer:Buffer}) {
  await uploadFromComposer(page,file);
  await expect(editor(page)).toBeVisible();
}
// One decodable pixel, so the chip preview shows the uploaded image itself.
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const png=(name:string)=>({name,mimeType:'image/png',buffer:Buffer.from(pixel,'base64')});

test('attached images become numbered inline chips that delete atomically and expand to the uploaded paths on send',async({page},testInfo)=>{
  await connect(page);
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await editor(page).fill('compare');
  await attachFromComposer(page,png('before.png'));
  await expect(page.getByRole('status').filter({hasText:'Image #1 added to the draft'})).toHaveCount(1);
  await attachFromComposer(page,png('after.png'));
  await attachFromComposer(page,{name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('notes')});
  await expect(editor(page)).toHaveValue('compare [Image #1] [Image #2] [File #3] ');
  await expect(editor(page)).toBeFocused();
  const chips=page.getByRole('list',{name:'Draft attachments',exact:true});
  await expect(chips.getByRole('button')).toHaveText(['[Image #1]','','[Image #2]','','[File #3]','']);
  for(const label of ['Image #1: before.png. Show preview','Image #2: after.png. Show preview','File #3: notes.txt. Show preview'])
    await expect(chips.getByRole('button',{name:label,exact:true})).toBeVisible();
  // Each token is highlighted in place, under its own text in the editor.
  const marks=page.locator('.terminal-composer-mirror mark');
  await expect(marks).toHaveText(['[Image #1]','[Image #2]','[File #3]']);
  const box=await editor(page).boundingBox(),mark=await marks.first().boundingBox();
  expect(mark!.x).toBeGreaterThan(box!.x);expect(mark!.y).toBeGreaterThan(box!.y);expect(mark!.x+mark!.width).toBeLessThan(box!.x+box!.width);
  // A tap on a chip previews the image with the path the upload returned.
  await chips.getByRole('button',{name:'Image #2: after.png. Show preview',exact:true}).click();
  const preview=page.getByRole('figure',{name:'Preview of Image #2',exact:true});
  await expect(preview).toContainText("'/tmp/lazysh/after.png'");
  // The figure carries the label, so the image itself is not announced a second time.
  await expect(preview.locator('img')).toHaveJSProperty('naturalWidth',1);
  await expect(preview.getByRole('img')).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath('composer-attachment-tokens.png'),animations:'disabled'});
  // Backspace right after a token removes the whole token and its attachment.
  await editor(page).evaluate((element:HTMLTextAreaElement)=>{const end=element.value.indexOf('[File #3]')+'[File #3]'.length;element.focus();element.setSelectionRange(end,end);});
  await editor(page).press('Backspace');
  await expect(editor(page)).toHaveValue('compare [Image #1] [Image #2]  ');
  await expect(chips.getByRole('button',{name:'Remove File #3',exact:true})).toHaveCount(0);
  await expect(page.getByRole('status').filter({hasText:'File #3 removed from the draft'})).toHaveCount(1);
  expect(await page.evaluate(steps)).toEqual([]);
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>page.evaluate(steps)).toEqual([["compare '/tmp/lazysh/before.png' '/tmp/lazysh/after.png'  ",'\r']]);
  // Each upload asked the host for its default private /tmp copy, sending only the file name.
  expect(await page.evaluate(()=>window.attachmentTerminal.uploads)).toEqual(['before.png','after.png','notes.txt'].map(path=>({sessionId:'ssh:attachment-terminal',path,temporary:true})));
  // The next draft numbers its attachments from one again.
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await attachFromComposer(page,png('again.png'));
  await expect(editor(page)).toHaveValue('[Image #1] ');
});

test('the supported local composer stages a file and sends only on explicit Send',async({page})=>{
  await connect(page,{local:'supported',uploadedPath:'/tmp/lazysh/local notes.txt'});
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await editor(page).fill('cat');
  await attachFromComposer(page,{name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('local notes')});

  await expect(editor(page)).toHaveValue('cat [File #1] ');
  expect(await page.evaluate(()=>window.attachmentTerminal.uploads)).toEqual([{sessionId:'local:attachment-terminal',path:'notes.txt',temporary:true}]);
  expect(await page.evaluate(steps)).toEqual([]);
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.attachmentTerminal.writes.map(({sessionId,steps})=>({sessionId,steps})))).toEqual([
    {sessionId:'local:attachment-terminal',steps:["cat '/tmp/lazysh/local notes.txt' ",'\r']},
  ]);
});

test('the local composer omits Attach when its target cannot upload',async({page})=>{
  await connect(page,{local:'unsupported'});
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await expect(editor(page)).toBeVisible();
  await expect(page.locator('.terminal-composer-sheet').getByRole('button',{name:'Attach',exact:true})).toHaveCount(0);
});

test('the chip remove control releases its attachment',async({page})=>{
  await connect(page);
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await attachFromComposer(page,png('shot.png'));
  await page.getByRole('button',{name:'Remove Image #1',exact:true}).click();
  await expect(editor(page)).toHaveValue('');
  await expect(page.getByRole('list',{name:'Draft attachments',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Send',exact:true})).toBeDisabled();
});

test('token text the user typed is never captured, and retyped token text restores its attachment',async({page})=>{
  await connect(page);
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await editor(page).fill('[Image #1] is my label');
  await attachFromComposer(page,png('shot.png'));
  await expect(editor(page)).toHaveValue('[Image #1] is my label [Image #2] ');
  await expect(page.locator('.terminal-composer-mirror mark')).toHaveText(['[Image #2]']);
  // Deleting the token releases it; typing its text again within the draft brings it back.
  await editor(page).press('Backspace');
  await editor(page).press('Backspace');
  await expect(editor(page)).toHaveValue('[Image #1] is my label ');
  await expect(page.getByRole('list',{name:'Draft attachments',exact:true})).toHaveCount(0);
  await editor(page).pressSequentially('[Image #2]');
  await expect(page.getByRole('button',{name:'Image #2: shot.png. Show preview',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect.poll(()=>page.evaluate(steps)).toEqual([["[Image #1] is my label '/tmp/lazysh/shot.png'",'\r']]);
});

test('a forged upload path is refused before it reaches the draft',async({page})=>{
  await connect(page,{uploadedPath:'/host/unsafe\x9b201~path'});
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await editor(page).fill('keep');
  await uploadFromComposer(page,png('forged.png'));
  await expect(page.getByRole('alert')).toHaveText('The upload did not return a valid single-line absolute path for terminal paste.');
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await expect(editor(page)).toHaveValue('keep');
  await expect(page.getByRole('list',{name:'Draft attachments',exact:true})).toHaveCount(0);
  expect(await page.evaluate(steps)).toEqual([]);
});

test('SSH composer actions fit a 320-pixel keyboard viewport and Send submits once',async({page},testInfo)=>{
  test.skip(testInfo.project.name!=='phone','Compact Android viewport');
  await page.setViewportSize({width:320,height:640});
  await connect(page);
  await page.getByRole('button',{name:'Compose',exact:true}).click();
  await editor(page).fill('owned compact draft');
  await page.setViewportSize({width:320,height:357});
  const actions=page.locator('.terminal-compose-actions');
  await expect(actions.getByRole('button')).toHaveCount(5);
  for(const button of await actions.getByRole('button').all()) {
    const box=(await button.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(320);
    expect(box.y+box.height).toBeLessThanOrEqual(357);
  }
  await actions.getByRole('button',{name:'Send',exact:true}).tap();
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(()=>page.evaluate(steps)).toEqual([['owned compact draft','\r']]);
});
