// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,beforeEach,expect,it} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {clearDraft,draftKey,flushDrafts,readDraft,saveDraft} from './agentDrafts';
import {useSharedTerminalDraft} from './useSharedTerminalDraft';
import type {ComposerAttachment} from './composerTokens';

const claude=draftKey('host','claude','s1'),other=draftKey('host','claude','s2');
/** The terminal composer's own state around the hook; `send` stands for a paste that succeeds or fails. */
function Composer({owner,active=true,deliver=true}:{owner:string|null|undefined;active?:boolean;deliver?:boolean}) {
  const [draft,setDraft]=useState('');
  const [attachments,setAttachments]=useState<readonly ComposerAttachment[]>([]);
  const shared=useSharedTerminalDraft(owner,active,draft,attachments,(text,files)=>{setDraft(text);setAttachments(files);});
  const send=()=>{
    if(shared.pending)return;
    const key=shared.shown.current;
    if(deliver){shared.sent(key,draft);setDraft('');setAttachments([]);}
  };
  return <><textarea aria-label="draft" value={draft} onChange={event=>setDraft(event.target.value)}/><output>{attachments.map(file=>file.name).join()}</output><button onClick={send}>send</button></>;
}
const box=()=>screen.getByRole('textbox') as HTMLTextAreaElement;
const type=(value:string)=>fireEvent.change(box(),{target:{value}});
const stored=(key:string)=>readDraft(key)?.text;
beforeEach(()=>{[claude,other].forEach(clearDraft);flushDrafts();});
afterEach(cleanup);

it('shows the stored Agent draft and stores what is typed for the Agent composer',()=>{
  saveDraft(claude,{text:'from the agent'});
  render(<Composer owner={claude}/>);
  expect(box().value).toBe('from the agent');
  type('from the agent, edited here');
  expect(stored(claude)).toBe('from the agent, edited here');
});
it('takes an edit the Agent composer made while the terminal was away, with its attachments',()=>{
  const view=render(<Composer owner={claude}/>);type('first');
  view.rerender(<Composer owner={claude} active={false}/>);
  saveDraft(claude,{text:'edited in agent [File #1]',attachments:[{kind:'file',number:1,name:'a.txt',path:'/tmp/a.txt'}]});
  view.rerender(<Composer owner={claude}/>);
  expect(box().value).toBe('edited in agent [File #1]');expect(screen.getByRole('status').textContent).toBe('a.txt');
});
it('keeps the preview of an attached image for the other composer while a draft refers to it',()=>{
  const preview=new Blob(['png']),image={kind:'image',number:1,name:'a.png',path:'/tmp/a.png'} as const;
  saveDraft(claude,{text:'[Image #1]',attachments:[{...image,preview} as ComposerAttachment]});flushDrafts();
  expect((readDraft(claude)?.attachments[0] as ComposerAttachment).preview).toBe(preview);
  saveDraft(claude,{text:'[Image #1] more'});
  expect((readDraft(claude)?.attachments[0] as ComposerAttachment).preview).toBe(preview);
  clearDraft(claude);
  saveDraft(claude,{text:'[Image #1]',attachments:[image]});
  expect(readDraft(claude)?.attachments[0]).toEqual(image);
});
it('clears the stored draft once on a send and keeps it when delivery fails',()=>{
  const view=render(<Composer owner={claude} deliver={false}/>);type('keep me');
  fireEvent.click(screen.getByText('send'));
  expect(box().value).toBe('keep me');expect(stored(claude)).toBe('keep me');
  view.rerender(<Composer owner={claude}/>);
  fireEvent.click(screen.getByText('send'));
  expect(box().value).toBe('');expect(readDraft(claude)).toBeUndefined();
});
it('does not clear a draft the Agent composer changed since the text was sent',()=>{
  saveDraft(claude,{text:'newer agent text'});
  renderHookSent().sent(claude,'sent text');
  expect(stored(claude)).toBe('newer agent text');
});
function renderHookSent() {
  let result!:ReturnType<typeof useSharedTerminalDraft>;
  function Probe(){result=useSharedTerminalDraft(null,true,'',[],()=>{});return null;}
  render(<Probe/>);return result;
}
it('keeps conversations apart: a pane change shows the other draft, never the previous one, and an unlinked pane starts empty',()=>{
  saveDraft(other,{text:'other conversation'});
  const view=render(<Composer owner={claude}/>);type('mine');
  view.rerender(<Composer owner={undefined}/>);
  // Unverified: the draft may not be sent, and an edit is not stored for the new pane.
  fireEvent.click(screen.getByText('send'));expect(stored(claude)).toBe('mine');
  view.rerender(<Composer owner={other}/>);
  expect(box().value).toBe('other conversation');expect(stored(claude)).toBe('mine');
  view.rerender(<Composer owner={null}/>);
  expect(box().value).toBe('');expect(stored(other)).toBe('other conversation');
});
it('keeps what was typed while the same pane was read again and adopts text typed before the pane was known',()=>{
  const view=render(<Composer owner={undefined}/>);type('typed first');
  view.rerender(<Composer owner={claude}/>);
  expect(stored(claude)).toBe('typed first');
  view.rerender(<Composer owner={undefined}/>);type('typed first, more');
  view.rerender(<Composer owner={claude}/>);
  expect(box().value).toBe('typed first, more');expect(stored(claude)).toBe('typed first, more');
});
it('leaves a terminal without a linked conversation with its own draft',()=>{
  render(<Composer owner={null}/>);type('plain shell');
  expect(box().value).toBe('plain shell');expect(readDraft(claude)).toBeUndefined();
});
