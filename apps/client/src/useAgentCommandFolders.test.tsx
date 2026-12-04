// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,renderHook,waitFor} from '@testing-library/react';
import {useAgentCommandFolders} from './useAgentCommandFolders';

afterEach(()=>{cleanup();vi.useRealTimers();});
const file=(name:string,isDir=false)=>({name,isDir,size:1});
const folders:Record<string,{name:string;isDir:boolean;size:number}[]>={
  '/work/.claude/commands':[file('ship.md'),file('notes.txt'),file('team',true)],
  '/work/.claude/skills':[file('deploy',true),file('README.md')],
  '/home/me/.claude/commands':[file('mine.md')],
};
const hostInvoke=()=>vi.fn((command:string,args:{path?:string})=>command==='host_home'?Promise.resolve('/home/me'):folders[args.path!]?Promise.resolve(folders[args.path!]):Promise.reject(new Error('gone')));

it('reads commands and skills of the project and home folders once, and a folder that fails adds nothing',async()=>{
  const invoke=hostInvoke();
  const {result,rerender}=renderHook(({wanted})=>useAgentCommandFolders({sessionId:'s',invoke:invoke as never,cwd:'/work',wanted}),{initialProps:{wanted:false}});
  expect(result.current).toEqual([]);expect(invoke).not.toHaveBeenCalled();
  rerender({wanted:true});
  await waitFor(()=>expect(result.current.map(command=>`${command.kind}:${command.name}`).sort()).toEqual(['command:mine','command:ship','skill:deploy']));
  const calls=invoke.mock.calls.length;
  rerender({wanted:false});rerender({wanted:true});
  await new Promise(resolve=>setTimeout(resolve,300));
  expect(invoke.mock.calls.length).toBe(calls);
});

it('offers nothing when no folder can be listed',async()=>{
  const invoke=vi.fn(()=>Promise.reject(new Error('no')));
  const {result}=renderHook(()=>useAgentCommandFolders({sessionId:'s',invoke:invoke as never,cwd:'/work',wanted:true}));
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('list_directory',{sessionId:'s',path:'/work/.claude/commands'}));
  expect(result.current).toEqual([]);
});
