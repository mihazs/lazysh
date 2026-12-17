// @vitest-environment jsdom
import {invoke} from '@tauri-apps/api/core';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi,type Mock} from 'vitest';
import ChatPanel from './ChatPanel';
import {chatFollowAccess as access} from './test/chatFollowAccess';
vi.mock('@tauri-apps/api/core',async original=>(await import('./test/nativeCoreMock')).mockNativeCoreWithChannel(original));

type PageCall={sessionId:string;page:Record<string,unknown>;target:unknown;events:{onmessage:(event:unknown)=>void}};
const message=(id:string,text:string)=>({id,role:'user',blocks:[{type:'text',text}]});
const page=(messages:unknown[],older=false,newer=false)=>({schemaVersion:1,agent:'codex',view:'active_branch',messages,nextOffset:0,hasMore:false,truncated:older,hasNewer:newer});
const hello={type:'hello',mode:'page',protocol:1,agent:'codex',limit:100,companion:'fixture'};
const bound={agent:'codex',path:'/owned/transcript.jsonl'} as const;
const mount=()=>render(<ChatPanel sessionId="host" bound={bound}/>);
let pages:PageCall[],legacy:Mock<()=>ReturnType<typeof page>>,start:Mock<()=>Promise<string>>;

async function frame(index:number,contents:unknown) {
  await act(async()=>pages[index].events.onmessage({type:'frame',frame:contents}));
}
async function finish(index:number,data:unknown) {
  await frame(index,hello);
  await frame(index,{type:'page',page:data});
}
const stops=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='agent_watch_stop').map(([,args])=>args);

beforeEach(()=>{
  vi.mocked(invoke).mockReset();
  access();
  pages=[];
  legacy=vi.fn(()=>page([message('old','Legacy result')]));
  start=vi.fn(()=>Promise.resolve(`page-${pages.length}`));
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_watch_start'){
      const stream=args as PageCall;
      if(stream.page){pages.push(stream);return start();}
      return 'follow-watch';
    }
    if(command==='agent_watch_stop')return;
    if(command==='agent_transcript')return legacy();
    throw new Error(`Unexpected ${command}`);
  });
});

afterEach(cleanup);

it('opens the latest Codex page, reads anchored earlier and newer windows, and preserves an unsent draft',async()=>{
  mount();
  expect(pages[0]).toMatchObject({sessionId:'host',page:{},target:{kind:'path',agent:'codex',path:bound.path}});
  expect(invoke).toHaveBeenCalledWith('agent_watch_start',pages[0],{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
  const draft=screen.getByRole('textbox',{name:'Draft for this terminal'});
  fireEvent.change(draft,{target:{value:'Keep this draft'}});
  await frame(0,hello);
  await frame(0,{type:'progress',scannedBytes:13*1048576});
  expect(screen.getByText('Reading conversation… 13 MiB scanned')).toBeTruthy();
  expect(screen.queryByText('Latest complete turn')).toBeNull();
  await frame(0,{type:'page',page:page([message('latest','Latest complete turn')],true)});
  const latest=screen.getByText('Latest complete turn');
  fireEvent.click(screen.getByRole('button',{name:'Load earlier messages'}));
  expect(pages[1].page).toEqual({before:'latest'});
  await finish(1,page([message('older','Earlier complete turn')],true,true));
  expect(screen.getByText('Latest complete turn')).toBe(latest);
  expect(screen.getByText('Earlier complete turn').compareDocumentPosition(latest)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const list=screen.getByRole('region',{name:'Conversation messages'});
  for(const [name,value] of Object.entries({scrollHeight:2000,clientHeight:500,scrollTop:100}))Object.defineProperty(list,name,{configurable:true,value,writable:true});
  fireEvent.scroll(list);
  fireEvent.click(screen.getByRole('button',{name:'Jump to start'}));
  expect(pages[2].page).toEqual({fromStart:true});
  await finish(2,page([message('first','First turn')],false,true));
  fireEvent.click(screen.getByRole('button',{name:'Load later messages'}));
  expect(pages[3].page).toEqual({after:'first'});
  await finish(3,page([message('newer','A newer turn')]));
  expect(screen.getByText('A newer turn')).toBeTruthy();
  expect(draft).toHaveProperty('value','Keep this draft');
  expect(legacy).not.toHaveBeenCalled();
});

it('cancels a slow scan, stops a token returned after cancellation, and retries without applying stale frames',async()=>{
  let late!:(id:string)=>void;
  start.mockImplementationOnce(()=>new Promise(resolve=>{late=resolve;}));
  mount();
  const stale=pages[0].events.onmessage;
  await frame(0,hello);
  await frame(0,{type:'progress',scannedBytes:2*1048576});
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  expect(await screen.findByText('Conversation read cancelled.')).toBeTruthy();
  await act(async()=>{late('slow-page');stale({type:'frame',frame:{type:'page',page:page([message('stale','Stale result')])}});});
  expect(stops()).toContainEqual({sessionId:'host',watchId:'slow-page'});
  expect(screen.queryByText('Stale result')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await finish(1,page([message('retried','Verified retry')]));
  expect(screen.getByText('Verified retry')).toBeTruthy();
  expect(legacy).not.toHaveBeenCalled();
});

it.each(['closed','invalid progress','typed end'] as const)('keeps an uncertain %s out of legacy fallback',async failure=>{
  mount();
  const send=pages[0].events.onmessage;
  await frame(0,hello);
  if(failure==='closed')await act(async()=>send({type:'closed',reason:'remote_command_failed'}));
  else if(failure==='invalid progress')await frame(0,{type:'progress',scannedBytes:-1});
  else await frame(0,{type:'end',reason:'TooLarge'});
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Retry'})).toBeTruthy();
  expect(legacy).not.toHaveBeenCalled();
});

it('falls back once after a positive old-companion result',async()=>{
  mount();
  await act(async()=>pages[0].events.onmessage({type:'unavailable',reason:'companion_required'}));
  expect(screen.getByText('Legacy result')).toBeTruthy();
  expect(legacy).toHaveBeenCalledTimes(1);
});

it('stops the owned scan when permission changes and ignores delayed private output',async()=>{
  mount();
  await frame(0,hello);
  const stale=pages[0].events.onmessage;
  await act(async()=>{access(true);stale({type:'frame',frame:{type:'page',page:page([message('private','Private output')])}});});
  await waitFor(()=>expect(stops()).toContainEqual({sessionId:'host',watchId:'page-1'}));
  expect(screen.queryByText('Private output')).toBeNull();
  expect(legacy).not.toHaveBeenCalled();
});

it('retires a pending Herdr page when the owning pane changes under the same conversation identifier',async()=>{
  const herdr={herdrSession:'work',paneId:'old-pane',terminalId:'old-terminal'};
  const view=render(<ChatPanel sessionId="host" bound={{...bound,herdr}}/>);
  const stale=pages[0].events.onmessage;
  await frame(0,hello);
  view.rerender(<ChatPanel sessionId="host" bound={{...bound,herdr:{...herdr,paneId:'new-pane',terminalId:'new-terminal'}}}/>);
  await waitFor(()=>expect(pages).toHaveLength(2));
  expect(pages[1].target).toMatchObject({kind:'herdr',agent:'codex',paneId:'new-pane',terminalId:'new-terminal'});
  await act(async()=>stale({type:'frame',frame:{type:'page',page:page([message('stale-pane','Old pane content')])}}));
  await finish(1,page([message('current-pane','Current pane content')]));
  expect(stops()).toContainEqual({sessionId:'host',watchId:'page-1'});
  expect(screen.queryByText('Old pane content')).toBeNull();
  expect(screen.getByText('Current pane content')).toBeTruthy();
});
