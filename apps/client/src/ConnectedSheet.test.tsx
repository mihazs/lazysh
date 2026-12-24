// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import ConnectedSheet from './ConnectedSheet';

const native=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('./access',async importOriginal=>({...await importOriginal<typeof import('./access')>(),useProtectedInvoke:()=>native.invoke}));

const report=(id:string,project:string,updatedAt:string)=>({agent:'codex',sessionId:id,state:'done',event:'turn_completed',project,updatedAt,summary:'',eventCount:1,paneId:null});
let host:Record<string,unknown>;
beforeEach(()=>{
  host={
    multiplexer_tree:{tmuxAvailable:true,herdrAvailable:true,zellijAvailable:true,tools:[{kind:'herdr',support:'degraded'}]},
    list_multiplexer_sessions:[{id:'$1',name:'work',windows:2,attached:true,created:1_700_000_000}],
    multiplexer_sessions:[{name:'notes'}],
    agent_snapshot:{schemaVersion:1,sessions:[report('a','/srv/old','2026-01-01T00:00:00Z'),report('b',"/srv/it's",'2026-02-01T00:00:00Z'),report('c','/srv/old','2025-01-01T00:00:00Z'),report('d','C:\\work','2026-03-01T00:00:00Z')]},
  };
  native.invoke.mockReset().mockImplementation(async(command:string)=>{const value=host[command];if(value===undefined)throw new Error('unavailable');return structuredClone(value);});
});
afterEach(cleanup);
const sheet=()=>{
  const props={sessionId:'ssh',onAttach:vi.fn(async()=>{}),onType:vi.fn(async(_:string)=>{}),close:vi.fn()};
  render(<ConnectedSheet {...props}/>);
  return props;
};

it('lists sessions with their windows and use, and attaches only the chosen one',async()=>{
  const props=sheet();
  const work=await screen.findByRole('button',{name:/^work/});
  expect(work.textContent).toContain('tmux · 2 windows · In use · Started');
  // A degraded Herdr cannot attach to a listed session, so only the Zellij one is offered beside tmux.
  expect(screen.getAllByRole('button',{name:/^notes/}).map(button=>button.textContent)).toEqual(['noteszellij']);
  expect(props.onAttach).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/^notes/}));
  await waitFor(()=>expect(props.close).toHaveBeenCalledOnce());
  expect(props.onAttach).toHaveBeenCalledExactlyOnceWith('notes','zellij',true);
});
it('types a quoted cd for a recent directory without running it',async()=>{
  const props=sheet();
  fireEvent.click(await screen.findByRole('button',{name:'Recent directories'}));
  expect(screen.getAllByRole('button',{name:/^\/srv/}).map(button=>button.textContent)).toEqual(["/srv/it's",'/srv/old']);
  expect(screen.queryByText('C:\\work')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"/srv/it's"}));
  await waitFor(()=>expect(props.close).toHaveBeenCalledOnce());
  expect(props.onType).toHaveBeenCalledExactlyOnceWith("cd -- '/srv/it'\\''s'");
});
it('keeps the sheet open with the reason when attaching fails, and Skip only closes it',async()=>{
  const props=sheet();
  props.onAttach.mockRejectedValueOnce(new Error('the session is gone'));
  fireEvent.click(await screen.findByRole('button',{name:/^work/}));
  expect((await screen.findByRole('alert')).textContent).toContain('the session is gone');
  expect(props.close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Skip'}));
  expect(props.close).toHaveBeenCalledOnce();
});
it('closes itself without appearing when the host has nothing to offer',async()=>{
  host={multiplexer_tree:{tmuxAvailable:false,herdrAvailable:false,zellijAvailable:false}};
  const props=sheet();
  await waitFor(()=>expect(props.close).toHaveBeenCalledOnce());
  expect(screen.queryByRole('dialog')).toBeNull();
});
