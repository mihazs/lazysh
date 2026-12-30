// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,screen,waitFor} from '@testing-library/react';
import {mountPicker} from './test/mountPicker';
import {dialogScreen} from './test/agentDialogScreens';
import {publishComposerControl} from './agentDialogAnswer';
import {readClaudeRestore,readClaudeSummary} from './claudeRewindRestore';
import {withoutSeen} from './test/agentDialogScreens';
import type {DialogAnswer,TerminalControl} from './ChatTerminalInput';

const capture=(name:string)=>dialogScreen('claude-2.1.326-rewind-restore-'+name);
const full=capture('code'),clipped=capture('code-clipped'),cancel=capture('cancel'),narrow=capture('narrow');
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const ready=(name:string)=>waitFor(()=>expect(button(name).disabled).toBe(false));
afterEach(()=>{act(()=>publishComposerControl('s',undefined));cleanup();});
function mount(rows:string[],allowed=true) {
  const mounted=mountPicker(rows,{agent:'Claude Code'}),sent:DialogAnswer[]=[];
  const answer=vi.fn(async(input:DialogAnswer)=>{
    sent.push(input);
    if(input.kind==='claude_rewind'&&['restore_both','restore_conversation','restore_code'].includes(input.key))mounted.screenOf.set(dialogScreen('claude-input-empty').map(row=>row.trim()==='❯'?'❯ owned write marker':row));
    if(input.kind==='claude_rewind'&&input.key==='cancel_restore')mounted.screenOf.set(dialogScreen('claude-2.1.326-rewind-narrow'));
    return true;
  });
  const control:TerminalControl={ready:true,busy:false,failed:false,claudeRewind:allowed,draftEmpty:true,send:vi.fn(),stop:vi.fn(),retry:vi.fn(),answer,cycleMode:vi.fn(async()=>undefined)};
  act(()=>publishComposerControl('s',control));return {...mounted,sent,control};
}
it('reads only the captured visible Claude restore semantics',()=>{
  expect(readClaudeRestore(full)).toMatchObject({kind:'restore',selected:0,code:true,fullWarning:true,prompt:'owned write marker'});
  expect(readClaudeRestore(clipped)).toMatchObject({code:true,fullWarning:false});
  expect(readClaudeRestore(cancel)).toMatchObject({selected:4,options:[{number:2},{number:3},{number:4},{number:5},{number:6,choice:'cancel'}]});
  expect(readClaudeRestore(narrow)).toMatchObject({code:false,selected:0,prompt:'plain owned marker'});
  for(const rows of [full.map(row=>row.replace('Restore code and conversation','Restore code')),full.map(row=>row.replace('owned write marker','owned write marker…')),full.map(row=>row.replace('The code will be restored -1 in owned-note.txt.','The code will be unchanged.'))])expect(readClaudeRestore(rows)).toBeUndefined();
});
it('reads the 2.1.354 chooser with its own footer inside the guarded block, at both widths',()=>{
  for(const [name,selected] of [['both',0],['conversation',1],['code',2],['from',3],['cancel',5],['narrow',1],['narrow-code',2]] as const){
    const rows=dialogScreen('claude-2.1.354-rewind-restore-'+name);
    const found=readClaudeRestore(rows);
    expect(found,name).toMatchObject({kind:'restore',selected,code:true,fullWarning:true,prompt:'owned write marker'});
    expect(found?.rows.at(-1),name).toBe('  enter to confirm · esc to go back');
  }
  expect(readClaudeRestore(dialogScreen('claude-2.1.354-rewind-restore-clipped'))).toBeUndefined();
  const other=dialogScreen('claude-2.1.354-rewind-restore-both').map(row=>row.replace('enter to confirm','enter to submit'));
  expect(readClaudeRestore(other)).toBeUndefined();
});
it('a default highlighted code restore requires a separate explicit native confirmation',async()=>{
  const {sent}=mount(full);
  await ready('Restore code and conversation');
  expect(screen.queryByRole('button',{name:'Confirm restore code and conversation'})).toBeNull();
  fireEvent.click(button('Restore code and conversation'));
  await ready('Confirm restore code and conversation');
  expect(screen.getByText(/Restored files go back whole/)).toBeTruthy();expect(screen.getByText(/Confirm only if you intend/)).toBeTruthy();
  expect(sent).toEqual([]);
  fireEvent.click(button('Confirm restore code and conversation'));
  await waitFor(()=>expect(sent).toEqual([{kind:'claude_rewind',key:'restore_both',seen:expect.arrayContaining(['   ❯ 1. Restore code and conversation'])}]));
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});
it('a changed restore screen invalidates confirmation and does not press Enter',async()=>{
  const {sent,screenOf}=mount(full);
  await ready('Restore code and conversation');fireEvent.click(button('Restore code and conversation'));
  await ready('Confirm restore code and conversation');
  act(()=>screenOf.set(clipped));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Confirm restore code and conversation'})).toBeNull());
  await ready('Restore code and conversation');fireEvent.click(button('Restore code and conversation'));
  await waitFor(()=>expect(screen.getByText('Code restore is unavailable until the full file warning is visible.')).toBeTruthy());
  expect(sent).toEqual([]);
});
it('an edited draft during the final restore read prevents Enter',async()=>{
  const {sent,screenOf,control}=mount(full);
  await ready('Restore code and conversation');fireEvent.click(button('Restore code and conversation'));
  await ready('Confirm restore code and conversation');
  let finishRead!:()=>void;
  const finalRead=new Promise<void>(resolve=>{finishRead=resolve;});
  const readAgain=vi.fn<()=>Promise<void>>().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockReturnValueOnce(finalRead);
  screenOf.terminal.readAgain=readAgain;
  fireEvent.click(button('Confirm restore code and conversation'));
  await waitFor(()=>expect(readAgain).toHaveBeenCalledTimes(3));
  await act(async()=>{publishComposerControl('s',{...control,draftEmpty:false});});
  await act(async()=>{finishRead();});
  expect(sent).toEqual([]);
});
it('unverified backends cannot answer even a recognized restore frame',async()=>{
  const {sent}=mount(full,false);
  expect(button('Restore code and conversation').disabled).toBe(true);
  fireEvent.click(button('Restore code and conversation'));
  expect(sent).toEqual([]);expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});
it('Never mind is available only after it is really shown, and returns to the native picker',async()=>{
  const {sent}=mount(cancel);
  await ready('Never mind');fireEvent.click(button('Never mind'));
  await ready('Return to rewind options');fireEvent.click(button('Return to rewind options'));
  await waitFor(()=>expect(sent).toEqual([{kind:'claude_rewind',key:'cancel_restore',seen:expect.arrayContaining(['   ❯ 6. Never mind'])}]));
  await ready('first owned marker');
});

const summary=(name:string)=>dialogScreen('claude-2.1.354-rewind-summary-'+name);
const keys=(sent:DialogAnswer[])=>sent.map(withoutSeen);
const kind={kind:'claude_rewind'};

it('reads the recorded 2.1.354 summary rows, their context, and the pages a short pane scrolls or cuts',()=>{
  const read=(name:string)=>{const frame=readClaudeRestore(summary(name));return frame&&[frame.options[frame.selected].choice,frame.options[frame.selected].context,frame.fullWarning,frame.back];};
  expect(read('code')).toEqual(['both',undefined,true,true]);
  expect(read('from')).toEqual(['from',undefined,true,true]);
  expect(read('from-context')).toEqual(['from','keep the owned marker',true,true]);
  expect(read('up-to')).toEqual(['upTo',undefined,true,true]);
  expect(read('nocode')).toEqual(['conversation',undefined,false,true]);
  expect(read('narrow-code-clipped')).toEqual(['both',undefined,false,false]);
  expect(read('narrow-code-scrolled')).toEqual(['both',undefined,true,true]);
  expect(read('narrow-from')).toEqual(['from',undefined,true,true]);
  expect(read('narrow-from-context')).toEqual(['from','keep the owned marker',true,true]);
  expect(read('narrow-up-to')).toEqual(['upTo',undefined,true,false]);
  expect(read('narrow-from-long-context')).toEqual(['from','keep the owned marker, the parser tests and the names of every file we touched!!',false,false]);
  expect(readClaudeSummary(summary('summarizing'))).toMatchObject({kind:'summarizing',prompt:'third owned marker'});
  expect(readClaudeSummary(summary('failed'))).toMatchObject({kind:'failed',error:'API Error: 400 owned synthetic failure'});
  expect(readClaudeRestore(summary('summarizing'))??readClaudeRestore(summary('failed'))).toBeUndefined();
});
it('refuses hidden, reworded or incomplete summary pages',()=>{
  const from=summary('from');
  for(const rows of [
    from.map(row=>row.replace('❯ 4.','  4.')),
    from.map(row=>row.replace('Messages after this point will be summarized.','Earlier messages will be summarized.')),
    from.map(row=>row.replace('5. Summarize up to here','5. Summarize everything')),
    // Rows missing from the list with no scroll indicator: not a page cut by the pane.
    from.filter(row=>!row.includes('6. Never mind')&&!row.includes('⚠')&&!row.includes('not undone')&&!row.includes('enter to confirm')),
    [...from,'❯ a later prompt'],
  ])expect(readClaudeRestore(rows)).toBeUndefined();
});
it('summarizes from the highlighted row only after a separate confirmation',async()=>{
  const {sent,screenOf}=mount(summary('from'));
  await ready('Summarize from here');
  expect(screen.queryByRole('button',{name:'Confirm summarize from here'})).toBeNull();
  fireEvent.click(button('Summarize from here'));
  await ready('Confirm summarize from here');
  expect(screen.getByText('Messages after this point will be summarized.')).toBeTruthy();expect(sent).toEqual([]);
  fireEvent.click(button('Confirm summarize from here'));
  await waitFor(()=>expect(keys(sent)).toEqual([{...kind,key:'summarize'}]));
  act(()=>screenOf.set(summary('summarizing')));
  await screen.findByText('Claude is summarizing the conversation.');
  await ready('Cancel the dialog');
  expect(screen.queryByRole('button',{name:'Confirm summarize from here'})).toBeNull();
  fireEvent.click(button('Cancel the dialog'));
  await waitFor(()=>expect(keys(sent).at(-1)).toEqual({...kind,key:'dismiss'}));
});
it('types the context without Enter and summarizes only once the row reads it back',async()=>{
  const {sent,screenOf,control}=mount(summary('from'));
  vi.mocked(control.answer).mockImplementation(async input=>{sent.push(input);if(input.kind==='claude_rewind'&&input.key==='context')screenOf.set(summary('from-context'));return true;});
  await ready('Summarize from here');fireEvent.click(button('Summarize from here'));
  await ready('Confirm summarize from here');
  fireEvent.change(screen.getByRole('textbox',{name:'Context for the summary (optional)'}),{target:{value:'keep the owned marker'}});
  fireEvent.click(button('Summarize with this context'));
  await waitFor(()=>expect(keys(sent)).toEqual([{...kind,key:'context',text:'keep the owned marker'},{...kind,key:'summarize'}]));
  expect((sent[1] as Extract<DialogAnswer,{kind:'claude_rewind'}>).seen).toContain('  ❯ 4. Summarize from here: keep the owned marker');
});
it('leaves a context that reads back differently in the field, with no Enter',async()=>{
  const {sent,screenOf,control}=mount(summary('from'));
  vi.mocked(control.answer).mockImplementation(async input=>{sent.push(input);screenOf.set(summary('from-context'));return true;});
  await ready('Summarize from here');fireEvent.click(button('Summarize from here'));
  await ready('Confirm summarize from here');
  fireEvent.change(screen.getByRole('textbox',{name:'Context for the summary (optional)'}),{target:{value:'something else'}});
  fireEvent.click(button('Summarize with this context'));
  await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy(),{timeout:8000});
  expect(keys(sent)).toEqual([{...kind,key:'context',text:'something else'}]);
},10000);
it('scrolls a clipped page to the full warning before a code restore can be confirmed',async()=>{
  const {sent,screenOf,control}=mount(summary('narrow-code-clipped'));
  vi.mocked(control.answer).mockImplementation(async input=>{sent.push(input);if(input.kind==='claude_rewind'&&input.key==='page_down')screenOf.set(summary('narrow-code-scrolled'));return true;});
  await ready('Show the full warning');
  expect(screen.getByText('Code restore is unavailable until the full file warning is visible.')).toBeTruthy();
  fireEvent.click(button('Show the full warning'));
  await waitFor(()=>expect(keys(sent)).toEqual([{...kind,key:'page_down'}]));
  await ready('Restore code and conversation');
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Show the full warning'})).toBeNull());
  fireEvent.click(button('Restore code and conversation'));
  await ready('Confirm restore code and conversation');
  expect(screen.getByText(/to other files are not undone/)).toBeTruthy();
});
it('a failed summary shows its error and only cancels',async()=>{
  const {sent}=mount(summary('failed'));
  await ready('Cancel the dialog');
  expect(screen.getByText('API Error: 400 owned synthetic failure')).toBeTruthy();
  fireEvent.click(button('Cancel the dialog'));
  await waitFor(()=>expect(keys(sent)).toEqual([{...kind,key:'dismiss'}]));
});
it('keeps summaries read-only where only restore is proved',async()=>{
  const {sent,control}=mount(summary('from'));
  act(()=>publishComposerControl('s',{...control,claudeRewindRestoreOnly:true}));
  await ready('Summarize from here');
  expect(screen.queryByRole('button',{name:'Cancel'})).toBeNull();
  fireEvent.click(button('Summarize from here'));
  await ready('Summarize from here');
  expect(screen.getByText('Summary actions are not verified on this connection yet.')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(sent).toEqual([]);
});
